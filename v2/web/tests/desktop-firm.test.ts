import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { GET as getOne, POST as post } from "@/app/api/desktop/firm/[page]/route";
import { GET as getFirm } from "@/app/api/desktop/firm/route";
import { getCatalog, getDirectory, getPeople, getPerson, getSettings, getTimesheetReview, getTimesheets, setAccess, setFirmAi, updatePolicy, ValidationError } from "@/lib/data";
import { AccessError } from "@/lib/data/access";
import { getMyWeek } from "@/lib/data/my-week";
import { getReports } from "@/lib/data/reports";
import { approveTimesheets, rejectTimesheet, reopenTimesheet } from "@/lib/data/review";
import { appDb } from "@/lib/db/client";
import { loadWaiting } from "@/lib/db/store";
import type { FirmAi, Role } from "@/lib/domain/model";
import { authenticateDesktop } from "@/lib/work-email";
import { NOW, seededDatabase } from "./db";

vi.mock("@/lib/work-email", () => ({ authenticateDesktop: vi.fn() }));
vi.mock("@/lib/db/client", async (original) => ({ ...(await original<typeof import("@/lib/db/client")>()), appDb: vi.fn() }));

vi.mock("@/lib/data/review", async (original) => {
  const review = await original<typeof import("@/lib/data/review")>();
  return { ...review, approveTimesheets: vi.fn(review.approveTimesheets), rejectTimesheet: vi.fn(review.rejectTimesheet), reopenTimesheet: vi.fn(review.reopenTimesheet) };
});
vi.mock("@/lib/db/store", async (original) => {
  const store = await original<typeof import("@/lib/db/store")>();
  return { ...store, loadWaiting: vi.fn(store.loadWaiting) };
});

const owner = "Paul Mwangi", teamAdmin = "Diane Ingabire", approver = "Patrick Mugisha", employee = "Grace Mukamana", outsider = "Mercy Atieno";
const week = { from: "2026-11-16", to: "2026-11-22" };
const thisWeek = "2026-11-23";
let env: Awaited<ReturnType<typeof seededDatabase>>;
const member = (name: string) => env.tables.members.find((m) => m.name === name)!;
const as = (name: string) => ({ memberId: member(name).id });
const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
let headers: Record<string, string>;

function signIn(name: string) {
  const { id: memberId, orgId, email, role } = member(name);
  vi.mocked(authenticateDesktop).mockResolvedValue({ status: 200, member: { memberId, orgId, name, email, role: role as Role, orgName: env.tables.orgs[0]!.name } });
  headers = { "X-Daylens-Org": orgId, "X-Daylens-Member": memberId };
}

async function answer(response: Response, status: number) {
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(status);
  expect(response.headers.get("cache-control")).toBe("no-store");
  return body;
}

const url = (page: string, query: Record<string, string> = {}) => `https://work.example.com/api/desktop/firm${page && "/" + page}?${new URLSearchParams(query)}`;
const firm = async (status = 200) => answer(await getFirm(new Request(url(""), { headers })), status);
const read = async (page: string, query?: Record<string, string>, status = 200) =>
  answer(await getOne(new Request(url(page, query), { headers }), { params: Promise.resolve({ page }) }), status);
const write = async (action: string, body: unknown, status = 200) =>
  answer(await post(new Request(url(action), { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) }), { params: Promise.resolve({ page: action }) }), status);

beforeAll(async () => {
  env = await seededDatabase();
});
beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(NOW);
  vi.mocked(appDb).mockReturnValue(env.db);
  signIn(owner);
});
afterAll(async () => {
  vi.restoreAllMocks();
  await env.pool.end();
  await env.drop();
});

it("lists only the pages each person may open, with how many weeks wait for them", async () => {
  const everything = ["my-week", "approvals", "clients", "people", "reports", "directory"];
  const all = await firm();
  expect(all).toMatchObject({ pages: everything, chat: false, timeZone: "Africa/Kigali", me: { member: { name: owner, scope: null } } });
  const submitted = env.tables.timesheets.filter((s) => s.status === "submitted");
  expect(submitted.length).toBeGreaterThan(0);
  expect(all.waiting).toBe(submitted.length);

  signIn(teamAdmin);
  expect((await firm()).me.member.scope).not.toBeNull();

  signIn(approver);
  const named = new Set(env.tables.members.filter((m) => m.approverId === member(approver).id).map((m) => m.id));
  expect(await firm()).toEqual({
    pages: ["my-week", "approvals"], waiting: submitted.filter((s) => named.has(s.memberId)).length, chat: false, ai: null, me: null, timeZone: "Africa/Kigali",
  });

  vi.mocked(loadWaiting).mockRejectedValueOnce(new Error("no count"));
  expect(await firm()).toMatchObject({ pages: ["my-week", "approvals"], waiting: null });

  signIn(employee);
  expect(await firm()).toEqual({ pages: ["my-week"], waiting: 0, chat: false, ai: null, me: null, timeZone: null });
});

it("tells everyone in the firm which AI its owner picked, and only the owner can pick", async () => {
  const seen = async (name: string) => { signIn(name); return (await firm()).ai; };
  const everyone = [owner, teamAdmin, approver, employee];
  for (const name of [teamAdmin, approver, employee]) await expect(setFirmAi(as(name), "claude", env.db)).rejects.toThrow(AccessError);
  await expect(setFirmAi(as(owner), "other" as FirmAi, env.db)).rejects.toThrow(ValidationError);
  for (const name of everyone) expect(await seen(name)).toBe(null);

  await setFirmAi(as(owner), "claude", env.db);
  for (const name of everyone) expect(await seen(name)).toBe("claude");
  // Saving the rest of the policy, even from a page opened before the choice, leaves it alone.
  await updatePolicy(as(owner), env.tables.orgs[0]!.policy, env.db);
  await updatePolicy(as(owner), { ...env.tables.orgs[0]!.policy, leaveTypes: ["Annual leave"] }, env.db);
  expect(await seen(employee)).toBe("claude");
  await updatePolicy(as(owner), env.tables.orgs[0]!.policy, env.db);

  await setFirmAi(as(owner), "codex", env.db);
  await setFirmAi(as(owner), "codex", env.db);
  await setFirmAi(as(owner), null, env.db);
  expect(await seen(employee)).toBe(null);
  const { rows } = await env.pool.query("select detail from audit_log where action = 'org.ai_changed' order by at, id");
  expect(rows.map((r) => r.detail).sort()).toEqual(["Claude to Codex", "Codex to none", "none to Claude"]);
  expect((await getSettings(as(owner), env.db)).policy).toEqual(env.tables.orgs[0]!.policy);
});

it("gives each page the same data as the web page", async () => {
  const s = as(owner), { db } = env, date = week.from;
  const person = member(employee).id;
  const sheet = env.tables.timesheets.find((x) => x.status === "submitted")!.id;
  const client = env.tables.clients[0]!.id;
  const pairs: [string, Record<string, string>, unknown][] = [
    ["my-week", { date }, await getMyWeek(s, date, db)],
    ["approvals", { date }, await getTimesheets(s, { weekStart: date }, db)],
    ["approval", { id: sheet }, await getTimesheetReview(s, sheet, db)],
    ["clients", { date }, await getCatalog(s, week, db)],
    ["people", { date, client }, await getPeople(s, { ...week, clientId: client }, db)],
    ["person", { id: person, date, range: "week" }, await getPerson(s, { ...week, memberId: person }, db)],
    ["reports", { date }, await getReports(s, { weekStart: date }, db, NOW)],
    ["reports", { date, client: "unattributed" }, await getReports(s, { weekStart: date, clientId: "unattributed" }, db, NOW)],
    ["directory", {}, await getDirectory(s, db)],
  ];
  for (const [page, query, data] of pairs) expect((await read(page, query)).data, page).toEqual(plain(data));
  expect((await read("people", { date: "2026-11-18" })).period).toMatchObject({ ...week, current: false, later: thisWeek });
  expect((await read("person", { id: person })).period).toMatchObject({ kind: "day", from: "2026-11-27" });
});

it("opens nothing past someone's rights", async () => {
  const person = member(outsider).id;
  const pages = ["approvals", "clients", "people", "reports", "directory"];
  signIn(employee);
  for (const page of pages) expect((await read(page, {}, 403)).error, page).toBe("refused");
  await read("person", { id: person }, 403);
  expect((await read("my-week")).data.name).toBe(employee);

  signIn(approver);
  for (const page of pages.slice(1)) await read(page, {}, 403);
  await read("person", { id: person }, 403);

  signIn(teamAdmin);
  const teams = new Set((await firm()).me.teams.map((t: { id: string }) => t.id));
  const theirs = new Set(env.tables.teamMembers.filter((r) => teams.has(r.teamId)).map((r) => r.memberId));
  const other = env.tables.members.find((m) => !theirs.has(m.id) && m.status === "active")!;
  await read("person", { id: other.id }, 403);
  const shown = (await read("people")).data as { id?: string; name: string }[];
  expect(shown.length).toBeGreaterThan(0);
  expect(shown.map((r) => r.name)).not.toContain(other.name);
});

it("gives someone who sees only totals no person, hour or timesheet", async () => {
  const give = (firm: "statistics" | null) => setAccess(as(owner), member(outsider).id, { firm, teams: {}, leave: false, approve: false, export: false, add: false }, env.db);
  await give("statistics");
  signIn(outsider);
  expect(await firm()).toMatchObject({ pages: ["my-week", "clients"], waiting: 0, me: { sees: { people: false, totals: true }, clients: [], projects: [] } });
  for (const page of ["approvals", "people", "reports", "directory"]) await read(page, {}, 403);
  await read("person", { id: member(employee).id }, 403);
  await read("approval", { id: env.tables.timesheets[0]!.id }, 403);
  expect((await read("clients")).data).toMatchObject({ canEdit: false, showsHours: false, assignable: { teams: [], members: [] } });
  await give(null);
});

it("refuses a review before it reaches the timesheet, from anyone without Approvals", async () => {
  const sheet = { id: env.tables.timesheets.find((x) => x.status === "submitted")!.id, version: 1 };
  await setAccess(as(owner), member(outsider).id, { firm: "everything", teams: {}, leave: true, approve: false, export: true, add: true }, env.db);
  const writers = [approveTimesheets, rejectTimesheet, reopenTimesheet].map((f) => vi.mocked(f));
  for (const w of writers) w.mockClear();
  for (const name of [employee, outsider]) {
    signIn(name);
    for (const [action, body] of [["approve", { sheets: [sheet] }], ["send-back", { sheet, comment: "No" }], ["reopen", { sheet, reason: "No" }]] as const) {
      expect(await write(action, body, 403)).toEqual({ error: "refused", message: "You don’t have access to this page" });
    }
  }
  for (const w of writers) expect(w).not.toHaveBeenCalled();
  await setAccess(as(owner), member(outsider).id, { firm: null, teams: {}, leave: false, approve: false, export: false, add: false }, env.db);
});

it("follows a change to someone's rights on the next request", async () => {
  const give = (approve: boolean) => setAccess(as(owner), member(outsider).id, { firm: "everything", teams: {}, leave: false, approve, export: false, add: false }, env.db);
  await give(false);
  signIn(outsider);
  expect((await firm()).pages).not.toContain("approvals");
  await read("approvals", {}, 403);
  await give(true);
  expect((await firm()).pages).toContain("approvals");
  await read("approvals");
  await setAccess(as(owner), member(outsider).id, { firm: null, teams: {}, leave: false, approve: false, export: false, add: false }, env.db);
  expect((await firm()).pages).toEqual(["my-week"]);
});

it("saves a person's own week and says why when it can't", async () => {
  signIn(employee);
  const { data } = await read("my-week", { date: "2026-10-05" });
  const project = data.projects.find((p: { dates: string[] }) => p.dates.includes("2026-10-05"));
  const input = { weekStart: "2026-10-05", version: data.version, submit: false, lines: [{ date: "2026-10-05", projectId: project.id, hours: 1.5, description: "Checked figures" }] };
  const saved = await write("my-week", input);
  expect(saved.data).toMatchObject({ status: "draft", lines: input.lines });
  expect(await write("my-week", input, 400)).toMatchObject({ error: "refused", message: "This week changed since you opened it. Reload before saving." });
  expect(await getMyWeek(as(employee), "2026-10-05", env.db)).toMatchObject({ version: saved.data.version, lines: input.lines });
});

it("approves, reopens and sends back only the version that was shown, and only for a reviewer", async () => {
  const waiting = env.tables.timesheets.find((x) => x.status === "submitted")!;
  const shown = async () => {
    const [row] = (await env.pool.query("select id, version, status from timesheets where id = $1", [waiting.id])).rows;
    return { sheet: { id: row.id, version: row.version }, status: row.status };
  };
  const before = await shown();
  signIn(employee);
  await write("approve", { sheets: [before.sheet] }, 403);
  expect(await shown()).toEqual(before);

  signIn(owner);
  expect((await write("approve", { sheets: [{ ...before.sheet, version: before.sheet.version + 1 }] }, 400)).message).toContain("changed since you opened it");
  expect(await write("approve", { sheets: [before.sheet] })).toEqual({ data: { count: 1 } });
  expect((await shown()).status).toBe("approved");
  expect((await write("reopen", { sheet: (await shown()).sheet, reason: " " }, 400)).fields).toHaveProperty("reason");
  await write("reopen", { sheet: (await shown()).sheet, reason: "Wrong project" });
  await write("send-back", { sheet: (await shown()).sheet, comment: "Split the call out" });
  expect((await shown()).status).toBe("rejected");
});

it("refuses a wrong account, an unknown page and anything it can't read", async () => {
  const right = headers;
  for (const wrong of [{ ...right, "X-Daylens-Member": randomUUID() }, { ...right, "X-Daylens-Org": randomUUID() }, { "X-Daylens-Org": right["X-Daylens-Org"]! }, {}]) {
    headers = wrong as Record<string, string>;
    for (const denied of [await firm(403), await read("my-week", {}, 403), await write("approve", { sheets: [] }, 403)]) expect(denied).toEqual({ error: "denied" });
  }
  for (const status of [401, 403, 503] as const) {
    vi.mocked(authenticateDesktop).mockResolvedValueOnce({ status });
    expect(await firm(status)).toEqual({ error: "denied" });
  }
  signIn(owner);
  for (const page of ["settings", "constructor", "__proto__"]) {
    await read(page, {}, 404);
    await write(page, {}, 404);
  }
  await read("people", { team: "x' or 1=1" }, 400);
  await read("people", { client: "unattributed" }, 400);
  await read("people", { date: "2026-02-31" }, 400);
  await read("person", {}, 400);
  for (const body of ["{", "[]", "null", JSON.stringify({ sheets: [{ id: "x", version: 1 }] })]) expect(await write("approve", body, 400)).toEqual({ error: "invalid" });
  expect((await write("approve", {}, 400)).message).toBe("Pick the timesheets to approve.");
});

it("says only that it couldn't answer when the database fails", async () => {
  vi.mocked(appDb).mockReturnValue({ transaction: async () => { throw new Error("secret detail"); } } as never);
  expect(await firm(503)).toEqual({ error: "unavailable" });
});

it("keeps a person's selected folders across devices without giving them any new access", async () => {
  signIn(employee);
  const { tables, db, pool } = env;
  const { memberId } = as(employee);
  const departments = tables.teams.filter((t) => !t.leadId && tables.teamMembers.some((m) => m.memberId === memberId && m.teamId === t.id));
  const { data } = await read("folders");
  expect(data.departments).toEqual(departments.map(({ id, name }) => ({ id, name })));
  const initial = await getMyWeek({ memberId }, thisWeek, db);
  const pick = initial.projects.findLast((p) => p.clientId !== initial.projects[0]!.clientId)!;
  const selected = { departmentId: departments[0]!.id, clientIds: [pick.clientId] };
  const hidden = tables.clients.find((c) => !data.clients.some((a: { id: string }) => a.id === c.id))!;
  expect(hidden).toBeDefined();
  for (const bad of [{ clientIds: [hidden.id] }, { clientIds: [pick.clientId, pick.clientId] },
    { departmentId: tables.teams.find((t) => !departments.includes(t))!.id }, { memberId: as(owner).memberId }]) {
    await write("folders", { ...selected, ...bad }, 400);
  }
  await write("folders", selected);
  await write("folders", selected);
  expect((await read("folders")).data.selected).toEqual(selected);
  const next = await getMyWeek({ memberId }, thisWeek, db);
  expect(next.projects[0]!.clientId).toBe(pick.clientId);
  expect(next.projects.map((p) => p.id).sort()).toEqual(initial.projects.map((p) => p.id).sort());
  expect(next.lines).toEqual(initial.lines);
  await read("people", {}, 403);
  signIn(owner);
  expect((await read("folders")).data.selected).toEqual({ departmentId: null, clientIds: [] });
  signIn(employee);
  const other = headers["X-Daylens-Member"];
  headers["X-Daylens-Member"] = as(owner).memberId;
  await read("folders", {}, 403);
  headers["X-Daylens-Member"] = other!;
  await pool.query("update clients set archived_at = now() where id = $1", [pick.clientId]);
  try {
    expect((await read("folders")).data.selected.clientIds).toEqual([]);
    await write("folders", selected, 400);
  } finally {
    await pool.query("update clients set archived_at = null where id = $1", [pick.clientId]);
    await pool.query("delete from folder_choices where member_id = $1", [memberId]);
  }
});

it("clears a former department without losing clients still assigned directly", async () => {
  signIn(employee);
  const { memberId } = as(employee);
  const { orgId } = member(employee);
  const { teamId } = env.tables.teamMembers.find((x) => x.memberId === memberId)!;
  const { clientId } = env.tables.clientAssignments.find((x) => x.memberId === memberId)!;
  await write("folders", { departmentId: teamId, clientIds: [clientId] });
  const values = [orgId, memberId, teamId];
  await env.pool.query("delete from team_members where org_id = $1 and member_id = $2 and team_id = $3", values);
  try {
    expect((await read("folders")).data.selected).toEqual({ departmentId: null, clientIds: [clientId] });
    await write("folders", { departmentId: teamId, clientIds: [clientId] }, 400);
  } finally {
    await env.pool.query("insert into team_members (org_id, member_id, team_id) values ($1, $2, $3)", values);
    await env.pool.query("delete from folder_choices where member_id = $1", [memberId]);
  }
});
