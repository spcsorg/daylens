"use server";

import { revalidatePath } from "next/cache";
import { revokeDevice } from "@/lib/data";
import { AccessError } from "@/lib/data/access";
import { requireSession } from "@/lib/session";

export type Result = { ok: true } | { ok: false; message: string };

export async function revokeComputer(deviceId: string): Promise<Result> {
  const session = await requireSession();
  try {
    await revokeDevice(session, String(deviceId));
    return { ok: true };
  } catch (e) {
    if (e instanceof AccessError) return { ok: false, message: `Couldn’t sign that computer out. ${e.message}.` };
    console.error(e);
    return { ok: false, message: "Couldn’t sign that computer out: Daylens didn’t answer. Try again." };
  } finally {
    revalidatePath("/", "layout");
  }
}
