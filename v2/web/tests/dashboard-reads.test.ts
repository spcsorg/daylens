import { sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { asAdmin } from "@/lib/db/client";
import { getOverview, getOverviewPage } from "@/lib/data";
import { workOnce } from "@/lib/db/store";
import { NOW, seededDatabase } from "./db";

let env: Awaited<ReturnType<typeof seededDatabase>>;
beforeAll(async () => { env = await seededDatabase(); });
afterAll(async () => { await env.pool.end(); await env.drop(); });

it("keeps the exact full-access set after a grant changes, including statistics and leave", async () => {
  const { db, tables, pool } = env;
  const lead = tables.members.find(m => m.role === "admin")!;
  const check = async () => {
    for (const viewer of [lead, tables.members.find(m => m.role === "owner")!, tables.members[0]!]) {
      const { rows } = await asAdmin(db, viewer.id, tx => tx.execute<{ id: string }>(sql`
        select app_visible_members() as id order by id`));
      const expected = await asAdmin(db, viewer.id, tx => tx.execute<{ id: string }>(sql`
        select id from unnest(${sql.param(tables.members.map(m => m.id))}::uuid[]) id where app_can_see(id) order by id`));
      expect(rows).toEqual(expected.rows);
    }
  };
  await check();
  await pool.query("update access_grants set level = 'statistics' where member_id = $1", [lead.id]);
  try {
    await check();
    const { rows } = await asAdmin(db, lead.id, tx => tx.execute(sql`select counted from blocks`));
    expect(rows).toEqual([]);
  } finally {
    await pool.query("update access_grants set level = 'everything' where member_id = $1", [lead.id]);
  }
});

it("gets the same overview when it shares the roster and check-ins with onboarding", async () => {
  for (const m of env.tables.members.filter(m => m.role === "owner" || m.role === "admin")) {
    const args = { from: "2026-11-23", to: "2026-11-29", teamId: env.tables.teams[0]!.id };
    const who = { memberId: m.id };
    expect((await getOverviewPage(who, args, NOW, env.db)).data).toEqual(await getOverview(who, args, NOW, env.db));
  }
});

it("stores overlaps before a read, restores hours on correction and deletion, and filters after counting", async () => {
  const { pool, tables, db } = env;
  const { id, memberId, orgId } = tables.devices[0]!;
  const owner = tables.members.find(m => m.role === "owner")!;
  const start = Date.UTC(2031, 1, 3);
  const totals = async () => (await asAdmin(db, owner.id, tx => tx.execute(sql`
    select sum(extract(epoch from finish - beginning))::int as seconds
    from (${workOnce(orgId, [memberId], start, start + 7200000, sql`b.app = 'Ledger'`)}) w`))).rows[0]!.seconds;
  await pool.query(`insert into blocks (id, org_id, member_id, device_id, revision, start, "end", kind, app)
    values ('early',$1,$2,$3,1,$4,$5,'work','Ledger'), ('late',$1,$2,$3,1,$6,$7,'work','Mail')`,
    [orgId, memberId, id, new Date(start), new Date(start + 3600000), new Date(start + 600000), new Date(start + 1200000)]);
  expect((await pool.query("select counted is not null as saved from blocks where id='early'")).rows[0].saved).toBe(true);
  expect(await totals()).toBe(3000);
  await pool.query("update blocks set start=$1 where id='late'", [new Date(start)]);
  expect(await totals()).toBe(2400);
  await pool.query("update blocks set deleted=true where id='late'");
  expect(await totals()).toBe(3600);
  await pool.query("update blocks set deleted=false where id='late'");
  await pool.query("delete from blocks where id='late'");
  expect(await totals()).toBe(3600);
});
