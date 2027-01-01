import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { getDirectory, unassign } from "@/lib/data";
import { getMyWeek, saveMyWeek } from "@/lib/data/my-week";
import { finishStep, getSetup, markSetUp } from "@/lib/data/setup";
import { firmFaults, setUpFirm, type FirmFile } from "@/lib/data/firm-file";
import { seededDatabase } from "./db";

const users = vi.hoisted(() => ({ getUserList: vi.fn(), createUser: vi.fn() }));
vi.mock("@clerk/backend", () => ({ createClerkClient: () => ({ users }) }));

let env: Awaited<ReturnType<typeof seededDatabase>>;
const file: FirmFile = {
  name: "Imboni Advisory", domains: ["imboni.example"], timeZone: "Africa/Kigali",
  owner: { name: "Solange Mutesi", email: "solange@imboni.example" },
  departments: ["Audit", "Tax"],
  clients: [{ name: "Akagera Tea", departments: ["Audit"], projects: ["Year-end audit"] }, { name: "Umucyo Hotels", departments: ["Tax"] }],
  people: [
    { name: "Eric Mugabo", email: "eric@imboni.example", role: "director", department: "Audit" },
    { name: "Divine Ishimwe", email: "divine@imboni.example", role: "approver", department: "Tax" },
    { name: "Sonia Uwase", email: "sonia@imboni.example", role: "hr" },
    { name: "Kevin Gasana", email: "kevin@imboni.example", department: "Audit" },
  ],
  chat: { firm: 50, person: 5 },
};

beforeAll(async () => { env = await seededDatabase(); });
afterAll(async () => { await env.pool.end(); await env.drop(); });
beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", "pk_test_" + Buffer.from("login.example.test$").toString("base64"));
  vi.stubEnv("CLERK_SECRET_KEY", "test-only");
  users.getUserList.mockResolvedValue({ data: [], totalCount: 0 });
  users.createUser.mockImplementation(async ({ emailAddress: [address] }: { emailAddress: string[] }) => ({ id: "user_" + address, primaryEmailAddress: { emailAddress: address, verification: { status: "verified" } } }));
});
afterEach(() => { vi.unstubAllEnvs(); vi.resetAllMocks(); });

const firm = async () => (await env.pool.query("select id from orgs where name = $1", [file.name])).rows;

it("names every fault by its place in the file, never by what it says", () => {
  expect(firmFaults(file)).toEqual([]);
  const faults = firmFaults({
    ...file, departments: ["Audit", "audit"], chat: { firm: 20_000, person: 50 },
    clients: [{ name: "Secret Client", departments: ["Payroll"] }, { name: "secret client" }],
    people: [{ name: "Hidden Name", email: "hidden@elsewhere.example" }, { name: "B", email: "eric@imboni.example", role: "director" }, { name: "C", email: "eric@imboni.example", role: "boss" }],
  });
  expect(faults).toEqual([
    "departments[1]: is there twice", "clients[0].departments[0]: isn’t one of the departments", "clients[1].name: is there twice",
    "people[0].email: needs a work email on one of the domains", "people[1].department: a director needs one",
    "people[2].email: is there twice", "people[2].role: needs staff, approver, director, admin, hr",
    "chat: needs firm and person in US dollars a month, up to 10,000, person no more than firm",
  ]);
  expect(faults.join()).not.toMatch(/secret|hidden/i);
  expect(firmFaults(null).length).toBeGreaterThan(3);
});

it("sets up a whole firm once, says what it would do first, and finishes a run that stopped halfway", async () => {
  expect(await setUpFirm(file, env.db)).toEqual({ applied: false, created: false, added: { departments: 2, clients: 2, people: 4 }, withoutProject: ["Solange Mutesi", "Sonia Uwase"] });
  expect(await firm()).toEqual([]);
  expect(users.createUser).not.toHaveBeenCalled();

  const make = users.createUser.getMockImplementation()!;
  users.createUser.mockImplementation(async (x: { emailAddress: string[] }) => {
    if (x.emailAddress[0] === "sonia@imboni.example") throw new Error("offline");
    return make(x);
  });
  await expect(setUpFirm(file, env.db, { apply: true })).rejects.toThrow();
  users.createUser.mockImplementation(make);
  expect(await setUpFirm(file, env.db, { apply: true })).toEqual({ applied: true, created: false, added: { departments: 0, clients: 0, people: 2 }, withoutProject: expect.arrayContaining(["Solange Mutesi", "Sonia Uwase"]) });
  expect(await setUpFirm(file, env.db, { apply: true })).toEqual({ applied: true, created: false, added: { departments: 0, clients: 0, people: 0 }, withoutProject: expect.arrayContaining(["Solange Mutesi", "Sonia Uwase"]) });

  const [{ id }] = await firm();
  const { rows: [owner] } = await env.pool.query("select id from members where org_id = $1 and role = 'owner'", [id]);
  const now = await getSetup({ memberId: owner.id }, env.db);
  expect(now.teams.map((t) => t.name)).toEqual(["Audit", "Tax"]);
  const audit = now.teams[0]!.id;
  expect(now.clients.map((c) => [c.name, c.projects.map((p) => p.name)])).toEqual([["Akagera Tea", ["Year-end audit"]], ["Umucyo Hotels", ["Client work"]]]);
  expect(now.people.map((p) => [p.name, p.role, p.teamId === audit])).toEqual([["Divine Ishimwe", "approver", false], ["Eric Mugabo", "director", true], ["Kevin Gasana", "staff", true], ["Solange Mutesi", "owner", false], ["Sonia Uwase", "custom", false]]);
  const { rows: [hr] } = await env.pool.query("select hr from members where email = 'sonia@imboni.example'");
  expect(hr.hr).toBe(true);
  expect((await getDirectory({ memberId: owner.id }, env.db)).people.find((p) => p.name === "Sonia Uwase")!.roleName).toBe("HR");
  const { rows: caps } = await env.pool.query("select firm_cents, person_cents from chat_caps where org_id = $1", [id]);
  expect(caps).toEqual([{ firm_cents: 5000, person_cents: 500 }]);
  // What the owner has changed since stays as they left it, and someone who left doesn't stop the rest.
  await env.pool.query("update chat_caps set firm_cents = 1000, person_cents = 100 where org_id = $1", [id]);
  await env.pool.query("update members set status = 'deactivated' where email = 'kevin@imboni.example'");
  await env.pool.query("update clients set archived_at = now() where org_id = $1 and name = 'Umucyo Hotels'", [id]);
  const more = { ...file, people: [...file.people!, { name: "Patrick Nshuti", email: "patrick@imboni.example" }] };
  expect((await setUpFirm(more, env.db, { apply: true })).added).toEqual({ departments: 0, clients: 0, people: 1 });
  expect((await getSetup({ memberId: owner.id }, env.db)).clients.map((c) => c.name)).toEqual(["Akagera Tea"]);
  expect((await env.pool.query("select firm_cents from chat_caps where org_id = $1", [id])).rows).toEqual([{ firm_cents: 1000 }]);
  const { rows: saved } = await env.pool.query("select 1 from audit_log where org_id = $1 and action = 'org.chat_cap_changed'", [id]);
  expect(saved).toHaveLength(1);
});

it("the script prints counts and never a name, and refuses a file inside the checkout", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "daylens-firm-"));
  const run = (target: string, ...more: string[]) => promisify(execFile)("npx", ["tsx", "--conditions=react-server", "scripts/set-up-firm.ts", "--file", target, ...more], { shell: process.platform === "win32", env: { ...process.env, DATABASE_URL: env.url } })
    .then(({ stdout, stderr }) => ({ code: 0, out: stdout + stderr }), (e) => ({ code: e.code as number, out: `${e.stdout}${e.stderr}` }));
  try {
    const outside = path.join(dir, "firm.json");
    const other = { ...file, domains: ["other.example"], owner: { name: "Aline Karenzi", email: "aline@other.example" }, people: [] };
    await writeFile(outside, JSON.stringify(other));
    const idle = await run(outside);
    expect(idle).toEqual({ code: 1, out: expect.stringContaining("Not ready: 1 person has no project to put hours on.") });
    expect(idle.out).not.toMatch(/Aline/);
    expect((await run(outside, "--who")).out).toContain("no project to put hours on: Aline Karenzi.");
    await writeFile(outside, JSON.stringify({ ...other, clients: [...file.clients!, { name: "Other", billable: false, projects: ["Internal"] }] }));
    const dry = await run(outside);
    expect(dry).toEqual({ code: 0, out: expect.stringContaining("It would add 2 departments, 3 clients and 0 people.") });
    expect(dry.out).not.toMatch(/Aline|other\.example|Akagera/);
    const inside = await run("package.json");
    expect(inside.code).toBe(1);
    expect(inside.out).toContain("outside this checkout");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 60_000);

it("links people after creation and only assigns the named private project, even on retries", async () => {
  const linked: FirmFile = {
    name: "North", domains: ["north.example"], timeZone: "UTC",
    owner: { name: "Owner", email: "owner@north.example", reportsTo: "director@north.example" },
    departments: ["Tax"],
    people: [
      { name: "Staff", email: "staff@north.example", reportsTo: " LEAD@north.example " },
      { name: "Lead", email: "lead@north.example", role: "approver", reportsTo: "director@north.example" },
      { name: "Director", email: "director@north.example", role: "director", department: "Tax" },
    ],
    clients: [{ name: "First", private: true, projects: ["Audit", "Books"] }, { name: "Second", private: true, projects: ["Audit"] }],
    projectAssignments: [{ client: "first", project: "Audit", assignedPeople: ["staff@north.example", "Director@north.example"] }],
  };
  expect((await setUpFirm(linked, env.db)).added).toMatchObject({ reportingLines: 3, assignments: 2 });
  expect(users.createUser).not.toHaveBeenCalled();
  const apply = () => setUpFirm(linked, env.db, { apply: true });
  expect((await apply()).added).toMatchObject({ reportingLines: 3, assignments: 2 });
  const query = () => env.pool.query(`select m.name, m.id, m.org_id, manager.name as manager, approver.name as approver
    from members m left join members manager on m.manager_id = manager.id left join members approver on m.approver_id = approver.id
    where m.email like '%@north.example' order by m.name`);
  const { rows } = await query();
  expect(rows.map((m) => [m.name, m.manager, m.approver])).toEqual([
    ["Director", null, null], ["Lead", "Director", null], ["Owner", "Director", null], ["Staff", "Lead", "Lead"],
  ]);
  const session = { memberId: rows[2].id };
  const directory = await getDirectory(session, env.db);
  expect(directory.people.find((x) => x.name === "Staff")?.managerId).toBe(rows[1].id);
  const read = async () => (await env.pool.query(`select a.id, m.name, c.name as client, p.name as project from assignments a
    join projects p on p.id = a.project_id join clients c on c.id = p.client_id left join members m on m.id = a.member_id
    where a.org_id = $1 order by m.name`, [rows[0].org_id])).rows;
  const saved = await read();
  expect(saved.map((x) => [x.name, x.client, x.project])).toEqual([["Director", "First", "Audit"], ["Staff", "First", "Audit"]]);
  expect((await apply()).added).toMatchObject({ reportingLines: 0, assignments: 0 });
  const week = (memberId: string) => getMyWeek({ memberId }, "2026-11-23", env.db);
  expect((await week(rows[3].id)).projects.map((p) => [p.clientName, p.name])).toEqual([["First", "Audit"]]);
  expect((await week(rows[1].id)).projects).toEqual([]);
  await unassign(session, saved[0].id, env.db);
  expect((await apply()).added.assignments).toBe(0);
  expect(await read()).toEqual(saved.slice(1));
  expect((await week(rows[0].id)).projects).toEqual([]);
  const changed = { ...linked, owner: { ...linked.owner, reportsTo: "lead@north.example" } };
  await expect(setUpFirm(changed, env.db, { apply: true })).rejects.toMatchObject({ fields: { "owner.reportsTo": expect.any(String) } });
  expect((await query()).rows).toEqual(rows);

  // A new report must not close a loop through managers already in the directory.
  const circular = { ...linked, owner: { name: "Owner", email: linked.owner.email },
    people: [{ name: "Director", email: "director@north.example", reportsTo: linked.owner.email }], projectAssignments: [] };
  await expect(setUpFirm(circular, env.db, { apply: true })).rejects.toMatchObject({ fields: { "people[0].reportsTo": expect.any(String) } });
  await env.pool.query("update members set status = 'deactivated' where id = $1", [rows[3].id]);
  const inactive = { ...linked, projectAssignments: [{ client: "Second", project: "Audit", assignedPeople: ["staff@north.example"] }] };
  expect((await setUpFirm(inactive, env.db, { apply: true })).added.assignments).toBe(0);
  expect(await read()).toEqual(saved.slice(1));
});

it("gives everyone somewhere to put hours, in a department or not, and refuses to call the firm ready while anyone has nowhere", async () => {
  const [first, second, ...rest] = file.people!;
  const nyungwe: FirmFile = {
    ...file, name: "Nyungwe Partners", domains: ["nyungwe.example"], chat: undefined, owner: { name: "Alice Keza", email: "alice@nyungwe.example" },
    clients: [{ name: "Rubavu Press", private: true, projects: ["Audit 2031"] }],
    people: [{ ...first!, alsoDirects: ["Tax"] }, second!, ...rest].map((p) => ({ ...p, email: p.email.replace("imboni", "nyungwe") })),
    projectAssignments: [{ client: "Rubavu Press", project: "Audit 2031", assignedPeople: ["kevin@nyungwe.example"] }],
  };
  const nowhere = ["Alice Keza", "Eric Mugabo", "Divine Ishimwe", "Sonia Uwase"];
  expect((await setUpFirm(nyungwe, env.db)).withoutProject).toEqual(nowhere);
  // A billed client under no department reaches nobody, so it helps none of them.
  expect((await setUpFirm({ ...nyungwe, clients: [...nyungwe.clients!, { name: "Hollin Estates" }] }, env.db)).withoutProject).toEqual(nowhere);
  const run = await setUpFirm(nyungwe, env.db, { apply: true });
  expect(run.withoutProject.sort()).toEqual([...nowhere].sort());
  const { rows: [owner] } = await env.pool.query("select id from members where email = 'alice@nyungwe.example'");
  const session = { memberId: owner.id as string };
  await expect(finishStep(session, "share", env.db)).rejects.toMatchObject({ fields: { people: expect.stringMatching(/Eric Mugabo.*no project\./) } });
  await expect(markSetUp(env.db, "Nyungwe Partners", { apply: true })).rejects.toMatchObject({ fields: { people: "4 people have no project to put hours on. Add --who to see who." } });
  await expect(markSetUp(env.db, "Nyungwe Partners", { who: true })).rejects.toMatchObject({ fields: { people: expect.stringContaining("Sonia Uwase") } });

  const whole: FirmFile = { ...nyungwe, clients: [...nyungwe.clients!, { name: "Nyungwe", billable: false, projects: ["Internal"] }] };
  expect((await setUpFirm(whole, env.db)).withoutProject).toEqual([]);
  expect((await setUpFirm(whole, env.db, { apply: true })).withoutProject).toEqual([]);
  // The first working day of a week nobody has opened yet: each of them, whatever they are, saves a line on it.
  const { rows: people } = await env.pool.query<{ id: string; name: string }>("select m.id, m.name from members m join orgs o on o.id = m.org_id where o.name = 'Nyungwe Partners'");
  expect(people).toHaveLength(5);
  for (const p of people) {
    const week = await getMyWeek({ memberId: p.id }, "2031-01-06", env.db);
    const internal = week.projects.find((x) => x.name === "Internal");
    expect(internal, p.name).toMatchObject({ clientName: "Nyungwe", billable: false });
    const saved = await saveMyWeek({ memberId: p.id }, { weekStart: "2031-01-06", version: week.version, submit: true, lines: [{ date: "2031-01-07", projectId: internal!.id, hours: 8, description: "Planning" }] }, env.db);
    expect(saved.status, p.name).not.toBe("draft");
  }
  const { rows: grants } = await env.pool.query("select t.name from access_grants g join teams t on t.id = g.team_id join members m on m.id = g.member_id where m.email = 'eric@nyungwe.example' and g.level = 'everything' order by 1");
  expect(grants.map((g) => g.name)).toEqual(["Audit", "Tax"]);
  await finishStep(session, "share", env.db);

  // Someone the owner takes off it stays off, and the check says so.
  const { rows: [on] } = await env.pool.query("select a.id from assignments a join members m on m.id = a.member_id where m.email = 'sonia@nyungwe.example'");
  await unassign(session, on.id, env.db);
  expect((await setUpFirm(whole, env.db, { apply: true })).withoutProject).toEqual(["Sonia Uwase"]);
});

it("adds projects to clients the firm already has, for nobody yet and private only when the file says so, and brings nothing back", async () => {
  const kivu: FirmFile = {
    name: "Kivu Partners", domains: ["kivu.example"], timeZone: "Africa/Kigali", owner: { name: "Aline Keza", email: "aline@kivu.example" }, departments: ["Audit"],
    clients: [{ name: "Kivu Partners", billable: false, projects: ["Internal"] }, { name: "Rubavu Press", departments: ["Audit"] }],
    people: [{ name: "Jean Mugisha", email: "jean@kivu.example", department: "Audit" }, { name: "Grace Uwera", email: "grace@kivu.example", department: "Audit" }],
  };
  await setUpFirm(kivu, env.db, { apply: true });
  const [{ id: org }] = (await env.pool.query("select id from orgs where name = 'Kivu Partners'")).rows;
  // As on a site where a list of clients was loaded with no projects at all.
  await env.pool.query("insert into clients (id, org_id, name, code, aliases, domains, billable) values (gen_random_uuid(), $1, 'Nyungwe Lodge', 'NYU', '{}', '{}', true)", [org]);
  const more: FirmFile = {
    ...kivu,
    clients: [...kivu.clients!, { name: "nyungwe lodge", private: true, projects: ["Audit 2031", "Tax return"] }].map((c) => c.name === "Rubavu Press" ? { ...c, departments: [], projects: ["Payroll"] } : c),
    projectAssignments: [{ client: "Nyungwe Lodge", project: "Audit 2031", assignedPeople: ["jean@kivu.example"] }],
  };
  const hidden = { ...more, clients: more.clients!.map((c) => c.name === "Rubavu Press" ? { ...c, private: true } : c) };
  await expect(setUpFirm(hidden, env.db), "it has people on it, so it can't quietly stay open").rejects.toMatchObject({ fields: { "clients[1].private": expect.any(String) } });
  expect((await setUpFirm(more, env.db)).added).toEqual({ departments: 0, clients: 0, people: 0, projects: 3, reportingLines: 0, assignments: 1 });
  expect((await setUpFirm(more, env.db, { apply: true })).added).toEqual({ departments: 0, clients: 0, people: 0, projects: 3, reportingLines: 0, assignments: 1 });
  const { rows: clients } = await env.pool.query("select name, private from clients where org_id = $1 order by name", [org]);
  expect(clients).toEqual([{ name: "Kivu Partners", private: false }, { name: "Nyungwe Lodge", private: true }, { name: "Rubavu Press", private: false }]);
  const sees = async (email: string) => {
    const { rows: [m] } = await env.pool.query("select id from members where email = $1", [email]);
    return (await getMyWeek({ memberId: m.id }, "2031-01-06", env.db)).projects.map((p) => p.name).sort();
  };
  expect(await sees("jean@kivu.example")).toEqual(["Audit 2031", "Client work", "Internal", "Payroll"]);
  expect(await sees("grace@kivu.example"), "Payroll goes to the department the client is under now").toEqual(["Client work", "Internal", "Payroll"]);
  await env.pool.query("update projects set archived_at = now() where org_id = $1 and name = 'Tax return'", [org]);
  expect((await setUpFirm(more, env.db, { apply: true })).added).toEqual({ departments: 0, clients: 0, people: 0, reportingLines: 0, assignments: 0 });
});

it("never puts the firm on unbilled work that is for one person, or gives a client back a department the owner took off", async () => {
  const lodge: FirmFile = {
    name: "Muhazi Partners", domains: ["muhazi.example"], timeZone: "Africa/Kigali", owner: { name: "Claire Uwase", email: "claire@muhazi.example" }, departments: ["Audit", "Tax"],
    clients: [{ name: "Muhazi", billable: false, projects: ["Internal"] }, { name: "Rubavu Press", departments: ["Audit", "Tax"], projects: ["Books"] }],
    people: [{ name: "Jean Mugisha", email: "jean@muhazi.example", department: "Audit" }],
  };
  await setUpFirm(lodge, env.db, { apply: true });
  const { rows: [o] } = await env.pool.query("select id as owner, org_id as org from members where email = 'claire@muhazi.example'");
  const { rows: [jean] } = await env.pool.query("select id from members where email = 'jean@muhazi.example'");
  const on = async (client: string) => (await env.pool.query("select p.name as project, coalesce(t.name, m.name) as who from assignments a join projects p on p.id = a.project_id join clients c on c.id = p.client_id left join teams t on t.id = a.team_id left join members m on m.id = a.member_id where a.org_id = $1 and c.name = $2 order by 1, 2", [o.org, client])).rows.map((r) => r.project + ": " + r.who);
  await env.pool.query("with c as (insert into clients (id, org_id, name, code, aliases, domains, billable) values (gen_random_uuid(), $1, 'School charity', 'SCH', '{}', '{}', false) returning id), p as (insert into projects (id, org_id, client_id, name, code, billable, keywords) select gen_random_uuid(), $1, id, 'Pro bono', 'SCHP', false, '{}' from c returning id) insert into assignments (org_id, project_id, member_id) select $1, id, $2 from p", [o.org, jean.id]);
  const { rows: [tax] } = await env.pool.query("select t.id as team, c.id as client from teams t, clients c where t.org_id = $1 and t.name = 'Tax' and c.org_id = $1 and c.name = 'Rubavu Press'", [o.org]);
  await env.pool.query("delete from client_teams where client_id = $1 and team_id = $2", [tax.client, tax.team]);
  await env.pool.query("delete from assignments where team_id = $1 and project_id in (select id from projects where client_id = $2)", [tax.team, tax.client]);
  await setUpFirm({ ...lodge, clients: lodge.clients!.map((c) => c.name === "Rubavu Press" ? { ...c, projects: ["Books", "Payroll"] } : c) }, env.db, { apply: true });
  expect(await on("School charity")).toEqual(["Pro bono: Jean Mugisha"]);
  expect(await on("Rubavu Press")).toEqual(["Books: Audit", "Payroll: Audit"]);
  expect(await on("Muhazi")).toEqual(["Internal: Audit", "Internal: Claire Uwase", "Internal: Tax"]);

  // A second project for the one person's work, a department off a project, and a department the firm didn't have.
  await env.pool.query("insert into audit_log (org_id, actor_id, action, target) select $1, $2, 'assignment.removed', 'project:' || p.id || '/team:' || a.team_id from assignments a join projects p on p.id = a.project_id join clients c on c.id = p.client_id where c.name = 'Rubavu Press' and p.name = 'Books' and c.org_id = $1", [o.org, o.owner]);
  await env.pool.query("delete from assignments where project_id = (select p.id from projects p join clients c on c.id = p.client_id where c.name = 'Rubavu Press' and p.name = 'Books' and c.org_id = $1)", [o.org]);
  const later: FirmFile = {
    ...lodge, departments: ["Audit", "Tax", "Advisory"],
    clients: [{ name: "Muhazi", billable: false, projects: ["Internal", "Training"] }, { name: "School charity", billable: false, projects: ["Pro bono", "School run"] }, { name: "Rubavu Press", projects: ["Books", "Payroll", "VAT"] }],
    people: [...lodge.people!, { name: "Paul Rukundo", email: "paul@muhazi.example", department: "Advisory" }, { name: "Lea Ingabire", email: "lea@muhazi.example" }],
  };
  // As in a firm set up before its own work was remembered.
  await env.pool.query("update orgs set setup = setup - 'ownWork' where id = $1", [o.org]);
  expect((await setUpFirm(later, env.db, { apply: true })).withoutProject).toEqual([]);
  expect(await on("School charity"), "its new project waits for someone").toEqual(["Pro bono: Jean Mugisha"]);
  expect(await on("Rubavu Press"), "Books stays empty").toEqual(["Payroll: Audit", "VAT: Audit"]);
  const all = ["Advisory", "Audit", "Claire Uwase", "Lea Ingabire", "Tax"];
  expect(await on("Muhazi")).toEqual(["Internal", "Training"].flatMap((p) => all.map((who) => p + ": " + who)));
  await finishStep({ memberId: o.owner }, "share", env.db);
  expect(await on("School charity")).toEqual(["Pro bono: Jean Mugisha"]);

  // More unbilled work never takes its place, and someone who joins later still gets it from a file that doesn't name it.
  await setUpFirm({ ...later, clients: [{ name: "Church books", billable: false, projects: ["Books"] }], people: [{ name: "Ange Mutoni", email: "ange@muhazi.example" }] }, env.db, { apply: true });
  expect(await on("Muhazi")).toContain("Internal: Ange Mutoni");
  expect(await on("Church books")).not.toContain("Books: Ange Mutoni");
  // Training emptied by hand stays empty when someone else joins; Internal still takes them.
  await env.pool.query("insert into audit_log (org_id, actor_id, action, target) select $1, $2, 'assignment.removed', 'project:' || p.id || coalesce('/team:' || a.team_id, '/member:' || a.member_id) from assignments a join projects p on p.id = a.project_id where p.org_id = $1 and p.name = 'Training'", [o.org, o.owner]);
  await env.pool.query("delete from assignments where project_id = (select id from projects where org_id = $1 and name = 'Training')", [o.org]);
  await setUpFirm({ ...later, clients: [], people: [{ name: "Yves Nkusi", email: "yves@muhazi.example" }] }, env.db, { apply: true });
  const own = await on("Muhazi");
  expect(own).toContain("Internal: Yves Nkusi");
  expect(own.filter((x) => x.startsWith("Training"))).toEqual([]);
});

it("never guesses that one person's unbilled work is the firm's own", async () => {
  const bare: FirmFile = { name: "Burera Partners", domains: ["burera.example"], timeZone: "Africa/Kigali", owner: { name: "Rose Keza", email: "rose@burera.example" }, departments: ["Audit"], people: [{ name: "Jean Mugisha", email: "jean@burera.example", department: "Audit" }], clients: [{ name: "School charity", private: true, billable: false, projects: ["Pro bono"] }], projectAssignments: [{ client: "School charity", project: "Pro bono", assignedPeople: ["jean@burera.example"] }] };
  await setUpFirm(bare, env.db, { apply: true });
  const { rows: [o] } = await env.pool.query("select id as owner, org_id as org from members where email = 'rose@burera.example'");
  await env.pool.query("update clients set private = false where org_id = $1", [o.org]);
  const on = async () => (await env.pool.query("select count(*)::int as n from assignments where org_id = $1", [o.org])).rows[0].n;
  await expect(finishStep({ memberId: o.owner }, "share", env.db)).rejects.toMatchObject({ fields: { people: "Rose Keza has no project." } });
  const { rows: [a] } = await env.pool.query("select id from assignments where org_id = $1", [o.org]);
  await unassign({ memberId: o.owner }, a.id, env.db);
  await expect(finishStep({ memberId: o.owner }, "share", env.db), "nor once that person is off it").rejects.toMatchObject({ fields: { people: expect.stringContaining("Jean Mugisha") } });
  expect(await on()).toBe(0);
  await finishStep({ memberId: o.owner }, "clients", env.db);
  expect(await on(), "Clients in setup leaves it empty too").toBe(0);
});

it("says before writing anything that two clients can't both be the firm's own work", async () => {
  const two: FirmFile = { name: "Ruhondo Partners", domains: ["ruhondo.example"], timeZone: "Africa/Kigali", owner: { name: "Diane Keza", email: "diane@ruhondo.example" }, departments: ["Audit"], people: [{ name: "Jean Mugisha", email: "jean@ruhondo.example", department: "Audit" }], clients: [{ name: "Admin", billable: false }, { name: "Training", billable: false }] };
  expect((await setUpFirm(two, env.db)).withoutProject).toEqual(["Diane Keza"]);
  expect((await setUpFirm(two, env.db, { apply: true })).withoutProject).toEqual(["Diane Keza"]);
});
