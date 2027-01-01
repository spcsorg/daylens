import { redirect } from "next/navigation";
import { cache } from "react";
import { currentSession } from "./auth";
import { getMe, getReviewer, getTeamSetup } from "./data";
import { AccessError } from "./data/access";
import { getMyRole } from "./data/my-week";
import { getPhotos } from "./data/photos";
import { localDate } from "./domain/time";
import { pages } from "./pages";
import { serverFailure } from "./serverFailures";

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

/** The same for My week, which an admin without access to any team can still open. */
export const loadWeekAdmin = cache(() => loadAdmin().catch((e) => {
  if (e instanceof AccessError) return null;
  throw e;
}));

/** Who has a photo. A page is worth showing without them. */
export const loadPhotos = cache(async () => getPhotos(await requireSession()).catch(() => {
  serverFailure("NextRender");
  return {};
}));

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

/** The signed-in admin, if their access opens this page. Otherwise the first page theirs does. */
export async function openPage(href: string) {
  const me = await loadMe();
  const open = pages(me);
  if (!open.includes(href)) redirect(open[0]!);
  return me;
}

/** The signed-in owner's session. Setting the firm up is theirs alone. */
export async function openSetup() {
  const me = await loadMe();
  if (me.member.role !== "owner") redirect(pages(me)[0]!);
  return requireSession();
}

/** A director's own team to set up, or null for everyone else. */
export const loadTeamSetup = cache(async () => getTeamSetup(await requireSession()));

export async function today(timeZone?: string): Promise<string> {
  return localDate(Date.now(), timeZone ?? (await loadMe()).org.timeZone);
}
