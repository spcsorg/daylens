"use server";

import { AccessError } from "@/lib/data/access";
import { logReportAsk } from "@/lib/data/reports";
import { serverFailure } from "@/lib/serverFailures";
import { requireSession } from "@/lib/session";

const str = (x: unknown) => (typeof x === "string" && x ? x : undefined);

/** Logs a question asked in Intelligence for the owners' audit log; the answer is worked out again on the server. */
export async function logAsk(input: { date?: unknown; team?: unknown; client?: unknown; questions?: unknown }): Promise<{ ok: boolean }> {
  const session = await requireSession();
  const questions = Array.isArray(input.questions) ? input.questions.filter((q): q is string => typeof q === "string") : [];
  try {
    await logReportAsk(session, { date: str(input.date), teamId: str(input.team), clientId: str(input.client) }, questions);
    return { ok: true };
  } catch (e) {
    if (!(e instanceof AccessError)) serverFailure("NextAction");
    return { ok: false };
  }
}
