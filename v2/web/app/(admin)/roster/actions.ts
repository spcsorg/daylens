"use server";

import { revalidatePath } from "next/cache";
import { AccessError } from "@/lib/data/access";
import { ValidationError } from "@/lib/data/catalog";
import { inviteMember } from "@/lib/data/invite";
import { setStaffActive } from "@/lib/data/roster";
import { serverFailure } from "@/lib/serverFailures";
import { requireSession } from "@/lib/session";

export async function changeStaff(input: { name: string; email: string } | { person: string; active: boolean }) {
  const session = await requireSession();
  try {
    if ("person" in input) {
      if (typeof input.active !== "boolean") throw new AccessError("Choose an account status.");
      await setStaffActive(session, input.person, input.active);
    } else {
      await inviteMember(session, { name: input.name, email: input.email, role: "employee", teamId: null });
    }
    revalidatePath("/", "layout");
    return null;
  } catch (e) {
    if (e instanceof ValidationError || e instanceof AccessError) return e.message;
    serverFailure("DirectoryWrite");
    return "Couldn’t update the staff list. Check your connection and try again.";
  }
}
