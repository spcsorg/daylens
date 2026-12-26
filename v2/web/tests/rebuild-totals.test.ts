import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { rebuildTotals } from "@/lib/data/totals";
import { appDb } from "@/lib/db/client";
import { dayStart, localDate, monthsBefore } from "@/lib/domain/time";
import { desktopSync } from "@/lib/desktop-sync";
import { seededDatabase } from "./db";

vi.mock("@/lib/db/client", async (original) => ({ ...(await original<typeof import("@/lib/db/client")>()), appDb: vi.fn() }));

let env: Awaited<ReturnType<typeof seededDatabase>>;
beforeAll(async () => {
  env = await seededDatabase();
  vi.mocked(appDb).mockReturnValue(env.db);
}, 600_000);
afterAll(async () => {
  await env.pool.end();
  await env.drop();
});

const DATE = "2031-09-01";
const org = () => env.tables.orgs[0]!;
const grace = () => env.tables.members.find((m) => m.name === "Grace Mukamana")!.id;
const day = async () => (await env.pool.query("select seconds::float as seconds, billable_seconds::float as billable from daily_rollups where member_id = $1 and date = $2", [grace(), DATE])).rows;
const recorded = async () => (await env.pool.query("select member_id, date::text, project_id, seconds::float, core_seconds::float, idle_seconds::float from daily_rollups order by 1, 2, 3")).rows;
const script = (args: string[]) => promisify(execFile)("npx", ["tsx", "scripts/rebuild-totals.ts", ...args], { env: { ...process.env, DATABASE_URL: env.url } })
  .then(({ stdout }) => ({ code: 0, stdout }), (e) => ({ code: e.code as number, stdout: e.stdout as string }));

it("brings the billable time of older days in line and changes no recorded hour", async () => {
  const client = randomUUID();
  await env.pool.query("insert into clients (id, org_id, name, code, aliases, domains, billable) values ($1, $2, 'Orchard', 'ORCH', '{}', '{}', true)", [client, org().id]);
  await env.pool.query("insert into client_assignments (org_id, member_id, client_id) values ($1, $2, $3)", [org().id, grace(), client]);
  const start = dayStart(DATE, org().policy.timeZone) + 9 * 3_600_000;
  await desktopSync({ orgId: org().id, memberId: grace() }, { deviceId: randomUUID(), platform: "windows", appVersion: "2", blocks: [
    { id: "1", revision: 1, startMs: start, endMs: start + 3_600_000, kind: "work", clientId: client, projectId: null, app: null, label: "Private sample", summary: null, deleted: false, confidence: null },
  ] });
  // As a day synced before billable time counted a client with no project.
  await env.pool.query("update daily_rollups set billable_seconds = 0 where member_id = $1 and date = $2", [grace(), DATE]);
  const before = await recorded();

  const dry = await script([]);
  expect(dry).toMatchObject({ code: 0 });
  expect(dry.stdout).toContain(`${org().name}: `);
  expect(dry.stdout).toContain("Dry run: nothing was changed.");
  expect(await day()).toEqual([{ seconds: 3600, billable: 0 }]);

  expect(await script(["--apply"])).toMatchObject({ code: 0, stdout: expect.stringContaining("Rebuilt.") });
  expect(await day()).toEqual([{ seconds: 3600, billable: 3600 }]);
  expect(await recorded()).toEqual(before);
  await rebuildTotals(env.db, { apply: true });
  expect((await env.pool.query("select actor_id, detail from audit_log where action = 'org.totals_rebuilt'")).rows).toEqual([
    { actor_id: null, detail: expect.stringMatching(/^billable time [\d,]+\.\d\d h to [\d,]+\.\d\d h, on 1 daily totals$/) },
  ]);
  expect((await rebuildTotals(env.db)).map((r) => "changed" in r && r.changed)).toEqual(env.tables.orgs.map(() => 0));
}, 60_000);

it("leaves a firm alone when rebuilding would change its recorded hours", async () => {
  await env.pool.query("update daily_rollups set seconds = seconds + 1800, billable_seconds = 0 where member_id = $1 and date = $2", [grace(), DATE]);
  const before = await recorded();
  expect((await rebuildTotals(env.db, { apply: true })).find((r) => r.org === org().name)).toEqual({ org: org().name, skipped: "It would change recorded hours on 1 daily total." });
  expect(await recorded()).toEqual(before);
  expect(await day()).toEqual([{ seconds: 5400, billable: 0 }]);
});

it("leaves a firm alone when rebuilding would change its core or idle time", async () => {
  await env.pool.query("update daily_rollups set seconds = 3600, core_seconds = core_seconds + 60 where member_id = $1 and date = $2", [grace(), DATE]);
  expect((await rebuildTotals(env.db, { apply: true })).find((r) => r.org === org().name)).toMatchObject({ skipped: expect.any(String) });
  await env.pool.query("update daily_rollups set core_seconds = core_seconds - 60 where member_id = $1 and date = $2", [grace(), DATE]);
});

it("doesn't bring back a cleaned-up day from work that ran past midnight into the first day kept", async () => {
  const { timeZone } = org().policy;
  const kept = monthsBefore(localDate(Date.now(), timeZone), org().retention.activityMonths);
  const midnight = dayStart(kept, timeZone);
  await env.pool.query(`insert into blocks (id, org_id, member_id, device_id, start, "end", kind, label, revision)
    select 'past-midnight', $1, $2, device_id, $3, $4, 'work', 'Private sample', 1 from blocks where member_id = $2 limit 1`, [org().id, grace(), new Date(midnight - 1_800_000), new Date(midnight + 1_800_000)]);
  await env.pool.query("insert into daily_rollups (org_id, member_id, date, seconds, billable_seconds, core_seconds, idle_seconds) values ($1, $2, $3, 1800, 0, 0, 0)", [org().id, grace(), kept]);
  expect((await rebuildTotals(env.db, { apply: true })).find((r) => r.org === org().name)).toHaveProperty("changed");
  expect((await env.pool.query("select count(*)::int as n from daily_rollups where member_id = $1 and date < $2", [grace(), kept])).rows).toEqual([{ n: 0 }]);
});
