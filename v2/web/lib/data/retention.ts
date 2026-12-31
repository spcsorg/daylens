import { createClerkClient } from "@clerk/backend";
import { parsePublishableKey } from "@clerk/shared/keys";
import { sql } from "drizzle-orm";
import type { Db } from "../db/client";
import type { Org } from "../domain/model";
import { addDays, DAY_MS, dayStart, localDate, monthsBefore } from "../domain/time";
import { ValidationError } from "./catalog";

/**
 * Operator scripts on the server's own connection: db:prune keeps each firm to its retention setting, and db:delete-org
 * removes a firm on request. Both only count unless apply is set. Audit log and leave are the firm's records and stay, apart from
 * logged Reports answers and the hours a saved week changed, which are activity.
 */

export type Pruned = { org: string; activityBefore: string; timesheetsBefore: string; blocks: number; rollups: number; timesheets: number; asks: number; applied: boolean } | { org: string; skipped: string };

const usable = (r: Org["retention"]) => Number.isInteger(r?.activityMonths) && r.activityMonths >= 1 && r.activityMonths <= 120 &&
  Number.isInteger(r?.timesheetYears) && r.timesheetYears >= 1 && r.timesheetYears <= 30;

/**
 * Activity (blocks, daily totals, draft timesheets, logged Reports questions) before the activity limit, and every timesheet that was sent before the
 * timesheet limit, by whole weeks. Deletion markers stay: they stop a device re-sending a block its owner deleted.
 */
export async function pruneOrgs(db: Db, { now = Date.now(), apply = false, report }: { now?: number; apply?: boolean; report?: (r: Pruned) => void } = {}): Promise<Pruned[]> {
  const { rows: orgs } = await db.execute<{ id: string }>(sql`select id from orgs order by name`);
  const out: Pruned[] = [];
  for (const { id } of orgs) {
    // The setting is read in the same transaction, under the firm's lock, so a limit an owner just lengthened applies.
    out.push(await db.transaction(async (tx) => {
      const [org] = (await tx.execute<Pick<Org, "id" | "name" | "policy" | "retention">>(sql`select id, name, policy, retention from orgs
        where id = ${id} ${apply ? sql`for update` : sql``}`)).rows;
      if (!org) return { org: id, skipped: "It was deleted while pruning ran." };
      if (!usable(org.retention)) return { org: org.name, skipped: `Its retention setting isn’t usable: ${JSON.stringify(org.retention)}. Fix it in Settings.` };
      const today = localDate(now, org.policy.timeZone);
      const activityBefore = monthsBefore(today, org.retention.activityMonths);
      const timesheetsBefore = monthsBefore(today, org.retention.timesheetYears * 12);
      const activityStart = new Date(dayStart(activityBefore, org.policy.timeZone)).toISOString();
      const where = {
        blocks: sql`blocks where org_id = ${org.id} and not deleted and "end" < ${activityStart}`,
        rollups: sql`daily_rollups where org_id = ${org.id} and date < ${activityBefore}`,
        timesheets: sql`timesheets where org_id = ${org.id} and week_start < case when status = 'draft'
          then ${addDays(activityBefore, -6)}::date else ${addDays(timesheetsBefore, -6)}::date end`,
        asks: sql`audit_log where org_id = ${org.id} and action = 'report.asked' and at < ${activityStart}`,
      };
      const n = async (from: typeof where.blocks) => apply
        ? (await tx.execute(sql`delete from ${from}`)).rowCount ?? 0
        : (await tx.execute<{ n: number }>(sql`select count(*)::int as n from ${from}`)).rows[0]!.n;
      const result = { org: org.name, activityBefore, timesheetsBefore, blocks: await n(where.blocks), rollups: await n(where.rollups), timesheets: await n(where.timesheets),
        asks: await n(where.asks), applied: apply };
      if (apply) {
        await tx.execute(sql`update audit_log set detail = null where org_id = ${org.id} and at < ${activityStart}
          and action in ('timesheet.saved', 'timesheet.submitted', 'timesheet.resubmitted') and detail is not null`);
        await tx.execute(sql`delete from waiting_clients where org_id = ${org.id} and sent_at < ${new Date(now - 30 * DAY_MS).toISOString()}`);
        await tx.execute(sql`delete from project_requests where org_id = ${org.id} and requested_at < ${activityStart}`);
        await tx.execute(sql`delete from chat_calls where org_id = ${org.id} and at < ${activityStart}`);
        await tx.execute(sql`delete from desktop_codes where org_id = ${org.id} and expires_at < ${new Date(now).toISOString()}`);
        await tx.execute(sql`delete from claude_codes where org_id = ${org.id} and expires_at < ${new Date(now).toISOString()}`);
        await tx.execute(sql`delete from claude_connections where org_id = ${org.id} and refresh_expires < ${new Date(now).toISOString()}`);
      }
      if (apply && result.blocks + result.rollups + result.timesheets + result.asks) {
        await tx.execute(sql`insert into audit_log (org_id, action, target, detail) values (${org.id}, 'org.pruned', ${`org:${org.id}`},
          ${`${result.blocks} blocks, ${result.rollups} daily totals, ${result.timesheets} timesheets and ${result.asks} logged Reports questions, by the retention setting`})`);
      }
      return result;
    }, apply ? undefined : { accessMode: "read only" }));
    report?.(out.at(-1)!);
  }
  return out;
}

export type Deletion = { org: string; rows: Record<string, number>; clerkAccounts: number; clerkUsers: string[]; applied: boolean; clerkLeft?: string[] };

/** Everything a firm has, by table, and with apply, gone in one transaction, then its people's Clerk sign-ins. */
export async function deleteOrg(db: Db, { name, confirm, apply = false }: { name: string; confirm: string; apply?: boolean }): Promise<Deletion> {
  if (!name || name !== confirm) throw new ValidationError({ confirm: "Give the firm’s exact name twice, with --name and --confirm." });

  const plan = await db.transaction(async (tx) => {
    // Locking the firm row holds off syncs and writes that would add rows pointing at it mid-delete.
    const { rows: found } = await tx.execute<{ id: string }>(sql`select id from orgs where name = ${name} ${apply ? sql`for update` : sql``}`);
    if (found.length !== 1) throw new ValidationError({ name: found.length ? `${found.length} firms are named “${name}”. Rename one first.` : `No firm is named “${name}”.` });
    const id = found[0]!.id;
    const { rows: tables } = await tx.execute<{ table_name: string }>(sql`select table_name from information_schema.columns
      where table_schema = 'public' and column_name = 'org_id' order by table_name`);
    const rows: Record<string, number> = { orgs: 1 };
    for (const { table_name } of tables) {
      rows[table_name] = (await tx.execute<{ n: number }>(sql`select count(*)::int as n from ${sql.identifier(table_name)} where org_id = ${id}`)).rows[0]!.n;
    }
    rows.timesheet_lines = (await tx.execute<{ n: number }>(sql`select count(*)::int as n from timesheet_lines l join timesheets t on t.id = l.timesheet_id where t.org_id = ${id}`)).rows[0]!.n;
    const { rows: subjects } = await tx.execute<{ s: string }>(sql`select clerk_subject as s from members
      where org_id = ${id} and clerk_subject is not null and clerk_subject not like 'sample:%'`);
    if (apply) {
      // These point at the firm's projects, clients and people without cascading, so they go before the cascade from orgs reaches those.
      for (const table of ["timesheets", "blocks", "daily_rollups", "audit_log"]) await tx.execute(sql`delete from ${sql.identifier(table)} where org_id = ${id}`);
      await tx.execute(sql`delete from orgs where id = ${id}`);
    }
    return { rows, subjects: subjects.map((r) => r.s) };
  }, apply ? undefined : { accessMode: "read only" });
  const result: Deletion = { org: name, rows: plan.rows, clerkAccounts: plan.subjects.length, clerkUsers: plan.subjects, applied: apply };
  if (!apply) return result;
  result.clerkLeft = await removeSignIns(plan.subjects);
  return result;
}

/** The Clerk users behind the firm's members. Returns the ones it couldn't remove, to remove by hand. */
async function removeSignIns(subjects: string[]) {
  const publishableKey = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
  const secretKey = process.env.CLERK_SECRET_KEY;
  if (!subjects.length || !parsePublishableKey(publishableKey) || !secretKey?.trim()) return subjects;
  const { users } = createClerkClient({ publishableKey, secretKey, telemetry: { disabled: true } });
  const left: string[] = [];
  for (const subject of subjects) {
    await users.deleteUser(subject).catch((e: { status?: number }) => { if (e.status !== 404) left.push(subject); });
  }
  return left;
}
