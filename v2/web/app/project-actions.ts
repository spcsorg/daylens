"use server";

import { revalidatePath } from "next/cache";
import type { ProjectDecision } from "../../app/shared/firm";
import { AccessError } from "@/lib/data/access";
import { ValidationError } from "@/lib/data/catalog";
import { askForProject, decideProject } from "@/lib/data/project-requests";
import { requireSession } from "@/lib/session";

export async function projectAction(memberId: string, input: { weekStart: string; reason: string } | ProjectDecision) {
  const session = await requireSession();
  if (memberId !== session.memberId || session.visit) return "Your account changed. Refresh this page.";
  try {
    if ("action" in input) await decideProject(session, input);
    else await askForProject(session, input);
  } catch (error) {
    if (error instanceof AccessError || error instanceof ValidationError) return error.message;
    return "Daylens didn’t answer. Try again.";
  }
  revalidatePath("/", "layout");
  return null;
}
