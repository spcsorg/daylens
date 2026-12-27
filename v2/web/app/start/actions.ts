"use server";

import { currentSession } from "@/lib/auth";
import { newest } from "@/lib/installer";

/** A link to the Windows installer for someone signed in to a firm, or null when it can't be had now. */
export async function installerLink(): Promise<string | null> {
  if (!(await currentSession())) return null;
  return newest("win32").then((release) => release?.url ?? null, () => null);
}
