import { and, eq, sql } from "drizzle-orm";
import { appDb, type Db, type Tx } from "../db/client";
import { assignments, members, projectRequests } from "../db/schema";
import { addDays, isoWeekday } from "../domain/time";
import { AccessError, type Session } from "./access";
import { audit, validDate, ValidationError } from "./catalog";

const unavailable = () => new AccessError("This request is unavailable.");
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

/**
 * Who answers a request: the person the People page names for someone's weeks (weeksGoTo), when that one may add projects, or else
 * the owner. Someone in a lead's own team goes to that lead. One sent on goes to the owner. What they can offer is only the projects they're on themselves (options).
 */
const routing = sql`
  from project_requests r
  join members m on m.org_id = r.org_id and m.id = r.member_id and m.status = 'active' and not m.support
  left join lateral (
    select t.id from teams t join team_members tm on tm.org_id = t.org_id and tm.team_id = t.id
    where t.org_id = m.org_id and tm.member_id = m.id and t.lead_id is null order by t.name, t.id limit 1
  ) dept on true
  left join lateral (
    select t.id, t.lead_id, t.department_id from teams t join team_members tm on tm.org_id = t.org_id and tm.team_id = t.id
    where t.org_id = m.org_id and tm.member_id = m.id and t.lead_id is not null and t.lead_id <> m.id order by t.name, t.id limit 1
  ) own on true
  left join lateral (select x.id, x.name from (
    select l.id, l.name, l.role = 'approver' or l.can_add or coalesce(l.id = own.lead_id, false) as adds from members l
    where l.org_id = m.org_id and l.id <> m.id and l.status = 'active' and not l.support and not l.hr and not r.forwarded
      and ((l.role = 'approver' and l.id = m.approver_id)
        or (l.role = 'admin' and l.can_approve and l.id = own.lead_id and exists (
          select 1 from access_grants g where g.org_id = l.org_id and g.member_id = l.id and g.level = 'everything' and (g.team_id is null or g.team_id in (own.id, own.department_id))))
        or (l.role = 'admin' and l.can_approve
          and not exists (select 1 from members o where o.org_id = m.org_id and o.id = m.manager_id and o.role = 'owner' and o.status = 'active')
          and exists (select 1 from access_grants g where g.org_id = l.org_id and g.member_id = l.id and g.level = 'everything' and (g.team_id is null or g.team_id = dept.id))))
    order by coalesce(l.id = m.approver_id, false) desc, coalesce(l.id = own.lead_id, false) desc, coalesce(l.id = m.manager_id, false) desc,
      exists (select 1 from access_grants g where g.org_id = l.org_id and g.member_id = l.id and g.level = 'everything' and g.team_id = dept.id) desc,
      exists (select 1 from team_members x where x.org_id = l.org_id and x.member_id = l.id and x.team_id = dept.id) desc, l.name, l.id limit 1
  ) x where x.adds) lead on true
  left join lateral (
    select o.id, o.name from members o where o.org_id = m.org_id and o.role = 'owner'
      and o.status = 'active' and not o.support and o.id <> m.id order by coalesce(o.id = m.manager_id, false) desc, o.name, o.id limit 1
  ) owner on true`;

export async function myProjectRequest(session: Session, week: string, db: Db = appDb()) {
  if (session.visit) return undefined;
  const [row] = (await db.execute<{ status: "pending" | "assigned" | "declined"; reviewer: string }>(sql`
    select r.status, coalesce(lead.name, owner.name) as reviewer ${routing}
    where r.member_id = ${session.memberId} and r.week_start = ${week}
  `)).rows;
  if (!row) return null;
  if (row.status === "pending" && !row.reviewer) return undefined;
  return row.status === "pending" ? { status: row.status, with: row.reviewer } : { status: row.status };
}

export async function askForProject(session: Session, input: Record<string, unknown>, db: Db = appDb()) {
  if (session.visit) throw unavailable();
  const { weekStart } = input;
  const reason = typeof input.reason === "string" ? input.reason.trim() : "";
  if (typeof weekStart !== "string" || !validDate(weekStart) || isoWeekday(weekStart) !== 1 ||
      Object.keys(input).some(k => k !== "reason" && k !== "weekStart")) throw unavailable();
  if (!reason || reason.length > 1000 || reason.includes("\0")) throw new ValidationError({ form: "Describe your work in 1 to 1,000 characters." });
  return db.transaction(async tx => {
    const { memberId } = session;
    const [me] = await tx.select().from(members).where(and(eq(members.id, memberId), eq(members.status, "active"), eq(members.support, false))).for("update");
    if (!me || me.role === "owner") throw unavailable();
    const [old] = await tx.select().from(projectRequests).where(and(eq(projectRequests.memberId, memberId), eq(projectRequests.weekStart, weekStart))).for("update");
    if (old?.status === "pending") {
      if (old.reason === reason) return;
      throw new ValidationError({ form: "You already have a request for this week." });
    }
    if (old) await tx.delete(projectRequests).where(eq(projectRequests.id, old.id));
    const [request] = await tx.insert(projectRequests).values({ memberId, orgId: me.orgId, weekStart, reason }).returning();
    const result = await tx.execute(sql`select 1 ${routing} where r.id = ${request!.id} and owner.id is not null`);
    if (!result.rowCount) throw unavailable();
    await audit(tx, { member: me, org: { id: me.orgId } }, "project.requested", `member:${memberId}`);
  });
}

const inbox = (actor: string) => sql`${routing}
  where r.status = 'pending' and r.org_id = (select org_id from members where id = ${actor})
    and coalesce(lead.id, owner.id) = ${actor}`;

export async function waitingProjects(session: Session, db: Db = appDb()) {
  if (session.visit) return 0;
  const [row] = (await db.execute<{ count: number }>(sql`select count(*)::int ${inbox(session.memberId)}`)).rows;
  return row!.count;
}

async function options(tx: Tx, actor: string, week: string) {
  return (await tx.execute<{ id: string; name: string; client: string }>(sql`
    select p.id, p.name, c.name as client
    from members v join orgs o on o.id = v.org_id
    join projects p on p.org_id = v.org_id and p.archived_at is null
    join clients c on c.org_id = p.org_id and c.id = p.client_id and c.archived_at is null
    where v.id = ${actor} and v.status = 'active' and not v.support and not v.hr
      and (not c.private or v.role = 'owner' or (v.role = 'admin' and v.can_add)) and (
      v.role = 'owner' or exists (
        select 1 from assignments a where a.org_id = v.org_id and a.project_id = p.id
          and (a.member_id = v.id or exists (select 1 from team_members t where t.org_id = v.org_id and t.team_id = a.team_id and t.member_id = v.id))
          and (a.starts_at is null or a.starts_at <= least(${week}::date, (now() at time zone (o.policy->>'timeZone'))::date))
          and (a.ends_at is null or a.ends_at >= greatest(${week}::date + 6, (now() at time zone (o.policy->>'timeZone'))::date))))
    order by c.name, p.name, p.id`)).rows;
}

export async function projectInbox(session: Session, db: Db = appDb()) {
  if (session.visit) return { requests: [], projects: [] };
  return db.transaction(async tx => {
    const requests = (await tx.execute<{ id: string; name: string; reason: string; weekStart: string; canForward: boolean }>(sql`
      select r.id, m.name, r.reason, r.week_start::text as "weekStart", lead.id is not null as "canForward"
      ${inbox(session.memberId)} order by r.requested_at, r.id
    `)).rows;
    return { requests, projects: requests.length ? await options(tx, session.memberId, requests[0]!.weekStart) : [] };
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}

export async function decideProject(session: Session, input: Record<string, unknown>, db: Db = appDb()) {
  const { id, action, projectId } = input;
  if (session.visit || typeof id !== "string" || !uuid.test(id)) throw unavailable();
  return db.transaction(async tx => {
    const actor = session.memberId;
    const [row] = (await tx.execute<{ member: string; org: string; week: string; canForward: boolean }>(sql`
      select m.id as member, m.org_id as org, r.week_start::text as week, lead.id is not null as "canForward"
      ${inbox(actor)} and r.id = ${id} for update of r, m
    `)).rows;
    if (!row) throw unavailable();
    const access = { member: { id: actor }, org: { id: row.org } };
    if (action === "assign") {
      if (typeof projectId !== "string" || !(await options(tx, actor, row.week)).some(p => p.id === projectId)) throw unavailable();
      const startsAt = row.week;
      const endsAt = addDays(row.week, 6);
      const existing = await tx.execute(sql`select 1 from assignments a where a.org_id = ${row.org} and a.project_id = ${projectId}
        and (a.member_id = ${row.member} or exists (select 1 from team_members t where t.org_id = a.org_id and t.member_id = ${row.member} and t.team_id = a.team_id))
        and (a.starts_at is null or a.starts_at <= ${startsAt}) and (a.ends_at is null or a.ends_at >= ${endsAt})`);
      if (!existing.rowCount) {
        await tx.insert(assignments).values({ orgId: row.org, memberId: row.member, projectId, startsAt, endsAt });
        await audit(tx, access, "assignment.created", `project:${projectId}/member:${row.member}`);
      }
      await tx.update(projectRequests).set({ status: "assigned" }).where(eq(projectRequests.id, id));
    } else if (action === "forward" && row.canForward) {
      await tx.update(projectRequests).set({ forwarded: true }).where(eq(projectRequests.id, id));
    } else if (action === "decline") {
      await tx.update(projectRequests).set({ status: "declined" }).where(eq(projectRequests.id, id));
    } else throw unavailable();
    await audit(tx, access, `project.request_${action}`, `member:${row.member}`);
  }, { isolationLevel: "serializable" });
}
