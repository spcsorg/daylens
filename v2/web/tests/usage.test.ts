import { sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { AccessError } from "@/lib/data/access";
import { saveChatCap } from "@/lib/chat";
import { ValidationError } from "@/lib/data/catalog";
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

it("lets only the owner set what firm Chat may cost, and records it", async () => {
  const owner = env.tables.members.find((m) => m.role === "owner")!;
  const session = { memberId: owner.id };
  const limits = async () => { const { limit, personal } = await getUsage(session, undefined, NOW, env.db); return [limit, personal]; };
  await saveChatCap(session, { firm: 40, person: 2.5 }, env.db);
  expect(await limits()).toEqual([4000, 250]);
  for (const role of ["employee", "approver", "admin"]) {
    const memberId = env.tables.members.find((m) => m.role === role)!.id;
    await expect(saveChatCap({ memberId }, { firm: 9000, person: 9000 }, env.db)).rejects.toThrow(AccessError);
  }
  for (const wrong of [{ firm: 10, person: 20 }, { firm: -1, person: 0 }, { firm: NaN, person: 1 }]) await expect(saveChatCap(session, wrong, env.db)).rejects.toThrow(ValidationError);
  expect(await limits()).toEqual([4000, 250]);
  await saveChatCap(session, { firm: 0, person: 0 }, env.db);
  expect(await limits()).toEqual([0, 0]);
  const { rows } = await env.pool.query("select detail from audit_log where action = 'org.chat_cap_changed' order by at");
  expect(rows.map((r) => r.detail)).toEqual(["$40 a month, $2.5 each", "$0 a month, $0 each"]);
});
