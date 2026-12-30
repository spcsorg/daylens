"use server";

import type { Answer } from "@/lib/data/askReports";
import { AccessError } from "@/lib/data/access";
import { logReportAsk } from "@/lib/data/reports";
import { serverFailure } from "@/lib/serverFailures";
import { requireSession } from "@/lib/session";

const str = (x: unknown) => (typeof x === "string" && x ? x : undefined);

/** Records the server's answer in the owners' audit log before showing it. */
export async function logAsk(input: { date?: unknown; team?: unknown; client?: unknown; questions?: unknown }): Promise<{ ok: true; answer: Answer } | { ok: false; error: string }> {
  const session = await requireSession();
  const questions = Array.isArray(input.questions) ? input.questions.filter((q): q is string => typeof q === "string") : [];
  try {
    const answer = await logReportAsk(session, { date: str(input.date), teamId: str(input.team), clientId: str(input.client) }, questions);
    return { ok: true, answer };
  } catch (e) {
    if (!(e instanceof AccessError)) serverFailure("NextAction");
    return { ok: false, error: e instanceof AccessError ? e.message : "Daylens couldn’t check the report. Please try again." };
  }
}
