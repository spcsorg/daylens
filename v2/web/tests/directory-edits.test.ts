import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { getMyWeek, saveMyWeek } from "@/lib/data/my-week";
import { assign, createClient, createProject, getDirectory, setAccess, setProjectArchived, ValidationError } from "@/lib/data";
import { AccessError } from "@/lib/data/access";
import { editDirectory, giveClient, type DirectoryEdit } from "@/lib/data/directory";
import { asAdmin } from "@/lib/db/client";
import * as store from "@/lib/db/store";
import { makeFirmAdmin, seededDatabase } from "./db";

let env: Awaited<ReturnType<typeof seededDatabase>>;
const owner = () => env.tables.members.find((m) => m.role === "owner")!.id;
const scoped = () => env.tables.members.find((m) => m.role === "admin")!.id;
const staff = () => env.tables.members.find((m) => m.name === "Grace Mukamana")!;
const admin = randomUUID();
const raw = (actor: string, query: ReturnType<typeof sql>) => asAdmin(env.db, actor, (tx) => tx.execute(query));
const denied = { cause: { code: "42501" } };

beforeAll(async () => {
  env = await seededDatabase();
  await env.pool.query(`insert into members (id, org_id, name, email, title, role, status)
    values ($1, $2, 'Firm admin', 'admin@kestrelvale.example', '', 'employee', 'active')`, [admin, staff().orgId]);
  await makeFirmAdmin(env.pool, admin);
});

afterAll(async () => {
  await env.pool.end();
  await env.drop();
});

async function overlap(first: DirectoryEdit, second: DirectoryEdit | (() => Promise<void>)) {
  // Hold both transactions open until each is waiting on the audit log or the other writer.
  const gate = await env.pool.connect();
  try {
    await gate.query("begin");
    await gate.query("lock table audit_log in share mode");
    const writes = Promise.allSettled([
      editDirectory({ memberId: admin }, first, env.db),
      typeof second === "function" ? second() : editDirectory({ memberId: owner() }, second, env.db),
    ]);
    await expect.poll(async () => {
      const waiting = await env.pool.query("select count(*)::int n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'");
      return waiting.rows[0].n;
    }, { timeout: 5000 }).toBe(2);
    return writes;
  } finally {
    await gate.query("rollback");
    gate.release();
  }
}

it("lets a whole-firm admin change staff assignments and records each change once", async () => {
  const { db, tables } = env;
  const actor = { memberId: admin };
  const memberId = staff().id;
  const teamId = await editDirectory(actor, { kind: "createTeam", name: "  Research " }, db);
  const approverId = tables.members.find((m) => m.role === "approver" && m.id !== staff().approverId)!.id;
  const clientId = tables.clients.find((c) => !tables.clientAssignments.some((r) => r.memberId === memberId && r.clientId === c.id))!.id;
  await editDirectory(actor, { kind: "team", memberId, teamId: teamId! }, db);
  await editDirectory(actor, { kind: "approver", memberId, approverId }, db);
  const projectId = tables.projects.find((p) => p.clientId === clientId && !p.archivedAt)!.id;
  await assign({ memberId: owner() }, { teamId: teamId!, projectId }, db);
  for (let i = 0; i < 2; i++) await editDirectory(actor, { kind: "client", memberId, clientId, assigned: true }, db);
  const result = await getDirectory(actor, db);
  expect(result.canManage).toBe(true);
  expect(result.people.find((p) => p.id === memberId)).toMatchObject({
    editable: true, teams: ["Research"], teamIds: [teamId], approverId, clients: expect.arrayContaining([expect.objectContaining({ id: clientId })]),
  });
  const entries = await env.pool.query("select action from audit_log where actor_id = $1 order by action", [admin]);
  expect(entries.rows.map((r) => r.action)).toEqual(["client.assigned", "member.approver_changed", "member.teams_changed", "team.created"]);

  const actorWithSettings = { memberId: owner() };
  await editDirectory(actorWithSettings, { kind: "team", memberId, teamId: null }, db);
  await editDirectory(actorWithSettings, { kind: "approver", memberId, approverId: null }, db);
  await editDirectory(actorWithSettings, { kind: "client", memberId, clientId, assigned: false }, db);
  const person = (await getDirectory(actor, db)).people.find((p) => p.id === memberId)!;
  expect(person).toMatchObject({ teamIds: [], approverId: null });
  expect(person.clients.some((c) => c.id === clientId)).toBe(false);
});

it("keeps scoped admins read-only and guards elevated members, roles and admin scope in Postgres", async () => {
  const { db } = env;
  const viewer = { memberId: scoped() };
  const result = await getDirectory(viewer, db);
  expect(result.canManage).toBe(false);
  expect(result.people.every((p) => !p.editable)).toBe(true);
  const teamId = result.teams[0]!.id;
  const memberId = result.people.find((p) => p.role === "staff")!.id;
  await expect(editDirectory(viewer, { kind: "team", memberId, teamId: null }, db)).rejects.toThrow(AccessError);
  await expect(editDirectory({ memberId: owner() }, { kind: "team", memberId: admin, teamId }, db)).rejects.toThrow(AccessError);
  expect((await raw(scoped(), sql`delete from team_members where member_id = ${memberId}`)).rowCount).toBe(0);
  expect((await raw(admin, sql`update members set role = 'admin', admin_scope = 'org' where id = ${memberId}`)).rowCount).toBe(0);
  expect((await raw(admin, sql`delete from team_members where member_id = ${scoped()}`)).rowCount).toBe(0);
  await expect(raw(admin, sql`insert into team_members values (${staff().orgId}, ${teamId}, ${staff().id}, true)`)).rejects.toMatchObject(denied);
});

it("rejects invalid teams, self approval, a non-approver and archived clients", async () => {
  const { db, tables } = env;
  const actor = { memberId: admin };
  const memberId = tables.members.find((m) => m.role === "approver")!.id;
  await expect(editDirectory(actor, { kind: "createTeam", name: " accounting " }, db)).rejects.toThrow(ValidationError);
  await expect(editDirectory(actor, { kind: "team", memberId, teamId: randomUUID() }, db)).rejects.toThrow(ValidationError);
  for (const approverId of [memberId, staff().id]) {
    await expect(editDirectory(actor, { kind: "approver", memberId, approverId }, db)).rejects.toThrow(ValidationError);
    const blocked = await raw(admin, sql`select app_set_approver(${memberId}, ${approverId}) as changed`);
    expect(blocked.rows[0]).toEqual({ changed: null });
  }
  const clientId = tables.clients[0]!.id;
  const unknown = { kind: "other", memberId, clientId, assigned: true };
  await expect(editDirectory(actor, unknown as DirectoryEdit, db)).rejects.toThrow(ValidationError);
  await env.pool.query("update clients set archived_at = now() where id = $1", [clientId]);
  await expect(editDirectory(actor, { kind: "client", memberId, clientId, assigned: true }, db)).rejects.toThrow(ValidationError);
});

it("only provisions active staff with a linked identity and approved email domain", async () => {
  const insert = (actor: string, role = "employee", domain = "kestrelvale.example", subject: string = randomUUID(), status = "active") =>
    raw(actor, sql`insert into members (id, org_id, clerk_subject, email, name, title, role, status)
      values (${randomUUID()}, ${staff().orgId}, ${subject}, ${randomUUID() + "@" + domain}, 'Test staff', '', ${role}, ${status}) on conflict do nothing`);
  expect((await insert(admin)).rowCount).toBe(1);
  expect((await insert(owner(), "approver")).rowCount).toBe(1);
  await expect(insert(scoped())).rejects.toMatchObject(denied);
  await expect(insert(admin, "admin")).rejects.toMatchObject(denied);
  await expect(insert(owner(), "owner")).rejects.toMatchObject(denied);
  await expect(insert(admin, "employee", "unapproved.example")).rejects.toMatchObject(denied);
  await expect(insert(admin, "employee", undefined, " ")).rejects.toMatchObject(denied);
  await expect(insert(admin, "employee", undefined, undefined, "deactivated")).rejects.toMatchObject(denied);
});

it("creates a normalized team name once when two admins submit it together", async () => {
  const writes = await overlap({ kind: "createTeam", name: "Strategy" }, { kind: "createTeam", name: "  STRATEGY  " });
  expect(writes.filter((w) => w.status === "fulfilled")).toHaveLength(1);
  expect(writes.find((w) => w.status === "rejected")).toMatchObject({
    reason: { fields: { name: "There’s already a team with that name." } },
  });
});

it("keeps one team when two admins replace the same person's membership together", async () => {
  const memberId = staff().id;
  const actor = { memberId: admin };
  await editDirectory(actor, { kind: "team", memberId, teamId: null }, env.db);
  const choices = env.tables.teams.slice(0, 2).map((team) => team.id);
  const writes = await overlap({ kind: "team", memberId, teamId: choices[0]! }, { kind: "team", memberId, teamId: choices[1]! });
  expect(writes.map((w) => w.status)).toEqual(["fulfilled", "fulfilled"]);
  const person = (await getDirectory(actor, env.db)).people.find((p) => p.id === memberId)!;
  expect(person.teamIds).toHaveLength(1);
  expect(choices).toContain(person.teamIds[0]);
  await editDirectory(actor, { kind: "team", memberId, teamId: person.teamIds[0]! }, env.db);
});

it("leaves assignments made on the Clients page when a client is ticked and unticked", async () => {
  const { db, pool } = env;
  const actor = { memberId: admin };
  const memberId = randomUUID();
  await pool.query(`insert into members (id, org_id, name, email, title, role, status)
    values ($1, $2, 'Own projects', 'own.projects@kestrelvale.example', '', 'employee', 'active')`, [memberId, staff().orgId]);
  const clientId = await createClient(actor, { name: "Four projects", code: "FOUR", billable: true, aliases: [], domains: [], emailDomains: [] }, db);
  const project = (code: string) => createProject(actor, { clientId, name: code, code, billable: true, keywords: [] }, db);
  const [dated, expired, archived] = [await project("DATED"), await project("EXPIRED"), await project("ARCHIVED")];
  const current = await project("NEW");
  await assign(actor, { projectId: dated, memberId, startsAt: "2099-02-01", endsAt: "2099-02-28" }, db);
  await assign(actor, { projectId: expired, memberId, endsAt: "2001-01-01" }, db);
  await assign(actor, { projectId: archived, memberId }, db);
  await setProjectArchived(actor, archived, true, db);
  const rows = async () => (await pool.query("select id, project_id, starts_at::text, ends_at::text from assignments where member_id = $1 order by id", [memberId])).rows;
  const initial = await rows();
  expect(initial).toHaveLength(3);
  const give = (assigned: boolean) => editDirectory(actor, { kind: "client", memberId, clientId, assigned }, db);

  await expect(give(true)).rejects.toThrow("On the Clients page");
  expect((await getDirectory(actor, db)).people.find((p) => p.id === memberId)!.clients).toEqual([]);
  await give(false);
  expect(await rows()).toEqual(initial);
  const id = await assign(actor, { projectId: current, memberId }, db);
  const before = await rows();
  await give(true);
  expect(await rows()).toEqual(before);
  const weekStart = "2026-11-23";
  const week = await saveMyWeek({ memberId }, { weekStart, version: 0, submit: true, lines: [{ date: weekStart, projectId: current, hours: 1, description: "Review" }] }, db);
  expect(week.status).toBe("submitted");
  for (let i = 0; i < 2; i++) await give(false);
  expect(await rows()).toEqual(before);
  await pool.query("delete from assignments where id = $1", [id]);
  const saved = await getMyWeek({ memberId }, weekStart, db);
  expect(saved.lines).toMatchObject([{ projectId: current, hours: 1 }]);
  expect(saved.projects).toMatchObject([{ id: current, dates: [] }]);
  expect((await getMyWeek({ memberId }, "2026-11-16", db)).projects).toEqual([]);
});
it("gives someone just added a client in one step, and takes back what it gave", async () => {
  const { db, pool } = env;
  const actor = { memberId: owner() };
  const memberId = randomUUID();
  await pool.query(`insert into members (id, org_id, name, email, title, role, status)
    values ($1, $2, 'Just added', 'just.added@kestrelvale.example', '', 'employee', 'active')`, [memberId, staff().orgId]);
  const clientId = await createClient(actor, { name: "Umucyo Hotels", code: "UMU", billable: true, aliases: [], domains: [], emailDomains: [], private: true } as Parameters<typeof createClient>[1], db);
  const give = (assigned: boolean) => giveClient(actor, { kind: "client", memberId, clientId, assigned }, db);
  await expect(give(true)).rejects.toThrow("Add a project to Umucyo Hotels first");
  const projectId = await createProject(actor, { clientId, name: "Books", code: "UMU-B", billable: true, keywords: [] }, db);
  const sees = async () => (await getDirectory(actor, db)).people.find((p) => p.id === memberId)!.clients.map((c) => c.id);
  const weekStart = "2026-11-23";
  const open = async () => (await getMyWeek({ memberId }, weekStart, db)).projects.map((p) => p.id);
  for (let i = 0; i < 2; i++) await give(true);
  expect(await sees()).toEqual([clientId]);
  expect(await open()).toEqual([projectId]);
  expect(await give(false)).toBeNull();
  expect(await sees()).toEqual([]);
  expect(await open()).toEqual([]);
  const team = env.tables.teams[0]!;
  await editDirectory(actor, { kind: "team", memberId, teamId: team.id }, db);
  await assign(actor, { projectId, teamId: team.id }, db);
  await give(true);
  expect(await give(false), "their team is still on it").toBe(team.name);
  await expect(giveClient({ memberId: staff().id }, { kind: "client", memberId, clientId, assigned: true }, db)).rejects.toThrow(AccessError);
});

it("cannot assign a week to someone becoming an admin without approval rights", async () => {
  const { db, pool } = env;
  const approverId = randomUUID();
  await pool.query(`insert into members (id, org_id, name, email, title, role, status)
    values ($1, $2, 'New lead', 'lead@example.test', '', 'approver', 'active')`, [approverId, staff().orgId]);
  const writes = await overlap({ kind: "approver", memberId: staff().id, approverId }, () =>
    setAccess({ memberId: owner() }, approverId, { firm: "statistics", teams: {}, approve: false, add: false, leave: false, export: false }, db));
  expect(writes.filter((w) => w.status === "fulfilled")).toHaveLength(1);
  expect(writes.find((w) => w.status === "rejected")?.reason).toBeInstanceOf(ValidationError);
});

it("keeps a replacement chosen while the former approver becomes an admin", async () => {
  const { db, tables } = env;
  const [former, next] = tables.members.filter((m) => m.role === "approver");
  const memberId = staff().id;
  const assign = (approverId: string) => editDirectory({ memberId: admin }, { kind: "approver", memberId, approverId }, db);
  await assign(former!.id);
  const load = store.loadOrg;
  const spy = vi.spyOn(store, "loadOrg").mockImplementationOnce(async (tx, actor) => {
    const data = await load(tx, actor);
    await assign(next!.id);
    return data;
  });
  try {
    await setAccess({ memberId: owner() }, former!.id, { firm: "everything", teams: {}, approve: true, add: false, leave: false, export: false }, db);
    const directory = await getDirectory({ memberId: owner() }, db);
    expect(directory.people.find((p) => p.id === memberId)?.approverId).toBe(next!.id);
  } finally {
    spy.mockRestore();
  }
});
