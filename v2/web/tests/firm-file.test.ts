import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { getDirectory } from "@/lib/data";
import { getSetup } from "@/lib/data/setup";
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
  expect(await setUpFirm(file, env.db)).toEqual({ applied: false, created: false, added: { departments: 2, clients: 2, people: 4 } });
  expect(await firm()).toEqual([]);
  expect(users.createUser).not.toHaveBeenCalled();

  const make = users.createUser.getMockImplementation()!;
  users.createUser.mockImplementation(async (x: { emailAddress: string[] }) => {
    if (x.emailAddress[0] === "sonia@imboni.example") throw new Error("offline");
    return make(x);
  });
  await expect(setUpFirm(file, env.db, { apply: true })).rejects.toThrow();
  users.createUser.mockImplementation(make);
  expect(await setUpFirm(file, env.db, { apply: true })).toEqual({ applied: true, created: false, added: { departments: 0, clients: 0, people: 2 } });
  expect(await setUpFirm(file, env.db, { apply: true })).toEqual({ applied: true, created: false, added: { departments: 0, clients: 0, people: 0 } });

  const [{ id }] = await firm();
  const { rows: [owner] } = await env.pool.query("select id from members where org_id = $1 and role = 'owner'", [id]);
  const now = await getSetup({ memberId: owner.id }, env.db);
  expect(now.teams.map((t) => t.name)).toEqual(["Audit", "Tax"]);
  const audit = now.teams[0]!.id;
  expect(now.clients.map((c) => [c.name, c.projects.map((p) => p.name)])).toEqual([["Akagera Tea", ["Year-end audit"]], ["Umucyo Hotels", ["Client work"]]]);
  expect(now.people.map((p) => [p.name, p.role, p.teamId === audit])).toEqual([["Divine Ishimwe", "approver", false], ["Eric Mugabo", "director", true], ["Kevin Gasana", "staff", true], ["Sonia Uwase", "custom", false]]);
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
  const run = (target: string) => promisify(execFile)("npx", ["tsx", "--conditions=react-server", "scripts/set-up-firm.ts", "--file", target], { shell: process.platform === "win32", env: { ...process.env, DATABASE_URL: env.url } })
    .then(({ stdout, stderr }) => ({ code: 0, out: stdout + stderr }), (e) => ({ code: e.code as number, out: `${e.stdout}${e.stderr}` }));
  try {
    const outside = path.join(dir, "firm.json");
    await writeFile(outside, JSON.stringify({ ...file, domains: ["other.example"], owner: { name: "Aline Karenzi", email: "aline@other.example" }, people: [] }));
    const dry = await run(outside);
    expect(dry).toEqual({ code: 0, out: expect.stringContaining("It would add 2 departments, 2 clients and 0 people.") });
    expect(dry.out).not.toMatch(/Aline|other\.example|Akagera/);
    const inside = await run("package.json");
    expect(inside.code).toBe(1);
    expect(inside.out).toContain("outside this checkout");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 60_000);
