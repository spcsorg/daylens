import { sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { AccessError } from "@/lib/data/access";
import { getUsage } from "@/lib/data/usage";
import { seededDatabase, NOW } from "./db";

let env: Awaited<ReturnType<typeof seededDatabase>>;
beforeAll(async () => { env = await seededDatabase(); });
afterAll(async () => { if (env) { await env.pool.end(); await env.drop(); } });

it("only the signed-in owner can read monthly usage, and confirmed costs stay separate from reservations", async () => {
  const owner = env.tables.members.find((m) => m.role === "owner")!;
  const session = { memberId: owner.id };
  const usage = () => getUsage(session, undefined, NOW, env.db);
  for (const role of ["employee", "approver", "admin"]) {
    const memberId = env.tables.members.find((m) => m.role === role)!.id;
    await expect(getUsage({ memberId }, undefined, NOW, env.db)).rejects.toThrow(AccessError);
  }
  expect(await usage()).toMatchObject({ calls: 0, cost: 0, pending: 0, limit: 0 });
  await env.db.execute(sql`insert into chat_caps (org_id, firm_cents, person_cents) values (${owner.orgId}, 1000, 50)`);
  await env.db.execute(sql`
    insert into chat_calls (org_id, member_id, at, model, input_tokens, output_tokens, cost) values
      (${owner.orgId}, ${owner.id}, '2026-11-11', 'test', 20, 5, 12001),
      (${owner.orgId}, ${owner.id}, '2026-11-12', 'test', null, null, 23789),
      (${owner.orgId}, ${owner.id}, '2026-10-12', 'test', 2, 9, 1400)`);
  expect(await usage()).toMatchObject({ calls: 2, cost: 12001, pending: 23789, limit: 1000 });
  expect(await getUsage(session, "2026-10-01", NOW, env.db)).toMatchObject({ calls: 1, cost: 1400, pending: 0 });
  await expect(getUsage({ memberId: "00000000-0000-4000-8000-000000000000" }, undefined, NOW, env.db)).rejects.toThrow(AccessError);
});
