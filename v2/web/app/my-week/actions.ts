"use server";

import { revalidatePath } from "next/cache";
import { AccessError } from "@/lib/data/access";
import { ValidationError } from "@/lib/data/catalog";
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
