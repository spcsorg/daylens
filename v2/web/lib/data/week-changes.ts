import { and, eq } from "drizzle-orm";
import { appDb, type Db } from "../db/client";
import { members, timesheets, weekChanges } from "../db/schema";
import { isoWeekday } from "../domain/time";
import { AccessError, type Session } from "./access";
import { audit, validDate, ValidationError } from "./catalog";

export async function requestWeekChange(session: Session, input: Record<string, unknown>, db: Db = appDb()) {
  const { weekStart, version } = input;
  const reason = typeof input.reason === "string" ? input.reason.trim() : "";
  if (session.visit) throw new AccessError("Daylens support has no week here.");
  if (Object.keys(input).some((key) => !["weekStart", "version", "reason"].includes(key)) ||
      typeof weekStart !== "string" || !validDate(weekStart) || isoWeekday(weekStart) !== 1) {
    throw new ValidationError({ form: "Choose the Monday of your own week." });
  }
  if (!reason || reason.length > 1000 || reason.includes("\0")) throw new ValidationError({ form: "Describe the change in 1 to 1,000 characters." });
  return db.transaction(async (tx) => {
    const memberId = session.memberId;
    const [sheet] = await tx.select({ id: timesheets.id, orgId: timesheets.orgId, status: timesheets.status, version: timesheets.version })
      .from(timesheets).innerJoin(members, and(eq(members.id, timesheets.memberId), eq(members.orgId, timesheets.orgId)))
      .where(and(eq(members.id, memberId), eq(members.status, "active"), eq(members.support, false), eq(timesheets.weekStart, weekStart)))
      .for("update", { of: timesheets });
    if (!sheet || !["submitted", "approved"].includes(sheet.status)) throw new ValidationError({ form: "You can only request a change to a week you’ve already sent. Open My timesheet to edit a draft." });
    if (version !== undefined && version !== sheet.version) throw new ValidationError({ form: "Your week changed. Check it again before requesting a change." });
    const [existing] = await tx.select().from(weekChanges).where(eq(weekChanges.timesheetId, sheet.id));
    if (existing) {
      if (existing.reason === reason) return;
      throw new ValidationError({ form: "You already have a request for this week. Wait for your reviewer to send it back." });
    }
    await tx.insert(weekChanges).values({ timesheetId: sheet.id, orgId: sheet.orgId, memberId, reason });
    await audit(tx, { org: { id: sheet.orgId }, member: { id: memberId } }, "timesheet.change_requested", `timesheet:${sheet.id}`);
  });
}
