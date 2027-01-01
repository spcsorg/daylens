import { and, eq, gt, inArray, sql } from "drizzle-orm";
import { appDb, asAdmin, type Db, type Tx } from "../db/client";
import { auditLog, timesheets } from "../db/schema";
import { loadOrg, workOnce } from "../db/store";
import { addDays, DAY_MS, dayStart, isoWeekday, localDate, mondayOf } from "../domain/time";
import type { Tables } from "../domain/model";
import { hrs } from "../format";
import { period } from "../period";
import { AccessError, membersInScope, requireAdmin, type Session } from "./access";
import { adminFacts } from "./clean-ask";
import { answerQuestion, questionRange } from "../domain/clean-ask";
import { type Answer, replayAsk } from "./askReports";
import { evidenceQuestion, reportEvidence } from "./report-evidence";
import { asWriter, audit, validDate } from "./catalog";

type Named = { id: string; name: string };
type Compared = Named & { seconds: number; previousSeconds: number };
export type ReportTotals = { seconds: number; billableSeconds: number; approved: number; unattributedSeconds: number };
export type ReportClient = {
  id: string | null; name: string; internal: boolean; seconds: number; previousSeconds: number;
  projects: Compared[]; contributors: Compared[];
};
export type ReportPerson = Compared & {
  team: string; billableSeconds: number; previousBillableSeconds: number; approved: boolean; previousApproved: boolean;
};
/** This week's work time by who attributed it (FR-36). Inferred is the attributed part from desktops that don't say. */
export type AttributionShares = { autoSeconds: number; correctedSeconds: number; unattributedSeconds: number; inferredSeconds: number };
export type Attribution = AttributionShares & { people: (Named & AttributionShares)[] };
export type Reports = {
  orgName: string; weekStart: string; previousWeekStart: string;
  /** Last day of last week counted: the same weekday as today while this week is under way, so both sides cover the same days. */
  previousThrough: string; current: ReportTotals; previous: ReportTotals;
  teams: Named[]; clientOptions: Named[]; clients: ReportClient[]; people: ReportPerson[]; apps: Compared[]; attribution: Attribution;
};
type Filters = { teamId?: string; clientId?: string };
export type ReportArgs = Filters & { weekStart: string };
type PageArgs = Filters & { date?: string };

type Work = {
  member_id: string; project_id: string | null; client_id: string | null;
  this_week: boolean; seconds: number; billable: number;
  share: "auto" | "corrected" | "unattributed" | null; inferred: boolean; app: string | null;
};

async function work(tx: Tx, orgId: string, ids: string[], week: string, through: string, zone: string) {
  if (!ids.length) return [];
  const previous = addDays(week, -7);
  const previousEnd = addDays(through, 1);
  const next = addDays(week, 7);
  const midnight = (day: string) => new Date(dayStart(day, zone)).toISOString();
  // Projectless rollups mix direct client work with unattributed time. Replace just that bucket, in the same snapshot.
  // Rows with a share split this week's work by who attributed it, guessing from confidence for desktops that don't say.
  const { rows } = await tx.execute<Work>(sql`
    with work as materialized (${workOnce(orgId, ids, dayStart(previous, zone), dayStart(next, zone))}),
    periods(this_week, beginning, finish) as (values
      (false, ${midnight(previous)}::timestamptz, ${midnight(previousEnd)}::timestamptz),
      (true, ${midnight(week)}::timestamptz, ${midnight(next)}::timestamptz)
    )
    select member_id, project_id, null::uuid as client_id, date >= ${week} as this_week,
           sum(seconds::float8) as seconds, sum(billable_seconds::float8) as billable, null as share, false as inferred, null::text as app
    from daily_rollups
    where org_id = ${orgId} and member_id in ${ids} and project_id is not null
      and date >= ${previous} and date < ${next} and (date >= ${week} or date < ${previousEnd})
    group by member_id, project_id, this_week
    union all
    select b.member_id, null::uuid, b.client_id, w.this_week,
           sum(extract(epoch from least(b.finish, w.finish) - greatest(b.beginning, w.beginning)))::float8, 0, null, false, null
    from work b join periods w on b.beginning < w.finish and b.finish > w.beginning
    where b.project_id is null
    group by b.member_id, b.client_id, w.this_week
    union all
    select b.member_id, b.project_id, b.client_id, w.this_week,
           sum(extract(epoch from least(b.finish, w.finish) - greatest(b.beginning, w.beginning)))::float8, 0, null, false, b.app
    from work b join periods w on b.beginning < w.finish and b.finish > w.beginning
    where nullif(b.app, '') is not null
    group by b.member_id, b.project_id, b.client_id, w.this_week, b.app
    union all
    select member_id, null::uuid, client_id, true,
           sum(extract(epoch from least(finish, ${midnight(next)}::timestamptz) - greatest(beginning, ${midnight(week)}::timestamptz)))::float8, 0,
           case when client_id is null then 'unattributed'
                when coalesce(attribution::text, case when confidence = 1 then 'corrected' end) = 'corrected' then 'corrected'
                else 'auto' end,
           client_id is not null and attribution is null, null
    from work
    where beginning < ${midnight(next)}::timestamptz and finish > ${midnight(week)}::timestamptz
    group by 1, 3, 7, 8`);
  return rows;
}

const byName = (a: Named, b: Named) => a.name.localeCompare(b.name, "en") || a.id.localeCompare(b.id);
const byHours = (a: Compared, b: Compared) => b.seconds - a.seconds || b.previousSeconds - a.previousSeconds || byName(a, b);

function add(rows: Map<string, Compared>, item: Named, row: Work) {
  const value = rows.get(item.id) ?? { id: item.id, name: item.name, seconds: 0, previousSeconds: 0 };
  value[row.this_week ? "seconds" : "previousSeconds"] += row.seconds;
  rows.set(item.id, value);
}

export async function getReports(session: Session, args: ReportArgs, db: Db = appDb(), now = Date.now()): Promise<Reports> {
  if (!validDate(args.weekStart) || mondayOf(args.weekStart) !== args.weekStart) throw new AccessError("Choose a Monday to start the week.");
  const result = await readReports(session, args, db, now);
  if (typeof result === "string") throw new AccessError("Only admins can open the dashboard");
  return result.data;
}

export function getReportPage(session: Session, args: PageArgs, db: Db = appDb(), now = Date.now()) {
  return readReports(session, args, db, now);
}

const QUESTION_MAX = 500;
const QUESTIONS_MAX = 200;
const ASKS_A_DAY = 200;

/**
 * Logs the last question an admin asked in Intelligence, with the answer worked out here from the same report and the
 * questions before it (FR-29), so the log never takes an answer from the browser. Owners read it in the audit log.
 */
export async function logReportAsk(session: Session, args: PageArgs, questions: string[], db: Db = appDb(), now = Date.now()) {
  const asked = questions.map((q) => q.trim());
  if (!asked.length || asked.length > QUESTIONS_MAX || asked.some((q) => !q || q.length > QUESTION_MAX)) throw new AccessError("That question can’t be logged");
  const question = asked.at(-1)!;
  return asWriter(session, db, async (tx, t) => {
    const access = requireAdmin(t, session);
    const [today] = await tx.select({ n: sql<number>`count(*)::int` }).from(auditLog)
      .where(and(eq(auditLog.actorId, access.member.id), eq(auditLog.action, "report.asked"), gt(auditLog.at, new Date(now - DAY_MS))));
    if ((today?.n ?? 0) >= ASKS_A_DAY) throw new AccessError(`You’ve asked ${ASKS_A_DAY} questions in the last day, the most Daylens logs for one admin`);
    const query = evidenceQuestion(question);
    const todayAtFirm = localDate(now, access.org.policy.timeZone);
    const week = firstDay(args, todayAtFirm);
    const range = questionRange(question, week);
    let answer: Answer;
    if (range) {
      const facts = await adminFacts(tx, t, access, now, { ...args, ...range });
      facts.weekStart = week;
      facts.selectedClient = t.clients.find(c => c.id === args.clientId)?.name;
      const records = answerQuestion(question, facts);
      answer = { text: records.answer, records };
    } else answer = query
      ? await reportEvidence(tx, t, access, args, todayAtFirm, firstDay(args, todayAtFirm), query)
      : replayAsk((await reportSnapshot(tx, t, session, args, now)).data, asked).at(-1)!.answer;
    // Audit resolves member IDs in the reader’s current scope, including after a team change.
    const evidence = answer.evidence;
    const citations = evidence ? [`${evidence.range} from ${evidence.from}`, ...evidence.people.map(p => `${p.id} (${hrs(p.seconds)})`)] : [];
    const detail = [`“${question.replaceAll("”", '"')}”: ${answer.text}`, ...citations].join("\n");
    await audit(tx, access, "report.asked", `ask:${access.member.id}`, detail);
    return answer;
  }, "snapshot");
}

function firstDay(args: ReportArgs | PageArgs, now: string) {
  return "weekStart" in args ? args.weekStart : period("week", args.date && validDate(args.date) ? args.date : undefined, now).from;
}

function readReports(session: Session, args: ReportArgs | PageArgs, db: Db, instant: number) {
  return asAdmin(db, session.memberId, async (tx) => {
    const t = await loadOrg(tx, session.memberId);
    const viewer = t.members.find((m) => m.id === session.memberId);
    if (viewer?.status === "active" && (viewer.role === "employee" || viewer.role === "approver")) return viewer.role;
    return reportSnapshot(tx, t, session, args, instant);
  }, { isolationLevel: "repeatable read" });
}

async function reportSnapshot(tx: Tx, t: Tables, session: Session, args: ReportArgs | PageArgs, instant: number) {
  const { teamId, clientId } = args;
  const access = requireAdmin(t, session);
  const { org, teamIds } = access;
  const now = localDate(instant, org.policy.timeZone);
  const weekStart = firstDay(args, now);
  const previousWeekStart = addDays(weekStart, -7);
  const previousThrough = addDays(previousWeekStart, mondayOf(now) === weekStart ? isoWeekday(now) - 1 : 6);
  const teams = t.teams.filter((v) => !teamIds || teamIds.includes(v.id)).map(({ id, name }) => ({ id, name })).sort(byName);
  if (teamId && !teams.some((v) => v.id === teamId)) throw new AccessError("That team is outside your admin scope");
  const members = membersInScope(t, access, teamId, true);
  const ids = members.map((m) => m.id);
  const approvals = await tx.select({ memberId: timesheets.memberId, week: timesheets.weekStart })
    .from(timesheets).where(and(
      eq(timesheets.orgId, org.id), eq(timesheets.status, "approved"),
      inArray(timesheets.memberId, ids), inArray(timesheets.weekStart, [weekStart, previousWeekStart]),
    ));
  const approved = new Set<string>(), previousApproved = new Set<string>();
  for (const row of approvals) (row.week === weekStart ? approved : previousApproved).add(row.memberId);
  const staff = new Map<string, ReportPerson>();
  const membership = new Set(t.teamMembers.map((r) => r.memberId + r.teamId));
  for (const { id, name } of members) {
    const team = teams.filter((v) => (!teamId || v.id === teamId) && membership.has(id + v.id)).map((v) => v.name).join(", ");
    staff.set(id, { id, name, team, approved: approved.has(id), previousApproved: previousApproved.has(id),
      seconds: 0, previousSeconds: 0, billableSeconds: 0, previousBillableSeconds: 0 });
  }
  const projects = new Map(t.projects.map((p) => [p.id, p]));
  const clients = new Map(t.clients.map((c) => [c.id, c]));
  const options = new Map<string, Named>();
  const apps = new Map<string, Compared>();
  const grouped = new Map<string, { total: Compared; projects: Map<string, Compared>; contributors: Map<string, Compared> }>();
  const current = { seconds: 0, billableSeconds: 0, unattributedSeconds: 0, approved: 0 };
  const previous = { ...current };
  const shares = { autoSeconds: 0, correctedSeconds: 0, unattributedSeconds: 0, inferredSeconds: 0 };
  const sharesBy = new Map<string, Named & AttributionShares>();
  for (const row of await work(tx, org.id, ids, weekStart, previousThrough, org.policy.timeZone)) {
    const person = staff.get(row.member_id);
    const project = row.project_id && projects.get(row.project_id);
    const id = project ? project.clientId : row.client_id;
    const client = id && clients.get(id);
    if (!person || row.seconds <= 0 || (row.project_id && !project) || (id && !client)) continue;
    const key = id ?? "unattributed";
    if (row.app) {
      if (!clientId || key === clientId) add(apps, { id: row.app, name: row.app }, row);
      continue;
    }
    if (row.share) {
      if (clientId && key !== clientId) continue;
      const own = sharesBy.get(person.id) ?? { id: person.id, name: person.name, autoSeconds: 0, correctedSeconds: 0, unattributedSeconds: 0, inferredSeconds: 0 };
      for (const total of [shares, own]) {
        total[`${row.share}Seconds`] += row.seconds;
        if (row.inferred) total.inferredSeconds += row.seconds;
      }
      sharesBy.set(person.id, own);
      continue;
    }
    const name = client ? client.name : "No client";
    options.set(key, { id: key, name });
    if (clientId && key !== clientId) continue;
    const billable = project ? row.billable : client && client.billable ? row.seconds : 0;
    const total = row.this_week ? current : previous;
    total.seconds += row.seconds;
    total.billableSeconds += billable;
    if (!client) total.unattributedSeconds += row.seconds;
    const field = row.this_week ? "seconds" : "previousSeconds";
    person[field] += row.seconds;
    person[row.this_week ? "billableSeconds" : "previousBillableSeconds"] += billable;
    const group = grouped.get(key) ?? {
      total: { id: key, name, seconds: 0, previousSeconds: 0 },
      projects: new Map(), contributors: new Map(),
    };
    group.total[field] += row.seconds;
    if (project) add(group.projects, project, row);
    add(group.contributors, person, row);
    grouped.set(key, group);
  }
  const active = new Set(members.filter((m) => m.status === "active").map((m) => m.id));
  const people = [...staff.values()].filter((p) => p.seconds || p.previousSeconds || (!clientId && (active.has(p.id) || p.approved || p.previousApproved))).sort(byHours);
  current.approved = people.filter((p) => p.approved).length;
  previous.approved = people.filter((p) => p.previousApproved).length;
  const byClient = [...grouped.values()].sort((a, b) => byHours(a.total, b.total)).map(({ total, projects, contributors }) => ({
    ...total, id: total.id === "unattributed" ? null : total.id, internal: clients.get(total.id)?.billable === false,
    projects: [...projects.values()].sort(byHours), contributors: [...contributors.values()].sort(byHours),
  }));
  const clientOptions = [...options.values()].sort(byName);
  const worked = (p: AttributionShares) => p.autoSeconds + p.correctedSeconds + p.unattributedSeconds;
  const attribution = { ...shares, people: [...sharesBy.values()].sort((a, b) => worked(b) - worked(a) || byName(a, b)) };
  return { now, data: { orgName: org.name, weekStart, previousWeekStart, previousThrough, current, previous, teams, clientOptions, clients: byClient, people, apps: [...apps.values()].sort(byHours), attribution } };
}
