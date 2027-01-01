import { afterAll, beforeAll, expect, it } from "vitest";
import { AccessError } from "@/lib/data/access";
import { readAskFacts } from "@/lib/data/clean-ask";
import { setAccess } from "@/lib/data/settings";
import { NOW, seededDatabase } from "./db";

let env: Awaited<ReturnType<typeof seededDatabase>>;
const member = (i: number) => env.tables.members[i]!;
const read = (i: number, now = NOW) => readAskFacts({ memberId: member(i).id }, now, env.db);
const week = "2026-11-23";

beforeAll(async () => {
  env = await seededDatabase();
  const owner = { memberId: member(35).id };
  const grants = { firm: "statistics" as const, teams: {}, approve: false, leave: false, add: false, export: false };
  await setAccess(owner, member(1).id, { ...grants, hr: true }, env.db);
  await setAccess(owner, member(2).id, grants, env.db);
  await env.pool.query("delete from devices where member_id = $1", [member(39).id]);
  const [project, hidden] = env.tables.projects;
  await env.pool.query("update clients set private = true where id = $1", [hidden!.clientId]);
  await env.pool.query(`
    insert into blocks (id, org_id, member_id, device_id, revision, start, "end", kind, deleted,
      client_id, project_id, attribution, title, label, summary, site_domain)
    select key, d.org_id, d.member_id, d.id, 1, at_time, at_time + interval '3 minutes', kind::block_kind,
      key = 'deleted', case when key = 'private' then $4::uuid else $2::uuid end,
      case when key = 'private' then $5::uuid else $3::uuid end,
      (case when key = 'guess' then 'auto' else 'corrected' end)::block_attribution,
      'DO_NOT_SEND title', 'DO_NOT_SEND typed', 'DO_NOT_SEND generated', 'DO_NOT_SEND.example'
    from devices d cross join (values
      ('edge', '2025-10-26 21:59Z'::timestamptz, 'work'),
      ('midnight', '2025-11-26 21:59Z', 'work'),
      ('duplicate', '2025-11-26 21:59Z', 'work'),
      ('private', '2025-11-27 02:00Z', 'work'),
      ('deleted', '2025-11-27 03:00Z', 'work'),
      ('idle', '2025-11-27 04:00Z', 'idle'),
      ('away', '2025-11-27 05:00Z', 'away'),
      ('guess', '2025-11-27 06:00Z', 'work'),
      ('future', '2026-11-28 08:00Z', 'work')
    ) b(key, at_time, kind) where d.member_id = $1`,
  [member(0).id, project!.clientId, project!.id, hidden!.clientId, hidden!.id]);
});

afterAll(async () => {
  await env.pool.end();
  await env.drop();
});

it("clips to 13 local months, counts overlapping work once and exposes only confirmed catalogue names", async () => {
  const facts = await read(35);
  expect(facts).toMatchObject({ viewerId: member(35).id, scope: "firm", today: "2026-11-27" });
  const personId = member(0).id;
  const project = env.tables.projects[0]!;
  const client = env.tables.clients.find((c) => c.id === project.clientId)!;
  const row = (date: string, seconds: number) => ({
    personId, date, seconds, client: client.name, project: project.name, task: null,
    href: `/people/${personId}?range=day&date=${date}`,
  });
  expect(facts.work.filter((x) => x.date < "2026-01-01")).toEqual([
    row("2025-10-27", 120), row("2025-11-26", 60), row("2025-11-27", 120),
    { ...row("2025-11-27", 180), client: null, project: null },
  ]);
  expect(facts.work.every((x) => x.date <= facts.today)).toBe(true);
  expect(JSON.stringify(facts)).not.toContain("DO_NOT_SEND");
  expect(facts.pending.some((x) => x.href === `/timesheets?date=${week}`)).toBe(true);
  const status = (i: number) => facts.people.find((p) => p.id === member(i).id)?.weekStatus;
  expect([0, 2, 4, 6, 7].map(status)).toEqual(["submitted", "approved", "missing", "missing", "returned"]);
  expect(facts.people.find((p) => p.id === personId)?.installed).toBe(true);
  expect(facts.people.find((p) => p.id === member(39).id)?.installed).toBe(false);
});

it("keeps people and work inside full team grants even with firm statistics and leave access", async () => {
  const team = env.tables.teams.find((x) => x.name === "Accounting")!;
  await setAccess({ memberId: member(35).id }, member(6).id, {
    firm: "statistics", teams: { [team.id]: "everything" }, leave: true, approve: false, add: false, export: false,
  }, env.db);
  const ids = env.tables.teamMembers.filter((x) => x.teamId === team.id).map((x) => x.memberId);
  const facts = await read(6);
  expect(facts.scope).toBe("team");
  expect(facts.people.map((x) => x.id).sort()).toEqual(ids.sort());
  expect(facts.people.every((x) => x.team === team.name)).toBe(true);
  expect(facts.work.length).toBeGreaterThan(0);
  expect(facts.work.every((x) => ids.includes(x.personId))).toBe(true);
  expect(facts.pending).toEqual([]);
});

it("gives HR roster facts without inventing days or approval states from weekly totals", async () => {
  const facts = await read(1);
  expect(facts).toMatchObject({ scope: "hr", work: [], pending: [] });
  expect(facts.people.find((p) => p.id === member(0).id)).toEqual({
    id: member(0).id, name: member(0).name, team: "", installed: true, weekStatus: null,
  });
  expect(facts.people.find((p) => p.id === member(6).id)?.weekStatus).toBe("missing");
});

it("keeps employees and named approvers on their own work and links", async () => {
  for (const i of [0, 3, 7]) {
    const facts = await read(i);
    expect(facts.scope).toBe("self");
    expect(facts.people.map((p) => p.id)).toEqual([member(i).id]);
    expect(facts.people[0]?.installed).toBe(true);
    expect(facts.work.length).toBeGreaterThan(0);
    expect(facts.work.every((x) => x.personId === member(i).id && x.href === `/my-week?date=${x.date}`)).toBe(true);
    expect(JSON.stringify(facts)).not.toContain("DO_NOT_SEND");
    if (i === 0) expect(facts.work.filter((x) => x.date === "2025-11-27").map((x) => x.seconds)).toEqual([120, 180]);
    if (i === 7) expect(facts.pending).toEqual([{ label: "Review my week", href: `/my-week?date=${week}` }]);
  }
});

it("uses the firm's Monday even while UTC is still Sunday", async () => {
  const facts = await read(0, Date.parse("2026-11-29T22:10:00Z"));
  expect(facts.today).toBe("2026-11-30");
  expect(facts.people[0]?.weekStatus).toBe("missing");
});

it("refuses statistics-only and inactive accounts", async () => {
  await expect(read(2)).rejects.toThrow(AccessError);
  await env.pool.query("update members set status = 'deactivated' where id = $1", [member(8).id]);
  await expect(read(8)).rejects.toThrow(AccessError);
});
