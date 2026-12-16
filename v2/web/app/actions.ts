"use server";

import { redirect } from "next/navigation";
import { endSession, startSession } from "@/lib/auth";

export async function signIn(memberId: string) {
  await startSession(memberId);
  redirect("/overview");
}

export async function signOut() {
  await endSession();
  redirect("/sign-in");
}
