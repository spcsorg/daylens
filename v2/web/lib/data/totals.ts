import { and, eq, gte, lte, sql } from "drizzle-orm";
import type { Db, Tx } from "../db/client";
import * as s from "../db/schema";
import { emptyTables, loadBlocks } from "../db/store";
import type { Org } from "../domain/model";
import { rebuildRollups } from "../domain/rollup";

/** Rebuilds every member's rollups from their blocks under the org's policy, so core-hours coverage and local days follow it. */
export async function rebuildOrgRollups(tx: Tx, org: Org, memberIds: string[]) {
  // Billing may have changed while the caller waited for its org lock.
  const projects = await tx.select({ id: s.projects.id, billable: s.projects.billable }).from(s.projects).where(eq(s.projects.orgId, org.id));
  const clients = new Map((await tx.select({ id: s.clients.id, billable: s.clients.billable }).from(s.clients).where(eq(s.clients.orgId, org.id))).map((c) => [c.id, c.billable]));
  for (const id of memberIds) {
    const own = emptyTables();
    await loadBlocks(tx, own, org.id, 0, Date.UTC(9999, 0, 1), [id]);
    const rebuilt = rebuildRollups(own.blocks.map((b) => ({ ...b, clientBillable: b.clientId ? clients.get(b.clientId) : undefined })), projects, org, id);
    if (!rebuilt) continue;
    await tx.delete(s.dailyRollups).where(and(eq(s.dailyRollups.orgId, org.id), eq(s.dailyRollups.memberId, id), gte(s.dailyRollups.date, rebuilt.from), lte(s.dailyRollups.date, rebuilt.to)));
    for (let i = 0; i < rebuilt.rows.length; i += 1000) await tx.insert(s.dailyRollups).values(rebuilt.rows.slice(i, i + 1000));
  }
}

export type Rebuilt = { org: string; hours: number; billableBefore: number; billableAfter: number; changed: number } | { org: string; skipped: string };
class Undo extends Error {}

/**
 * db:rebuild-totals: every firm's daily totals again from its blocks, after a change to how they are counted. Only billable time may
 * move: a firm whose recorded time would change is left as it was. Without apply it does the same work and undoes it.
 */
export async function rebuildTotals(db: Db, { apply = false, report }: { apply?: boolean; report?: (r: Rebuilt) => void } = {}): Promise<Rebuilt[]> {
  const { rows: orgs } = await db.execute<{ id: string; name: string }>(sql`select id, name from orgs order by name`);
  const out: Rebuilt[] = [];
  for (const { id, name } of orgs) {
    let result: Rebuilt = { org: name, skipped: "It was deleted while the rebuild ran." };
    await db.transaction(async (tx) => {
      // The lock holds off syncs and policy changes, which write the same totals.
      const [org] = await tx.select().from(s.orgs).where(eq(s.orgs.id, id)).for("update");
      if (!org) return;
      const totals = async () => new Map((await tx.select().from(s.dailyRollups).where(eq(s.dailyRollups.orgId, id))).map((r) => [`${r.memberId} ${r.date} ${r.projectId}`, r]));
      const before = await totals();
      await rebuildOrgRollups(tx, org, (await tx.select({ id: s.members.id }).from(s.members).where(eq(s.members.orgId, id))).map((m) => m.id));
      const after = await totals();
      const differ = (field: "seconds" | "billableSeconds") => [...new Set([...before.keys(), ...after.keys()])]
        .filter((key) => Math.abs((before.get(key)?.[field] ?? 0) - (after.get(key)?.[field] ?? 0)) >= 1).length;
      const hours = (rows: typeof before, field: "seconds" | "billableSeconds") => [...rows.values()].reduce((sum, r) => sum + r[field], 0) / 3600;
      const moved = differ("seconds");
      result = moved ? { org: name, skipped: `It would change recorded hours on ${moved} daily ${moved === 1 ? "total" : "totals"}.` }
        : { org: name, hours: hours(after, "seconds"), billableBefore: hours(before, "billableSeconds"), billableAfter: hours(after, "billableSeconds"), changed: differ("billableSeconds") };
      if (moved || !apply) throw new Undo();
    }).catch((e) => {
      if (!(e instanceof Undo)) throw e;
    });
    out.push(result);
    report?.(result);
  }
  return out;
}
