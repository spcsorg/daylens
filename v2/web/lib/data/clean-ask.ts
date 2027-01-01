import { descriptions } from "../../../app/shared/cleanWork";
import { sql } from "drizzle-orm";
import { appDb, asAdmin, type Db, type Tx } from "../db/client";
import { waitingClients } from "../db/schema";
import { loadOrg, loadWaiting, workOnce } from "../db/store";
import type { Role, Tables, TimesheetStatus } from "../domain/model";
import { dayStart, localDate, mondayOf, monthsBefore } from "../domain/time";
import { type Access, AccessError, dashboardAccess, membersInScope, requireAdmin, type Session } from "./access";

import { answerQuestion, type AskFacts } from "../domain/clean-ask";

export async function askAboutHours(session: Session, question: string, now = Date.now(), db: Db = appDb()) {
  return answerQuestion(question, await readAskFacts(session, now, db));
}

type Person = AskFacts["people"][number];
type Work = Omit<AskFacts["work"][number], "href">;

function weekStatus(status?: TimesheetStatus | null): Person["weekStatus"] {
  if (status === "rejected") return "returned";
  return status === "approved" || status === "submitted" ? status : "missing";
}

async function reviews(tx: Tx, orgId: string, ids: string[] | null) {
  const waiting = await loadWaiting(tx, orgId, ids);
  return waiting.map(({ count, weekStart }) => ({
    label: `Review ${count} ${count === 1 ? "week" : "weeks"} starting ${weekStart}`,
    href: `/timesheets?date=${weekStart}`,
  }));
}

type Source = { tx: Tx; ids: string[] } | { tx: Tx; viewerId: string };

async function hours(source: Source, orgId: string, zone: string, from: string, now: number, clientId?: string) {
  const self = "viewerId" in source;
  const ids = self ? [source.viewerId] : source.ids;
  if (!ids.length) return [];
  const start = dayStart(from, zone);
  const blocks = workOnce(orgId, ids, start, now, clientId ? sql`b.client_id = ${clientId}` : sql`b.client_id is not null`);
  const safe = sql`w.clean_task in ${[...descriptions.keys()]}`;
  const { rows } = await source.tx.execute<Work>(sql`
    with pieces as (
      select w.member_id, greatest(w.beginning, ${new Date(start).toISOString()}::timestamptz) as lo,
        least(w.finish, ${new Date(now).toISOString()}::timestamptz) as hi,
        case when w.attribution = 'corrected' or ${safe} then c.name end as client,
        case when w.attribution = 'corrected' or ${safe} then p.name end as project,
        case when ${safe} then w.clean_task end as task,
        coalesce(w.attribution = 'auto' and ${safe}, false) as automatic
      from (${blocks}) w
      join clients c on c.org_id = ${orgId} and c.id = w.client_id and not c.private
      left join projects p on p.org_id = c.org_id and p.id = w.project_id and p.client_id = c.id
      where (w.project_id is null or p.id is not null)
    ), days as (
      select member_id, client, project, task, automatic, d::date as day,
        least(hi, (d + interval '1 day') at time zone ${zone}) - greatest(lo, d at time zone ${zone}) as elapsed
      from pieces cross join lateral generate_series(
        date_trunc('day', lo at time zone ${zone}), hi at time zone ${zone}, interval '1 day'
      ) d
    )
    select member_id as "personId", day::text as date, client, project, task, automatic,
      sum(extract(epoch from elapsed))::float8 as seconds
    from days where elapsed > interval '0'
    group by member_id, day, client, project, task, automatic order by day, member_id, client, project, task, automatic`);
  return rows.map(({ personId, date, seconds, client, project, task, automatic }) => ({
    personId, date, seconds, client, project, task, ...(automatic && { automatic }),
    href: self ? `/my-week?date=${date}` : `/people/${personId}?range=day&date=${date}`,
  }));
}

export async function readAskFacts(session: Session, now = Date.now(), db: Db = appDb()): Promise<AskFacts> {
  if (!session?.memberId) throw new AccessError("Not signed in");
  const viewerId = session.memberId;
  type Self = { person: Person; today: string; pending: AskFacts["pending"]; zone: string; orgId: string };
  const result = await asAdmin<AskFacts | Self>(db, viewerId, async (tx) => {
    const [me] = (await tx.execute<{ orgId: string; name: string; role: Role; hr: boolean }>(sql`
      select org_id as "orgId", name, role, hr from members
      where id = app_admin_id() and status = 'active' and not support`)).rows;
    if (!me) throw new AccessError("You need an active work account.");
    if (me.role === "employee" || me.role === "approver") {
      const day = new Date(now).toISOString().slice(0, 10);
      const [mine] = (await tx.execute<{ zone: string; sheets: { weekStart: string; status: TimesheetStatus }[] }>(sql`
        select data->>'timeZone' as zone, data->'timesheets' as sheets
        from app_my_summary(${day}::date - 7, ${day}::date + 1) as data`)).rows;
      if (!mine?.zone) throw new AccessError("You need an active work account.");
      const today = localDate(now, mine.zone);
      const sheet = mine.sheets.find((x) => x.weekStart === mondayOf(today));
      const pending = me.role === "approver" ? await reviews(tx, me.orgId, null) : [];
      const person = { id: viewerId, name: me.name, team: "", installed: null, weekStatus: weekStatus(sheet?.status) };
      return { person, today, pending, zone: mine.zone, orgId: me.orgId };
    }

    const t = await loadOrg(tx, viewerId);
    const access = me.role === "admin" && me.hr ? dashboardAccess(t, session) : requireAdmin(t, session);
    const { org } = access;
    const zone = org.policy.timeZone;
    const today = localDate(now, zone);
    const week = mondayOf(today);
    if (me.hr) {
      const { rows } = await tx.execute<Person>(sql`
        select id, name, '' as team, joined as installed, case when not sent then 'missing' end as "weekStatus"
        from app_roster(${week}::date) where active order by name, id`);
      return { today, viewerId, scope: "hr", people: rows, work: [], pending: [] };
    }

    return adminFacts(tx, t, access, now);
  }, { isolationLevel: "repeatable read", accessMode: "read only" });

  if (!("person" in result)) return result;
  const { person, today, pending, orgId, zone } = result;
  const work = await db.transaction(async (tx) => {
    const [own] = (await tx.execute<{ months: number; installed: boolean }>(sql`
      select (o.retention->>'activityMonths')::int as months,
        exists (select 1 from devices d where d.org_id = m.org_id and d.member_id = m.id) as installed
      from members m join orgs o on o.id = m.org_id
      where m.id = ${viewerId} and m.org_id = ${orgId} and m.status = 'active'
        and m.role in ('employee', 'approver') and not m.support`)).rows;
    if (!own) throw new AccessError("You need an active work account.");
    person.installed = own.installed;
    return hours({ tx, viewerId }, orgId, zone, monthsBefore(today, Math.min(13, own.months)), now);
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
  const week = mondayOf(today);
  if (person.weekStatus === "returned" || (person.weekStatus === "missing" && work.some((x) => x.date >= week))) {
    pending.push({ label: "Review my week", href: `/my-week?date=${week}` });
  }
  return { today, viewerId, scope: "self", people: [person], work, pending };
}


export async function adminFacts(tx: Tx, t: Tables, access: Access, now: number,
  filters: { teamId?: string; clientId?: string; from?: string; until?: string; directory?: boolean } = {}): Promise<AskFacts> {
  const { org, member } = access;
  if (member.support || member.hr) throw new AccessError("You need an active work account.");
  if (filters.clientId && !t.clients.some(c => c.id === filters.clientId && !c.private))
    throw new AccessError("Choose an available client.");
  const viewerId = member.id;
  const zone = org.policy.timeZone;
  const today = localDate(now, zone);
  const week = mondayOf(today);
  const members = membersInScope(t, access, filters.teamId);
  const ids = members.map((m) => m.id);
  const teams = new Map(t.teams.filter((x) => !access.teamIds || access.teamIds.includes(x.id)).map((x) => [x.id, x.name]));
  const names = new Map<string, string[]>();
  for (const link of t.teamMembers) {
    const name = teams.get(link.teamId);
    if (name) names.set(link.memberId, [...(names.get(link.memberId) ?? []), name]);
  }
  const states = await tx.execute<{ id: string; installed: boolean; status: TimesheetStatus | null }>(sql`
    select m.id, exists (select 1 from devices d where d.org_id = m.org_id and d.member_id = m.id) as installed, t.status
    from members m left join timesheets t on t.org_id = m.org_id and t.member_id = m.id and t.week_start = ${week}
    where m.org_id = ${org.id} and m.id in (select app_visible_members())`);
  const byId = new Map(states.rows.map((x) => [x.id, x]));
  const people = members.map(({ id, name }) => ({
    id, name, team: names.get(id)?.sort().join(", ") ?? "",
    installed: byId.get(id)?.installed ?? null, weekStatus: weekStatus(byId.get(id)?.status),
  }));
  const pending = access.can.approve ? await reviews(tx, org.id, ids) : [];
  if (access.can.add && await tx.$count(waitingClients)) {
    pending.push({ label: "Check clients", href: "/clients/check" });
  }
  const cutoff = monthsBefore(today, Math.min(13, org.retention.activityMonths));
  const from = filters.from && filters.from > cutoff ? filters.from : cutoff;
  const until = filters.until ? Math.min(now, dayStart(filters.until, zone)) : now;
  const work = filters.directory || dayStart(from, zone) >= until ? []
    : await hours({ tx, ids }, org.id, zone, from, until, filters.clientId);
  return { today, viewerId, scope: access.teamIds ? "team" : "firm", people, work, pending };
}
