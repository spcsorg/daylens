"use server";

import { revalidatePath } from "next/cache";
import { AccessError } from "@/lib/data/access";
import { ValidationError } from "@/lib/data/catalog";
import { getClaude } from "@/lib/data/claude";
import { getWaiting, approveWaiting, discardWaiting, type Seen } from "@/lib/data/waiting";
import { serverFailure } from "@/lib/serverFailures";
import { requireSession } from "@/lib/session";

export type Answer = { ok: true } | { ok: false; message: string };

/** A setup tab can outlive the sign-in that opened it. */
export async function claudeList(memberId: string) {
  const session = await requireSession();
  if (session.memberId !== memberId) throw new AccessError("Sign in again to check the list.");
  const { connected, waiting } = await getClaude(session);
  return { connected, rows: waiting ? await getWaiting(session) : [] };
}

/** Adds the picked clients, or removes them from the list. */
export async function answerList(add: boolean, rows: Seen[]): Promise<Answer> {
  const session = await requireSession();
  const picked = Array.isArray(rows) ? rows.filter((r) => typeof r?.id === "string" && Array.isArray(r.teamIds)) : [];
  try {
    if (add === true) await approveWaiting(session, picked);
    else await discardWaiting(session, picked.map((r) => r.id));
    if (add) revalidatePath("/setup/clients");
    return { ok: true };
  } catch (e) {
    if (e instanceof ValidationError || e instanceof AccessError) return { ok: false, message: e.message };
    serverFailure("ClientsWrite");
    return { ok: false, message: "Daylens didn’t answer. Try again." };
  } finally {
    revalidatePath("/clients", "layout");
  }
}
