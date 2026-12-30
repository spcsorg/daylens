import type { Member, Org, Tables } from "../domain/model";

/** The member a signed-in session belongs to, and the visit it is when that's Daylens support in someone's firm. */
export type Session = { memberId: string; visit?: { id: string; canChange: boolean; endsAt: number; msLeft: number } };

export class AccessError extends Error {}

/** What an owner switches on for someone, apart from what they see. */
export type Power = "leave" | "approve" | "export" | "add";

export type Access = {
  org: Org;
  member: Member;
  /** Teams whose people they see in full. Null is the whole firm. */
  teamIds: string[] | null;
  /** Teams they see at least the totals of, those above included. Null is the whole firm. */
  totalTeamIds: string[] | null;
  can: Record<Power, boolean>;
};

/** The teams these grants reach, a department's with the teams its leads made. Null is the whole firm. */
function reach(t: Tables, grants: { teamId: string | null }[]) {
  if (grants.some((g) => !g.teamId)) return null;
  const given = new Set(grants.map((g) => g.teamId!));
  return t.teams.filter((x) => given.has(x.id) || (x.departmentId && given.has(x.departmentId))).map((x) => x.id);
}

/** The signed-in owner or admin, whatever they see. Anything that shows a person needs requireAdmin instead. */
export function dashboardAccess(t: Tables, session: Session | null): Access {
  if (!session) throw new AccessError("Not signed in");
  const member = [...t.members, ...(t.support ?? [])].find((m) => m.id === session.memberId);
  if (!member || member.status !== "active") throw new AccessError("You’re not a member of this organisation");
  if (member.role !== "owner" && member.role !== "admin") throw new AccessError("Only admins can open the dashboard");
  const org = t.orgs.find((o) => o.id === member.orgId);
  if (!org) throw new AccessError("You’re not a member of this organisation");
  if (member.role === "owner") return { org, member, teamIds: null, totalTeamIds: null, can: { leave: true, approve: true, export: true, add: true } };
  const grants = t.accessGrants.filter((g) => g.memberId === member.id);
  if (!grants.length) throw new AccessError("You don’t have access to any teams yet");
  if (member.hr) return { org, member, teamIds: [], totalTeamIds: [], can: { leave: false, approve: false, export: false, add: false } };
  return {
    org,
    member,
    teamIds: reach(t, grants.filter((g) => g.level === "everything")),
    totalTeamIds: reach(t, grants),
    can: { leave: member.canLeave, approve: member.canApprove, export: member.canExport, add: member.canAdd },
  };
}

export const seesPeople = (access: Access) => access.teamIds === null || access.teamIds.length > 0;

/** An owner, or an admin who sees at least one team's people. Refuses someone who sees only totals. */
export function requireAdmin(t: Tables, session: Session | null): Access {
  const access = dashboardAccess(t, session);
  if (!seesPeople(access)) throw new AccessError("You see your teams’ totals, not their people");
  return access;
}

const REFUSED: Record<Power, string> = {
  leave: "You need access to leave. The firm’s owner can give it to you",
  approve: "You need access to approve weeks. The firm’s owner can give it to you",
  export: "You need access to export. The firm’s owner can give it to you",
  add: "You need access to add people and clients. The firm’s owner can give it to you",
};

export function requirePower(access: Access, power: Power) {
  if (!access.can[power]) throw new AccessError(REFUSED[power]);
}

function members(t: Tables, access: Access, teamIds: string[] | null, everyone: boolean) {
  const ids = teamIds && new Set(t.teamMembers.filter((r) => teamIds.includes(r.teamId)).map((r) => r.memberId));
  return t.members.filter((m) => m.orgId === access.org.id && (everyone || m.status === "active") && (!ids || ids.has(m.id)));
}

/** Active people in the admin's scope, narrowed to one team when asked. `everyone` adds those who have left, whose hours still count. */
export function membersInScope(t: Tables, access: Access, teamId?: string, everyone = false): Member[] {
  if (teamId && access.teamIds && !access.teamIds.includes(teamId)) {
    throw new AccessError("That team is outside your admin scope");
  }
  return members(t, access, teamId ? [teamId] : access.teamIds, everyone);
}

/** Active people whose leave the viewer looks after: everyone in the teams they see anything of. */
export function leaveMembers(t: Tables, access: Access, teamId?: string, everyone = false): Member[] {
  if (!access.can.leave) return [];
  if (teamId && access.totalTeamIds && !access.totalTeamIds.includes(teamId)) return [];
  return members(t, access, teamId ? [teamId] : access.totalTeamIds, everyone);
}

/** The person or team an admin may assign: one of the two, in the org and in the admin's scope. New assignments need an active person. */
export function requireAssignee(t: Tables, access: Access, who: { memberId?: string; teamId?: string }, isNew: boolean) {
  if (who.memberId) {
    const member = t.members.find((m) => m.id === who.memberId && m.orgId === access.org.id);
    const inTeams = !access.teamIds || t.teamMembers.some((r) => r.memberId === who.memberId && access.teamIds!.includes(r.teamId));
    if (!member || !inTeams || (isNew && member.status !== "active")) throw new AccessError("That person is outside your admin scope");
    return;
  }
  const team = t.teams.find((x) => x.id === who.teamId && x.orgId === access.org.id);
  if (!team || (access.teamIds && !access.teamIds.includes(team.id))) throw new AccessError("That team is outside your admin scope");
}

/** Whether this person lists clients under a team: any of the firm's for an owner, only the ones they run for an admin of chosen teams, and never a lead's own. */
export const mayList = (t: Tables, access: Access, teamId: string) =>
  t.teams.some((x) => x.id === teamId && x.orgId === access.org.id && !x.leadId) && (!access.teamIds || access.teamIds.includes(teamId));

export function requireMemberInScope(t: Tables, access: Access, memberId: string, everyone = false): Member {
  const member = membersInScope(t, access, undefined, everyone).find((m) => m.id === memberId);
  if (!member) throw new AccessError("That person is outside your admin scope");
  return member;
}
