/** The org data model from SRS section 6, kept independent of the database that will store it. */

export type Role = "owner" | "admin" | "employee" | "approver";
export function roleLabel(role: Role) {
  return role === "employee" ? "Employee" : role === "approver" ? "Approver" : "Admin";
}

export type BlockKind = "work" | "idle" | "away";
export type TimesheetStatus = "draft" | "submitted" | "approved" | "rejected";

/** Someone owes a week's timesheet while it's unsent and has work in it: a saved sheet or tracked time. */
export const owesTimesheet = (status: TimesheetStatus | "missing", started: boolean) => started && status !== "submitted" && status !== "approved";

/** What an owner goes through when setting their firm up. "welcome" is done once they've opened setup, whether or not they carried on. */
export const SETUP_STEPS = ["welcome", "firm", "clients", "people", "access", "share"] as const;
export type SetupStep = (typeof SETUP_STEPS)[number];
/** What a director goes through for their own team, once the firm is set up. */
export const TEAM_STEPS = ["clients", "people"] as const satisfies readonly SetupStep[];
export type TeamStep = (typeof TEAM_STEPS)[number];
/** How a director's client came to their team: made `new` or picked, the assignments that came `on` with it, and when they `removed` a new one. */
export type AddedClient = { new?: boolean; on: string[]; removed?: number };

/** The AI a firm's people ask in Chat, each signed in to their own account on their own computer. */
export type FirmAi = "claude" | "codex";
export type ChatChoice = FirmAi | "hosted" | "claude-first";
export const localAi = (choice?: ChatChoice | null): FirmAi | null => choice === "claude-first" || choice === "claude" ? "claude" : choice === "codex" ? "codex" : null;

export type Org = {
  id: string;
  name: string;
  shortName: string;
  domains: string[];
  entraTenantId?: string | null;
  /** Timesheets are due on deadlineDay, the week's Monday being 1 and the Sunday after 14, at deadlineTime minutes after local midnight. */
  policy: { appRules?: import("../../../app/shared/managedApps").AppRule[]; timeZone: string; coreStart: number; coreEnd: number; workingDays: number[]; leaveTypes: string[]; deadlineDay: number; deadlineTime: number; ai?: ChatChoice };
  retention: { activityMonths: number; timesheetYears: number };
  /** firstDay is when staff start using Daylens, as the owner picked it. */
  setup?: { done: SetupStep[]; firstDay?: string; ownWork?: string };
};

export type Member = {
  id: string;
  orgId: string;
  entraObjectId?: string | null;
  clerkSubject?: string | null;
  managerId?: string | null;
  approverId?: string | null;
  email: string;
  name: string;
  title: string;
  role: Role;
  /** What an admin may do in the teams they see. Owners may do all of it. */
  hr?: boolean;
  canLeave: boolean;
  canApprove: boolean;
  canExport: boolean;
  canAdd: boolean;
  status: "active" | "deactivated";
  support?: boolean;
};

/** A department, or a team its lead made inside one. */
export type Team = { id: string; orgId: string; name: string; leadId?: string | null; departmentId?: string | null };
export type TeamMember = { orgId: string; teamId: string; memberId: string };
export type AccessLevel = "statistics" | "everything";
/** What an admin sees of one team, or of the whole firm when teamId is null. */
export type AccessGrant = { orgId: string; memberId: string; teamId: string | null; level: AccessLevel };
/** A client can be listed under several teams. */
export type ClientTeam = { orgId: string; clientId: string; teamId: string };
export type ClientAssignment = { orgId: string; memberId: string; clientId: string };
export type Device = { id: string; orgId: string; memberId: string; platform: "windows" | "macos" | "linux"; appVersion: string; lastSeenAt: number };
/** An archived client or project leaves the pickers but keeps its history; neither is ever deleted. */
export type Client = { id: string; orgId: string; name: string; code: string; aliases: string[]; domains: string[]; emailDomains: string[]; billable: boolean; private?: boolean; odooPartnerId?: number | null; archivedAt?: number };
export type Project = { id: string; orgId: string; clientId: string; name: string; code: string; keywords: string[]; billable: boolean; odooId?: number; odooName?: string; archivedAt?: number };
export type Assignment = { id: string; orgId: string; projectId: string; memberId?: string; teamId?: string; startsAt?: string; endsAt?: string };

export type Block = {
  id: string;
  orgId: string;
  memberId: string;
  deviceId: string;
  revision: number;
  start: number;
  end: number;
  kind: BlockKind;
  label?: string;
  summary?: string;
  app?: string;
  title?: string;
  siteDomain?: string;
  clientId?: string;
  projectId?: string;
  confidence?: number;
  /** Who set the client or project: the person in an hour edit, or Daylens. Absent when nothing did, or the desktop didn't say. */
  attribution?: "auto" | "corrected";
  evidence?: string[];
  deleted: boolean;
};

/** One row per member, local date and project; the row without a project holds unattributed work and idle time. */
export type DailyRollup = {
  orgId: string;
  memberId: string;
  date: string;
  projectId?: string;
  /** Set only on time with a client and no project, once splitClientTime has taken it out of the stored row. */
  clientId?: string;
  seconds: number;
  billableSeconds: number;
  coreSeconds: number;
  idleSeconds: number;
};

export type Timesheet = {
  id: string;
  orgId: string;
  memberId: string;
  weekStart: string;
  status: TimesheetStatus;
  submittedAt?: number;
  approvedBy?: string;
  approvedAt?: number;
  version: number;
  reviewNote?: string;
  changeRequest?: string;
};
export type TimesheetLine = { timesheetId: string; date: string; projectId: string; taskId?: string | null; taskName?: string | null; hours: number; description: string };
/** Whole days, startsOn to endsOn inclusive; the type is one of the org's leave types when it was recorded. */
export type Leave = { id: string; orgId: string; memberId: string; type: string; startsOn: string; endsOn: string; fromOdoo?: boolean };
export type AuditEntry = { orgId: string; actorId?: string; action: string; target: string; detail?: string; at: number };

export type Tables = {
  orgs: Org[];
  members: Member[];
  /** Daylens support, kept apart so no list or count of the firm's people includes it. */
  support?: Member[];
  teams: Team[];
  teamMembers: TeamMember[];
  accessGrants: AccessGrant[];
  devices: Device[];
  clients: Client[];
  clientTeams: ClientTeam[];
  clientAssignments: ClientAssignment[];
  projects: Project[];
  assignments: Assignment[];
  blocks: Block[];
  dailyRollups: DailyRollup[];
  timesheets: Timesheet[];
  timesheetLines: TimesheetLine[];
  leave: Leave[];
  auditLog: AuditEntry[];
};
