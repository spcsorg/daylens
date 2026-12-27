import { redirect } from "next/navigation";
import { cache } from "react";
import { currentSession } from "./auth";
import { getMe, getReviewer } from "./data";
import { AccessError } from "./data/access";
import { getMyRole } from "./data/my-week";
import { localDate } from "./domain/time";

/** The signed-in member for this request, or a trip to the sign-in page. */
export const requireSession = cache(async () => {
  const session = await currentSession();
  if (!session) redirect("/sign-in");
  return session;
});

const loadRole = cache(async () => getMyRole(await requireSession()));

/** The owner or admin behind the dashboard's sidebar; null for approvers and employees, who don't have it. */
export const loadAdmin = cache(async () => {
  const role = await loadRole();
  return role === "owner" || role === "admin" ? getMe(await requireSession()) : null;
});

export const loadViewer = cache(async () => {
  const session = await requireSession();
  const role = await loadRole();
  if (role === "employee") redirect("/my-week");
  if (role === "approver") {
    const reviewer = await getReviewer(session);
    if (reviewer) return { admin: null, reviewer };
  }
  const admin = await loadAdmin();
  if (admin) return { admin, reviewer: null };
  throw new AccessError("You don’t have access to this organisation.");
});

export const loadMe = cache(async () => {
  const { admin } = await loadViewer();
  if (!admin) redirect("/timesheets");
  return admin;
});

export async function today(timeZone?: string): Promise<string> {
  return localDate(Date.now(), timeZone ?? (await loadMe()).org.timeZone);
}
