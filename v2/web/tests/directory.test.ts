import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { getDirectory, getTimesheets, setAccess } from "@/lib/data";
import { AccessError } from "@/lib/data/access";
import { asAdmin } from "@/lib/db/client";
import { seededDatabase } from "./db";

let env: Awaited<ReturnType<typeof seededDatabase>>;
const member = (name: string) => env.tables.members.find((m) => m.name === name)!;
const directory = (name: string) => getDirectory({ memberId: member(name).id }, env.db);
const otherOrg = randomUUID();
const otherOwner = randomUUID();
const otherClient = randomUUID();
const client = randomUUID();

beforeAll(async () => {
  env = await seededDatabase();
  const { pool } = env;
  const grace = member("Grace Mukamana");
  await pool.query("insert into orgs (id, name, short_name, domains, policy, retention) values ($1, 'Other firm', 'Other', '{}', '{}', '{}')", [otherOrg]);
  await pool.query(`insert into members (id, org_id, email, name, title, role, status, clerk_subject)
    values ($1, $2, $3, 'Other owner', 'Partner', 'owner', 'active', 'user_other')`, [otherOwner, otherOrg, grace.email]);
  await pool.query(`insert into clients (id, org_id, name, code, aliases, domains, billable) values
    ($1, $2, 'Fern Books', 'FERN', '{}', '{}', true), ($3, $4, 'Other client', 'FERN', '{}', '{}', true)`,
    [client, grace.orgId, otherClient, otherOrg]);
  await pool.query("delete from client_assignments where member_id = $1", [grace.id]);
  await pool.query(`insert into client_assignments (org_id, member_id, client_id) values
    ($1, $2, $3), ($1, $4, $3), ($5, $6, $7)`,
    [grace.orgId, grace.id, client, member("Tomás Herrera").id, otherOrg, otherOwner, otherClient]);
});

afterAll(async () => {
  await env.pool.end();
  await env.drop();
});

it("gives each sample team one approver and names that approver for each employee", async () => {
  const { people } = await directory("Paul Mwangi");
  for (const team of env.tables.teams) {
    const rows = people.filter((p) => p.teams.includes(team.name));
    const approvers = rows.filter((p) => p.roleName === "Approver");
    expect(approvers, team.name).toHaveLength(1);
    for (const employee of rows.filter((p) => p.roleName === "Staff")) {
      expect(employee.approver, employee.name).toBe(approvers[0]!.name);
      expect(employee.weeksTo, employee.name).toBe(approvers[0]!.name);
    }
  }
});

it("shows direct client assignments separately from project work and keeps each directory in its organisation", async () => {
  const grace = member("Grace Mukamana");
  const { people, clients } = await directory("Paul Mwangi");
  expect(people.find((p) => p.id === grace.id)).toEqual({
    id: grace.id, name: grace.name, email: grace.email, role: "staff", roleName: "Staff", weeksTo: expect.any(String), usually: expect.any(String), teams: ["Accounting"],
    editable: true, teamIds: [env.tables.teams.find((t) => t.name === "Accounting")!.id],
    approver: expect.any(String), approverId: grace.approverId, clients: [{ id: client, name: "Fern Books" }],
  });
  expect(people.find((p) => p.name === "Paul Mwangi")).toMatchObject({ roleName: "Owner", weeksTo: "Nobody" });
  expect(people.find((p) => p.name === "Diane Ingabire")).toMatchObject({ roleName: "Director", weeksTo: "Nobody" });
  expect(people.some((p) => p.id === otherOwner)).toBe(false);
  expect(clients.some((c) => c.id === otherClient)).toBe(false);
  const other = await getDirectory({ memberId: otherOwner }, env.db);
  expect(other.orgName).toBe("Other firm");
  expect(other.people.map((p) => p.id)).toEqual([otherOwner]);
  expect(other.clients).toEqual([{ id: otherClient, name: "Other client" }]);
});

it("limits a team admin's directory and client assignment rows to the same people", async () => {
  const { people, firmClients } = await directory("Diane Ingabire");
  expect(firmClients).toEqual((await directory("Paul Mwangi")).firmClients);
  expect(people.some((p) => p.id === member("Grace Mukamana").id)).toBe(true);
  expect(people.some((p) => p.id === member("Tomás Herrera").id)).toBe(false);
  const rows = await asAdmin(env.db, member("Diane Ingabire").id, (tx) =>
    tx.execute(sql`select member_id from client_assignments where client_id in (${client}, ${otherClient})`));
  expect(rows.rows).toEqual([{ member_id: member("Grace Mukamana").id }]);
});

it("does not give employees or approvers admin access, even through a direct client query", async () => {
  const approver = env.tables.members.find((m) => m.role === "approver")!;
  for (const name of ["Grace Mukamana", approver.name]) {
    await expect(directory(name)).rejects.toThrow(AccessError);
    const rows = await asAdmin(env.db, member(name).id, (tx) => tx.execute(sql`select id from clients`));
    expect(rows.rows).toEqual([]);
  }
});

it("rejects duplicate assignments and cross-organisation clients, members and approvers in Postgres", async () => {
  const { pool } = env;
  const grace = member("Grace Mukamana");
  const assign = (person: string, account: string) =>
    pool.query("insert into client_assignments (org_id, member_id, client_id) values ($1, $2, $3)", [grace.orgId, person, account]);
  await expect(assign(grace.id, client)).rejects.toMatchObject({ code: "23505" });
  await expect(assign(grace.id, otherClient)).rejects.toMatchObject({ code: "23503" });
  await expect(assign(otherOwner, client)).rejects.toMatchObject({ code: "23503" });
  await expect(pool.query("update members set approver_id = $1 where id = $2", [otherOwner, grace.id])).rejects.toMatchObject({ code: "23503" });
});

it("keeps normalised emails unique within a firm and sign-in identities unique across firms", async () => {
  const grace = member("Grace Mukamana");
  await expect(env.pool.query("update members set email = $1 where id = $2", [` ${grace.email.toUpperCase()} `, member("Eric Nkurunziza").id])).rejects.toMatchObject({ code: "23505" });
  await expect(env.pool.query("update members set clerk_subject = 'user_other' where id = $1", [grace.id])).rejects.toMatchObject({ code: "23505" });
});

it("sends a week to whoever leads the team when no approver is named, and never guesses for someone who can't see who that is", async () => {
  const grace = member("Grace Mukamana");
  const row = async (viewer: string) => (await directory(viewer)).people.find((p) => p.id === grace.id)!;
  await env.pool.query("update members set approver_id = null where id = $1", [grace.id]);
  expect((await row("Paul Mwangi")).weeksTo).toBe("Diane Ingabire");
  expect((await row("Diane Ingabire")).weeksTo).toBe("Diane Ingabire");
  await env.pool.query("update members set approver_id = $1 where id = $2", [env.tables.members.find((m) => m.role === "approver" && !env.tables.teamMembers.some((r) => r.memberId === m.id && ["Accounting", "Tax"].includes(env.tables.teams.find((t) => t.id === r.teamId)!.name)))!.id, grace.id]);
  expect((await row("Diane Ingabire")).weeksTo).toBeNull();
  await env.pool.query("update members set approver_id = $1 where id = $2", [grace.approverId, grace.id]);
});

it("names the person someone reports to when they may approve the week, and changes nothing about who sees or approves it", async () => {
  const [grace, diane, patrick] = [member("Grace Mukamana"), member("Diane Ingabire"), member("Patrick Mugisha")];
  const paul = { memberId: member("Paul Mwangi").id };
  const before = env.tables.accessGrants.filter((g) => g.memberId === diane.id);
  await setAccess(paul, diane.id, { firm: "everything", teams: {}, leave: true, approve: true, export: true, add: true }, env.db);
  const sheet = env.tables.timesheets.find((t) => t.memberId === grace.id)!;
  const seenBy = async () => Promise.all([paul.memberId, diane.id, patrick.id].map(async (memberId) => (await getTimesheets({ memberId }, { weekStart: sheet.weekStart }, env.db)).people.map((p) => p.memberId).sort()));
  const reportsTo = async (manager: string | null) => {
    await env.pool.query("update members set manager_id = $1 where id = $2", [manager, grace.id]);
    return (await directory("Paul Mwangi")).people.find((p) => p.id === grace.id)!;
  };
  try {
    expect((await reportsTo(diane.id)).weeksTo).toBe("Patrick Mugisha");
    expect((await reportsTo(diane.id)).usually).toBe("Diane Ingabire");
    await env.pool.query("update members set approver_id = null where id = $1", [grace.id]);
    // Nobody named and nobody to report to: whoever approves the whole firm, and never the owner for want of one.
    expect((await reportsTo(null)).weeksTo).toBe("Diane Ingabire");
    const seen = await seenBy();
    expect((await reportsTo(diane.id)).weeksTo).toBe("Diane Ingabire");
    expect(await seenBy()).toEqual(seen);
    // Someone who may not approve the week is never named for it.
    for (const other of [patrick.id, member("Mercy Atieno").id]) expect((await reportsTo(other)).weeksTo).toBe("Diane Ingabire");
    expect((await reportsTo(paul.memberId)).weeksTo).toBe("Paul Mwangi");
    expect(await seenBy()).toEqual(seen);
  } finally {
    await env.pool.query("update members set approver_id = $1, manager_id = null where id = $2", [grace.approverId, grace.id]);
    await setAccess(paul, diane.id, { firm: null, teams: Object.fromEntries(before.map((g) => [g.teamId!, g.level])), leave: true, approve: true, export: true, add: true }, env.db);
  }
});

it("says nobody for a week no one but the owner approves, and a colleague's name for a director's own", async () => {
  const [hana, diane] = [member("Hana Tesfaye"), member("Diane Ingabire")];
  const to = async (id: string) => (await directory("Paul Mwangi")).people.find((p) => p.id === id)!.weeksTo;
  const paul = { memberId: member("Paul Mwangi").id }, other = member("Mercy Atieno");
  await env.pool.query("update members set approver_id = null where id = any($1)", [[hana.id, other.id]]);
  try {
    expect([await to(hana.id), await to(diane.id)]).toEqual(["Nobody", "Nobody"]);
    await setAccess(paul, other.id, { firm: "everything", teams: {}, leave: false, approve: true, export: false, add: true }, env.db);
    expect([await to(hana.id), await to(diane.id), await to(other.id)]).toEqual([other.name, other.name, diane.name]);
  } finally {
    await env.pool.query("update members set approver_id = $1 where id = $2", [hana.approverId, hana.id]);
    await setAccess(paul, other.id, { firm: null, teams: {}, leave: false, approve: false, export: false, add: false }, env.db);
    await env.pool.query("update members set approver_id = $1 where id = $2", [other.approverId, other.id]);
  }
});
