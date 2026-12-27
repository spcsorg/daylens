"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { currentOperator } from "@/lib/auth";
import { ValidationError } from "@/lib/data/catalog";
import { allowChanges, leaveFirm, openFirm, type Operator } from "@/lib/data/firms";
import { appDb } from "@/lib/db/client";
import { serverFailure } from "@/lib/serverFailures";

/** Every page belongs to another firm afterwards, so nothing the browser kept from the last one is shown again. */
async function run(write: (operator: Operator) => Promise<unknown>, next?: string): Promise<string | null> {
  const operator = await currentOperator();
  if (!operator) redirect("/sign-in");
  try {
    await write(operator);
  } catch (e) {
    if (e instanceof ValidationError) return e.message;
    serverFailure("NextAction");
    return "Daylens didn’t answer. Try again.";
  }
  revalidatePath("/", "layout");
  if (next) redirect(next);
  return null;
}

export async function open(orgId: string, reason: string) {
  return run((operator) => openFirm(appDb(), operator, { orgId: String(orgId), reason: String(reason) }), "/overview");
}

export async function makeChanges() {
  return run((operator) => allowChanges(appDb(), operator));
}

export async function leave() {
  return run((operator) => leaveFirm(appDb(), operator), "/firms");
}
