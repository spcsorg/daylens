"use server";

import { redirect } from "next/navigation";
import { allowClaude, backToClaude, readRequest } from "@/lib/data/claude";
import { requireSession } from "@/lib/session";
import { webOrigin } from "@/lib/web-config";

type Params = Record<string, string>;

/** Checked again here, because what a page sends back can be changed on the way. */
function check(params: Params) {
  const origin = webOrigin();
  const asked = origin && readRequest(params, origin);
  if (!asked) throw new Error("Claude's request can't be answered");
  return { origin, asked };
}

export async function allow(params: Params, shownMember: string, purpose: "changes" | "clients" | "work") {
  const { origin, asked } = check(params);
  const session = await requireSession();
  if (session.memberId !== shownMember || session.visit) redirect(`/oauth/authorize?${new URLSearchParams(params)}`);
  const code = await allowClaude(session, asked, undefined, purpose === "changes", purpose === "work");
  redirect(backToClaude(asked, origin, { code }));
}

export async function cancel(params: Params) {
  const { origin, asked } = check(params);
  redirect(backToClaude(asked, origin, { error: "access_denied" }));
}
