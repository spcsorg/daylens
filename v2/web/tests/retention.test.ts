import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { getSettings, updatePolicy, ValidationError } from "@/lib/data";
import { AccessError } from "@/lib/data/access";
import { deleteOrg, pruneOrgs } from "@/lib/data/retention";
import { seededDatabase } from "./db";

const users = vi.hoisted(() => ({ deleteUser: vi.fn() }));
vi.mock("@clerk/backend", () => ({ createClerkClient: () => ({ users }) }));

let env: Awaited<ReturnType<typeof seededDatabase>>;
const member = (name: string) => env.tables.members.find((m) => m.name === name)!;
const as = (name: string) => ({ memberId: member(name).id });
const org = () => env.tables.orgs[0]!;
const q = async <T,>(text: string, values: unknown[] = []) => (await env.pool.query(text, values)).rows as T[];
const count = async (text: string, values: unknown[] = []) => (await q<{ n: number }>(`select count(*)::int as n from ${text}`, values))[0]!.n;
const setRetention = (activityMonths: number, timesheetYears: number) =>
  env.pool.query("update orgs set retention = $2 where id = $1", [org().id, { activityMonths, timesheetYears }]);
const script = (file: string, args: string[]) => promisify(execFile)("npx", ["tsx", `scripts/${file}`, ...args], { env: { ...process.env, DATABASE_URL: env.url, NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "", CLERK_SECRET_KEY: "" } })
  .then(({ stdout, stderr }) => ({ code: 0, stdout, stderr }), (e) => ({ code: e.code as number, stdout: e.stdout as string, stderr: e.stderr as string }));

beforeAll(async () => { env = await seededDatabase(); }, 600_000);
afterAll(async () => {
  await env.pool.end();
  await env.drop();
});
beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", "pk_test_" + Buffer.from("login.example.test$").toString("base64"));
  vi.stubEnv("CLERK_SECRET_KEY", "test-only");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

it("lets an owner set how long activity and approved timesheets are kept, with an audit row", async () => {
  const settings = await getSettings(as("Paul Mwangi"), env.db);
  expect(settings.retention).toEqual({ activityMonths: 13, timesheetYears: 7 });
  const policy = { ...settings.policy, retention: { activityMonths: 24, timesheetYears: 10 } };
  await expect(updatePolicy(as("Diane Ingabire"), policy, env.db)).rejects.toThrow(AccessError);
  for (const retention of [{ activityMonths: 0, timesheetYears: 7 }, { activityMonths: 121, timesheetYears: 7 }, { activityMonths: 1.5, timesheetYears: 7 }]) {
    expect((await updatePolicy(as("Paul Mwangi"), { ...policy, retention }, env.db).catch((e) => e)).fields).toEqual({ activityMonths: "Keep activity for 1 to 120 months." });
  }
  expect((await updatePolicy(as("Paul Mwangi"), { ...policy, retention: { activityMonths: 13, timesheetYears: 31 } }, env.db).catch((e) => e)).fields)
    .toEqual({ timesheetYears: "Keep sent timesheets for 1 to 30 years." });
  await updatePolicy(as("Paul Mwangi"), policy, env.db);
  expect((await getSettings(as("Diane Ingabire"), env.db)).retention).toEqual({ activityMonths: 24, timesheetYears: 10 });
  expect(await q("select detail from audit_log where action = 'org.policy_changed'")).toEqual([
    { detail: "activity kept 13 to 24 months; sent timesheets kept 7 to 10 years" },
  ]);
  await updatePolicy(as("Paul Mwangi"), { ...settings.policy, deadlineTime: 17 * 60 }, env.db);
  await updatePolicy(as("Paul Mwangi"), { ...settings.policy, retention: { timesheetYears: 8 } }, env.db);
  expect((await getSettings(as("Paul Mwangi"), env.db)).retention).toEqual({ activityMonths: 24, timesheetYears: 8 });
  await updatePolicy(as("Paul Mwangi"), { ...policy, retention: { activityMonths: 13, timesheetYears: 7 } }, env.db);
});

it("only counts in a dry run, then deletes activity and drafts past the limit, keeping sent, approved and reopened timesheets and deletion markers", async () => {
  await setRetention(1, 1);
  const now = Date.parse("2026-12-17T08:00:00Z");
  const oldBlocks = "blocks where org_id = $1 and \"end\" < '2026-11-16T22:00:00Z' and not deleted";
  await env.pool.query(`insert into blocks (id, org_id, member_id, device_id, revision, start, "end", kind, deleted)
    select 'deleted-today', org_id, member_id, id, 3, to_timestamp(0), to_timestamp(0), 'away', true from devices where org_id = $1 limit 1`, [org().id]);
  const oldRollups = "daily_rollups where org_id = $1 and date < '2026-11-17'";
  const oldDrafts = "timesheets where org_id = $1 and week_start < '2026-11-11' and status = 'draft'";
  const oldApproved = "timesheets where org_id = $1 and week_start < '2026-11-11' and status <> 'draft'";
  const asker = member("Diane Ingabire").id;
  await env.pool.query(`insert into audit_log (org_id, actor_id, action, target, detail, at) values
    ($1, $2::uuid, 'report.asked', 'ask:' || $2::text, 'An old question', '2026-10-02T09:00:00Z'),
    ($1, $2::uuid, 'report.asked', 'ask:' || $2::text, 'Just before the limit', '2026-11-16T21:59:00Z'),
    ($1, $2::uuid, 'report.asked', 'ask:' || $2::text, 'At the limit', '2026-11-16T22:00:00Z'),
    ($1, $2::uuid, 'report.asked', 'ask:' || $2::text, 'Just after the limit', '2026-11-16T22:01:00Z'),
    ($1, $2::uuid, 'member.added', 'member:' || $2::text, 'An old change', '2026-10-02T09:00:00Z')`, [org().id, asker]);
  const oldAsks = "audit_log where org_id = $1 and action = 'report.asked' and at < '2026-11-16T22:00:00Z'";
  const [draft, reopened] = await q<{ id: string }>(`select id from timesheets where org_id = $1 and week_start < '2026-11-11' and status = 'approved' limit 2`, [org().id]);
  await env.pool.query("update timesheets set status = 'submitted', review_note = 'Wrong client' where id = any($1)", [[draft!.id, reopened!.id]]);
  await env.pool.query("update timesheets set status = 'draft' where id = $1", [draft!.id]);
  const before = { blocks: await count(oldBlocks, [org().id]), rollups: await count(oldRollups, [org().id]), timesheets: await count(oldDrafts, [org().id]), asks: await count(oldAsks, [org().id]) };
  const approved = await count(oldApproved, [org().id]);
  const keptBlocks = await count("blocks where org_id = $1", [org().id]) - before.blocks;
  expect(before.blocks).toBeGreaterThan(0);
  expect(before.rollups).toBeGreaterThan(0);
  expect(before.timesheets).toBeGreaterThan(0);
  expect(before.asks).toBe(2);
  expect(approved).toBeGreaterThan(0);

  const dry = await pruneOrgs(env.db, { now });
  expect(dry).toEqual([{ org: org().name, activityBefore: "2026-11-17", timesheetsBefore: "2025-12-17", ...before, applied: false }]);
  expect(await count(oldBlocks, [org().id])).toBe(before.blocks);
  expect(await count(oldAsks, [org().id])).toBe(2);

  expect(await pruneOrgs(env.db, { now, apply: true })).toEqual([{ ...dry[0], applied: true }]);
  expect(await count(oldBlocks, [org().id])).toBe(0);
  expect(await count(oldRollups, [org().id])).toBe(0);
  expect(await count(oldDrafts, [org().id])).toBe(0);
  expect(await count(oldApproved, [org().id])).toBe(approved);
  expect(await count("timesheets where id = $1 and status = 'submitted'", [reopened!.id])).toBe(1);
  expect(await count("blocks where id = 'deleted-today'")).toBe(1);
  expect(await count("blocks where org_id = $1", [org().id])).toBe(keptBlocks);
  expect(await count(oldAsks, [org().id])).toBe(0);
  expect(await q("select detail from audit_log where action = 'report.asked' and at < '2026-12-01' order by at")).toEqual([{ detail: "At the limit" }, { detail: "Just after the limit" }]);
  expect(await count("audit_log where action = 'member.added' and detail = 'An old change'")).toBe(1);
  expect(await q("select detail from audit_log where action = 'org.pruned'")).toEqual([
    { detail: `${before.blocks} blocks, ${before.rollups} daily totals, ${before.timesheets} timesheets and 2 logged Reports questions, by the retention setting` },
  ]);
});

it("skips a firm whose retention setting isn’t usable instead of guessing", async () => {
  await env.pool.query("update orgs set retention = '{\"activityMonths\": 0, \"timesheetYears\": 7}' where id = $1", [org().id]);
  const blocks = await count("blocks where org_id = $1", [org().id]);
  expect(await pruneOrgs(env.db, { now: Date.parse("2026-12-17T08:00:00Z"), apply: true })).toEqual([
    { org: org().name, skipped: "Its retention setting isn’t usable: {\"activityMonths\":0,\"timesheetYears\":7}. Fix it in Settings." },
  ]);
  expect(await count("blocks where org_id = $1", [org().id])).toBe(blocks);
});

it("records a run that deletes only old Reports questions", async () => {
  await setRetention(1, 7);
  await env.pool.query("insert into audit_log (org_id, actor_id, action, target, detail, at) values ($1, $2::uuid, 'report.asked', 'ask:' || $2::text, 'A question from 2019', '2019-12-02T09:00:00Z')",
    [org().id, member("Diane Ingabire").id]);
  const pruned = await count("audit_log where action = 'org.pruned'");
  expect(await pruneOrgs(env.db, { now: Date.parse("2020-02-01T08:00:00Z"), apply: true })).toMatchObject([{ blocks: 0, rollups: 0, timesheets: 0, asks: 1 }]);
  expect(await count("audit_log where detail = 'A question from 2019'")).toBe(0);
  expect(await count("audit_log where action = 'org.pruned'")).toBe(pruned + 1);
  expect(await count("audit_log where action = 'org.pruned' and detail = '0 blocks, 0 daily totals, 0 timesheets and 1 logged Reports questions, by the retention setting'")).toBe(1);
  await setRetention(13, 7);
});

it("clears which hours a saved week changed once that's past the activity limit, keeping who saved it and when", async () => {
  await setRetention(1, 7);
  const actions = ["timesheet.saved", "timesheet.submitted", "timesheet.resubmitted", "timesheet.rejected"];
  for (const at of ["2019-11-02T09:00:00Z", "2020-01-31T09:00:00Z"]) for (const action of actions) {
    await env.pool.query("insert into audit_log (org_id, actor_id, action, target, detail, at) values ($1, $2, $3, 'timesheet:' || $4::text, 'Mon 28 Oct: 3.00 h to 5.00 h', $5)",
      [org().id, member("Grace Mukamana").id, action, randomUUID(), at]);
  }
  const kept = (before: string) => q<{ action: string; detail: string | null }>("select action, detail from audit_log where action like 'timesheet.%' and at < $1 order by at, detail nulls last, action", [before]);
  await pruneOrgs(env.db, { now: Date.parse("2020-02-01T08:00:00Z") });
  expect((await kept("2020-02-01")).every((r) => r.detail)).toBe(true);
  await pruneOrgs(env.db, { now: Date.parse("2020-02-01T08:00:00Z"), apply: true });
  expect((await kept("2020-01-01")).map((r) => [r.action, !!r.detail])).toEqual([
    ["timesheet.rejected", true], ["timesheet.resubmitted", false], ["timesheet.saved", false], ["timesheet.submitted", false],
  ]);
  expect((await kept("2020-02-01")).filter((r) => r.detail)).toHaveLength(5);
  await setRetention(13, 7);
});

it("deletes approved timesheets and their lines once they're past the timesheet limit", async () => {
  await setRetention(1, 1);
  expect(await count("timesheets where org_id = $1 and status = 'approved'", [org().id])).toBeGreaterThan(0);
  const sheets = await count("timesheets where org_id = $1", [org().id]);
  const [result] = await pruneOrgs(env.db, { now: Date.parse("2028-12-01T08:00:00Z"), apply: true });
  expect(result).toMatchObject({ timesheets: sheets });
  expect(await count("timesheets where org_id = $1", [org().id])).toBe(0);
  expect(await count("timesheet_lines l where not exists (select 1 from timesheets t where t.id = l.timesheet_id)")).toBe(0);
  await setRetention(13, 7);
});

it("the prune script is a dry run unless given --apply", async () => {
  await setRetention(1, 7);
  await env.pool.query("insert into daily_rollups (org_id, member_id, date, project_id, seconds, billable_seconds, core_seconds, idle_seconds) values ($1, $2, '2020-01-06', null, 60, 0, 0, 0)", [org().id, member("Paul Mwangi").id]);
  const dry = await script("prune.ts", []);
  expect(dry.code).toBe(0);
  expect(dry.stdout).toContain(`${org().name}: activity before`);
  expect(dry.stdout).toMatch(/\d+ timesheets, \d+ logged Reports questions\n/);
  expect(dry.stdout).toContain("Dry run: nothing was deleted. Run again with --apply to delete it.");
  expect(await count("daily_rollups where date = '2020-01-06'")).toBe(1);
  expect((await script("prune.ts", ["--apply"])).stdout).toContain("Deleted.");
  expect(await count("daily_rollups where date = '2020-01-06'")).toBe(0);
  await setRetention(13, 7);
}, 60_000);

it("deletes a firm only when its exact name is given twice, says what goes first, and removes its sign-ins", async () => {
  const other = randomUUID();
  await env.pool.query("insert into orgs (id, name, short_name, domains, policy, retention) select $1, 'Other firm', 'Other', '{other.example}', policy, retention from orgs where id = $2", [other, org().id]);
  await env.pool.query("insert into members (org_id, email, name, title, role, status, clerk_subject) values ($1, 'kim@other.example', 'Kim', '', 'owner', 'active', 'user_other')", [other]);
  await env.pool.query("update members set clerk_subject = 'user_' || substr(md5(id::text), 1, 8) where org_id = $1 and name in ('Paul Mwangi', 'Diane Ingabire')", [org().id]);
  const name = org().name;
  const sheet = randomUUID();
  await env.pool.query("insert into timesheets (id, org_id, member_id, week_start, status) values ($1, $2, $3, '2026-12-07', 'submitted')", [sheet, org().id, member("Diane Ingabire").id]);
  await env.pool.query("insert into timesheet_lines (timesheet_id, date, project_id, hours, description) values ($1, '2026-12-07', $2, 2, 'Fieldwork')", [sheet, env.tables.projects[0]!.id]);
  await env.pool.query("update timesheets set status = 'approved', approved_by = $2, approved_at = now() where id = $1", [sheet, member("Paul Mwangi").id]);
  const project = env.tables.projects[0]!;
  await env.pool.query(`insert into blocks (id, org_id, member_id, device_id, revision, start, "end", kind, client_id, project_id)
    select 'kept-block', org_id, member_id, id, 1, now() - interval '1 hour', now(), 'work', $2, $3 from devices where org_id = $1 limit 1`, [org().id, project.clientId, project.id]);
  await env.pool.query("insert into daily_rollups (org_id, member_id, date, project_id, seconds, billable_seconds, core_seconds, idle_seconds) values ($1, $2, '2026-12-08', $3, 60, 60, 60, 0)", [org().id, member("Diane Ingabire").id, project.id]);

  for (const [a, b] of [[name, ""], [name, name.toUpperCase()], ["Kestrel", "Kestrel"], ["Nobody", "Nobody"]]) {
    await expect(deleteOrg(env.db, { name: a!, confirm: b!, apply: true })).rejects.toThrow(ValidationError);
  }
  const plan = await deleteOrg(env.db, { name, confirm: name });
  expect(plan.applied).toBe(false);
  expect(plan.rows.orgs).toBe(1);
  expect(plan.rows.members).toBe(env.tables.members.length);
  expect(plan.rows.blocks).toBe(await count("blocks where org_id = $1", [org().id]));
  expect(plan.rows.timesheet_lines).toBeGreaterThan(0);
  expect(plan.rows.blocks).toBeGreaterThan(0);
  expect(plan.clerkAccounts).toBe(2);
  expect(users.deleteUser).not.toHaveBeenCalled();
  expect(await count("orgs where id = $1", [org().id])).toBe(1);

  users.deleteUser.mockResolvedValue({});
  const done = await deleteOrg(env.db, { name, confirm: name, apply: true });
  expect(done).toMatchObject({ applied: true, rows: plan.rows, clerkAccounts: 2, clerkLeft: [] });
  expect(users.deleteUser).toHaveBeenCalledTimes(2);
  const tables = await q<{ table_name: string }>("select table_name from information_schema.columns where table_schema = 'public' and column_name = 'org_id'");
  for (const { table_name } of tables) expect(await count(`${table_name} where org_id = $1`, [org().id])).toBe(0);
  expect(await count("orgs where id = $1", [org().id])).toBe(0);
  expect(await count("members where org_id = $1", [other])).toBe(1);
});

it("the delete script needs both names and is a dry run unless given --apply", async () => {
  await env.pool.query("insert into orgs (name, short_name, domains, policy, retention) select 'Script firm', 'Script', '{script.example}', policy, retention from orgs limit 1");
  await env.pool.query("insert into members (org_id, email, name, title, role, status) select id, 'ana@script.example', 'Ana', '', 'owner', 'active' from orgs where name = 'Script firm'");
  const bare = await script("delete-org.ts", ["--name", "Script firm"]);
  expect(bare.code).toBe(1);
  expect(bare.stderr).toMatch(/^Usage: npm run db:delete-org/);
  const dry = await script("delete-org.ts", ["--name", "Script firm", "--confirm", "Script firm"]);
  expect(dry.code).toBe(0);
  expect(dry.stdout).toContain("Would delete Script firm:");
  expect(dry.stdout).toContain("  members: 1");
  expect(dry.stdout).toContain("Dry run: nothing was deleted. Run again with --apply to delete it.");
  expect(await count("orgs where name = 'Script firm'")).toBe(1);
}, 60_000);
