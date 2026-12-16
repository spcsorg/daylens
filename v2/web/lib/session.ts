import { redirect } from "next/navigation";
import { cache } from "react";
import { currentSession } from "./auth";
import { getMe, getReviewer } from "./data";
import { AccessError } from "./data/access";
import { localDate } from "./domain/time";

/** The signed-in member for this request, or a trip to the sign-in page. */
export const requireSession = cache(async () => {
  const session = await currentSession();
  if (!session) redirect("/sign-in");
  return session;
});

export const loadViewer = cache(async () => {
  const session = await requireSession();
  try {
    return { admin: await getMe(session), reviewer: null };
  } catch (error) {
    if (!(error instanceof AccessError)) throw error;
    const reviewer = await getReviewer(session);
    if (!reviewer) throw error;
    return { admin: null, reviewer };
  }
});

export const loadMe = cache(async () => {
  const { admin } = await loadViewer();
  if (!admin) redirect("/timesheets");
  return admin;
});

export async function today(timeZone?: string): Promise<string> {
  return localDate(Date.now(), timeZone ?? (await loadMe()).org.timeZone);
}
