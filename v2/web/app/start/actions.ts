"use server";

import type { WorkPlatform } from "../../../app/shared/workRelease";
import { currentSession } from "@/lib/auth";
import { newest } from "@/lib/installer";

/** A link to the installer for someone signed in to a firm, or null when it can't be had now. */
export async function installerLink(platform: WorkPlatform = "win32"): Promise<string | null> {
  if (platform !== "win32" && platform !== "darwin") return null;
  if (!(await currentSession())) return null;
  return newest(platform).then((release) => release?.url ?? null, () => null);
}
