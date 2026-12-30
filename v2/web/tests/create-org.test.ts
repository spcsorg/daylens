import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { getSettings, ValidationError } from "@/lib/data";
import { createOrg, type OrgInput } from "@/lib/data/invite";
import { seededDatabase } from "./db";

const users = vi.hoisted(() => ({ getUserList: vi.fn(), createUser: vi.fn() }));
vi.mock("@clerk/backend", () => ({ createClerkClient: () => ({ users }) }));

let env: Awaited<ReturnType<typeof seededDatabase>>;
const input: OrgInput = {
  name: "  Larchmont Partners Rwanda ", domains: [" Larchmont.example ", "larchmont-rw.example"], timeZone: "Africa/Kigali",
  ownerName: " Ines Mukamana ", ownerEmail: " Ines@Larchmont.example ",
};
const email = "ines@larchmont.example";
const profile = (id: string, emailAddress: string) => ({ id, primaryEmailAddress: { emailAddress, verification: { status: "verified" } } });
const orgs = async (name: string) => (await env.pool.query("select id from orgs where name = $1", [name])).rows;
const apply = { apply: true };
const script = (args: string[]) => promisify(execFile)("npx", ["tsx", "scripts/create-org.ts", ...args], { env: { ...process.env, DATABASE_URL: env.url, DAYLENS_DEV_SIGN_IN: "1", NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "", CLERK_SECRET_KEY: "" } })
  .then(({ stdout, stderr }) => ({ code: 0, stdout, stderr }), (e) => ({ code: e.code as number, stdout: e.stdout as string, stderr: e.stderr as string }));

beforeAll(async () => { env = await seededDatabase(); });
afterAll(async () => {
  await env.pool.end();
  await env.drop();
});
beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", "pk_test_" + Buffer.from("login.example.test$").toString("base64"));
  vi.stubEnv("CLERK_SECRET_KEY", "test-only");
  users.getUserList.mockResolvedValue({ data: [], totalCount: 0 });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

it("checks the input before touching Clerk", async () => {
  const fails = (changes: Partial<OrgInput>) => createOrg({ ...input, ...changes }, env.db, apply).catch((e) => e);
  expect((await fails({ name: " " })).fields).toEqual({ name: "Enter the firm’s name." });
  expect((await fails({ domains: [] })).fields).toEqual({ domains: "Give at least one email domain, like firm.com." });
  expect((await fails({ domains: ["not a domain"] })).fields).toEqual({ domains: "“not a domain” isn’t a domain like firm.com." });
  for (const timeZone of ["Mars/Olympus", "+02:00"]) expect((await fails({ timeZone })).fields).toEqual({ timeZone: "Use a time zone like Africa/Kigali." });
  expect((await fails({ name: "Larchmont Partners Rwanda Chartered Accountants" })).fields).toEqual({ shortName: "Give a short name of up to 40 characters with --short-name." });
  expect((await fails({ ownerName: "" })).fields).toEqual({ ownerName: "Enter the owner’s name." });
  expect((await fails({ ownerEmail: "ines@elsewhere.example" })).fields).toEqual({ ownerEmail: "Use an owner email on one of the firm’s domains." });
  expect(users.getUserList).not.toHaveBeenCalled();
  expect(await orgs("Larchmont Partners Rwanda")).toEqual([]);
});

it("refuses public mail domains, with or without --apply", async () => {
  for (const domain of ["gmail.com", "Outlook.com", "hotmail.fr", "yahoo.com", "yahoo.co.uk", "icloud.com", "proton.me"]) {
    for (const options of [{}, apply]) {
      const error = await createOrg({ ...input, domains: ["larchmont.example", domain] }, env.db, options).catch((e) => e);
      expect(error.fields).toEqual({ domains: `Anyone can have an address at ${domain.toLowerCase()}. Use the firm’s own domain, like firm.com.` });
    }
  }
  expect(users.getUserList).not.toHaveBeenCalled();
  expect(await orgs("Larchmont Partners Rwanda")).toEqual([]);
  // Names that only look like one are a firm's own.
  for (const domain of ["gmail-advisory.com", "outlookpartners.com", "mail.larchmont.com"]) {
    expect((await createOrg({ ...input, domains: ["larchmont.example", domain] }, env.db)).applied).toBe(false);
  }
});

it("refuses a domain another firm already uses", async () => {
  const error = await createOrg({ ...input, domains: ["larchmont.example", "KestrelVale.example"] }, env.db, apply).catch((e) => e);
  expect(error).toBeInstanceOf(ValidationError);
  expect(error.fields).toEqual({ domains: "kestrelvale.example is already used by Kestrel & Vale Advisory." });
  expect(users.getUserList).not.toHaveBeenCalled();
  expect(await orgs("Larchmont Partners Rwanda")).toEqual([]);
});

it("leaves nothing behind when the owner's Clerk account already belongs to another firm", async () => {
  const taken = env.tables.members[0]!;
  await env.pool.query("update members set clerk_subject = 'user_taken' where id = $1", [taken.id]);
  users.getUserList.mockResolvedValue({ data: [profile("user_taken", email)], totalCount: 1 });
  await expect(createOrg(input, env.db, apply)).rejects.toThrow("This work email already signs in to another firm.");
  expect(await orgs("Larchmont Partners Rwanda")).toEqual([]);
});

it("by default only says what it would write, touching neither the database nor Clerk", async () => {
  const plan = await createOrg(input, env.db);
  expect(plan).toEqual({
    applied: false,
    org: {
      name: "Larchmont Partners Rwanda", shortName: "Larchmont Partners Rwanda", domains: ["larchmont.example", "larchmont-rw.example"],
      policy: { timeZone: "Africa/Kigali", coreStart: 8 * 60, coreEnd: 17 * 60, workingDays: [1, 2, 3, 4, 5], leaveTypes: ["Annual leave", "Sick leave"], deadlineDay: 5, deadlineTime: 18 * 60 },
      retention: { activityMonths: 13, timesheetYears: 7 },
    },
    owner: { name: "Ines Mukamana", email },
  });
  expect(users.getUserList).not.toHaveBeenCalled();
  expect(users.createUser).not.toHaveBeenCalled();
  expect(await orgs("Larchmont Partners Rwanda")).toEqual([]);
  expect((await createOrg({ ...input, domains: ["kestrelvale.example"], ownerEmail: "ines@kestrelvale.example" }, env.db).catch((e) => e)).fields)
    .toEqual({ domains: "kestrelvale.example is already used by Kestrel & Vale Advisory." });
});

it("the script is a dry run unless given --apply, and prints usage instead of a stack", async () => {
  const args = ["--name", "Cedar Row Advisory", "--domains", "cedarrow.example", "--time-zone", "Africa/Kigali", "--owner-name", "Aline Uwase", "--owner-email", "aline@cedarrow.example"];
  const dry = await script(args);
  expect(dry.code).toBe(0);
  expect(dry.stdout).toContain("Dry run: nothing was written. Run again with --apply to create it.");
  expect(dry.stdout).toContain("Owner: Aline Uwase <aline@cedarrow.example>");
  expect(await orgs("Cedar Row Advisory")).toEqual([]);
  const bad = await script(["--name", "Cedar Row Advisory", "--bogus"]);
  expect(bad.code).toBe(1);
  expect(bad.stderr).toMatch(/^Usage: npm run db:create-org/);
  expect(bad.stderr).not.toMatch(/at .*\.(ts|js):\d+/);
  const applied = await script([...args, "--apply"]);
  expect(applied.stdout).toContain("Created Cedar Row Advisory");
  expect(await orgs("Cedar Row Advisory")).toHaveLength(1);
}, 60_000);

it("creates the firm with the default policy and an owner who can open Settings, once", async () => {
  users.createUser.mockResolvedValue(profile("user_ines", email));
  const { orgId, ownerId } = await createOrg(input, env.db, apply);
  expect(users.createUser).toHaveBeenCalledWith({ emailAddress: [email], skipPasswordRequirement: true });

  const [org] = (await env.pool.query("select name, short_name, domains, policy, retention from orgs where id = $1", [orgId])).rows;
  expect(org).toEqual({
    name: "Larchmont Partners Rwanda", short_name: "Larchmont Partners Rwanda", domains: ["larchmont.example", "larchmont-rw.example"],
    policy: {
      timeZone: "Africa/Kigali", coreStart: 8 * 60, coreEnd: 17 * 60, workingDays: [1, 2, 3, 4, 5],
      leaveTypes: ["Annual leave", "Sick leave"], deadlineDay: 5, deadlineTime: 18 * 60,
    },
    retention: { activityMonths: 13, timesheetYears: 7 },
  });
  const owner = (await env.pool.query("select org_id, name, email, title, role, admin_scope, status, clerk_subject from members where id = $1", [ownerId])).rows;
  expect(owner).toEqual([{ org_id: orgId, name: "Ines Mukamana", email, title: "", role: "owner", admin_scope: null, status: "active", clerk_subject: "user_ines" }]);
  expect((await env.pool.query("select actor_id, action, target, detail from audit_log where org_id = $1", [orgId])).rows).toEqual([
    { actor_id: null, action: "org.created", target: `org:${orgId}`, detail: "domains larchmont.example, larchmont-rw.example; owner ines@larchmont.example" },
  ]);

  const settings = await getSettings({ memberId: ownerId! }, env.db);
  expect(settings.canEdit).toBe(true);
  expect(settings.members.map((m) => m.name)).toEqual(["Ines Mukamana"]);

  const again = await createOrg(input, env.db, apply).catch((e) => e);
  expect(again.fields).toEqual({ domains: "larchmont.example is already used by Larchmont Partners Rwanda." });
  expect(await orgs("Larchmont Partners Rwanda")).toHaveLength(1);
  expect(users.createUser).toHaveBeenCalledTimes(1);
});

it("uses a short name when given one", async () => {
  users.createUser.mockResolvedValue(profile("user_aime", "aime@birchwood.example"));
  const { orgId } = await createOrg({ ...input, name: "Birchwood Advisory Group", shortName: "Birchwood", domains: ["birchwood.example"], ownerEmail: "aime@birchwood.example" }, env.db, apply);
  expect((await env.pool.query("select short_name from orgs where id = $1", [orgId])).rows).toEqual([{ short_name: "Birchwood" }]);
});

it("provisions from private settings once without logging identities or enabling firm chat", async () => {
  vi.stubEnv("DAYLENS_FIRM_NAME", "Blue Birch");
  vi.stubEnv("DAYLENS_FIRM_DOMAINS", "bluebirch.example");
  vi.stubEnv("DAYLENS_TIME_ZONE", "Africa/Kigali");
  vi.stubEnv("DAYLENS_OWNER_NAME", "Blue Owner");
  vi.stubEnv("DAYLENS_OWNER_EMAIL", "");
  const args = ["--from-env"];
  const missing = await script([...args, "--apply"]);
  expect(missing.code).toBe(1);
  expect(missing.stderr).toContain("DAYLENS_OWNER_EMAIL");
  vi.stubEnv("DAYLENS_OWNER_EMAIL", "owner@bluebirch.test");
  vi.stubEnv("DAYLENS_FIRM_DOMAINS", "bluebirch.test");
  const signIn = await script([...args, "--apply"]);
  expect(signIn.code).toBe(1);
  expect(signIn.stderr).toContain("CLERK_SECRET_KEY");
  vi.stubEnv("DAYLENS_FIRM_DOMAINS", "bluebirch.example");
  vi.stubEnv("DAYLENS_OWNER_EMAIL", "owner@bluebirch.example");
  expect((await script([...args, "--name", "Override", "--apply"])).code).toBe(1);
  const dry = await script(args);
  expect(dry.code).toBe(0);
  expect(dry.stdout).toContain("Dry run");
  expect(await orgs("Blue Birch")).toHaveLength(0);
  const created = await script([...args, "--apply"]);
  expect(created.code).toBe(0);
  const duplicate = await script([...args, "--apply"]);
  expect(duplicate.code).toBe(1);
  for (const result of [missing, signIn, dry, created, duplicate]) expect(result.stdout + result.stderr).not.toMatch(/blue|birch|@/i);
  const firms = await orgs("Blue Birch");
  expect(firms).toHaveLength(1);
  const id = firms[0].id;
  expect((await env.pool.query("select role, status from members where org_id = $1", [id])).rows).toEqual([{ role: "owner", status: "active" }]);
  expect((await env.pool.query("select 1 from chat_caps where org_id = $1", [id])).rows).toEqual([]);
}, 90_000);
