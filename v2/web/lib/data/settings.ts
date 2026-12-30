import { appKey, validAppName } from "../../../app/shared/managedApps";
import { and, eq, sql } from "drizzle-orm";
import { appDb, type Db, type Tx } from "../db/client";
import * as s from "../db/schema";
import type { AccessLevel, ChatChoice, Member, Org, Role, Tables } from "../domain/model";
import { validZone } from "../domain/time";
import { AccessError, dashboardAccess, membersInScope, type Access, type Power, type Session } from "./access";
import { asWriter, audit, ValidationError, type Fields } from "./catalog";
import { rebuildOrgRollups } from "./totals";

/**
 * Org settings (FR-9, FR-10): the policy, and members' roles, access, teams and status. Owners change them; admins only read them.
 * Each write runs as daylens_app with an audit row in the same transaction. Postgres keeps an active owner in every org whatever the caller.
 */

export type Policy = Org["policy"];
export type MemberInput = { role: Role; teamIds: string[] };

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const days = (xs: number[]) => xs.map((d) => WEEKDAYS[d - 1]).join(", ");
const deadline = (p: Policy) => `${p.deadlineDay > 7 ? "next " : ""}${WEEKDAYS[(p.deadlineDay - 1) % 7]} ${hhmm(p.deadlineTime)}`;
const LAST_ADMIN = "Give another admin access to settings first.";

export function requireOwner(access: Access) {
  if (access.member.role !== "owner") throw new AccessError("You need admin access to the whole firm and settings");
}

type Retention = Org["retention"];

function checkRetention(r: Partial<Retention>, errors: Fields) {
  const whole = (n: number, max: number) => Number.isInteger(n) && n >= 1 && n <= max;
  if (r.activityMonths !== undefined && !whole(r.activityMonths, 120)) errors.activityMonths = "Keep activity for 1 to 120 months.";
  if (r.timesheetYears !== undefined && !whole(r.timesheetYears, 30)) errors.timesheetYears = "Keep sent timesheets for 1 to 30 years.";
}

function checkPolicy(input: Policy & { retention?: Partial<Retention> }): Policy {
  const errors: Fields = {};
  const timeZone = input.timeZone.trim();
  if (!validZone(timeZone)) errors.timeZone = "Pick a time zone.";
  const minute = (m: number) => Number.isInteger(m) && m >= 0 && m <= 24 * 60 && m % 5 === 0;
  if (!minute(input.coreStart)) errors.coreStart = "Pick when core hours start.";
  if (!minute(input.coreEnd)) errors.coreEnd = "Pick when core hours end.";
  else if (!errors.coreStart && input.coreEnd <= input.coreStart) errors.coreEnd = "Core hours end before they start.";
  const workingDays = [...new Set(input.workingDays)].filter((d) => Number.isInteger(d) && d >= 1 && d <= 7).sort();
  if (!workingDays.length) errors.workingDays = "Pick at least one working day.";
  const seen = new Set<string>();
  const leaveTypes = input.leaveTypes.map((x) => x.trim()).filter((x) => x && !seen.has(x.toLowerCase()) && seen.add(x.toLowerCase()));
  if (!leaveTypes.length) errors.leaveTypes = "Keep at least one type of leave.";
  else if (leaveTypes.some((x) => x.length > 40)) errors.leaveTypes = "Keep each type under 40 characters.";
  if (!Number.isInteger(input.deadlineDay) || input.deadlineDay < 1 || input.deadlineDay > 14) errors.deadlineDay = "Pick the day timesheets are due.";
  if (!minute(input.deadlineTime) || input.deadlineTime === 24 * 60) errors.deadlineTime = "Pick the time timesheets are due.";
  if (input.retention) checkRetention(input.retention, errors);
  if (Object.keys(errors).length) throw new ValidationError(errors);
  return { timeZone, coreStart: input.coreStart, coreEnd: input.coreEnd, workingDays, leaveTypes, deadlineDay: input.deadlineDay, deadlineTime: input.deadlineTime };
}

/** The policy, and how long the firm's data is kept for the limits given; the other limit stays as saved. db:prune does the deleting. */
export function updatePolicy(session: Session, input: Policy & { retention?: Partial<Retention> }, db: Db = appDb()) {
  return asWriter(session, db, async (tx, t, access) => {
    requireOwner(access);
    const next = checkPolicy(input);
    const [locked] = (await tx.execute(sql`select policy, retention from orgs where id = ${access.org.id} for update`)).rows as { policy: Org["policy"]; retention: Retention }[];
    if (!locked) throw new ValidationError({ form: "That firm isn’t there any more." });
    const old = locked.policy;
    const kept = locked.retention;
    const retention = { activityMonths: input.retention?.activityMonths ?? kept.activityMonths, timesheetYears: input.retention?.timesheetYears ?? kept.timesheetYears };
    const changes = [
      old.timeZone !== next.timeZone && `time zone ${old.timeZone} to ${next.timeZone}`,
      (old.coreStart !== next.coreStart || old.coreEnd !== next.coreEnd) && `core hours ${hhmm(old.coreStart)}–${hhmm(old.coreEnd)} to ${hhmm(next.coreStart)}–${hhmm(next.coreEnd)}`,
      days(old.workingDays) !== days(next.workingDays) && `working days ${days(old.workingDays)} to ${days(next.workingDays)}`,
      old.leaveTypes.join("|") !== next.leaveTypes.join("|") && `leave types ${old.leaveTypes.join(", ")} to ${next.leaveTypes.join(", ")}`,
      deadline(old) !== deadline(next) && `timesheet deadline ${deadline(old)} to ${deadline(next)}`,
      kept.activityMonths !== retention.activityMonths && `activity kept ${kept.activityMonths} to ${retention.activityMonths} months`,
      kept.timesheetYears !== retention.timesheetYears && `sent timesheets kept ${kept.timesheetYears} to ${retention.timesheetYears} years`,
    ].filter((x): x is string => !!x);
    if (!changes.length) return;
    await tx.update(s.orgs).set({ policy: { ...old, ...next }, retention }).where(eq(s.orgs.id, access.org.id));
    const recount = old.timeZone !== next.timeZone || old.coreStart !== next.coreStart || old.coreEnd !== next.coreEnd || days(old.workingDays) !== days(next.workingDays);
    if (recount) await rebuildOrgRollups(tx, { ...access.org, policy: next, retention }, t.members.filter((m) => m.orgId === access.org.id).map((m) => m.id));
    await audit(tx, access, "org.policy_changed", `org:${access.org.id}`, changes.join("; "));
  });
}

export function setAppExclusion(session: Session, value: string, exclude: boolean, db: Db = appDb()) {
  return asWriter(session, db, async (tx, _t, access) => {
    requireOwner(access);
    if (typeof exclude !== "boolean") throw new ValidationError({ form: "Choose whether to exclude this app." });
    const name = value.trim();
    if (!validAppName(name)) throw new ValidationError({ form: "Enter an app name or executable, up to 90 characters. Leave out the folder path." });
    const [org] = await tx.select({ policy: s.orgs.policy }).from(s.orgs).where(eq(s.orgs.id, access.org.id)).for("update");
    if (!org) throw new ValidationError({ form: "The firm could not be found." });
    const now = Date.now();
    const active = (org.policy.appRules ?? []).filter((rule) => rule.to === undefined);
    const found = active.find((rule) => appKey(rule.name) === appKey(name));
    if (exclude && found) throw new ValidationError({ form: "This app is already excluded." });
    if (exclude && active.length >= 100) throw new ValidationError({ form: "You can exclude up to 100 apps." });
    if (!exclude && !found) throw new ValidationError({ form: "This app is no longer excluded. Refresh to see the latest list." });
    const appRules = (org.policy.appRules ?? []).map((rule) => rule === found ? { ...rule, to: Math.max(rule.from, now) } : rule);
    if (exclude) appRules.push({ name, from: now });
    await tx.update(s.orgs).set({ policy: { ...org.policy, appRules } }).where(eq(s.orgs.id, access.org.id));
    await audit(tx, access, "org.policy_changed", `org:${access.org.id}`, `${exclude ? "Stopped recording" : "Allowed recording of"} ${found?.name ?? name}`);
  });
}

const AI = { "claude-first": "Claude Code first, with firm-hosted Chat available", hosted: "Firm-hosted Chat", claude: "Claude", codex: "Codex" };

/**
 * The AI this person's firm chose for Chat. Null until an owner picks one. Postgres shows an employee no row of orgs, so this asks
 * outside daylens_app, for the member's own firm only.
 */
export async function getFirmAi(session: Session, db: Db = appDb()): Promise<ChatChoice | null> {
  const [org] = await db.select({ policy: s.orgs.policy }).from(s.members).innerJoin(s.orgs, eq(s.orgs.id, s.members.orgId))
    .where(and(eq(s.members.id, session.memberId), eq(s.members.status, "active")));
  return org?.policy.ai ?? null;
}

/** Check the provider outside daylens_app, which cannot read the caps. */
export async function setFirmAi(session: Session, ai: ChatChoice | null, db: Db = appDb()) {
  const available = ai !== "claude-first" || await (await import("../chat")).chatAvailable(session, db);
  return asWriter(session, db, async (tx, _, access) => {
    requireOwner(access);
    if (!available) throw new ValidationError({ ai: "Check the server key and both monthly caps before offering firm Claude." });
    if (ai !== null && (typeof ai !== "string" || !Object.hasOwn(AI, ai))) throw new ValidationError({ ai: "Pick a Chat option." });
    const [org] = await tx.select({ policy: s.orgs.policy }).from(s.orgs).where(eq(s.orgs.id, access.org.id)).for("update");
    if (!org) throw new ValidationError({ form: "That firm isn’t there any more." });
    const old = org.policy.ai ?? null;
    if (old === ai) return;
    await tx.update(s.orgs).set({ policy: { ...org.policy, ai: ai ?? undefined } }).where(eq(s.orgs.id, access.org.id));
    await audit(tx, access, "org.ai_changed", `org:${access.org.id}`, `${old ? AI[old] : "none"} to ${ai ? AI[ai] : "none"}`);
  });
}

function findMember(t: Tables, access: Access, id: string) {
  const member = t.members.find((m) => m.id === id && m.orgId === access.org.id);
  if (!member) throw new ValidationError({ form: "That person isn’t in the firm any more." });
  return member;
}

function otherActiveOwner(t: Tables, access: Access, id: string) {
  return t.members.some((m) => m.orgId === access.org.id && m.id !== id && m.role === "owner" && m.status === "active");
}

/** Changes someone's role and teams in one go. Admins come from setAccess, so one stays an admin here or stops being one. */
export function updateMember(session: Session, id: string, input: MemberInput, db: Db = appDb()) {
  return asWriter(session, db, async (tx, t, access) => {
    requireOwner(access);
    const member = findMember(t, access, id);
    const teams = new Map(t.teams.filter((x) => x.orgId === access.org.id).map((x) => [x.id, x.name]));
    const errors: Fields = {};
    if (!["owner", "admin", "employee", "approver"].includes(input.role)) errors.role = "Pick a role.";
    else if (input.role === "admin" && member.role !== "admin") errors.role = "Give them access in the Access tab instead.";
    const teamIds = [...new Set(input.teamIds)];
    if (teamIds.some((x) => !teams.has(x))) errors.teams = "One of those teams no longer exists. Reload and try again.";
    if (member.role === "owner" && input.role !== "owner" && member.status === "active" && !otherActiveOwner(t, access, id)) {
      errors.role = LAST_ADMIN;
    }
    if (Object.keys(errors).length) throw new ValidationError(errors);

    const describe = (ids: string[]) => ids.map((x) => teams.get(x)!).sort().join(", ") || "no teams";
    const before = describe(t.teamMembers.filter((r) => r.memberId === id && teams.has(r.teamId)).map((r) => r.teamId));
    const after = describe(teamIds);
    if (before !== after) {
      await tx.delete(s.teamMembers).where(and(eq(s.teamMembers.memberId, id), eq(s.teamMembers.orgId, access.org.id)));
      if (teamIds.length) await tx.insert(s.teamMembers).values(teamIds.map((teamId) => ({ teamId, orgId: access.org.id, memberId: id })));
      await audit(tx, access, "member.teams_changed", `member:${id}`, `${before} to ${after}`);
    }
    // Last, because row-level security reads this row: an owner changing their own role still needs their old one for the writes above.
    if (member.role !== input.role) {
      await audit(tx, access, "member.role_changed", `member:${id}`, `${member.role} to ${input.role}`);
      await tx.delete(s.accessGrants).where(and(eq(s.accessGrants.memberId, id), eq(s.accessGrants.orgId, access.org.id)));
      await changeMember(tx, access, id, { role: input.role, ...NO_POWERS });
    }
  }, { memberId: id });
}

const NO_POWERS = { hr: false, canLeave: false, canApprove: false, canExport: false, canAdd: false };

async function changeMember(tx: Tx, access: Access, id: string, set: { role: Role } & typeof NO_POWERS) {
  const changed = await tx.update(s.members).set(set).where(and(eq(s.members.id, id), eq(s.members.orgId, access.org.id))).returning({ id: s.members.id });
  if (!changed.length) throw new ValidationError({ form: "Someone changed that person's role while you were editing it." });
}

/** A level for the whole firm and for each team by id, and what they may do there. Nothing chosen takes their access away. */
export type AccessInput = { hr?: boolean; firm: AccessLevel | null; teams: Record<string, AccessLevel> } & Record<Power, boolean>;

/** Sets what someone sees and may do (FR-8). Having any of it makes them an admin; losing it all makes them an employee again. */
export function setAccess(session: Session, id: string, input: AccessInput, db: Db = appDb()) {
  return asWriter(session, db, async (tx, t, access) => {
    requireOwner(access);
    const member = findMember(t, access, id);
    if (member.role === "owner") throw new ValidationError({ form: "An owner already sees and does everything." });
    const orgId = access.org.id;
    if (input.hr) input = { hr: true, firm: "statistics", teams: {}, leave: false, approve: false, export: false, add: false };
    const names = new Map(t.teams.filter((x) => x.orgId === orgId).map((x) => [x.id, x.name]));
    const level = (x: unknown) => x === "statistics" || x === "everything";
    if (Object.keys(input.teams).some((x) => !names.has(x))) throw new ValidationError({ form: "One of those teams no longer exists. Reload and try again." });
    if ((input.firm !== null && !level(input.firm)) || !Object.values(input.teams).every(level)) throw new ValidationError({ form: "Pick Nothing, Statistics or Everything." });
    // A team adds something only when it's more than the whole firm already gives.
    const grants: { teamId: string | null; level: AccessLevel }[] = [
      ...(input.firm ? [{ teamId: null, level: input.firm }] : []),
      ...Object.entries(input.teams).filter(([, x]) => input.firm !== "everything" && x !== input.firm).map(([teamId, x]) => ({ teamId, level: x })),
    ];
    const powers = grants.length
      ? { hr: !!input.hr, canLeave: input.leave, canApprove: input.approve, canExport: input.export, canAdd: input.add }
      : NO_POWERS;
    const role = grants.length ? "admin" as const : member.role === "admin" ? "employee" as const : member.role;
    const next = { ...t, accessGrants: grants.map((g) => ({ ...g, orgId, memberId: id })), members: t.members.map((m) => (m.id === id ? { ...m, ...powers, role, status: "active" as const } : m)) };

    // An admin approves by team, so people who name this approver have to be in the teams they now see.
    // A replacement chosen in People must survive clearing the former approver's assignments.
    const named = role === "admin" ? await tx.select({ id: s.members.id }).from(s.members)
      .where(and(eq(s.members.orgId, orgId), eq(s.members.approverId, id), eq(s.members.status, "active")))
      .for("no key update") : [];
    if (named.length) {
      const seen = new Set(powers.canApprove ? membersInScope(next, dashboardAccess(next, { memberId: id })).map((m) => m.id) : []);
      const left = named.filter((m) => !seen.has(m.id)).length;
      if (left) {
        throw new ValidationError({ form: `${left} ${left === 1 ? "person has" : "people have"} ${member.name} as their approver. Give Everything and Approve weeks for their team, or pick them another approver first.` });
      }
    }

    const key = (x: Tables) => {
      const m = x.members.find((y) => y.id === id)!;
      const own = x.accessGrants.filter((g) => g.memberId === id).map((g) => `${g.teamId}:${g.level}`).sort();
      return JSON.stringify([m.role, !!m.hr, m.canLeave, m.canApprove, m.canExport, m.canAdd, own]);
    };
    if (key(t) === key(next)) return;
    const before = describeAccess(t, orgId, member);
    const after = describeAccess(next, orgId, next.members.find((m) => m.id === id)!);
    await tx.delete(s.accessGrants).where(and(eq(s.accessGrants.memberId, id), eq(s.accessGrants.orgId, orgId)));
    if (grants.length) await tx.insert(s.accessGrants).values(grants.map((g) => ({ ...g, orgId, memberId: id })));
    for (const m of named) {
      await tx.execute(sql`select app_set_approver(${m.id}, null)`);
      await audit(tx, access, "member.approver_changed", `member:${m.id}`, "No approver");
    }
    await audit(tx, access, "member.access_changed", `member:${id}`, `${before} to ${after}`);
    await changeMember(tx, access, id, { role, ...powers });
  }, { memberId: id });
}

/** "Everything for Audit; Statistics for the whole firm; leave, export", or "own time only". */
export function describeAccess(t: Tables, orgId: string, m: Member) {
  if (m.role === "owner") return "everything";
  if (m.hr) return "HR";
  const grants = m.role === "admin" ? t.accessGrants.filter((g) => g.memberId === m.id) : [];
  const names = new Map(t.teams.filter((x) => x.orgId === orgId).map((x) => [x.id, x.name]));
  const at = (level: AccessLevel, label: string) => {
    const own = grants.filter((g) => g.level === level).map((g) => (g.teamId ? names.get(g.teamId) ?? "a team" : "the whole firm")).sort();
    return own.length ? `${label} for ${own.join(", ")}` : null;
  };
  const powers = [m.canLeave && "leave", m.canApprove && "approve weeks", m.canExport && "export", m.canAdd && "add people and clients"].filter(Boolean).join(", ");
  return [at("everything", "Everything"), at("statistics", "Statistics"), grants.length ? powers : ""].filter(Boolean).join("; ") || "own time only";
}

export function setMemberActive(session: Session, id: string, active: boolean, db: Db = appDb()) {
  return asWriter(session, db, async (tx, t, access) => {
    requireOwner(access);
    const member = findMember(t, access, id);
    if (member.status === (active ? "active" : "deactivated")) return;
    if (!active && id === access.member.id) throw new ValidationError({ form: "You can’t deactivate yourself. Ask another admin with access to settings." });
    if (!active && member.role === "owner" && !otherActiveOwner(t, access, id)) {
      throw new ValidationError({ form: LAST_ADMIN });
    }
    await audit(tx, access, active ? "member.reactivated" : "member.deactivated", `member:${id}`);
    const changed = await tx.update(s.members).set({ status: active ? "active" : "deactivated" }).where(and(eq(s.members.id, id), eq(s.members.orgId, access.org.id))).returning({ id: s.members.id });
    if (!changed.length) throw new ValidationError({ form: "Someone changed that person's status while you were editing it." });
  });
}
