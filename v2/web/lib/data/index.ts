import { and, eq, isNull } from "drizzle-orm";
import { projectTasks } from "../db/schema";
import { addDays, dayEnd, dayStart, datesBetween, DAY_MS, mondayOf } from "../domain/time";
import { appDb, asAdmin, type Db, type Tx } from "../db/client";
import type { Tables } from "../domain/model";
import { loadAppTotals, loadAssignments, loadBlocks, loadClientAssignments, loadDevices, loadFirstDays, loadLastReview, loadLeave, loadOrg, loadRollups, loadTimesheet, loadTimesheets, loadWaiting, splitClientTime } from "../db/store";
import { AccessError, dashboardAccess, leaveMembers, membersInScope, requireAdmin, requireMemberInScope, requirePower, seesPeople, type Session } from "./access";
import { loadStarted } from "./started";
import { serverFailure } from "../serverFailures";
import { asReviewer, reviewDetails, type ReviewAccess } from "./review";
import { ACTIVE_WINDOW_MS, attendance, catalog, directory, me, overview, people, person, sentLines, settings, timesheetQueue, timesheetReview, type AttendanceArgs, type OverviewArgs, type PeopleArgs, type Range, type TimesheetQueue } from "./queries";

export { approveTimesheets, getReviewer, rejectTimesheet, reopenTimesheet } from "./review";
export { recordLeave, removeLeave, updateLeave } from "./leave";
export { getFirmAi, setAccess, setFirmAi, setMemberActive, updateMember, updatePolicy } from "./settings";
export { getStarted } from "./started";
export { addClients, addPerson, addProject, finishStep, getSetup, saveFirm, setClientBillable, setFirstDay, setPersonRole, setPersonTeam, setWhoSees } from "./setup";
export { getTotals } from "./totals-only";
export { getMyTeam, pickPerson, startTeam } from "./my-team";
export { getLeaveSync, setLeaveSync, syncLeaveNow } from "./odoo-leave";
export { getOdoo, saveOdoo, sendToOdoo, type OdooResult } from "./odoo";
export { getAudit, logExport } from "./audit";
export { assign, createClient, createProject, putOnClient, setClientArchived, setProjectArchived, setProjectTask, takeOffClient, unassign, updateAssignment, updateClient, updateProject, ValidationError } from "./catalog";

/**
 * The one way screens read and write org data. Each call loads only the admin's org and scope, as daylens_app,
 * then hands the rows to the pure functions in queries.ts; writes live in catalog.ts, review.ts, leave.ts and settings.ts.
 */

const isWeek = ({ from, to }: Range) => mondayOf(from) === from && addDays(from, 6) === to;

/** The signed-in admin, with how many timesheets in their scope are waiting for approval, for the sidebar. */
export function getMe(session: Session, db: Db = appDb()) {
  return asAdmin(db, session.memberId, async (tx) => {
    const t = await loadOrg(tx, session.memberId, "projects");
    const out = me(t, session);
    const access = dashboardAccess(t, session);
    // In a savepoint, so a count that fails is unknown (null) and doesn't take the page with it.
    const waiting = access.can.approve ? await tx.transaction((sp) => loadWaiting(sp, access.org.id, membersInScope(t, access, undefined, true).map((m) => m.id))).catch(() => {
      serverFailure("NextRender");
      return null;
    }) : [];
    return { ...out, waitingTimesheets: waiting && waiting.reduce((a, w) => a + w.count, 0) };
  });
}

export function getDirectory(session: Session, db: Db = appDb()) {
  return asAdmin(db, session.memberId, async (tx) => {
    const t = await loadOrg(tx, session.memberId, "clients");
    const { org } = requireAdmin(t, session);
    await loadClientAssignments(tx, t, org.id);
    return directory(t, session);
  });
}

async function overviewData(tx: Tx, t: Tables, session: Session, args: OverviewArgs, now: number) {
  const access = requireAdmin(t, session);
  const ids = membersInScope(t, access, args.teamId, true).map((m) => m.id);
  await loadRollups(tx, t, access.org.id, args.from, args.to, ids);
  await splitClientTime(tx, t, access.org, args.from, args.to);
  const recent = t.devices.filter(d => d.lastSeenAt >= now - ACTIVE_WINDOW_MS && ids.includes(d.memberId));
  await loadBlocks(tx, t, access.org.id, now - DAY_MS, now + 1, recent.map(d => d.memberId));
  return overview(t, session, args, now);
}

export function getOverview(session: Session, args: OverviewArgs, now = Date.now(), db: Db = appDb()) {
  return asAdmin(db, session.memberId, async (tx) => {
    const t = await loadOrg(tx, session.memberId, "projects");
    const access = requireAdmin(t, session);
    await loadDevices(tx, t, access.org.id, now - ACTIVE_WINDOW_MS, membersInScope(t, access, args.teamId, true).map(m => m.id));
    return overviewData(tx, t, session, args, now);
  });
}

/** The welcome list and Active now share one scoped roster and one set of check-ins. */
export function getOverviewPage(session: Session, args: OverviewArgs, now = Date.now(), db: Db = appDb()) {
  return asAdmin(db, session.memberId, async (tx) => {
    const t = await loadOrg(tx, session.memberId, "projects");
    const start = await loadStarted(tx, t, session);
    return { start, data: !start.hours && start.total > 0 ? null : await overviewData(tx, t, session, args, now) };
  }, { isolationLevel: "repeatable read" });
}

export function getPeople(session: Session, args: PeopleArgs, db: Db = appDb()) {
  return asAdmin(db, session.memberId, async (tx) => {
    const t = await loadOrg(tx, session.memberId, "projects");
    const access = requireAdmin(t, session);
    const ids = membersInScope(t, access, args.teamId).map((m) => m.id);
    await loadRollups(tx, t, access.org.id, args.from, args.to, ids);
    await splitClientTime(tx, t, access.org, args.from, args.to);
    if (isWeek(args)) await loadTimesheets(tx, t, access.org.id, args.from, ids, false);
    return people(t, session, args);
  });
}

export function getPerson(session: Session, args: Range & { memberId: string }, db: Db = appDb()) {
  return asAdmin(db, session.memberId, async (tx) => {
    const t = await loadOrg(tx, session.memberId, "projects");
    const access = requireAdmin(t, session);
    const { id } = requireMemberInScope(t, access, args.memberId, true);
    const tz = access.org.policy.timeZone;
    await loadRollups(tx, t, access.org.id, args.from, args.to, [id]);
    await splitClientTime(tx, t, access.org, args.from, args.to);
    if (datesBetween(args.from, args.to).length <= 7) {
      await loadBlocks(tx, t, access.org.id, dayStart(args.from, tz), dayEnd(args.to, tz), [id]);
    }
    if (isWeek(args)) await loadTimesheets(tx, t, access.org.id, args.from, [id], true);
    const data = person(t, session, args);
    if (data.days.length > 7 && data.totals.seconds > 0) {
      data.apps = await loadAppTotals(tx, access.org.id, id, dayStart(args.from, tz), dayEnd(args.to, tz));
    }
    return data;
  }, { isolationLevel: "repeatable read" });
}

export function getCatalog(session: Session, range: Range, db: Db = appDb()) {
  return asAdmin(db, session.memberId, async (tx) => {
    const t = await loadOrg(tx, session.memberId);
    const access = dashboardAccess(t, session);
    await loadAssignments(tx, t, access.org.id);
    await loadRollups(tx, t, access.org.id, range.from, range.to, membersInScope(t, access, undefined, true).map((m) => m.id));
    const tasks = await tx.select({ projectId: projectTasks.projectId, name: projectTasks.name }).from(projectTasks)
      .where(and(eq(projectTasks.orgId, access.org.id), isNull(projectTasks.archivedAt))).orderBy(projectTasks.name);
    return catalog(t, session, range, tasks);
  });
}

function readTimesheets<T>(session: Session, args: { weekStart: string; teamId?: string }, db: Db, purpose: "review" | "export", read: (t: Tables, access: ReviewAccess, queue: TimesheetQueue, tx: Tx) => T | Promise<T>) {
  return asReviewer(session, db, async (tx, t, access) => {
    if (purpose === "export") {
      if ("details" in access) throw new AccessError("Only admins with export access can download timesheets.");
      requirePower(access, "export");
    }
    if ("details" in access && args.teamId) throw new AccessError("Only admins can filter by team.");
    const ids = "details" in access ? null : membersInScope(t, access, args.teamId, true).map((m) => m.id);
    await loadTimesheets(tx, t, access.org.id, args.weekStart, ids, true);
    if ("details" in access) access.details = await reviewDetails(tx, t.timesheets.map((s) => s.id));
    else if (ids) await loadRollups(tx, t, access.org.id, args.weekStart, addDays(args.weekStart, 6), ids);
    return read(t, access, timesheetQueue(t, access, args, await loadWaiting(tx, access.org.id, ids)), tx);
  }, { isolationLevel: "repeatable read" });
}

export function getTimesheets(session: Session, args: { weekStart: string; teamId?: string }, db: Db = appDb()) {
  return readTimesheets(session, args, db, "review", (_t, _access, queue) => queue);
}

/** Review only a sheet in this queue, with the same lines, grants and week as the list. */
export function getApprovals(session: Session, args: { weekStart: string; teamId?: string }, choose: (queue: TimesheetQueue) => string | undefined, db: Db = appDb()) {
  return readTimesheets(session, args, db, "review", async (t, access, queue, tx) => {
    const id = choose(queue);
    if (!id || !queue.people.some(p => p.sheet?.id === id)) return { queue, review: null };
    return { queue, review: timesheetReview(t, access, id, await loadLastReview(tx, access.org.id, id)) };
  });
}

/** How many timesheets wait for the person who reviews them, across every week. */
export function getWaitingForReviewer(session: Session, db: Db = appDb()) {
  return asReviewer(session, db, async (tx, t, access) => {
    const ids = "details" in access ? null : membersInScope(t, access, undefined, true).map((m) => m.id);
    return (await loadWaiting(tx, access.org.id, ids)).reduce((n, w) => n + w.count, 0);
  });
}

/** The week's queue and the lines of its sent timesheets, read in one snapshot so an export's lines add up to its totals. */
export function getTimesheetExport(session: Session, args: { weekStart: string; teamId?: string }, db: Db = appDb()) {
  return readTimesheets(session, args, db, "export", (t, access, queue) => ({ queue, lines: sentLines(t, access, queue.people) }));
}

export function getTimesheetReview(session: Session, id: string, db: Db = appDb()) {
  return asReviewer(session, db, async (tx, t, access) => {
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new AccessError("That timesheet is outside your admin scope");
    await loadTimesheet(tx, t, access.org.id, id);
    const sheet = t.timesheets[0];
    if ("details" in access) access.details = await reviewDetails(tx, [id]);
    else if (sheet) await loadRollups(tx, t, access.org.id, sheet.weekStart, addDays(sheet.weekStart, 6), [sheet.memberId]);
    return timesheetReview(t, access, id, await loadLastReview(tx, access.org.id, id));
  }, { isolationLevel: "repeatable read" });
}

export function getAttendance(session: Session, args: AttendanceArgs, now = Date.now(), db: Db = appDb()) {
  return asAdmin(db, session.memberId, async (tx) => {
    const t = await loadOrg(tx, session.memberId, "people");
    const access = dashboardAccess(t, session);
    const ids = (seesPeople(access) ? membersInScope(t, access) : []).map((m) => m.id);
    await loadRollups(tx, t, access.org.id, args.from, args.to, ids);
    await loadLeave(tx, t, access.org.id, args.from, args.to, [...new Set([...ids, ...leaveMembers(t, access).map((m) => m.id)])]);
    return attendance(t, session, args, await loadFirstDays(tx, access.org.id, ids), now);
  });
}

export function getSettings(session: Session, db: Db = appDb()) {
  return asAdmin(db, session.memberId, async (tx) => settings(await loadOrg(tx, session.memberId, "people"), session));
}
