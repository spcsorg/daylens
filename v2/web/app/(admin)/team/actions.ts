"use server";

import { revalidatePath } from "next/cache";
import { pickPerson, startTeam, ValidationError } from "@/lib/data";
import { AccessError, type Session } from "@/lib/data/access";
import { serverFailure } from "@/lib/serverFailures";
import { requireSession } from "@/lib/session";

export type Result = { ok: true } | { ok: false; message: string };

async function run(write: (session: Session) => Promise<unknown>): Promise<Result> {
  const session = await requireSession();
  try {
    await write(session);
    revalidatePath("/", "layout");
    return { ok: true };
  } catch (e) {
    if (e instanceof ValidationError || e instanceof AccessError) return { ok: false, message: e.message };
    serverFailure("DirectoryWrite");
    return { ok: false, message: "Daylens couldn’t save the change. Try again." };
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function makeTeam(name: unknown) {
  return run((s) => startTeam(s, typeof name === "string" ? name : ""));
}

export async function pick(memberId: unknown, joining: unknown) {
  return run(async (s) => {
    if (typeof memberId !== "string" || !UUID.test(memberId)) throw new ValidationError({ form: "Pick someone from the list." });
    await pickPerson(s, memberId, joining === true);
  });
}
