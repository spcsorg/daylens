"use server";

import { revalidatePath } from "next/cache";
import { AccessError } from "@/lib/data/access";
import { ValidationError } from "@/lib/data/catalog";
import { getMyWeek, saveMyWeek, type WeekInput } from "@/lib/data/my-week";
import { serverEvent } from "@/lib/serverEvents";
import { serverFailure } from "@/lib/serverFailures";
import { requireSession } from "@/lib/session";

export async function checkWeek(memberId: string, weekStart: string) {
  const session = await requireSession();
  if (session.visit || session.memberId !== memberId) return null;
  return getMyWeek(session, weekStart);
}

export async function saveWeek(input: WeekInput, memberId: string) {
  const session = await requireSession();
  if (session.visit) return "Daylens support has no week here.";
  if (session.memberId !== memberId) return "Your sign-in changed. Reload before saving.";
  try {
    await saveMyWeek(session, input);
    if (input.submit) serverEvent("week_submitted");
  } catch (error) {
    if (error instanceof ValidationError || error instanceof AccessError) return error.message;
    serverFailure("WeekWrite");
    return undefined;
  }
  revalidatePath("/", "layout");
  return null;
}
