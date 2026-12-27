import { sql } from "drizzle-orm";
import { appDb, asAdmin, type Db } from "../db/client";
import { loadDevices, loadOrg } from "../db/store";
import { SETUP_STEPS, type Tables } from "../domain/model";
import { membersInScope, requireAdmin, type Session } from "./access";

/**
 * Who has started Daylens, for the first days. Someone has started once a computer of theirs has checked in. Those who haven't are
 * grouped under whoever leads their team, so the owner knows whom to ask, and the owner has everyone whose team nobody leads.
 */
export function started(t: Tables, session: Session, hours: boolean) {
  const access = requireAdmin(t, session);
  const { org, member } = access;
  const people = membersInScope(t, access).filter((m) => m.id !== member.id).sort((a, b) => a.name.localeCompare(b.name));
  const on = new Set(t.devices.map((d) => d.memberId));
  const teams = t.teams.filter((x) => x.orgId === org.id && !x.leadId);
  const inTeam = (id: string, teamId: string) => t.teamMembers.some((r) => r.memberId === id && r.teamId === teamId);
  const teamOf = (id: string) => teams.find((x) => inTeam(id, x.id));
  const owner = member.role === "owner" ? member : t.members.find((m) => m.orgId === org.id && m.role === "owner" && m.status === "active");
  /** Whoever sees everything in the team and approves its weeks. When several do, someone who works in it comes first. */
  const leadsOf = (teamId: string) => t.members
    .filter((m) => m.role === "admin" && m.status === "active" && m.canApprove && t.accessGrants.some((g) => g.memberId === m.id && g.level === "everything" && g.teamId === teamId))
    .sort((a, b) => Number(inTeam(b.id, teamId)) - Number(inTeam(a.id, teamId)) || a.name.localeCompare(b.name));
  const groups = new Map<string, { key: string; you: boolean; lead: string; team: string | null; people: string[] }>();
  for (const p of people.filter((m) => !on.has(m.id))) {
    const team = teamOf(p.id);
    // Someone who sees only some teams leads whoever they see here.
    const lead = access.teamIds ? member : (team && leadsOf(team.id).find((m) => m.id !== p.id)) ?? owner;
    const key = `${lead?.id}:${team?.id}`;
    const group = groups.get(key) ?? { key, you: lead?.id === member.id, lead: lead?.name ?? "", team: team?.name ?? null, people: [] };
    group.people.push(p.name);
    groups.set(key, group);
  }
  return {
    /** Whether anyone in view has recorded anything, ever. */
    hours,
    total: people.length,
    begun: people.filter((m) => on.has(m.id)).map(({ id, name }) => ({ id, name })),
    left: [...groups.values()].sort((a, b) => Number(a.you) - Number(b.you) || (a.team ?? "~").localeCompare(b.team ?? "~")),
    /** What an owner still has to do before anyone can start. */
    steps: member.role === "owner" ? SETUP_STEPS.filter((x) => x !== "welcome" && !(org.setup?.done ?? SETUP_STEPS).includes(x)) : [],
  };
}

export type Started = ReturnType<typeof started>;

export function getStarted(session: Session, db: Db = appDb()) {
  return asAdmin(db, session.memberId, async (tx) => {
    const t = await loadOrg(tx, session.memberId);
    const access = requireAdmin(t, session);
    await loadDevices(tx, t, access.org.id, 0, membersInScope(t, access).map((m) => m.id));
    const { rows } = await tx.execute<{ hours: boolean }>(sql`select exists (select 1 from daily_rollups where org_id = ${access.org.id} and seconds > 0) as hours`);
    return started(t, session, !!rows[0]?.hours);
  });
}
