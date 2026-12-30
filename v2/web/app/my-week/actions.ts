"use server";

import { revalidatePath } from "next/cache";
import { AccessError } from "@/lib/data/access";
import { ValidationError } from "@/lib/data/catalog";
import { changeConnection } from "@/lib/data/claude";
import { requestWeekChange } from "@/lib/data/week-changes";
import { saveMyWeek, type WeekInput } from "@/lib/data/my-week";
import { serverEvent } from "@/lib/serverEvents";
import { serverFailure } from "@/lib/serverFailures";
import { requireSession } from "@/lib/session";

export async function saveWeek(input: WeekInput) {
  const session = await requireSession();
  if (session.visit) return "Daylens support has no week here.";
  try {
    await saveMyWeek(session, input);
    if (input.submit) serverEvent("week_submitted");
  } catch (error) {
    if (error instanceof ValidationError || error instanceof AccessError) return error.message;
    serverFailure("WeekWrite");
    return "We couldn’t save your week. Try again in a moment.";
  }
  revalidatePath("/", "layout");
  return null;
}

export async function requestChange(shownMember: string, weekStart: string, version: number, reason: string) {
  const session = await requireSession();
  try {
    if (session.memberId !== shownMember) return "Your account changed. Refresh this page before making a request.";
    if (!Number.isInteger(version)) return "Check this week and try again.";
    await requestWeekChange(session, { weekStart, version, reason });
  } catch (error) {
    if (error instanceof ValidationError || error instanceof AccessError) return error.message;
    serverFailure("WeekWrite");
    return "We couldn’t send your request. Try again in a moment.";
  }
  revalidatePath("/", "layout");
  return null;
}

export async function disconnectRequests(shownMember: string) {
  const session = await requireSession();
  if (session.memberId !== shownMember) throw new Error("Your account changed.");
  await changeConnection(session, true);
  revalidatePath("/my-week");
}
