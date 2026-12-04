"use server";

import { redirect } from "next/navigation";
import { currentSession } from "@/lib/auth";
import { appDb } from "@/lib/db/client";
import { connectQuery, connectRedirect, issueCode, parseConnect } from "@/lib/org/api";

export async function approve(form: FormData) {
  const request = parseConnect(Object.fromEntries(new URLSearchParams(String(form.get("query") ?? ""))));
  if (!request) throw new Error("This link didn’t come from Daylens. Open Daylens and sign in again from Settings.");
  const session = await currentSession();
  if (!session) redirect(`/sign-in?next=${encodeURIComponent(`/connect?${connectQuery(request)}`)}`);
  redirect(connectRedirect(request, { code: await issueCode(appDb(), session.memberId, request) }));
}
