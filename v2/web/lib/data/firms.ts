import { createClerkClient } from "@clerk/backend";
import { parsePublishableKey } from "@clerk/shared/keys";
import { and, eq, isNull, sql, type SQL } from "drizzle-orm";
import type { Db, Tx } from "../db/client";
import * as s from "../db/schema";
import { clock } from "../format";
import type { SignedIn } from "../work-email";
import { ValidationError } from "./catalog";
import { provision } from "./invite";

/**
 * The page over every firm, for the few people who run Daylens. It shows counts only. To see more, an operator opens one firm for up to an
 * hour as "Daylens support", with a reason that goes in that firm's audit log in the same transaction. drizzle/0032 holds the database's side.
 */
const VISIT_MS = 60 * 60_000;
/** One sign-in opens every firm, so a browser left open isn't enough: the code has to be this recent. */
const FRESH_MS = 10 * 60_000;
export const VISIT_OVER = "This visit is over. Open the firm again.";
const SIGN_IN_AGAIN = "Sign out and in again to open a firm. Your last sign-in was more than 10 minutes ago.";

export type Operator = { id: string } & Pick<SignedIn, "sessionId" | "signedInAt">;
export type Visit = { id: string; orgId: string; memberId: string; canChange: boolean; endsAt: number };

const same = (user: SignedIn) => and(eq(s.operators.clerkSubject, user.subject), eq(sql`lower(btrim(${s.operators.email}))`, user.email));

export async function findOperator(db: Db, user: SignedIn): Promise<Operator | null> {
  const [row] = await db.select({ id: s.operators.id }).from(s.operators).where(same(user));
  return row ? { id: row.id, sessionId: user.sessionId, signedInAt: user.signedInAt } : null;
}

/** The visit this sign-in has open, even when its hour is over, until they're back on the page over every firm. */
export async function findVisit(db: Db, user: SignedIn): Promise<Visit | null> {
  const [row] = await db.select({ id: s.visits.id, orgId: s.visits.orgId, memberId: s.members.id, canChange: s.visits.canChange, endsAt: s.visits.endsAt })
    .from(s.visits)
    .innerJoin(s.operators, eq(s.operators.id, s.visits.operatorId))
    .innerJoin(s.members, and(eq(s.members.orgId, s.visits.orgId), eq(s.members.support, true)))
    .where(and(same(user), eq(s.visits.sessionId, user.sessionId), isNull(s.visits.endedAt)));
  return row ? { ...row, endsAt: row.endsAt.getTime() } : null;
}

const at = (ms: number) => sql`${new Date(ms).toISOString()}::timestamptz`;

/** Ends open visits and says so in each firm's audit log, at the time it ended. */
async function endVisits(tx: Tx, which: SQL, now: number) {
  await tx.execute(sql`
    with ended as (
      update visits v set ended_at = least(v.ends_at, ${at(now)}) from members m
      where m.org_id = v.org_id and m.support and v.ended_at is null and (${which})
      returning v.org_id, m.id as member_id, v.ended_at, v.ends_at
    )
    insert into audit_log (org_id, actor_id, action, target, detail, at)
    select org_id, member_id, 'support.left', 'org:' || org_id, case when ended_at = ends_at then 'The hour was up' end, ended_at from ended`);
}

export function openFirm(db: Db, operator: Operator, input: { orgId: string; reason: string }, now = Date.now()) {
  const reason = input.reason.trim();
  if (!reason || reason.length > 200) throw new ValidationError({ reason: "Say why, in up to 200 characters. The firm sees it." });
  if (!(now - operator.signedInAt < FRESH_MS)) throw new ValidationError({ form: SIGN_IN_AGAIN });
  return db.transaction(async (tx) => {
    // One at a time per firm, so two can't both make its support member or both be in it.
    const [org] = await tx.select({ id: s.orgs.id, policy: s.orgs.policy }).from(s.orgs).where(eq(s.orgs.id, input.orgId)).for("no key update");
    if (!org) throw new ValidationError({ form: "That firm isn’t on Daylens any more." });
    await endVisits(tx, sql`v.operator_id = ${operator.id} or (v.org_id = ${org.id} and v.ends_at <= ${at(now)})`, now);
    const [busy] = await tx.select({ id: s.visits.id }).from(s.visits).where(and(eq(s.visits.orgId, org.id), isNull(s.visits.endedAt)));
    if (busy) throw new ValidationError({ form: "Someone else from Daylens is in this firm. Try again once they’ve left." });
    const [member] = await tx.select({ id: s.members.id }).from(s.members).where(and(eq(s.members.orgId, org.id), eq(s.members.support, true)));
    const [{ id: actorId }] = (member ? [member] : await tx.insert(s.members)
      .values({ orgId: org.id, email: "support@daylens.invalid", name: "Daylens support", title: "", role: "owner", status: "active", support: true })
      .returning({ id: s.members.id })) as [{ id: string }];
    const endsAt = now + VISIT_MS;
    await tx.insert(s.visits).values({ orgId: org.id, operatorId: operator.id, sessionId: operator.sessionId, reason, startedAt: new Date(now), endsAt: new Date(endsAt) });
    await tx.insert(s.auditLog).values({
      orgId: org.id, actorId, action: "support.opened", target: `org:${org.id}`, at: new Date(now),
      detail: `“${reason}”. Only looking, until ${clock(endsAt, org.policy.timeZone)} at the latest`,
    });
  });
}

/** Lets this visit change things until it ends. The page says which visit it shows, so an old tab can't turn changes on in another firm. */
export function allowChanges(db: Db, operator: Operator, visitId: string, now = Date.now()) {
  return db.transaction(async (tx) => {
    const { rowCount } = await tx.execute(sql`
      with on_now as (
        update visits v set can_change = true from members m
        where m.org_id = v.org_id and m.support and v.id = ${visitId} and v.operator_id = ${operator.id} and v.session_id = ${operator.sessionId}
          and v.ended_at is null and v.ends_at > ${at(now)} and not v.can_change
        returning v.org_id, m.id as member_id
      )
      insert into audit_log (org_id, actor_id, action, target, at) select org_id, member_id, 'support.changes_on', 'org:' || org_id, ${at(now)} from on_now`);
    if (!rowCount) throw new ValidationError({ form: VISIT_OVER });
  });
}

/** Ends this visit and no other. */
export function leaveFirm(db: Db, operator: Operator, visitId: string, now = Date.now()) {
  return db.transaction((tx) => endVisits(tx, sql`v.id = ${visitId} and v.operator_id = ${operator.id}`, now));
}

/** Writes down any of the operator's visits whose hour ran out while they were away. */
export function closeOverdue(db: Db, operator: Operator, now = Date.now()) {
  return db.transaction((tx) => endVisits(tx, sql`v.operator_id = ${operator.id} and v.ends_at <= ${at(now)}`, now));
}

export type FirmRow = {
  id: string; name: string; timeZone: string | null; people: number; signedIn: number | null; computers: number; versions: string[];
  lastReceived: number | null; weeksIn: number; odoo: boolean; leaveSync: boolean; leaveFailing: boolean; open: boolean;
};

/** One row a firm, in counts: no person's name, hours or message from their Odoo. */
export async function listFirms(db: Db, operator: Operator, now = Date.now()): Promise<FirmRow[]> {
  const { rows } = await db.execute<Omit<FirmRow, "signedIn" | "lastReceived"> & { lastReceived: string | null; subjects: string[] }>(sql`
    select o.id, o.name, o.policy->>'timeZone' as "timeZone",
      (select count(*)::int from members m where m.org_id = o.id and m.status = 'active' and not m.support) as people,
      array(select m.clerk_subject from members m where m.org_id = o.id and m.status = 'active' and m.clerk_subject is not null) as subjects,
      (select count(*)::int from devices d where d.org_id = o.id) as computers,
      array(select distinct d.app_version from devices d where d.org_id = o.id order by 1) as versions,
      (select extract(epoch from max(d.last_seen_at)) * 1000 from devices d where d.org_id = o.id)::text as "lastReceived",
      (select count(*)::int from timesheets t where t.org_id = o.id and t.status in ('submitted', 'approved')
        and t.week_start = date_trunc('week', ${at(now)} at time zone (o.policy->>'timeZone'))::date - 7) as "weeksIn",
      c.org_id is not null as odoo, coalesce(c.leave_sync, false) as "leaveSync", coalesce(c.leave_sync and c.leave_problem is not null, false) as "leaveFailing",
      exists (select 1 from visits v where v.org_id = o.id and v.operator_id = ${operator.id} and v.session_id = ${operator.sessionId} and v.ended_at is null) as open
    from orgs o left join odoo_connections c on c.org_id = o.id order by o.name`);
  const seen = await everSignedIn(rows.flatMap((r) => r.subjects));
  return rows.map(({ subjects, lastReceived, ...r }) => ({
    ...r, lastReceived: lastReceived === null ? null : Math.round(Number(lastReceived)), signedIn: seen && subjects.filter((x) => seen.has(x)).length,
  }));
}

/** Which of these sign-in accounts have been used, or null when Clerk can't say. */
async function everSignedIn(subjects: string[]): Promise<Set<string> | null> {
  const publishableKey = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
  const secretKey = process.env.CLERK_SECRET_KEY;
  if (!parsePublishableKey(publishableKey) || !secretKey?.trim()) return null;
  try {
    const { users } = createClerkClient({ publishableKey, secretKey, telemetry: { disabled: true } });
    const seen = new Set<string>();
    for (let i = 0; i < subjects.length; i += 100) {
      const { data } = await users.getUserList({ userId: subjects.slice(i, i + 100), limit: 100 });
      for (const u of data) if (u.lastSignInAt) seen.add(u.id);
    }
    return seen;
  } catch {
    return null;
  }
}

/** Adds or removes an operator, for the db:add-operator command. Without apply it only says what it would do. */
export async function setOperator(db: Db, { email, remove = false, apply = false }: { email: string; remove?: boolean; apply?: boolean }) {
  const address = email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+$/.test(address)) throw new ValidationError({ email: "Give the operator’s email address with --email." });
  const [old] = await db.select({ id: s.operators.id }).from(s.operators).where(eq(s.operators.email, address));
  if (remove !== !!old) return { email: address, changed: false };
  if (apply && old) {
    await db.transaction(async (tx) => {
      await endVisits(tx, sql`v.operator_id = ${old.id}`, Date.now());
      await tx.delete(s.operators).where(eq(s.operators.id, old.id));
    });
  } else if (apply) {
    await db.insert(s.operators).values({ clerkSubject: await provision(address), email: address });
  }
  return { email: address, changed: true };
}
