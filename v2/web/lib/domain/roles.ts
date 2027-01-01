import type { Member, Tables } from "./model";

/** What someone is to the firm, in the words its people use. Access that isn't one of these, such as seeing only totals, is "custom" and changes in Settings. */
export type FirmRole = "owner" | "admin" | "director" | "approver" | "staff" | "custom";
/** The roles an owner can give. */
export type GivenRole = Exclude<FirmRole, "owner" | "custom">;

export const ROLES: { value: GivenRole; label: string; detail: string }[] = [
  { value: "staff", label: "Staff", detail: "Records time and sends a week" },
  { value: "approver", label: "Approver", detail: "Also approves the weeks of people you choose" },
  { value: "director", label: "Director", detail: "Also sees their team’s hours and approves their weeks" },
  { value: "admin", label: "Admin", detail: "Sees the whole firm, and adds people and clients" },
];

export const ROLE_NAMES: Record<FirmRole, string> = { owner: "Owner", admin: "Admin", director: "Director", approver: "Approver", staff: "Staff", custom: "Admin" };

/** HR is access of its own, so it goes by its own name. */
export const roleNameOf = (t: Tables, m: Member) => (m.hr ? "HR" : ROLE_NAMES[roleOf(t, m)]);

export function roleOf(t: Tables, m: Member): FirmRole {
  if (m.role === "employee") return "staff";
  if (m.role !== "admin") return m.role;
  const grants = t.accessGrants.filter((g) => g.memberId === m.id);
  if (!grants.length || !m.canApprove || grants.some((g) => g.level !== "everything")) return "custom";
  if (grants.every((g) => g.teamId)) return "director";
  return m.canAdd ? "admin" : "custom";
}

/** Whoever sees everything in the team and approves its weeks. When several do, someone who works in it comes first. */
export function leadsOf(t: Tables, teamId: string) {
  const inTeam = (m: Member) => Number(t.teamMembers.some((r) => r.memberId === m.id && r.teamId === teamId));
  return t.members
    .filter((m) => m.role === "admin" && m.status === "active" && m.canApprove && t.accessGrants.some((g) => g.memberId === m.id && g.level === "everything" && g.teamId === teamId))
    .sort((a, b) => inTeam(b) - inTeam(a) || a.name.localeCompare(b.name));
}

/** Whether this admin approves the weeks of the whole firm. */
export const approvesAll = (t: Tables, m: Member) =>
  m.role === "admin" && m.status === "active" && m.canApprove && t.accessGrants.some((g) => g.memberId === m.id && g.level === "everything" && !g.teamId);

/**
 * Whose hands someone's weeks go to when no approver is named: the person they report to if that one may approve them, or else
 * whoever leads their department, or approves the whole firm's weeks. Nobody when there's no such person, never the owner for want of
 * one. Only for saying a name: what anyone sees and approves comes from their access, and an owner sees every week.
 */
export function weeksGoTo(t: Tables, m: Member, departmentId?: string): Member | undefined {
  if (m.role === "owner") return;
  const leads = departmentId ? leadsOf(t, departmentId).filter((x) => x.id !== m.id) : [];
  const manager = t.members.find((x) => x.id === m.managerId && x.orgId === m.orgId && x.id !== m.id);
  if (manager && ((manager.role === "owner" && manager.status === "active") || approvesAll(t, manager) || leads.some((x) => x.id === manager.id))) return manager;
  const here = (x: Member) => Number(t.teamMembers.some((r) => r.memberId === x.id && r.teamId === departmentId));
  return leads[0] ?? t.members.filter((x) => x.orgId === m.orgId && x.id !== m.id && approvesAll(t, x)).sort((a, b) => here(b) - here(a) || a.name.localeCompare(b.name))[0];
}
