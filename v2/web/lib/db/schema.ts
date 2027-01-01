import { sql } from "drizzle-orm";
import type { AddedClient, Org, SetupStep, TeamStep } from "../domain/model";
import { boolean, check, customType, date, foreignKey, index, uniqueIndex, integer, jsonb, pgEnum, pgTable, primaryKey, real, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";

export const role = pgEnum("member_role", ["owner", "admin", "employee", "approver"]);
export const adminScope = pgEnum("admin_scope", ["org", "teams"]);
/** Statistics is a team's totals without its people; everything is its people, hours, days and apps too. */
export const accessLevel = pgEnum("access_level", ["statistics", "everything"]);
export const memberStatus = pgEnum("member_status", ["active", "deactivated"]);
export const blockKind = pgEnum("block_kind", ["work", "idle", "away"]);
export const blockAttribution = pgEnum("block_attribution", ["auto", "corrected"]);
export const timesheetStatus = pgEnum("timesheet_status", ["draft", "submitted", "approved", "rejected"]);

const id = () => uuid().primaryKey().defaultRandom();
const orgId = () => uuid().notNull().references(() => orgs.id, { onDelete: "cascade" });
const memberId = () => uuid().notNull().references(() => members.id, { onDelete: "cascade" });
const at = () => timestamp({ withTimezone: true, mode: "date" });
const bytea = customType<{ data: Buffer }>({ dataType: () => "bytea" });

export const orgs = pgTable("orgs", {
  id: id(),
  name: text().notNull(),
  shortName: text().notNull(),
  domains: text().array().notNull(),
  entraTenantId: text().unique(),
  policy: jsonb().$type<Org["policy"]>().notNull(),
  retention: jsonb().$type<{ activityMonths: number; timesheetYears: number }>().notNull(),
  /** The setup steps the firm's owner has finished. */
  setup: jsonb().$type<{ done: SetupStep[]; firstDay?: string; ownWork?: string }>().notNull().default({ done: [] }),
});

export const members = pgTable(
  "members",
  {
    id: id(),
    orgId: orgId(),
    entraObjectId: text(),
    clerkSubject: text().unique(),
    managerId: uuid(),
    approverId: uuid(),
    email: text().notNull(),
    name: text().notNull(),
    title: text().notNull(),
    role: role().notNull(),
    /** Not read since access_grants. Kept so the dashboard before it still runs on this database. */
    adminScope: adminScope(),
    hr: boolean().notNull().default(false),
    canLeave: boolean().notNull().default(false),
    canApprove: boolean().notNull().default(false),
    canExport: boolean().notNull().default(false),
    canAdd: boolean().notNull().default(false),
    status: memberStatus().notNull(),
    /** Daylens support in this firm. Has no sign-in of its own and no access outside an open visit. */
    support: boolean().notNull().default(false),
  },
  (t) => [
    unique().on(t.orgId, t.id),
    uniqueIndex("members_one_support").on(t.orgId).where(sql`${t.support}`),
    uniqueIndex().on(t.orgId, t.entraObjectId),
    uniqueIndex("members_org_email").on(t.orgId, sql`lower(btrim(${t.email}))`),
    foreignKey({ columns: [t.orgId, t.approverId], foreignColumns: [t.orgId, t.id] }),
    foreignKey({ columns: [t.orgId, t.managerId], foreignColumns: [t.orgId, t.id] }),
    check("members_no_self_manager", sql`${t.managerId} <> ${t.id}`),
    check("members_no_self_approval", sql`${t.approverId} <> ${t.id}`),
  ],
);

/** Local sample sign-ins only. Clerk manages work sessions. */
export const sessions = pgTable("sessions", {
  sessionToken: text().primaryKey(),
  memberId: memberId(),
  expires: at().notNull(),
});

/** Who may open the page over every firm. Added by db:add-operator, never from a page. */
export const operators = pgTable("operators", { id: id(), clerkSubject: text().notNull().unique(), email: text().notNull() });

/** Each time an operator opened a firm: why, from which sign-in, and until when. */
export const visits = pgTable(
  "visits",
  {
    id: id(),
    orgId: orgId(),
    operatorId: uuid().notNull().references(() => operators.id, { onDelete: "cascade" }),
    sessionId: text().notNull(),
    reason: text().notNull(),
    canChange: boolean().notNull().default(false),
    startedAt: at().notNull(),
    endsAt: at().notNull(),
    endedAt: at(),
  },
  (t) => [
    uniqueIndex("visits_one_open_per_firm").on(t.orgId).where(sql`${t.endedAt} is null`),
    uniqueIndex("visits_one_open_per_operator").on(t.operatorId).where(sql`${t.endedAt} is null`),
  ],
);

/** A department, or a team its lead made inside one. A lead's people are in both, so the department still covers them. */
export const teams = pgTable(
  "teams",
  { id: id(), orgId: orgId(), name: text().notNull(), leadId: uuid().unique(), departmentId: uuid() },
  (t) => [
    unique().on(t.orgId, t.id),
    foreignKey({ columns: [t.orgId, t.leadId], foreignColumns: [members.orgId, members.id] }),
    foreignKey({ columns: [t.orgId, t.departmentId], foreignColumns: [t.orgId, t.id] }),
    check("teams_lead_in_department", sql`(${t.leadId} is null) = (${t.departmentId} is null)`),
  ],
);

export const teamMembers = pgTable(
  "team_members",
  {
    orgId: orgId(),
    teamId: uuid().notNull(),
    memberId: uuid().notNull(),
    /** Not read since access_grants, as members.adminScope. */
    isAdminScope: boolean().notNull().default(false),
  },
  (t) => [
    primaryKey({ columns: [t.orgId, t.teamId, t.memberId] }),
    index().on(t.teamId),
    index().on(t.memberId),
    foreignKey({ columns: [t.orgId, t.teamId], foreignColumns: [teams.orgId, teams.id] }).onDelete("cascade"),
    foreignKey({ columns: [t.orgId, t.memberId], foreignColumns: [members.orgId, members.id] }).onDelete("cascade"),
  ],
);

/** What an admin sees: a level for one team, or for the whole firm when there's no team. Owners need none. */
export const accessGrants = pgTable(
  "access_grants",
  { orgId: orgId(), memberId: uuid().notNull(), teamId: uuid(), level: accessLevel().notNull() },
  (t) => [
    unique().on(t.orgId, t.memberId, t.teamId).nullsNotDistinct(),
    foreignKey({ columns: [t.orgId, t.memberId], foreignColumns: [members.orgId, members.id] }).onDelete("cascade"),
    foreignKey({ columns: [t.orgId, t.teamId], foreignColumns: [teams.orgId, teams.id] }).onDelete("cascade"),
  ],
);

export const devices = pgTable(
  "devices",
  {
    id: id(),
    orgId: orgId(),
    memberId: memberId(),
    platform: text().$type<"windows" | "macos" | "linux">().notNull(),
    appVersion: text().notNull(),
    lastSeenAt: at().notNull(),
  },
  (t) => [index().on(t.orgId, t.lastSeenAt)],
);

export const clients = pgTable(
  "clients",
  {
    id: id(),
    orgId: orgId(),
    name: text().notNull(),
    code: text().notNull(),
    aliases: text().array().notNull(),
    domains: text().array().notNull(),
    emailDomains: text().array().notNull().default(sql`'{}'`),
    billable: boolean().notNull(),
    /** Hidden from staff who aren't on it, and from anyone who sees only team totals. */
    odooPartnerId: integer(),
    private: boolean().notNull().default(false),
    archivedAt: at(),
  },
  (t) => [unique().on(t.orgId, t.id), uniqueIndex("clients_partner").on(t.orgId, t.odooPartnerId), uniqueIndex("clients_org_id_code_index").on(t.orgId, sql`lower(${t.code})`)],
);

/** The teams a client is listed under. It gives nobody the client. */
export const clientTeams = pgTable(
  "client_teams",
  { orgId: orgId(), clientId: uuid().notNull(), teamId: uuid().notNull() },
  (t) => [
    primaryKey({ columns: [t.orgId, t.clientId, t.teamId] }),
    foreignKey({ columns: [t.orgId, t.clientId], foreignColumns: [clients.orgId, clients.id] }).onDelete("cascade"),
    foreignKey({ columns: [t.orgId, t.teamId], foreignColumns: [teams.orgId, teams.id] }).onDelete("cascade"),
  ],
);

/**
 * The companies the firm has in Odoo, loaded by db:load-odoo-clients, for a director to find one and add it. Nothing else reads it: it isn't
 * sent to the app, and no hours are matched with it. One company can have several records, and `shownAs` is the one that stands for them.
 */
export const odooClients = pgTable(
  "odoo_clients",
  {
    orgId: orgId(),
    odooId: integer().notNull(),
    name: text().notNull(),
    /** Odoo has sold to it. The rest are in Odoo and may never have been a client. */
    isClient: boolean().notNull(),
    maybePerson: boolean().notNull(),
    shownAs: integer().notNull(),
    /** Its open project, by its clear name and by Odoo's. */
    projectName: text(),
    projectOdooName: text(),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.odooId] })],
);

/** How far a director is with their own team's setup, and the clients they added in it: new to the firm, or one that had no team. */
export const teamSetups = pgTable(
  "team_setups",
  {
    memberId: uuid().primaryKey(),
    orgId: orgId(),
    done: jsonb().$type<TeamStep[]>().notNull().default([]),
    added: jsonb().$type<Record<string, AddedClient>>().notNull().default({}),
  },
  (t) => [foreignKey({ columns: [t.orgId, t.memberId], foreignColumns: [members.orgId, members.id] }).onDelete("cascade")],
);

export const clientAssignments = pgTable(
  "client_assignments",
  { orgId: orgId(), memberId: uuid().notNull(), clientId: uuid().notNull() },
  (t) => [
    primaryKey({ columns: [t.orgId, t.memberId, t.clientId] }),
    foreignKey({ columns: [t.orgId, t.memberId], foreignColumns: [members.orgId, members.id] }).onDelete("cascade"),
    foreignKey({ columns: [t.orgId, t.clientId], foreignColumns: [clients.orgId, clients.id] }).onDelete("cascade"),
  ],
);

export const projects = pgTable(
  "projects",
  {
    id: id(),
    orgId: orgId(),
    clientId: uuid().notNull(),
    name: text().notNull(),
    code: text().notNull(),
    keywords: text().array().notNull(),
    billable: boolean().notNull(),
    odooId: integer(),
    /** What Odoo calls it, exactly, when people here know it by a clearer name. For finding it, and never sent to the app to match. */
    odooName: text(),
    archivedAt: at(),
  },
  (t) => [
    unique().on(t.orgId, t.id),
    uniqueIndex("projects_org_id_code_index").on(t.orgId, sql`lower(${t.code})`),
    foreignKey({ columns: [t.orgId, t.clientId], foreignColumns: [clients.orgId, clients.id] }).onDelete("cascade"),
  ],
);

export const projectRequests = pgTable(
  "project_requests",
  {
    id: id(),
    orgId: orgId(),
    memberId: uuid().notNull(),
    weekStart: date().notNull(),
    reason: text().notNull(),
    forwarded: boolean().notNull().default(false),
    status: text().$type<"pending" | "assigned" | "declined">().notNull().default("pending"),
    requestedAt: at().notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ columns: [t.orgId, t.memberId], foreignColumns: [members.orgId, members.id] }).onDelete("cascade"),
    uniqueIndex("project_request_week").on(t.memberId, t.weekStart),
    check("project_request_monday", sql`extract(isodow from ${t.weekStart}) = 1`),
    check("project_request_reason", sql`char_length(btrim(${t.reason})) between 1 and 1000`),
    check("project_request_status", sql`${t.status} in ('pending', 'assigned', 'declined')`),
  ],
);

export const assignments = pgTable(
  "assignments",
  {
    id: id(),
    orgId: orgId(),
    projectId: uuid().notNull(),
    memberId: uuid(),
    teamId: uuid(),
    startsAt: date({ mode: "string" }),
    endsAt: date({ mode: "string" }),
  },
  (t) => [
    index().on(t.projectId),
    foreignKey({ columns: [t.orgId, t.projectId], foreignColumns: [projects.orgId, projects.id] }).onDelete("cascade"),
    foreignKey({ columns: [t.orgId, t.memberId], foreignColumns: [members.orgId, members.id] }).onDelete("cascade"),
    foreignKey({ columns: [t.orgId, t.teamId], foreignColumns: [teams.orgId, teams.id] }).onDelete("cascade"),
    check("assignments_one_assignee", sql`(${t.memberId} is null) <> (${t.teamId} is null)`),
    check("assignments_dates_in_order", sql`${t.endsAt} is null or ${t.startsAt} is null or ${t.endsAt} >= ${t.startsAt}`),
  ],
);

export const blocks = pgTable(
  "blocks",
  {
    id: text().primaryKey(),
    orgId: orgId(),
    memberId: memberId(),
    deviceId: uuid().notNull().references(() => devices.id, { onDelete: "cascade" }),
    revision: integer().notNull(),
    start: at().notNull(),
    end: at().notNull(),
    kind: blockKind().notNull(),
    label: text(),
    summary: text(),
    app: text(),
    title: text(),
    siteDomain: text(),
    clientId: uuid().references(() => clients.id),
    projectId: uuid().references(() => projects.id),
    confidence: real(),
    attribution: blockAttribution(),
    evidence: text().array(),
    deleted: boolean().notNull().default(false),
  },
  (t) => [
    index().on(t.orgId, t.memberId, t.start),
    index("blocks_projectless_work_end").on(t.orgId, t.memberId, t.end)
      .where(sql`${t.projectId} is null and ${t.kind} = 'work' and not ${t.deleted}`),
  ],
);

export const dailyRollups = pgTable(
  "daily_rollups",
  {
    orgId: orgId(),
    memberId: memberId(),
    date: date({ mode: "string" }).notNull(),
    projectId: uuid().references(() => projects.id),
    seconds: real().notNull(),
    billableSeconds: real().notNull(),
    coreSeconds: real().notNull(),
    idleSeconds: real().notNull(),
  },
  (t) => [index().on(t.orgId, t.date), index().on(t.memberId, t.date)],
);

export const timesheets = pgTable(
  "timesheets",
  {
    id: id(),
    orgId: orgId(),
    memberId: memberId(),
    weekStart: date({ mode: "string" }).notNull(),
    status: timesheetStatus().notNull(),
    submittedAt: at(),
    approvedBy: uuid().references(() => members.id),
    approvedAt: at(),
    /** Bumped by a trigger on every change to the timesheet or its lines, so a review of an older copy is refused. */
    version: integer().notNull().default(1),
    /** Why it was sent back, or why it was reopened. */
    reviewNote: text(),
  },
  (t) => [
    index().on(t.orgId, t.weekStart),
    index().on(t.memberId, t.weekStart),
    check("timesheets_rejected_has_note", sql`${t.status} <> 'rejected' or coalesce(${t.reviewNote}, '') ~ '\\S'`),
    check("timesheets_approved_has_approver", sql`${t.status} <> 'approved' or (${t.approvedBy} is not null and ${t.approvedAt} is not null)`),
  ],
);

/** A task belongs to one project and inherits that project's assignments. */
export const projectTasks = pgTable(
  "project_tasks",
  {
    id: id(),
    orgId: orgId(),
    projectId: uuid().notNull(),
    name: text().notNull(),
    odooId: integer(),
    archivedAt: at(),
  },
  (t) => [
    unique().on(t.projectId, t.id),
    uniqueIndex("project_tasks_odoo").on(t.orgId, t.odooId),
    uniqueIndex("project_tasks_name").on(t.projectId, sql`lower(btrim(${t.name}))`),
    foreignKey({ columns: [t.orgId, t.projectId], foreignColumns: [projects.orgId, projects.id] }).onDelete("cascade"),
    check("project_tasks_name_length", sql`char_length(btrim(${t.name})) between 1 and 120`),
  ],
);

/** A sent week stays locked until its reviewer sends it back. */
export const weekChanges = pgTable(
  "week_changes",
  {
    timesheetId: uuid().primaryKey().references(() => timesheets.id, { onDelete: "cascade" }),
    orgId: orgId(), memberId: uuid().notNull(), reason: text().notNull(), requestedAt: at().defaultNow().notNull(),
  },
  (t) => [foreignKey({ columns: [t.orgId, t.memberId], foreignColumns: [members.orgId, members.id] }).onDelete("cascade")],
);

export const timesheetLines = pgTable(
  "timesheet_lines",
  {
    timesheetId: uuid().notNull().references(() => timesheets.id, { onDelete: "cascade" }),
    date: date({ mode: "string" }).notNull(),
    projectId: uuid().notNull().references(() => projects.id),
    taskId: uuid(),
    taskName: text(),
    hours: real().notNull(),
    description: text().notNull(),
  },
  (t) => [
    index().on(t.timesheetId),
    foreignKey({ name: "line_task", columns: [t.projectId, t.taskId], foreignColumns: [projectTasks.projectId, projectTasks.id] }),
    check("line_task_name", sql`(${t.taskId} is null) = (${t.taskName} is null)`),
    check("timesheet_lines_quarter_hours", sql`${t.hours} > 0 and ${t.hours} <= 24 and ${t.hours} * 4 = trunc(${t.hours} * 4)`),
  ],
);

/** Leave an admin recorded for a person: whole days from startsOn to endsOn, inclusive. Only working days inside it count. */
export const leave = pgTable(
  "leave",
  {
    id: id(),
    orgId: orgId(),
    memberId: memberId(),
    type: text().notNull(),
    startsOn: date({ mode: "string" }).notNull(),
    endsOn: date({ mode: "string" }).notNull(),
    /** The hr.leave record it came from. Leave typed into Daylens has none. */
    odooId: integer(),
    /** The last run couldn't tell from Odoo whether it still stands. It stays, and can be changed or removed here. */
    odooUnsure: boolean().notNull().default(false),
  },
  (t) => [index().on(t.orgId, t.startsOn), index().on(t.memberId, t.startsOn), unique().on(t.orgId, t.odooId), check("leave_dates_in_order", sql`${t.endsOn} >= ${t.startsOn}`)],
);

export const auditLog = pgTable(
  "audit_log",
  {
    id: id(),
    orgId: orgId(),
    actorId: uuid().references(() => members.id),
    action: text().notNull(),
    target: text().notNull(),
    /** What the action needs said: a send-back comment, a reopen reason, or the hours a saved week changed. */
    detail: text(),
    at: at().notNull().default(sql`now()`),
  },
  (t) => [index().on(t.orgId, t.at)],
);

/** Where approved hours go in Odoo. The app role may write the API key but never read it; only the server's own connection does. */
export const odooConnections = pgTable("odoo_connections", {
  orgId: uuid().primaryKey().references(() => orgs.id, { onDelete: "cascade" }),
  url: text().notNull(),
  database: text().notNull(),
  login: text().notNull(),
  apiKey: text().notNull(),
  leaveSync: boolean().notNull().default(false),
  leaveSyncedAt: at(),
  /** Why the last try failed, until one works. */
  leaveProblem: text(),
  leaveSkipped: jsonb().$type<{ name: string; reason: string }[]>().notNull().default([]),
});

/** The Odoo timesheet line each approved Daylens line became, so sending a week again updates instead of duplicating. */
export const odooLines = pgTable(
  "odoo_lines",
  {
    orgId: orgId(),
    timesheetId: uuid().notNull().references(() => timesheets.id, { onDelete: "cascade" }),
    date: date({ mode: "string" }).notNull(),
    projectId: uuid().notNull(),
    taskKey: text().default("").notNull(),
    // Null from just before import until Odoo confirms the destination ID.
    odooId: integer(),
  },
  (t) => [primaryKey({ columns: [t.timesheetId, t.date, t.projectId, t.taskKey] })],
);

/** Only the desktop that opened the browser can redeem its code. */
export const desktopCodes = pgTable(
  "desktop_codes",
  {
    codeHash: text().primaryKey(), orgId: orgId(), memberId: uuid().notNull(), subject: text().notNull(),
    challenge: text().notNull(), expiresAt: at().notNull(),
  },
  (t) => [foreignKey({ columns: [t.orgId, t.memberId], foreignColumns: [members.orgId, members.id] }).onDelete("cascade")],
);

/** One-time codes from the page that connects Claude, by hash. Each works once, for five minutes. */
export const claudeCodes = pgTable(
  "claude_codes",
  { codeHash: text().primaryKey(), orgId: orgId(), memberId: uuid().notNull(), changesOnly: boolean().notNull().default(false), work: boolean().notNull().default(false), redirectUri: text().notNull(), challenge: text().notNull(), expiresAt: at().notNull() },
  (t) => [foreignKey({ columns: [t.orgId, t.memberId], foreignColumns: [members.orgId, members.id] }).onDelete("cascade")],
);

/** A person's Claude, connected. Tokens are kept only as hashes, and the app role can't read even those. */
export const claudeConnections = pgTable(
  "claude_connections",
  {
    id: id(),
    orgId: orgId(),
    memberId: uuid().notNull(),
    changesOnly: boolean().notNull().default(false),
    /** Allowed to answer about work, at the person's own level. Connections from before keep only what they were allowed. */
    work: boolean().notNull().default(false),
    accessHash: text().notNull().unique(),
    accessExpires: at().notNull(),
    refreshHash: text().notNull().unique(),
    refreshExpires: at().notNull(),
    /** The refresh token this one replaced, so a copied one that is used again ends the connection. */
    previousHash: text(),
    rotatedAt: at(),
    connectedAt: at().notNull(),
  },
  (t) => [foreignKey({ columns: [t.orgId, t.memberId], foreignColumns: [members.orgId, members.id] }).onDelete("cascade")],
);

/** What a firm and each of its people may spend on Chat in a month, in US cents. No row, or a zero, keeps Chat off. */
export const chatCaps = pgTable("chat_caps", {
  orgId: orgId().primaryKey(),
  firmCents: integer().notNull(),
  personCents: integer().notNull(),
}, (t) => [check("chat_caps_not_negative", sql`${t.firmCents} >= 0 and ${t.personCents} >= 0`)]);

/** One call to the AI for Chat: who, when and what it cost, never what was asked or answered. */
export const chatCalls = pgTable(
  "chat_calls",
  {
    id: id(),
    orgId: orgId(),
    memberId: uuid().notNull(),
    at: at().notNull(),
    model: text().notNull(),
    inputTokens: integer(),
    outputTokens: integer(),
    /** Millionths of a US dollar. The most the call could cost until it ends, then what it did. */
    cost: integer().notNull(),
  },
  (t) => [
    index().on(t.orgId, t.at),
    foreignKey({ columns: [t.orgId, t.memberId], foreignColumns: [members.orgId, members.id] }).onDelete("cascade"),
  ],
);

/** Clients Claude sent for a person to check. None is a client until that person adds it. */
export const waitingClients = pgTable(
  "waiting_clients",
  {
    id: id(),
    orgId: orgId(),
    memberId: uuid().notNull(),
    name: text().notNull(),
    project: text().notNull(),
    teamId: uuid().references(() => teams.id, { onDelete: "set null" }),
    sentAt: at().notNull().default(sql`now()`),
  },
  (t) => [
    uniqueIndex("waiting_clients_once").on(t.memberId, sql`lower(${t.name})`, sql`lower(${t.project})`),
    foreignKey({ columns: [t.orgId, t.memberId], foreignColumns: [members.orgId, members.id] }).onDelete("cascade"),
    check("waiting_clients_length", sql`char_length(${t.name}) between 1 and 120 and char_length(${t.project}) <= 120`),
  ],
);

/** A person's photo from the firm's own records, small enough for a list. Only the server's own connection writes one. */
export const photos = pgTable(
  "photos",
  { memberId: uuid().primaryKey(), orgId: orgId(), jpeg: bytea().notNull(), savedAt: at().notNull().default(sql`now()`) },
  (t) => [
    foreignKey({ columns: [t.orgId, t.memberId], foreignColumns: [members.orgId, members.id] }).onDelete("cascade"),
    check("photos_small", sql`octet_length(${t.jpeg}) <= 100000`),
  ],
);

/** The order of a person's project picker. These preferences never give access to a client or department. */
export const folderChoices = pgTable(
  "folder_choices",
  { orgId: orgId(), memberId: uuid().primaryKey(), departmentId: uuid(), clientIds: uuid().array().notNull() },
  (t) => [
    foreignKey({ columns: [t.orgId, t.memberId], foreignColumns: [members.orgId, members.id] }).onDelete("cascade"),
    // Postgres clears only department_id on a move. Drizzle can't name that column, so the migration does.
    foreignKey({ name: "folder_department", columns: [t.orgId, t.departmentId, t.memberId], foreignColumns: [teamMembers.orgId, teamMembers.teamId, teamMembers.memberId] }).onDelete("set null"),
  ],
);
