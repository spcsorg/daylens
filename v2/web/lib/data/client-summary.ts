import "server-only";
import { and, eq, gte, inArray, lte } from "drizzle-orm";
import { appDb, asAdmin, type Db } from "../db/client";
import { timesheetLines, timesheets } from "../db/schema";
import { loadOrg, loadRollups } from "../db/store";
import { datesBetween, mondayOf } from "../domain/time";
import { dayOfMonth, hrs, monthName, roundHours } from "../format";
import type { Slots, SummaryRequest } from "../summary-provider";
import { AccessError, requireAdmin, type Session } from "./access";
import { ValidationError, validDate } from "./catalog";

/**
 * FR-45: one client's work over a range, for an admin writing a bill, from stored rollups and timesheet lines only,
 * worded by the same placeholders and provider as the other summaries (FR-46).
 */

type Hours = { name: string; seconds: number };
type Others = { count: number; seconds: number } | null;
export type ClientFacts = {
  /** The org, scope, client and range, so cached rewrites never cross scopes. */
  key: string;
  /** Team names, or null for the whole firm. */
  scope: string[] | null;
  client: string;
  from: string;
  to: string;
  /** First names two or more people in scope share, so those people are written by full name. */
  sharedFirstNames: string[];
  /** People in scope who tracked time for the client. */
  people: number;
  workedSeconds: number;
  billableSeconds: number;
  projects: (Hours & { approvedSeconds: number })[];
  otherProjects: Others;
  members: Hours[];
  otherMembers: Others;
  /** Hours on the client's projects in timesheet lines dated inside the range, by whether the line's week is approved. */
  approvedSeconds: number;
  notApprovedSeconds: number;
  /** What people wrote on approved timesheet lines, per project shown, most hours first. */
  notes: { project: string; texts: string[] }[];
};

export const MAX_DAYS = 92;
const TOP_PROJECTS = 4;
const TOP_PEOPLE = 5;
const NOTES = 3;
const NOTE_CHARS = 120;

const first = (name: string) => name.split(" ")[0]!;
/** First names two or more of these people share. */
const sharedFirstNames = (names: string[]) => [...new Set(names.map(first).filter((n, i, all) => all.indexOf(n) !== i))];
const count = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;
const list = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}` : (xs[0] ?? ""));
const upper = (s: string) => s[0]!.toUpperCase() + s.slice(1);
const scopeName = (scope: string[] | null) => (scope ? `the ${list(scope)} team${scope.length > 1 ? "s" : ""}` : "the firm");

/** Why a range can't be summarised, or null when it can. */
export function rangeProblem(from: unknown, to: unknown): string | null {
  if (typeof from !== "string" || typeof to !== "string" || !validDate(from) || !validDate(to)) return "Pick a start and an end date.";
  if (to < from) return "The end date is before the start date.";
  if (datesBetween(from, to).length > MAX_DAYS) return `Pick ${MAX_DAYS} days or fewer.`;
  return null;
}

const QUOTES = /[\p{Pi}\p{Pf}„‚‟❝❞〝〞′″`'"]/gu;
/**
 * A timesheet description kept as data, to sit inside the quotes the server adds: one line, with no braces or angle brackets that
 * could pass for a placeholder or a tag, no quote marks that could close those quotes (an apostrophe stays between two letters),
 * no long runs of combining marks, and something to read.
 */
function note(text: string) {
  const line = text
    .normalize("NFKC")
    .replace(/[\p{C}{}<>]/gu, " ")
    .replace(QUOTES, (c: string, at: number, all: string) => (c === "’" && /\p{L}/u.test(all[at - 1] ?? "") && /\p{L}/u.test(all[at + 1] ?? "") ? c : " "))
    .replace(/(\p{M}{2})\p{M}+/gu, "$1")
    .replace(/\s+/g, " ")
    .trim();
  if (!/[\p{L}\p{N}]/u.test(line)) return "";
  const chars = Array.from(line);
  return chars.length > NOTE_CHARS ? `${chars.slice(0, NOTE_CHARS - 1).join("").trimEnd()}…` : line;
}

const bySize = <T extends Hours>(a: T, b: T) => b.seconds - a.seconds || a.name.localeCompare(b.name, "en");
function top<T extends Hours>(rows: T[], n: number): [T[], Others] {
  const rest = rows.slice(n);
  return [rows.slice(0, n), rest.length ? { count: rest.length, seconds: rest.reduce((a, r) => a + r.seconds, 0) } : null];
}

export async function getClientSummary(session: Session, args: { clientId: string; from: string; to: string }, db: Db = appDb()) {
  const problem = rangeProblem(args.from, args.to);
  if (problem) throw new ValidationError({ to: problem });
  const { from, to } = args;
  return asAdmin(db, session.memberId, async (tx) => {
    const t = await loadOrg(tx, session.memberId);
    const access = requireAdmin(t, session);
    const { org } = access;
    if (access.teamIds?.length === 0) throw new AccessError("You don’t look after any teams yet");
    const client = t.clients.find((c) => c.id === args.clientId && c.orgId === org.id);
    if (!client) throw new AccessError("That client doesn’t exist");
    // People who have since left still count: last month's bill includes their time.
    const teamIds = access.teamIds;
    const inTeams = teamIds && new Set(t.teamMembers.filter((r) => teamIds.includes(r.teamId)).map((r) => r.memberId));
    const members = t.members.filter((m) => m.orgId === org.id && (!inTeams || inTeams.has(m.id)));
    const ids = members.map((m) => m.id);
    const projects = new Map(t.projects.filter((p) => p.clientId === client.id).map((p) => [p.id, p.name]));
    await loadRollups(tx, t, org.id, from, to, ids);
    const sheets = ids.length && projects.size
      ? await tx.select({ id: timesheets.id, status: timesheets.status }).from(timesheets)
          .where(and(eq(timesheets.orgId, org.id), inArray(timesheets.memberId, ids), gte(timesheets.weekStart, mondayOf(from)), lte(timesheets.weekStart, to)))
      : [];
    // Lines are dated, so a week only partly inside the range counts just its days inside; its status is the whole week's.
    const lines = sheets.length
      ? await tx.select().from(timesheetLines)
          .where(and(inArray(timesheetLines.timesheetId, sheets.map((x) => x.id)), inArray(timesheetLines.projectId, [...projects.keys()]), gte(timesheetLines.date, from), lte(timesheetLines.date, to)))
      : [];
    const approved = new Set(sheets.filter((x) => x.status === "approved").map((x) => x.id));

    const memberName = new Map(members.map((m) => [m.id, m.name]));
    const byProject = new Map<string, Hours & { approvedSeconds: number }>();
    const project = (id: string) => byProject.get(id) ?? byProject.set(id, { name: projects.get(id)!, seconds: 0, approvedSeconds: 0 }).get(id)!;
    const byMember = new Map<string, Hours>();
    let workedSeconds = 0;
    let billableSeconds = 0;
    for (const r of t.dailyRollups) {
      if (!r.projectId || !projects.has(r.projectId) || r.date < from || r.date > to || !r.seconds) continue;
      workedSeconds += r.seconds;
      billableSeconds += r.billableSeconds;
      project(r.projectId).seconds += r.seconds;
      const m = byMember.get(r.memberId) ?? byMember.set(r.memberId, { name: memberName.get(r.memberId) ?? "", seconds: 0 }).get(r.memberId)!;
      m.seconds += r.seconds;
    }
    let approvedSeconds = 0;
    let notApprovedSeconds = 0;
    const described = new Map<string, Map<string, number>>();
    for (const l of lines) {
      const seconds = l.hours * 3600;
      if (!approved.has(l.timesheetId)) {
        notApprovedSeconds += seconds;
        continue;
      }
      approvedSeconds += seconds;
      project(l.projectId).approvedSeconds += seconds;
      const text = note(l.description);
      if (!text) continue;
      const d = described.get(l.projectId) ?? described.set(l.projectId, new Map()).get(l.projectId)!;
      d.set(text, (d.get(text) ?? 0) + seconds);
    }

    const projectRows = [...byProject].sort(([, a], [, b]) => bySize(a, b) || b.approvedSeconds - a.approvedSeconds);
    const [shownProjects, otherProjects] = top(projectRows.map(([, p]) => p), TOP_PROJECTS);
    const [shownMembers, otherMembers] = top([...byMember.values()].sort(bySize), TOP_PEOPLE);
    const notes = projectRows.slice(0, TOP_PROJECTS).flatMap(([id, p]) => {
      const texts = [...(described.get(id) ?? [])].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "en")).slice(0, NOTES).map(([text]) => text);
      return texts.length ? [{ project: p.name, texts }] : [];
    });
    const teams = teamIds;

    return {
      key: `client:${org.id}:${teams?.join(",") ?? "firm"}:${client.id}:${from}:${to}`,
      scope: teams && t.teams.filter((x) => teams.includes(x.id)).map((x) => x.name).sort(),
      client: client.name,
      from,
      to,
      sharedFirstNames: sharedFirstNames(members.map((m) => m.name)),
      people: byMember.size,
      workedSeconds,
      billableSeconds,
      projects: shownProjects,
      otherProjects,
      members: shownMembers,
      otherMembers,
      approvedSeconds,
      notApprovedSeconds,
      notes,
    } satisfies ClientFacts;
  });
}

function span(from: string, to: string) {
  const year = (d: string) => (from.slice(0, 4) === to.slice(0, 4) ? "" : ` ${d.slice(0, 4)}`);
  const end = `${dayOfMonth(to)} ${monthName(to)}${year(to)}`;
  if (from === to) return `on ${end}`;
  if (from.slice(0, 7) === to.slice(0, 7)) return `from ${dayOfMonth(from)} to ${end}`;
  return `from ${dayOfMonth(from)} ${monthName(from)}${year(from)} to ${end}`;
}

/** Each fact as the page writes it, bound to its names: what the facts text says and what a provider's placeholders expand to. */
function slots(f: ClientFacts): Slots {
  const s: Slots = { who: scopeName(f.scope), client: f.client, when: span(f.from, f.to) };
  const name = (full: string) => (f.sharedFirstNames.includes(first(full)) ? full : first(full));
  if (roundHours(f.workedSeconds)) {
    s.worked = hrs(f.workedSeconds);
    s.people = count(f.people, "person", "people");
    s.billable = roundHours(f.billableSeconds) ? `${hrs(f.billableSeconds)} of it billable` : "none of it billable";
  }
  let n = 0;
  for (const p of f.projects) {
    const approved = p.approvedSeconds > p.seconds ? `${hrs(p.seconds)} tracked, ${hrs(p.approvedSeconds)} approved on timesheets` : `${hrs(p.seconds)}, ${p.approvedSeconds ? `${hrs(p.approvedSeconds)} approved` : "none approved yet"}`;
    s[`p${++n}`] = `${p.name} (${approved})`;
  }
  if (f.otherProjects) s[`p${++n}`] = `${count(f.otherProjects.count, "other project")} (${hrs(f.otherProjects.seconds)})`;
  n = 0;
  for (const m of f.members) s[`m${++n}`] = `${name(m.name)} (${hrs(m.seconds)})`;
  if (f.otherMembers) s[`m${++n}`] = `${count(f.otherMembers.count, "other person", "other people")} (${hrs(f.otherMembers.seconds)})`;
  const onSheets = f.approvedSeconds + f.notApprovedSeconds;
  if (onSheets) {
    const split = f.notApprovedSeconds ? `${hrs(f.approvedSeconds)} approved and ${hrs(f.notApprovedSeconds)} not approved yet` : "all of it approved";
    s.approval = `Timesheets for these days hold ${hrs(onSheets)} for ${f.client}: ${split}`;
  } else if (s.worked) s.approval = "None of these hours are on a timesheet yet";
  f.notes.forEach((x, i) => (s[`n${i + 1}`] = `Approved timesheet notes on ${x.project}: ${list(x.texts.map((text) => `“${text}”`))}`));
  return s;
}

const all = (s: Slots, prefix: string) => Object.keys(s).filter((k) => new RegExp(`^${prefix}\\d+$`).test(k)).map((k) => s[k]!);

/** The summary written from the facts alone, shown whenever no provider is set or its rewrite is refused. */
export function clientText(f: ClientFacts): string {
  const s = slots(f);
  const who = upper(s.who!);
  const out: string[] = [];
  if (!s.worked) out.push(`${who} tracked no time for ${f.client} ${s.when}.`);
  else {
    out.push(`${who} tracked ${s.worked} for ${f.client} ${s.when} across ${s.people}, ${s.billable}.`);
    out.push(`By project: ${list(all(s, "p"))}.`);
    out.push(`By person: ${list(all(s, "m"))}.`);
  }
  for (const n of all(s, "n")) out.push(`${n}.`);
  if (s.approval) out.push(`${s.approval}.`);
  if (f.scope) out.push(`This counts only ${s.who}${s.who!.endsWith("s") ? "’" : "’s"} time.`);
  return out.join(" ");
}

/** What the provider is asked to rewrite: the facts as placeholders, the scope bound to {who}, and the facts text to fall back on. */
export function clientRequest(f: ClientFacts): SummaryRequest {
  return {
    key: f.key,
    about: "Write about the work {who} did for {client}, for a bill, naming them only through those placeholders.",
    names: [],
    subject: "who",
    required: ["worked", "approval"].filter((id) => id in slots(f)),
    sentences: 6,
    maxChars: 1400,
    slots: slots(f),
    fallback: clientText(f),
  };
}

export type ClientOption = { id: string; name: string; archived: boolean };

/** Every client in the org, archived ones too, for the page's picker. */
export function getClientOptions(session: Session, db: Db = appDb()): Promise<ClientOption[]> {
  return asAdmin(db, session.memberId, async (tx) => {
    const t = await loadOrg(tx, session.memberId);
    const { org } = requireAdmin(t, session);
    return t.clients.filter((c) => c.orgId === org.id).map((c) => ({ id: c.id, name: c.name, archived: !!c.archivedAt })).sort((a, b) => a.name.localeCompare(b.name, "en"));
  });
}

/** The client a link asks for, archived or not, and never another in its place; with none asked for, the first active one. */
export function chooseClient(options: ClientOption[], requested?: string) {
  const active = options.filter((c) => !c.archived);
  if (!requested) return { client: active[0] ?? null, options: active };
  const client = options.find((c) => c.id === requested) ?? null;
  if (!client) return { client, options: active, problem: "That client isn’t in Daylens. Pick one from the list." };
  return { client, options: client.archived ? [...active, client] : active };
}
