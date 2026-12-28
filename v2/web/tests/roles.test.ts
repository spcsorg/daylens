import { appendFileSync } from "node:fs";
import { isValidElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import * as pagesOf from "./role-pages";
import * as data from "@/lib/data";
import { allowClaude, disconnectClaude, getClaude } from "@/lib/data/claude";
import { getClientOptions, getClientSummary } from "@/lib/data/client-summary";
import { editDirectory } from "@/lib/data/directory";
import { getMyWeek, saveMyWeek } from "@/lib/data/my-week";
import { getPhotos, getPhoto } from "@/lib/data/photos";
import { getReportPage, getReports, logReportAsk } from "@/lib/data/reports";
import { getMySummary } from "@/lib/data/summaries";
import { approveWaiting, discardWaiting, getWaiting, listClients, listTeams, sendClients } from "@/lib/data/waiting";
import { appDb, type Db } from "@/lib/db/client";
import { getFirm, readFirmPage, writeFirm } from "@/lib/desktop-firm";
import { desktopSync } from "@/lib/desktop-sync";
import { answer } from "@/lib/mcp";
import { GET as exportTable } from "@/app/export/[table]/route";
import { GET as exportReport } from "@/app/(admin)/reports/export/route";
import { GET as photo } from "@/app/photos/[id]/route";
import { makeFirmAdmin, NOW, seededDatabase } from "./db";

const signedIn = vi.hoisted(() => ({ memberId: "" }));
vi.mock("@/lib/auth", async (original) => ({ ...(await original<object>()), currentSession: async () => ({ ...signedIn }), currentOperator: async () => null }));
vi.mock("@/lib/db/client", async (original) => ({ ...(await original<object>()), appDb: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => { throw new Error("to " + to); }, notFound: () => { throw new Error("not found"); },
  usePathname: () => "/", useRouter: () => ({ push() {}, replace() {}, refresh() {}, prefetch() {} }), useSearchParams: () => new URLSearchParams(),
}));

type Env = Awaited<ReturnType<typeof seededDatabase>>;
const OUT = process.env.ROLES_OUT ?? "/tmp/roles.jsonl";
const say = (x: object) => appendFileSync(OUT, JSON.stringify(x) + "\n");
const WEEK = { from: "2026-11-16", to: "2026-11-22" };
const HIDDEN = "Hollow Reed Trust", LEAVE = "Zebra leave", OTHER = "Olga Otherfirm";
const HIDDEN_ID = "00000000-0000-4000-8000-0000000000c1", HIDDEN_PROJECT = "00000000-0000-4000-8000-0000000000d1", OTHER_ID = "00000000-0000-4000-8000-0000000000a1", OTHER_ORG = "00000000-0000-4000-8000-0000000000f1";

/** One person per role, picked the same way in every copy of the sample firm. */
function castOf(env: Env) {
  const t = env.tables;
  const m = (name: string) => t.members.find((x) => x.name === name)!.id;
  const team = (name: string) => t.teams.find((x) => x.name === name)!.id;
  const inTeam = (name: string) => t.teamMembers.filter((r) => r.teamId === team(name)).map((r) => r.memberId);
  const staff = (name: string) => inTeam(name).filter((id) => t.members.find((x) => x.id === id)!.role === "employee");
  const ops = staff("Operations"), adv = staff("Advisory"), acc = staff("Accounting").filter((x) => x !== m("Grace Mukamana"));
  const spare = [...ops, ...adv.slice(3), ...acc.slice(5)];
  const approvers = t.members.filter((x) => x.role === "approver" && x.id !== m("Patrick Mugisha"));
  const roles: Record<string, string> = {
    owner: m("Paul Mwangi"), firmAdmin: spare[0]!, teamAdmin: m("Diane Ingabire"), plainAdmin: spare[1]!, stats: spare[2]!, statsLeave: spare[3]!, statsAdd: spare[4]!,
    lead: m("Patrick Mugisha"), approver: approvers[0]!.id, employee: m("Grace Mukamana"), noTeams: spare[5]!, formerStaff: spare[6]!, formerAdmin: spare[7]!, otherFirm: OTHER_ID,
  };
  return { roles, team, inTeam, picked: acc.slice(0, 2), adv, org: t.orgs[0]!.id };
}

async function arrange(env: Env) {
  const { roles: r, team, picked, adv, inTeam, org } = castOf(env);
  const q = (text: string, values: unknown[] = []) => env.pool.query(text, values);
  await q("insert into orgs (id, name, short_name, domains, policy, retention, setup) select $1, 'Other Firm', 'Other', '{other.example}', policy, retention, setup from orgs where id = $2", [OTHER_ORG, org]);
  await q("insert into members (id, org_id, email, name, title, role, status) values ($1, $2, 'olga@other.example', $3, '', 'owner', 'active')", [OTHER_ID, OTHER_ORG, OTHER]);
  await makeFirmAdmin(env.pool, r.firmAdmin!);
  await makeFirmAdmin(env.pool, r.formerAdmin!);
  const admin = async (id: string, level: string, teamId: string | null) => {
    await q("update members set role = 'admin' where id = $1", [id]);
    await q("insert into access_grants (org_id, member_id, team_id, level) values ($1, $2, $3, $4)", [org, id, teamId, level]);
  };
  await admin(r.plainAdmin!, "everything", team("Advisory"));
  await admin(r.stats!, "statistics", null);
  await admin(r.statsLeave!, "statistics", team("Advisory"));
  await admin(r.statsAdd!, "statistics", null);
  await q("update members set can_leave = true where id = $1", [r.statsLeave]);
  await q("update members set can_add = true where id = $1", [r.statsAdd]);
  await q("update members set role = 'admin' where id = $1", [r.noTeams]);
  await q("update members set status = 'deactivated' where id = any($1)", [[r.formerStaff, r.formerAdmin]]);
  // Private, and only one person in Advisory is on it.
  await q("insert into clients (id, org_id, name, code, aliases, domains, billable, private) values ($1, $2, $3, 'HRT', '{}', '{}', true, true)", [HIDDEN_ID, org, HIDDEN]);
  await q("insert into projects (id, org_id, client_id, name, code, keywords, billable) values ($1, $2, $3, 'Hollow Reed project', 'HRT-1', '{}', true)", [HIDDEN_PROJECT, org, HIDDEN_ID]);
  await q("insert into assignments (org_id, project_id, member_id) values ($1, $2, $3)", [org, HIDDEN_PROJECT, adv[0]]);
  await q("insert into daily_rollups (org_id, member_id, date, project_id, seconds, billable_seconds, core_seconds, idle_seconds) values ($1, $2, '2026-11-18', $3, 3600, 3600, 3600, 0)", [org, adv[0], HIDDEN_PROJECT]);
  await q("insert into audit_log (org_id, actor_id, action, target, detail) values ($1, $2, 'client.created', $3, 'private on')", [org, r.owner, "client:" + HIDDEN_ID]);
  for (const name of ["Accounting", "Tax", "Advisory", "Operations"]) {
    const who = inTeam(name).filter((x) => x !== r.formerStaff && x !== r.formerAdmin).at(-1);
    await q("insert into leave (org_id, member_id, type, starts_on, ends_on) values ($1, $2, $3, '2026-11-19', '2026-11-19')", [org, who, LEAVE]);
    await q("insert into audit_log (org_id, actor_id, action, target, detail) values ($1, $2, 'leave.recorded', $3, $4)", [org, r.owner, "member:" + who + "/leave:00000000-0000-4000-8000-0000000000e1", LEAVE + ", 2026-11-19 to 2026-11-19"]);
  }
  await data.startTeam({ memberId: r.lead! }, "Night shift", env.db);
  for (const id of picked) await data.pickPerson({ memberId: r.lead! }, id, true, env.db);
}

/** Whose days each role may see in full, worked out here from the rules and not from the app's own code. */
function allowed(env: Env, role: string): string[] {
  const c = castOf(env);
  const all = env.tables.members.map((x) => x.id);
  return { owner: all, firmAdmin: all, teamAdmin: [...c.inTeam("Accounting"), ...c.inTeam("Tax")], plainAdmin: c.inTeam("Advisory"), lead: c.picked }[role] ?? [];
}

/** Every string in a value, with where it was. Looks inside React elements at the props the browser would be sent. */
function strings(x: unknown, at = "", out: [string, string][] = [], seen = new Set<unknown>()): [string, string][] {
  if (typeof x === "string") out.push([at, x]);
  else if (Buffer.isBuffer(x)) out.push([at, "bytes"]);
  else if (x && typeof x === "object" && !seen.has(x)) {
    seen.add(x);
    if (isValidElement(x)) return strings(x.props, at + "<>", out, seen);
    if (x instanceof Map || x instanceof Set) return strings([...x], at, out, seen);
    for (const [k, v] of Object.entries(x)) {
      const key = Array.isArray(x) ? "[]" : /^[\da-f]{8}-/.test(k) ? "{id}" : "." + k;
      if (key === "{id}") out.push([at + "{key}", k]);
      strings(v, at + key, out, seen);
    }
  }
  return out;
}

let env: Env;
beforeAll(async () => {
  vi.stubEnv("DAYLENS_DEV_SIGN_IN", "1");
  vi.stubEnv("DAYLENS_WEB_URL", "https://work.example");
  env = await seededDatabase();
  vi.mocked(appDb).mockReturnValue(env.db);
  await arrange(env);
});
afterAll(async () => { await env.pool.end(); await env.drop(); });

const refusal = (e: unknown) => {
  const x = e as Error & { cause?: Error };
  return (x.constructor.name + ": " + (x.message ?? "")).slice(0, 160) + (x.cause ? " | " + String(x.cause.message).slice(0, 160) : "");
};

it("reads", async () => {
  const { roles, team, org } = castOf(env);
  const people = new Map(env.tables.members.map((x) => [x.id, x.name]));
  const { rows: sheets } = await env.pool.query("select id, member_id, status from timesheets where org_id = $1 and week_start = $2", [org, WEEK.from]);
  const { rows: named } = await env.pool.query("select id, approver_id from members where approver_id is not null");
  const { rows: hours } = await env.pool.query("select member_id, sum(seconds)::float8 as seconds from daily_rollups where org_id = $1 and date between $2 and $3 group by 1", [org, WEEK.from, WEEK.to]);
  const total = (ids: string[]) => Math.round(hours.filter((h) => ids.includes(h.member_id)).reduce((a, h) => a + h.seconds, 0));
  let answered = 0, refused = 0;

  for (const [role, memberId] of Object.entries(roles)) {
    signedIn.memberId = memberId;
    const s = { memberId };
    const full = allowed(env, role);
    const mine = new Set([memberId, ...full]);
    const reviews = new Set(named.filter((x) => x.approver_id === memberId).map((x) => x.id as string));
    const bad = new Map([...people].filter(([id]) => !mine.has(id)));
    const names = new Map([...bad].map(([id, n]) => [n, id]));
    async function look(call: string, run: () => unknown, sum?: (x: never) => number) {
      let out: unknown;
      try { out = await run(); } catch (e) { refused++; return say({ kind: "refused", role, call, why: refusal(e) }); }
      answered++;
      const found = new Map<string, Set<string>>();
      const note = (what: string, who: string) => found.set(what, (found.get(what) ?? new Set()).add(who));
      for (const [at, text] of strings(out)) {
        for (const [id, name] of bad) if (text.includes(id) || text.includes(name)) note(reviews.has(id) ? "named-approver " + at : at, name);
        if (role === "otherFirm") for (const [n] of names) if (text.includes(n)) note("OTHER FIRM " + at, n);
        if (text.includes(HIDDEN) || text.includes(HIDDEN_ID) || text.includes("Hollow Reed project")) note("PRIVATE CLIENT " + at, "x");
        if (text.includes(LEAVE)) note("LEAVE TYPE " + at, "x");
        if (role !== "otherFirm" && text.includes(OTHER)) note("OTHER FIRM " + at, "x");
      }
      const got = sum && Math.round(sum(out as never));
      say({ kind: "read", role, call, ...(sum && { got, want: total(full) }), found: Object.fromEntries([...found].map(([k, v]) => [k, v.size === 1 && v.has("x") ? 1 : [...v].slice(0, 3).concat(v.size > 3 ? ["and " + (v.size - 3)] : [])])) });
    }
    const add = (xs: { seconds: number }[]) => xs.reduce((a, x) => a + x.seconds, 0);

    await look("getMe", () => data.getMe(s));
    await look("getDirectory", () => data.getDirectory(s));
    await look("getOverview", () => data.getOverview(s, WEEK, NOW), (x: { totalSeconds: number }) => x.totalSeconds);
    await look("getPeople", () => data.getPeople(s, WEEK), (x: { seconds: number }[]) => add(x));
    await look("getCatalog", () => data.getCatalog(s, WEEK), (x: { clients: { seconds: number }[] }) => add(x.clients));
    await look("getAttendance", () => data.getAttendance(s, WEEK, NOW));
    await look("getTimesheets", () => data.getTimesheets(s, { weekStart: WEEK.from }));
    await look("getTimesheetExport", () => data.getTimesheetExport(s, { weekStart: WEEK.from }));
    await look("getWaitingForReviewer", () => import("@/lib/data").then((d) => d.getWaitingForReviewer(s)));
    await look("getSettings", () => data.getSettings(s));
    await look("getAudit", () => data.getAudit(s, { from: "2026-11-01", to: "2026-12-31" }, Infinity));
    await look("getTotals", () => data.getTotals(s, { date: WEEK.from }));
    await look("getStarted", () => data.getStarted(s));
    await look("getReports", () => getReports(s, { weekStart: WEEK.from }), (x: { current: { seconds: number } }) => x.current.seconds);
    await look("getReportPage", () => getReportPage(s, { date: WEEK.from }));
    await look("getClientOptions", () => getClientOptions(s));
    await look("getClientSummary private", () => getClientSummary(s, { clientId: HIDDEN_ID, ...WEEK }));
    await look("getClientSummary", () => getClientSummary(s, { clientId: env.tables.clients[0]!.id, ...WEEK }));
    await look("getMyTeam", () => data.getMyTeam(s));
    await look("getMyWeek", () => getMyWeek(s, WEEK.from));
    await look("getMySummary", () => getMySummary(s, WEEK.from));
    await look("getWaiting", () => getWaiting(s));
    await look("listTeams", () => listTeams(s));
    await look("listClients", () => listClients(s));
    await look("getClaude", () => getClaude(s));
    await look("getOdoo", () => data.getOdoo(s));
    await look("getLeaveSync", () => data.getLeaveSync(s));
    await look("getSetup", () => data.getSetup(s));
    await look("getPhotos", () => getPhotos(s));
    await look("getFirm", () => getFirm(s));
    for (const name of ["Accounting", "Tax", "Advisory", "Operations"]) {
      const teamId = team(name);
      await look("getPeople team " + name, () => data.getPeople(s, { ...WEEK, teamId }));
      await look("getOverview team " + name, () => data.getOverview(s, { ...WEEK, teamId }, NOW));
      await look("getAttendance team " + name, () => data.getAttendance(s, { ...WEEK, teamId }, NOW));
      await look("getTimesheets team " + name, () => data.getTimesheets(s, { weekStart: WEEK.from, teamId }));
      await look("getReports team " + name, () => getReports(s, { weekStart: WEEK.from, teamId }));
    }
    // Everyone in the firm by id, so nothing depends on a list having offered them.
    const opened = { person: [] as string[], day: [] as string[], review: [] as string[], photo: [] as string[] };
    const may = async (list: string[], id: string, run: () => Promise<unknown>) => { try { if (await run()) list.push(id); } catch { /* refused */ } };
    for (const id of people.keys()) {
      await may(opened.person, id, () => data.getPerson(s, { ...WEEK, memberId: id }));
      await may(opened.day, id, () => readFirmPage(s, "person", new URLSearchParams({ id, date: "2026-11-18" })));
      await may(opened.photo, id, () => getPhoto(s, id));
    }
    for (const x of sheets) await may(opened.review, x.member_id, () => data.getTimesheetReview(s, x.id));
    const outside = (ids: string[]) => ids.filter((id) => !full.includes(id)).map((id) => people.get(id)! + (reviews.has(id) ? " (named approver)" : id === memberId ? " (self)" : ""));
    say({ kind: "by id", role, person: opened.person.length, personOutside: outside(opened.person), dayOutside: outside(opened.day), reviews: opened.review.length, reviewOutside: outside(opened.review), full: full.length, missing: full.filter((id) => !opened.person.includes(id)).map((id) => people.get(id)) });

    for (const page of ["my-week", "approvals", "clients", "people", "reports", "directory", "settings", "constructor"]) {
      await look("app " + page, () => readFirmPage(s, page, new URLSearchParams({ date: WEEK.from })));
    }
    for (const tool of ["list_teams", "list_clients"]) {
      await look("claude " + tool, async () => {
        const r = await answer({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: {} } }, new Headers(), s, "https://work.example");
        const result = (r.body as { result: { isError: boolean; content: { text: string }[] } }).result;
        if (result.isError) throw new Error("tool said " + result.content[0]!.text);
        return result;
      });
    }
    const send = async (r: Response) => { if (r.status !== 200) throw new Error(r.status + " " + (await r.text()).slice(0, 120)); return (await r.text()).split("\n"); };
    for (const table of ["people", "timesheets", "attendance", "audit", "totals", "members"]) {
      await look("export " + table, async () => send(await exportTable(new Request("https://work.example/export/" + table + "?format=csv&tab=all&date=" + WEEK.from), { params: Promise.resolve({ table }) })));
    }
    await look("export reports", async () => send(await exportReport(new Request("https://work.example/reports/export?date=" + WEEK.from))));
    await look("photo route", async () => { const r = await photo(new Request("https://work.example/photos/x"), { params: Promise.resolve({ id: people.keys().next().value! }) }); if (r.status !== 200) throw new Error(String(r.status)); return "a photo"; });

    for (const [name, page, extra] of pagesOf.list) {
      const props = { searchParams: Promise.resolve({ date: WEEK.from, ...extra }), params: Promise.resolve({ id: castOf(env).adv[1]! }) };
      let element: ReactNode;
      await look("page " + name + (extra ? " " + JSON.stringify(extra) : ""), async () => (element = await (page as (p: object) => Promise<ReactNode>)(props)));
      if (element !== undefined) await look("html " + name + (extra ? " " + JSON.stringify(extra) : ""), () => renderToStaticMarkup(element));
    }
  }
  say({ kind: "count", answered, refused });
  expect(answered).toBeGreaterThan(200);
});

const TABLES = ["orgs", "members", "teams", "team_members", "access_grants", "clients", "client_teams", "client_assignments", "projects", "assignments", "daily_rollups", "timesheets", "timesheet_lines", "leave", "waiting_clients", "claude_codes", "claude_connections", "odoo_connections", "audit_log"];

it("changes", async () => {
  let tried = 0;
  for (const role of Object.keys(castOf(env).roles)) {
    const own = await seededDatabase();
    try {
      await arrange(own);
      vi.mocked(appDb).mockReturnValue(own.db);
      await changes(own, role, own.db, () => tried++);
    } finally {
      vi.mocked(appDb).mockReturnValue(env.db);
      await own.pool.end();
      await own.drop();
    }
  }
  say({ kind: "tried", tried });
  expect(tried).toBeGreaterThan(500);
}, 1_500_000);

async function changes(own: Env, role: string, db: Db, count: () => void) {
  const c = castOf(own);
  const memberId = c.roles[role]!;
  signedIn.memberId = memberId;
  const s = { memberId };
  const full = allowed(own, role);
  const one = async (text: string, values: unknown[] = []) => (await own.pool.query(text, values)).rows[0];
  const digest = async () => Object.fromEntries((await own.pool.query(TABLES.map((x) => "select '" + x + "' as t, md5(coalesce(string_agg(r::text, '|' order by r::text), '')) as d from " + x + " r").join(" union all "))).rows.map((r) => [r.t, r.d]));
  async function attempt(call: string, target: string, run: () => unknown) {
    count();
    const before = await digest();
    let result = "answered";
    try { await run(); } catch (e) { result = refusal(e); }
    const after = await digest();
    say({ kind: "change", role, call, target, result, changed: TABLES.filter((t) => before[t] !== after[t]) });
  }
  const active = own.tables.members.filter((m) => ![c.roles.formerStaff, c.roles.formerAdmin, memberId, c.roles.owner].includes(m.id));
  const plain = active.filter((m) => m.role === "employee" && !Object.values(c.roles).includes(m.id) && !c.picked.includes(m.id));
  const out = (plain.find((m) => !full.includes(m.id)) ?? plain[0])!.id;
  const inside = plain.find((m) => full.includes(m.id))?.id ?? (role === "lead" ? c.picked[0]! : out);
  const who = [["inside", inside], ["outside", out]] as const;
  const project = own.tables.projects[0]!, client = own.tables.clients.find((x) => x.id === project.clientId)!;
  const none = { firm: null, teams: {}, leave: false, approve: false, export: false, add: false };
  const all = { firm: "everything" as const, teams: {}, leave: true, approve: true, export: true, add: true };
  const full1 = { name: "New Client", code: "NEW1", billable: true, aliases: [], domains: [], emailDomains: [] };

  await attempt("logExport", "", () => data.logExport(s, "x"));
  await attempt("logReportAsk", "", () => logReportAsk(s, { date: WEEK.from }, ["Who worked most?"]));
  for (const [where, id] of who) {
    await attempt("recordLeave", where, () => data.recordLeave(s, { memberId: id, type: "Annual leave", startsOn: "2027-02-01", endsOn: "2027-02-02" }));
    const row = (await one("insert into leave (org_id, member_id, type, starts_on, ends_on) values ($1, $2, 'Annual leave', '2027-03-01', '2027-03-02') returning id", [c.org, id])).id;
    await attempt("updateLeave", where, () => data.updateLeave(s, row, { type: "Annual leave", startsOn: "2027-03-01", endsOn: "2027-03-03" }));
    await attempt("removeLeave", where, () => data.removeLeave(s, row));
    const sheet = async (status: string) => {
      await own.pool.query("delete from timesheets where member_id = $1 and week_start = '2026-10-05'", [id]);
      const x = await one("insert into timesheets (org_id, member_id, week_start, status, submitted_at) values ($1, $2, '2026-10-05', 'submitted', now()) returning id, version", [c.org, id]);
      if (status === "approved") return one("update timesheets set status = 'approved', approved_by = $2, approved_at = now() where id = $1 returning id, version", [x.id, c.roles.owner]);
      return x;
    };
    let x = await sheet("submitted");
    await attempt("approveTimesheets", where, () => data.approveTimesheets(s, [x]));
    x = await sheet("submitted");
    await attempt("rejectTimesheet", where, () => data.rejectTimesheet(s, x, "Fix it"));
    x = await sheet("approved");
    await attempt("reopenTimesheet", where, () => data.reopenTimesheet(s, x, "Wrong"));
    x = await sheet("submitted");
    await attempt("app approve", where, () => writeFirm(s, "approve", { sheets: [{ id: x.id, version: x.version }] }));
    x = await sheet("submitted");
    await attempt("app send-back", where, () => writeFirm(s, "send-back", { sheet: { id: x.id, version: x.version }, comment: "Fix" }));
    x = await sheet("approved");
    await attempt("app reopen", where, () => writeFirm(s, "reopen", { sheet: { id: x.id, version: x.version }, reason: "Wrong" }));
    await attempt("assign", where, () => data.assign(s, { projectId: project.id, memberId: id }));
    const put = (await one("insert into assignments (org_id, project_id, member_id) values ($1, $2, $3) returning id", [c.org, project.id, id])).id;
    await attempt("updateAssignment", where, () => data.updateAssignment(s, put, { endsAt: "2027-05-01" }));
    await attempt("unassign", where, () => data.unassign(s, put));
    await attempt("putOnClient", where, () => data.putOnClient(s, client.id, { memberId: id }));
    await attempt("takeOffClient", where, () => data.takeOffClient(s, client.id, { memberId: id }));
    await attempt("putOnClient private", where, () => data.putOnClient(s, HIDDEN_ID, { memberId: id }));
    await attempt("editDirectory team", where, () => editDirectory(s, { kind: "team", memberId: id, teamId: c.team("Operations") }, db));
    await attempt("editDirectory approver", where, () => editDirectory(s, { kind: "approver", memberId: id, approverId: c.roles.approver! }, db));
    await attempt("editDirectory client", where, () => editDirectory(s, { kind: "client", memberId: id, clientId: own.tables.clients[5]!.id, assigned: true }, db));
    await attempt("setPersonTeam", where, () => data.setPersonTeam(s, id, c.team("Tax")));
    await attempt("setAccess", where, () => data.setAccess(s, id, { ...none, firm: "statistics" }));
    await attempt("setWhoSees", where, () => data.setWhoSees(s, id, { firm: "everything", teams: {} }));
    await attempt("setPersonRole", where, () => data.setPersonRole(s, id, "approver", null));
    await attempt("updateMember", where, () => data.updateMember(s, id, { role: "employee", teamIds: [] }));
    await attempt("pickPerson", where, () => data.pickPerson(s, id, true));
    await attempt("setMemberActive", where, () => data.setMemberActive(s, id, false));
  }
  await attempt("assign private to self", "self", () => data.assign(s, { projectId: HIDDEN_PROJECT, memberId }));
  await attempt("saveMyWeek private", "self", () => saveMyWeek(s, { weekStart: "2026-10-12", version: 0, submit: false, lines: [{ date: "2026-10-12", projectId: HIDDEN_PROJECT, hours: 1, description: "x" }] }));
  await attempt("editDirectory createTeam", "", () => editDirectory(s, { kind: "createTeam", name: "New team " + role }, db));
  await attempt("startTeam", "", () => data.startTeam(s, "Second team"));
  await attempt("createClient", "", () => data.createClient(s, full1));
  await attempt("createClient in outside team", "", () => data.createClient(s, { ...full1, code: "NEW2", teamIds: [c.team("Operations")] }));
  await attempt("updateClient", "", () => data.updateClient(s, client.id, { name: "Renamed" }));
  await attempt("updateClient private", "", () => data.updateClient(s, HIDDEN_ID, { private: false }));
  await attempt("setClientArchived private", "", () => data.setClientArchived(s, HIDDEN_ID, true));
  await attempt("setClientArchived", "", () => data.setClientArchived(s, own.tables.clients[6]!.id, true));
  await attempt("createProject", "", () => data.createProject(s, { clientId: client.id, name: "P", code: "PPP1", billable: true, keywords: [] }));
  await attempt("updateProject", "", () => data.updateProject(s, project.id, { name: "P2" }));
  await attempt("setProjectArchived", "", () => data.setProjectArchived(s, own.tables.projects[1]!.id, true));
  await attempt("setup addClients", "", () => data.addClients(s, [{ name: "Set up", code: "SU1", billable: true, private: false, teamIds: [], projects: [] }]));
  await attempt("setup addProject", "", () => data.addProject(s, client.id, "More"));
  await attempt("setClientBillable", "", () => data.setClientBillable(s, client.id, false));
  await attempt("addPerson employee", "", () => data.addPerson(s, { name: "New One", email: "new.one@kestrelvale.example", role: "staff", teamId: null }));
  await attempt("addPerson approver", "", () => data.addPerson(s, { name: "New Two", email: "new.two@kestrelvale.example", role: "approver", teamId: null }));
  await attempt("addPerson admin", "", () => data.addPerson(s, { name: "New Three", email: "new.three@kestrelvale.example", role: "admin", teamId: null }));
  await attempt("setAccess self", "self", () => data.setAccess(s, memberId, all));
  await attempt("updateMember self owner", "self", () => data.updateMember(s, memberId, { role: "owner", teamIds: [] }));
  await attempt("setWhoSees self", "self", () => data.setWhoSees(s, memberId, { firm: "everything", teams: {} }));
  await attempt("setPersonRole self", "self", () => data.setPersonRole(s, memberId, "admin", null));
  await attempt("setMemberActive owner", "", () => data.setMemberActive(s, c.roles.owner!, false));
  await attempt("setFirmAi", "", () => data.setFirmAi(s, "claude"));
  await attempt("updatePolicy", "", () => data.updatePolicy(s, { ...own.tables.orgs[0]!.policy, leaveTypes: ["Annual leave"] }));
  await attempt("setLeaveSync", "", () => data.setLeaveSync(s, true));
  await attempt("syncLeaveNow", "", () => data.syncLeaveNow(s));
  if (role !== "owner" && role !== "otherFirm") await attempt("saveOdoo", "", () => data.saveOdoo(s, { url: "https://odoo.invalid", database: "d", login: "l", apiKey: "k" }));
  await attempt("saveFirm", "", () => data.saveFirm(s, { name: "Taken", teams: { renamed: {}, removed: [], added: [] } }));
  await attempt("setFirstDay", "", () => data.setFirstDay(s, "2030-01-01"));
  await attempt("finishStep", "", () => data.finishStep(s, "clients"));
  await attempt("sendClients", "", () => sendClients(s, [{ name: "From Claude" }], db));
  await own.pool.query("insert into waiting_clients (org_id, member_id, name, project) values ($1, $2, 'Theirs', '')", [c.org, c.roles.owner === memberId ? c.roles.teamAdmin : c.roles.owner]);
  const theirs = (await one("select id from waiting_clients where name = 'Theirs'")).id;
  await attempt("approveWaiting someone else's", "", () => approveWaiting(s, [{ id: theirs, project: "Client work", teamIds: [] }], db));
  await attempt("discardWaiting someone else's", "", () => discardWaiting(s, [theirs], db));
  await attempt("allowClaude", "", () => allowClaude(s, { redirectUri: "https://claude.ai/api/mcp/auth_callback", challenge: "x".repeat(43) }, db));
  await attempt("disconnectClaude", "", () => disconnectClaude(s, db));
}

/** A client's teams and its Private switch, in each order and from each place, and what staff and a director then get from the server. */
it("private clients", async () => {
  const own = await seededDatabase();
  const wrong: string[] = [];
  try {
    await arrange(own);
    vi.mocked(appDb).mockReturnValue(own.db);
    const c = castOf(own);
    const owner = { memberId: c.roles.owner! }, org = c.org, acc = c.team("Accounting");
    const role = (id: string) => own.tables.members.find((x) => x.id === id)!.role;
    const [mate, colleague] = c.inTeam("Accounting").filter((id) => role(id) === "employee" && !c.picked.includes(id) && !Object.values(c.roles).includes(id)) as [string, string];
    const other = c.inTeam("Advisory").find((id) => role(id) === "employee" && !Object.values(c.roles).includes(id) && id !== c.adv[0])!;
    const director = c.inTeam("Tax").find((id) => role(id) === "employee" && !Object.values(c.roles).includes(id) && ![mate, colleague, other].includes(id))!;
    await data.setAccess(owner, director, { firm: null, teams: { [acc]: "everything" }, leave: false, approve: false, export: false, add: false });

    let n = 0;
    const input = (name: string, more = {}) => ({ name, code: "PCK" + n, billable: true, aliases: [], domains: [], emailDomains: [], ...more });
    const idOf = async (name: string) => (await own.pool.query("select id from clients where name = $1", [name])).rows[0].id as string;
    const projectOf = async (name: string) => (await own.pool.query("select p.id from projects p join clients c on c.id = p.client_id where c.name = $1", [name])).rows[0].id as string;
    const gets = async (memberId: string, name: string) => {
      const s = { memberId };
      const has = async (run: () => Promise<unknown>) => JSON.stringify(await run()).includes(name);
      const out = { sync: await has(() => desktopSync({ orgId: org, memberId })), week: await has(() => getMyWeek(s)), app: await has(() => readFirmPage(s, "my-week", new URLSearchParams())) };
      return memberId === director ? { ...out, me: await has(() => data.getMe(s)), catalog: await has(() => data.getCatalog(s, WEEK)), reports: await has(() => getReportPage(s, { date: WEEK.from })) } : out;
    };
    const names = { mate, colleague, other, director };
    type Who = keyof typeof names;
    async function check(scenario: string, name: string, allowedTo: Who[], judged = true) {
      for (const [who, id] of Object.entries(names) as [Who, string][]) {
        const got: Record<string, boolean> = await gets(id, name);
        const may = allowedTo.includes(who);
        // Staff who aren't on it must not be able to put hours on it either.
        if (who !== "director") {
          const line = { date: "2026-10-12", projectId: await projectOf(name), hours: 1, description: "x" };
          await own.pool.query("delete from timesheets where member_id = $1 and week_start = '2026-10-12'", [id]);
          got.save = await saveMyWeek({ memberId: id }, { weekStart: "2026-10-12", version: 0, submit: false, lines: [line] }).then(() => true, () => false);
          await own.pool.query("delete from timesheets where member_id = $1 and week_start = '2026-10-12'", [id]);
        }
        const seen = Object.keys(got).filter((k) => got[k]);
        say({ kind: "private", scenario, who, may, judged, seen });
        if (judged && !may && seen.length) wrong.push(scenario + ": " + who + " gets it from " + seen.join(", "));
        if (judged && may && !(who === "director" ? got.catalog : got.sync && got.week)) wrong.push(scenario + ": " + who + " should have it and doesn't");
      }
    }
    async function scenario(title: string, make: (name: string) => Promise<unknown>, hide: ((id: string, name: string) => Promise<unknown>) | null, allowedTo: Who[] = [], judged = true) {
      n++;
      const name = "Copper Finch " + n;
      await make(name);
      // Shows the check can see it at all: before it is private, the whole team has it.
      if (hide) {
        const before = await gets(mate, name);
        say({ kind: "private before", scenario: title, before });
        expect(before.sync && before.week, title + " before it is private").toBe(true);
        await hide(await idOf(name), name);
      }
      await check(title, name, allowedTo, judged);
    }
    const onPage = async (name: string) => {
      const id = await data.createClient(owner, input(name, { teamIds: [acc] }));
      await data.createProject(owner, { clientId: id, name: "Work", code: "PCKP" + n, billable: true, keywords: [] });
      await data.putOnClient(owner, id, { teamId: acc });
    };
    const inSetup = (name: string, more = {}) => data.addClients(owner, [{ name, code: "PCK" + n, billable: true, private: false, teamIds: [acc], projects: [], ...more }]);
    const byClaude = async (name: string) => {
      await sendClients(owner, [{ name, project: "", team: "Accounting" }], own.db);
      const rows = (await getWaiting(owner)).filter((x) => x.name === name);
      expect(rows).toHaveLength(1);
      await approveWaiting(owner, rows.map((x) => ({ id: x.id, project: x.project, teamIds: x.teamIds })), own.db);
    };
    const hide = (id: string) => data.updateClient(owner, id, { private: true });

    await scenario("Clients page: teams, then private", onPage, hide);
    await scenario("Setup: teams, then private", inSetup, hide);
    await scenario("Setup: teams, then private, then Continue", inSetup, async (id) => { await hide(id); await data.finishStep(owner, "clients"); });
    await scenario("Claude's list: teams, then private", byClaude, hide);
    await scenario("Private and teams changed in one save", onPage, (id) => data.updateClient(owner, id, { private: true, teamIds: [acc] }));
    await scenario("Already saved: teams, then private by the older code", onPage, async (id) => {
      await own.pool.query("update clients set private = true where id = $1", [id]);
      await own.pool.query("insert into audit_log (org_id, actor_id, action, target, detail) values ($1, $2, 'client.updated', $3, 'private on')", [org, owner.memberId, "client:" + id]);
    });
    await scenario("Already saved, then Continue in setup", inSetup, async (id) => {
      await own.pool.query("update clients set private = true where id = $1", [id]);
      await data.finishStep(owner, "clients");
    });
    await scenario("Setup: private with teams from the start", (name) => inSetup(name, { private: true }), null);
    await scenario("Setup: private, then teams on a second list", async (name) => { await inSetup(name, { private: true, teamIds: [] }); await inSetup(name, { private: true }); }, null);
    await scenario("Clients page: private, then listed under teams, then Continue", async (name) => {
      const id = await data.createClient(owner, input(name, { private: true }));
      await data.createProject(owner, { clientId: id, name: "Work", code: "PCKP" + n, billable: true, keywords: [] });
      await data.updateClient(owner, id, { teamIds: [acc] });
      await data.finishStep(owner, "clients");
    }, null);
    await scenario("Teams, private, then one person added on purpose", onPage, async (id) => { await hide(id); await data.putOnClient(owner, id, { memberId: mate }); }, ["mate", "director"]);
    await scenario("Teams, private, then the team added on purpose", onPage, async (id) => { await hide(id); await data.putOnClient(owner, id, { teamId: acc }); }, ["mate", "colleague", "director"]);
    // Who should have these isn't settled by the rules, so they are only written down.
    await scenario("Someone added by name before it was private", async (name) => { await onPage(name); await data.putOnClient(owner, await idOf(name), { memberId: colleague }); }, hide, ["colleague"], false);
    await scenario("Private, then opened up again", onPage, async (id) => { await hide(id); await data.updateClient(owner, id, { private: false }); }, ["mate", "colleague"], false);
  } finally {
    vi.mocked(appDb).mockReturnValue(env.db);
    await own.pool.end();
    await own.drop();
  }
  say({ kind: "private wrong", wrong });
  expect(wrong).toEqual([]);
}, 600_000);
