"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { currentOperator } from "@/lib/auth";
import { ValidationError } from "@/lib/data/catalog";
import { allowChanges, leaveFirm, openFirm, VISIT_OVER, type Operator } from "@/lib/data/firms";
import { appDb } from "@/lib/db/client";
import { serverFailure } from "@/lib/serverFailures";

async function run(write: (operator: Operator) => Promise<unknown>): Promise<string | null> {
  const operator = await currentOperator();
  if (!operator) redirect("/sign-in");
  try {
    await write(operator);
    return null;
  } catch (e) {
    if (e instanceof ValidationError) return e.message;
    serverFailure("NextAction");
    return "Daylens didn’t answer. Try again.";
  }
}

/** After opening or leaving, the browser loads the next page whole, so nothing it kept from the last firm is shown again. */
export async function open(orgId: string, reason: string) {
  return run((operator) => openFirm(appDb(), operator, { orgId: String(orgId), reason: String(reason) }));
}

export async function leave(visitId: string) {
  return run((operator) => leaveFirm(appDb(), operator, String(visitId)));
}

export async function makeChanges(visitId: string) {
  const failed = await run((operator) => allowChanges(appDb(), operator, String(visitId)));
  if (failed === VISIT_OVER) redirect("/firms");
  revalidatePath("/", "layout");
  return failed;
}
