import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { AccessError } from "@/lib/data/access";
import { ValidationError } from "@/lib/data/catalog";
import { inviteMember, type InviteInput } from "@/lib/data/invite";
import * as settings from "@/lib/data/settings";
import { addPerson, getSetup } from "@/lib/data/setup";
import { cells, peopleFrom, peopleProblems } from "@/lib/domain/lists";
import { makeFirmAdmin, seededDatabase } from "./db";

const users = vi.hoisted(() => ({ getUserList: vi.fn(), createUser: vi.fn() }));
vi.mock("@clerk/backend", () => ({ createClerkClient: () => ({ users }) }));

let env: Awaited<ReturnType<typeof seededDatabase>>;
const as = (role: string) => ({ memberId: env.tables.members.find((m) => m.role === role)!.id });
const input: InviteInput = { name: "  Remi Vale  ", email: " Remi@KestrelVale.example ", role: "employee", teamId: null };
const email = "remi@kestrelvale.example";
const profile = (id: string, emailAddress: string) => ({ id, primaryEmailAddress: { emailAddress, verification: { status: "verified" } } });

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

it("provisions a passwordless approver, team membership and audit entry once", async () => {
  const teamId = env.tables.teams[0]!.id;
  const owner = as("owner");
  users.createUser.mockResolvedValue(profile("user_remi", email));
  const id = await inviteMember(owner, { ...input, role: "approver", teamId }, env.db);
  expect(users.getUserList).toHaveBeenCalledWith({ emailAddress: [email], limit: 2 });
  expect(users.createUser).toHaveBeenCalledWith({ emailAddress: [email], skipPasswordRequirement: true });
  const result = await env.pool.query(`
    select m.org_id, m.name, m.email, m.role, m.status, m.clerk_subject, t.team_id, t.is_admin_scope
    from members m join team_members t on m.id = t.member_id where m.id = $1`, [id]);
  expect(result.rows).toEqual([{
    org_id: env.tables.orgs[0]!.id, name: "Remi Vale", email, role: "approver", status: "active",
    clerk_subject: "user_remi", team_id: teamId, is_admin_scope: false,
  }]);
  await expect(inviteMember(owner, input, env.db)).rejects.toThrow(ValidationError);
  expect(users.getUserList).toHaveBeenCalledTimes(1);
  expect((await env.pool.query("select actor_id, action from audit_log where target = $1", [`member:${id}`])).rows)
    .toEqual([{ actor_id: owner.memberId, action: "member.added" }]);
});

it("lets a firm-wide admin retry an interrupted create using the exact existing primary email", async () => {
  const memberId = env.tables.members.filter((m) => m.role === "employee").at(-1)!.id;
  await makeFirmAdmin(env.pool, memberId);
  const person = { ...input, email: "retry@kestrelvale.example" };
  users.createUser.mockRejectedValueOnce(new Error("private provider detail"));
  await expect(inviteMember({ memberId }, person, env.db)).rejects.toThrow("Try again");
  expect((await env.pool.query("select id from members where email = $1", [person.email])).rows).toEqual([]);
  users.getUserList.mockResolvedValue({ data: [profile("user_retry", person.email.toUpperCase())], totalCount: 1 });
  const id = await inviteMember({ memberId }, person, env.db);
  expect(users.createUser).toHaveBeenCalledTimes(1);
  expect((await env.pool.query("select role, clerk_subject from members where id = $1", [id])).rows)
    .toEqual([{ role: "employee", clerk_subject: "user_retry" }]);
});

it("refuses restricted admins, staff, invalid roles, foreign teams and unapproved domains before contacting Clerk", async () => {
  for (const role of ["admin", "employee", "approver"]) {
    await expect(inviteMember(as(role), input, env.db)).rejects.toThrow(AccessError);
  }
  for (const change of [
    { name: " " }, { role: "admin" }, { teamId: randomUUID() }, { email: "remi@other.example" },
    { email: "remi@sub.kestrelvale.example" }, { email: "remi@other.example@kestrelvale.example" },
  ]) {
    await expect(inviteMember(as("owner"), { ...input, ...change } as InviteInput, env.db)).rejects.toThrow(ValidationError);
  }
  expect(users.getUserList).not.toHaveBeenCalled();
  expect(users.createUser).not.toHaveBeenCalled();
});

it.each(["NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", "CLERK_SECRET_KEY"])("cannot provision without %s", async (key) => {
  vi.stubEnv(key, "");
  await expect(inviteMember(as("owner"), { ...input, email: "keys@kestrelvale.example" }, env.db)).rejects.toThrow("Set up work email");
  expect(users.getUserList).not.toHaveBeenCalled();
  expect(users.createUser).not.toHaveBeenCalled();
});

it("adds local sample members without contacting Clerk only in the dev sign-in", async () => {
  vi.stubEnv("NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", "");
  vi.stubEnv("CLERK_SECRET_KEY", "");
  vi.stubEnv("DAYLENS_DEV_SIGN_IN", "1");
  const sample = { ...input, email: "sample@kestrelvale.example" };
  vi.stubEnv("NODE_ENV", "production");
  await expect(inviteMember(as("owner"), sample, env.db)).rejects.toThrow("Set up work email");
  vi.stubEnv("NODE_ENV", "development");
  const id = await inviteMember(as("owner"), sample, env.db);
  const result = await env.pool.query("select clerk_subject from members where id = $1", [id]);
  expect(result.rows).toEqual([{ clerk_subject: expect.stringMatching(/^sample:/) }]);
  expect(users.getUserList).not.toHaveBeenCalled();
  expect(users.createUser).not.toHaveBeenCalled();
});

it("rejects secondary, unverified, locked or ambiguous identities without creating a replacement", async () => {
  const person = { ...input, email: "check@kestrelvale.example" };
  const user = profile("user_check", person.email);
  for (const data of [
    [profile(user.id, "another@kestrelvale.example")], [{ ...user, locked: true }], [user, user],
    [{ ...user, primaryEmailAddress: { emailAddress: person.email, verification: { status: "unverified" } } }],
  ]) {
    users.getUserList.mockResolvedValueOnce({ data, totalCount: data.length });
    await expect(inviteMember(as("owner"), person, env.db)).rejects.toThrow(ValidationError);
  }
  expect(users.createUser).not.toHaveBeenCalled();
  expect((await env.pool.query("select id from members where email = $1", [person.email])).rows).toEqual([]);
});

it.each(["director", "admin"] as const)("leaves no Staff membership when saving a new %s fails and lets the owner retry", async (role) => {
  const owner = as("owner");
  const person = { name: "Linn Vale", email: `${role}@kestrelvale.example`, role, teamId: env.tables.teams[0]!.id };
  const account = profile(`user_${role}`, person.email);
  users.createUser.mockResolvedValue(account);
  const save = vi.spyOn(settings, "setAccess").mockRejectedValueOnce(new Error("Role save failed"));
  try {
    await expect(addPerson(owner, person, env.db)).rejects.toThrow();
    expect(save).toHaveBeenCalledOnce();
  } finally {
    save.mockRestore();
  }
  expect((await env.pool.query("select id from members where email = $1", [person.email])).rows).toEqual([]);

  users.getUserList.mockResolvedValue({ data: [account], totalCount: 1 });
  const id = await addPerson(owner, person, env.db);
  expect((await getSetup(owner, env.db)).people.find((p) => p.id === id)).toMatchObject({ role, teamId: person.teamId });
  expect(users.createUser).toHaveBeenCalledOnce();
});

it("points the owner to reactivation in setup and the directory when inviting a former member", async () => {
  const owner = as("owner");
  const person = { ...input, name: "Cal Reed", email: "reed@kestrelvale.example" };
  users.createUser.mockResolvedValue(profile("user_reed", person.email));
  const id = await inviteMember(owner, person, env.db);
  await settings.setMemberActive(owner, id, false, env.db);

  const data = await getSetup(owner, env.db);
  const email = " REED@KestrelVale.example ";
  const { rows, here } = peopleFrom([{ teamId: null, rows: cells(email) }], data);
  expect(here).toBe(0);
  expect(peopleProblems(rows, data)[rows[0]!.id]?.text).toMatch(/reactivate.*Settings.*Members/i);
  await expect(inviteMember(owner, { ...person, email }, env.db)).rejects.toThrow(/reactivate.*Settings.*Members/i);
  expect(users.getUserList).toHaveBeenCalledTimes(1);
});

it("never reassigns a Clerk account already bound to another firm, even if deactivated", async () => {
  const orgId = randomUUID();
  const person = { ...input, email: "other@kestrelvale.example" };
  await env.pool.query("insert into orgs (id, name, short_name, domains, policy, retention) values ($1, 'Other firm', 'Other', '{}', '{}', '{}')", [orgId]);
  await env.pool.query(`insert into members (org_id, email, name, title, role, status, clerk_subject)
    values ($1, $2, 'Former staff', 'Staff', 'employee', 'deactivated', 'user_taken')`, [orgId, person.email]);
  users.getUserList.mockResolvedValue({ data: [profile("user_taken", person.email)], totalCount: 1 });
  await expect(inviteMember(as("owner"), person, env.db)).rejects.toThrow(ValidationError);
  expect((await env.pool.query("select org_id, status from members where email = $1", [person.email])).rows)
    .toEqual([{ org_id: orgId, status: "deactivated" }]);
});
