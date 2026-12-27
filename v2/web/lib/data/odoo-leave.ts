import { and, eq, gte, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import { appDb, asAdmin, type Db } from "../db/client";
import * as s from "../db/schema";
import { loadOrg } from "../db/store";
import { addDays, localDate } from "../domain/time";
import { shortDate } from "../format";
import { requireAdmin, type Session } from "./access";
import { asWriter, audit, ValidationError } from "./catalog";
import { apiKey, connect, fields, m2o } from "./odoo";
import { requireOwner } from "./settings";

/**
 * Approved leave from the firm's Odoo (hr.leave), read once a day by db:sync-leave and when an owner asks. People match by work email.
 * Only the dates and the type are read, never the reason. Every run compares everything from DAYS_BACK days ago on, so leave
 * changed, refused or cancelled in Odoo follows here. It runs on the server's own connection.
 */
const DAYS_BACK = 60;
/** Without this group Odoo quietly returns only the user's own leave, which would look like everyone else's was cancelled. */
const SEES_ALL_LEAVE = "hr_holidays.group_hr_holidays_user";

type Skipped = { name: string; reason: string };
export type LeaveSync = { added: number; changed: number; removed: number; skipped: Skipped[] };
type OdooLeave = {
  id: number; employee_id: unknown; holiday_status_id: unknown; request_date_from: string; request_date_to: string;
  request_unit_half: boolean; request_unit_hours: boolean;
};

const text = (l: { type: string; startsOn: string; endsOn: string }) => `${l.type}, ${l.startsOn} to ${l.endsOn}`;

/** One firm's leave, once. A problem is kept for the owner to read in Settings, and thrown. */
export function syncLeave(db: Db, orgId: string, actorId: string | null, now = Date.now()): Promise<LeaveSync> {
  return db.transaction(async (lock) => {
    const { rows } = await lock.execute<{ locked: boolean }>(sql`select pg_try_advisory_xact_lock(hashtextextended('odoo-leave:' || ${orgId}, 0)) as locked`);
    if (!rows[0]!.locked) throw new ValidationError({ form: "Leave is already being brought in. Try again in a minute." });
    try {
      return await bringIn(db, orgId, actorId, now);
    } catch (e) {
      if (e instanceof ValidationError) await db.update(s.odooConnections).set({ leaveProblem: e.message }).where(eq(s.odooConnections.orgId, orgId));
      throw e;
    }
  });
}

async function bringIn(db: Db, orgId: string, actorId: string | null, now: number): Promise<LeaveSync> {
  const [conn] = await db.select({ ...fields, on: s.odooConnections.leaveSync, policy: s.orgs.policy }).from(s.odooConnections)
    .innerJoin(s.orgs, eq(s.orgs.id, s.odooConnections.orgId)).where(eq(s.odooConnections.orgId, orgId));
  const key = conn?.on ? await apiKey(db, orgId) : null;
  if (!conn || !key) throw new ValidationError({ form: "Turn on leave from Odoo in Settings first." });
  const from = addDays(localDate(now, conn.policy.timeZone), -DAYS_BACK);
  const recent = and(eq(s.leave.orgId, orgId), isNotNull(s.leave.odooId), gte(s.leave.endsOn, from));
  const held = (await db.select({ odooId: s.leave.odooId }).from(s.leave).where(recent)).map((r) => r.odooId);

  const { call, uid } = await connect({ ...conn, apiKey: key });
  // Odoo 18 asks a user record, earlier ones the model.
  const seesAll = await call("res.users", "has_group", [[uid], SEES_ALL_LEAVE]).catch(() => call("res.users", "has_group", [SEES_ALL_LEAVE]));
  if (seesAll !== true) throw new ValidationError({ form: `${conn.login} can’t see everyone’s time off in Odoo. Make that user a Time Off officer there, then try again.` });
  const found = await call("hr.leave", "search_read", [["&", ["state", "=", "validate"], "|", ["request_date_to", ">=", from], ["id", "in", held]]], {
    fields: ["employee_id", "holiday_status_id", "request_date_from", "request_date_to", "request_unit_half", "request_unit_hours"],
  }) as OdooLeave[];
  const named = async <T>(model: string, field: "employee_id" | "holiday_status_id", read: string) => {
    const ids = [...new Set(found.filter((l) => l[field]).map((l) => m2o(l[field])))];
    const rows = ids.length ? await call(model, "search_read", [[["id", "in", ids]]], { fields: [read], context: { active_test: false } }) as Record<string, unknown>[] : [];
    return new Map(rows.map((r) => [r.id as number, r[read] as T]));
  };
  const emails = await named<string | false>("hr.employee", "employee_id", "work_email");
  const types = await named<string>("hr.leave.type", "holiday_status_id", "name");

  const members = await db.select({ id: s.members.id, name: s.members.name, email: s.members.email }).from(s.members).where(eq(s.members.orgId, orgId));
  const byEmail = new Map(members.map((m) => [m.email.trim().toLowerCase(), m]));
  const skipped: Skipped[] = [];
  const unknown = new Set<number>();
  const wanted: { odooId: number; memberId: string; type: string; startsOn: string; endsOn: string }[] = [];
  for (const l of found) {
    if (!l.employee_id) continue;
    const member = byEmail.get(String(emails.get(m2o(l.employee_id)) || "").trim().toLowerCase());
    if (!member) unknown.add(m2o(l.employee_id));
    else if (l.request_unit_half || l.request_unit_hours) skipped.push({ name: member.name, reason: `Part of ${shortDate(l.request_date_from)}. Daylens keeps whole days of leave.` });
    else wanted.push({ odooId: l.id, memberId: member.id, type: types.get(m2o(l.holiday_status_id)) ?? "Leave", startsOn: l.request_date_from, endsOn: l.request_date_to });
  }
  skipped.sort((a, b) => a.name.localeCompare(b.name));
  if (unknown.size) skipped.push({ name: unknown.size === 1 ? "1 person in Odoo" : `${unknown.size} people in Odoo`, reason: "No one in Daylens has their work email." });

  return db.transaction(async (tx) => {
    // The lock recordLeave takes, so leave someone is typing in can't slip between the overlap check and the write.
    for (const id of [...new Set(wanted.map((l) => l.memberId))].sort()) await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${id}))`);
    const ids = wanted.map((l) => l.odooId);
    const before = await tx.select().from(s.leave).where(or(recent, ids.length ? and(eq(s.leave.orgId, orgId), inArray(s.leave.odooId, ids)) : undefined));
    const typed = ids.length ? await tx.select().from(s.leave).where(and(eq(s.leave.orgId, orgId), isNull(s.leave.odooId), inArray(s.leave.memberId, wanted.map((l) => l.memberId)))) : [];
    const result: LeaveSync = { added: 0, changed: 0, removed: 0, skipped };
    for (const old of before.filter((l) => !ids.includes(l.odooId!))) {
      await tx.delete(s.leave).where(eq(s.leave.id, old.id));
      result.removed++;
    }
    for (const l of wanted) {
      let old = before.find((x) => x.odooId === l.odooId);
      // Leave typed in for the same days is the same leave. Any other that overlaps gives way to Odoo's.
      for (const x of typed.filter((x) => x.memberId === l.memberId && x.startsOn <= l.endsOn && x.endsOn >= l.startsOn)) {
        typed.splice(typed.indexOf(x), 1);
        if (!old && x.startsOn === l.startsOn && x.endsOn === l.endsOn) {
          old = x;
          continue;
        }
        await tx.delete(s.leave).where(eq(s.leave.id, x.id));
        await tx.insert(s.auditLog).values({ orgId, actorId, action: "leave.removed", target: `member:${x.memberId}/leave:${x.id}`, detail: `${text(x)}. Odoo has ${text(l)}` });
      }
      if (!old) {
        await tx.insert(s.leave).values({ ...l, orgId });
        result.added++;
      } else if (old.odooId !== l.odooId || old.memberId !== l.memberId || text(old) !== text(l)) {
        await tx.update(s.leave).set(l).where(eq(s.leave.id, old.id));
        result.changed++;
      }
    }
    if (result.added + result.changed + result.removed) await tx.insert(s.auditLog).values({ orgId, actorId, action: "org.leave_synced", target: `org:${orgId}`, detail: `${result.added} added, ${result.changed} changed, ${result.removed} removed` });
    await tx.update(s.odooConnections).set({ leaveSyncedAt: new Date(now), leaveProblem: null, leaveSkipped: skipped }).where(eq(s.odooConnections.orgId, orgId));
    return result;
  });
}

export type LeaveSyncState = { on: boolean; syncedAt: number | null; problem: string | null; skipped: Skipped[] };

/** Whether leave comes from Odoo and when it last did. What went wrong and who was left out are for the owner. */
export async function getLeaveSync(session: Session, db: Db = appDb()): Promise<LeaveSyncState | null> {
  const seen = await asAdmin(db, session.memberId, async (tx) => {
    const access = requireAdmin(await loadOrg(tx, session.memberId), session);
    const [row] = await tx.select({ on: s.odooConnections.leaveSync, at: s.odooConnections.leaveSyncedAt }).from(s.odooConnections).where(eq(s.odooConnections.orgId, access.org.id));
    return row ? { ...row, orgId: access.org.id, owner: access.member.role === "owner" } : null;
  });
  if (!seen) return null;
  const [own] = seen.owner ? await db.select({ problem: s.odooConnections.leaveProblem, skipped: s.odooConnections.leaveSkipped }).from(s.odooConnections).where(eq(s.odooConnections.orgId, seen.orgId)) : [];
  return { on: seen.on, syncedAt: seen.at?.getTime() ?? null, problem: own?.problem ?? null, skipped: own?.skipped ?? [] };
}

/** Turning it on brings leave in at once. Turning it off keeps what's here. */
export async function setLeaveSync(session: Session, on: boolean, db: Db = appDb()) {
  await asWriter(session, db, async (tx, _t, access) => {
    requireOwner(access);
    const changed = await tx.update(s.odooConnections).set({ leaveSync: on }).where(and(eq(s.odooConnections.orgId, access.org.id), eq(s.odooConnections.leaveSync, !on))).returning({ on: s.odooConnections.leaveSync });
    if (changed.length) await audit(tx, access, "org.odoo_changed", `org:${access.org.id}`, on ? "leave from Odoo on" : "leave from Odoo off");
  });
  if (on) await syncLeaveNow(session, db);
}

export async function syncLeaveNow(session: Session, db: Db = appDb(), now = Date.now()) {
  const org = await asWriter(session, db, async (_tx, _t, access) => {
    requireOwner(access);
    return access.org.id;
  });
  return syncLeave(db, org, session.memberId, now);
}

export type Synced = { org: string } & ({ result: LeaveSync } | { problem: string });

/** Every firm that has it on, one after the other. A firm that fails doesn't stop the next. */
export async function syncAllLeave(db: Db, { now = Date.now(), report }: { now?: number; report?: (r: Synced) => void } = {}) {
  const firms = await db.select({ id: s.orgs.id, name: s.orgs.name }).from(s.odooConnections).innerJoin(s.orgs, eq(s.orgs.id, s.odooConnections.orgId))
    .where(eq(s.odooConnections.leaveSync, true)).orderBy(s.orgs.name);
  const out: Synced[] = [];
  for (const { id, name } of firms) {
    try {
      out.push({ org: name, result: await syncLeave(db, id, null, now) });
    } catch (e) {
      out.push({ org: name, problem: e instanceof ValidationError ? e.message : "Something went wrong in Daylens." });
    }
    report?.(out.at(-1)!);
  }
  return out;
}
