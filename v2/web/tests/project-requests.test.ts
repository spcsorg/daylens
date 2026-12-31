import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { getMyWeek } from "@/lib/data/my-week";
import { askForProject, decideProject, myProjectRequest, projectInbox, waitingProjects } from "@/lib/data/project-requests";
import { seededDatabase } from "./db";

let env: Awaited<ReturnType<typeof seededDatabase>>;
const who = (name: string) => ({ memberId: env.tables.members.find(m => m.name === name)!.id });
const staff = () => who("Grace Mukamana");
const lead = () => who("Patrick Mugisha");
const owner = () => who("Paul Mwangi");
const weekStart = "2031-02-10";
const reason = "Quarterly stock count";
const hidden = randomUUID();
const other = randomUUID();

beforeAll(async () => {
  env = await seededDatabase();
  const org = env.tables.orgs[0]!.id;
  const client = randomUUID();
  await env.pool.query("insert into clients (id,org_id,name,code,aliases,domains,billable,private) values ($1,$2,'Fern Studio','FST','{}','{}',true,true)", [client, org]);
  await env.pool.query("insert into projects (id,org_id,client_id,name,code,keywords,billable) values ($1,$2,$3,'Draft accounts','FST-A','{}',true)", [hidden, org, client]);
  await env.pool.query("insert into orgs (id,name,short_name,domains,policy,retention) values ($1,'Other','Other','{}','{}','{}')", [other]);
  await env.pool.query("insert into members (id,org_id,name,email,title,role,status) values ($1,$2,'Other owner','owner@example.com','','owner','active')", [other, other]);
});
afterAll(async () => {
  await env.pool.end();
  await env.drop();
});

it("escalates the original request without exposing private choices or accepting another reviewer", async () => {
  const { db } = env;
  const ask = () => askForProject(staff(), { weekStart, reason }, db);
  await ask();
  await ask();
  const inbox = await projectInbox(lead(), db);
  expect(inbox.requests).toHaveLength(1);
  expect(JSON.stringify(inbox)).not.toMatch(/Fern Studio|Draft accounts/);
  const id = inbox.requests[0]!.id;
  expect(await waitingProjects(lead(), db)).toBe(1);
  expect(await myProjectRequest(staff(), weekStart, db)).toMatchObject({ with: "Patrick Mugisha" });
  expect((await projectInbox({ memberId: other }, db)).requests).toEqual([]);
  const grant = { id, action: "assign", projectId: hidden };
  for (const viewer of [staff(), lead(), { memberId: other }, owner()]) {
    await expect(decideProject(viewer, grant, db)).rejects.toThrow("This request is unavailable.");
  }
  await expect(decideProject(lead(), { ...grant, projectId: randomUUID() }, db)).rejects.toThrow("This request is unavailable.");
  await decideProject(lead(), { id, action: "forward" }, db);
  expect(await waitingProjects(lead(), db)).toBe(0);
  expect(await waitingProjects(owner(), db)).toBe(1);
  expect((await projectInbox(lead(), db)).requests).toEqual([]);
  expect((await projectInbox(owner(), db)).requests).toMatchObject([{ id, reason }]);
  expect(await myProjectRequest(staff(), weekStart, db)).toMatchObject({ with: "Paul Mwangi" });
  await decideProject(owner(), grant, db);
  await expect(decideProject(owner(), grant, db)).rejects.toThrow("This request is unavailable.");
  const assigned = (await getMyWeek(staff(), weekStart, db)).projects.find(p => p.id === hidden);
  expect(assigned?.dates).toHaveLength(7);
  expect((await getMyWeek(staff(), "2031-02-17", db)).projects.map(p => p.id)).not.toContain(hidden);
  expect((await getMyWeek(lead(), weekStart, db)).projects.map(p => p.id)).not.toContain(hidden);
});

it("does not let a named reviewer grant their own private assignment", async () => {
  const { db, pool } = env;
  const date = "2031-03-03";
  await pool.query("insert into assignments (org_id,member_id,project_id) values ($1,$2,$3)", [env.tables.orgs[0]!.id, lead().memberId, hidden]);
  await askForProject(staff(), { weekStart: date, reason }, db);
  const inbox = await projectInbox(lead(), db);
  expect(JSON.stringify(inbox)).not.toMatch(/Fern Studio|Draft accounts/);
  const id = inbox.requests[0]!.id;
  await expect(decideProject(lead(), { id, action: "assign", projectId: hidden }, db)).rejects.toThrow("This request is unavailable.");
  await decideProject(lead(), { id, action: "decline" }, db);
  expect(await myProjectRequest(staff(), date, db)).toEqual({ status: "declined" });
  expect(JSON.stringify(await getMyWeek(staff(), date, db))).not.toMatch(/Fern Studio|Draft accounts/);
});

it("checks project access at decision time and assigns only the requested week", async () => {
  const { db, pool } = env;
  const org = env.tables.orgs[0]!.id;
  const client = randomUUID();
  const project = randomUUID();
  const date = "2031-03-10";
  await pool.query("insert into clients (id,org_id,name,code,aliases,domains,billable) values ($1,$2,'Rain Books','RAB','{}','{}',true)", [client, org]);
  await pool.query("insert into projects (id,org_id,client_id,name,code,keywords,billable) values ($1,$2,$3,'Inventory','RAB-A','{}',true)", [project, org, client]);
  await pool.query("insert into client_assignments (org_id,member_id,client_id) values ($1,$2,$3)", [org, lead().memberId, client]);
  await askForProject(staff(), { weekStart: date, reason }, db);
  const review = () => projectInbox(lead(), db);
  const id = (await review()).requests[0]!.id;
  const assign = () => decideProject(lead(), { id, action: "assign", projectId: project }, db);
  expect((await review()).projects.map(p => p.id)).not.toContain(project);
  await expect(assign()).rejects.toThrow("This request is unavailable.");
  await pool.query("insert into assignments (org_id,member_id,project_id) values ($1,$2,$3)", [org, lead().memberId, project]);
  expect((await review()).projects.map(p => p.id)).toContain(project);
  await pool.query("update assignments set ends_at='2020-01-01' where project_id=$1", [project]);
  await expect(assign()).rejects.toThrow("This request is unavailable.");
  await pool.query("update assignments set ends_at=null where project_id=$1", [project]);
  await pool.query("update projects set archived_at=now() where id=$1", [project]);
  await expect(assign()).rejects.toThrow("This request is unavailable.");
  await pool.query("update projects set archived_at=null where id=$1", [project]);
  await assign();
  expect((await getMyWeek(staff(), date, db)).projects.find(p => p.id === project)?.dates).toHaveLength(7);
  expect((await getMyWeek(staff(), "2031-03-17", db)).projects.map(p => p.id)).not.toContain(project);
});

it("checks the current reporting line again, and a refusal reveals no catalogue data", async () => {
  const { db, pool } = env;
  const date = "2031-02-17";
  await askForProject(staff(), { weekStart: date, reason }, db);
  const { requests, projects } = await projectInbox(lead(), db);
  const id = requests[0]!.id;
  await pool.query("update members set approver_id = null where id = $1", [staff().memberId]);
  await expect(decideProject(lead(), { id, action: "assign", projectId: projects[0]!.id }, db)).rejects.toThrow("This request is unavailable.");
  await decideProject(owner(), { id, action: "decline" }, db);
  expect(await myProjectRequest(staff(), date, db)).toEqual({ status: "declined" });
  await pool.query("update members set approver_id = $1 where id = $2", [lead().memberId, staff().memberId]);
});

it("a team lead needs full team access and a current project even after opening the request", async () => {
  const { db, pool } = env;
  const org = env.tables.orgs[0]!.id;
  const admin = { memberId: randomUUID() };
  const team = randomUUID();
  const department = env.tables.teams[0]!.id;
  const projectId = env.tables.projects.find(p => p.billable)!.id;
  await pool.query("insert into members (id,org_id,name,email,title,role,status,can_approve) values ($1,$2,'Dana Gray','dana@example.com','','admin','active',true)", [admin.memberId, org]);
  await pool.query("insert into teams (id,org_id,name,lead_id,department_id) values ($1,$2,'Fieldwork',$3,$4)", [team, org, admin.memberId, department]);
  await pool.query("insert into team_members (org_id,member_id,team_id) values ($1,$2,$3),($1,$4,$5)", [org, staff().memberId, team, admin.memberId, department]);
  await pool.query("insert into assignments (org_id,team_id,project_id) values ($1,$2,$3)", [org, department, projectId]);
  await pool.query("insert into access_grants (org_id,member_id,team_id,level) values ($1,$2,$3,'everything')", [org, admin.memberId, team]);
  await askForProject(staff(), { weekStart: "2031-03-24", reason }, db);
  expect(await waitingProjects(admin, db)).toBe(0);
  await pool.query("update members set approver_id = null where id = $1", [staff().memberId]);
  try {
    const inbox = await projectInbox(admin, db);
    expect(inbox.projects.map(p => p.id)).toContain(projectId);
    const id = inbox.requests[0]!.id;
    await pool.query("delete from access_grants where member_id=$1", [admin.memberId]);
    expect(await waitingProjects(admin, db)).toBe(0);
    await expect(decideProject(admin, { id, action: "assign", projectId }, db)).rejects.toThrow("This request is unavailable.");
    await decideProject(owner(), { id, action: "decline" }, db);
  } finally {
    await pool.query("update members set approver_id = $1 where id = $2", [lead().memberId, staff().memberId]);
  }
});
