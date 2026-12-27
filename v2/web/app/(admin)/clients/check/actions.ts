"use server";

import { revalidatePath } from "next/cache";
import { AccessError } from "@/lib/data/access";
import { ValidationError } from "@/lib/data/catalog";
import { approveWaiting, discardWaiting } from "@/lib/data/waiting";
import { serverFailure } from "@/lib/serverFailures";
import { requireSession } from "@/lib/session";

export type Answer = { ok: true } | { ok: false; message: string };

/** Adds the picked clients, or removes them from the list. */
export async function answerList(add: boolean, ids: string[]): Promise<Answer> {
  const session = await requireSession();
  const picked = Array.isArray(ids) ? ids.filter((id) => typeof id === "string") : [];
  try {
    await (add === true ? approveWaiting : discardWaiting)(session, picked);
    return { ok: true };
  } catch (e) {
    if (e instanceof ValidationError || e instanceof AccessError) return { ok: false, message: e.message };
    serverFailure("ClientsWrite");
    return { ok: false, message: "Daylens didn’t answer. Try again." };
  } finally {
    revalidatePath("/clients", "layout");
  }
}
