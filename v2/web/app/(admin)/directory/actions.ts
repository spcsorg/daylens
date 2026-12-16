"use server";

import { revalidatePath } from "next/cache";
import { AccessError } from "@/lib/data/access";
import { ValidationError } from "@/lib/data/catalog";
import { editDirectory, type DirectoryEdit } from "@/lib/data/directory";
import { inviteMember, type InviteInput } from "@/lib/data/invite";
import { serverEvent } from "@/lib/serverEvents";
import { serverFailure } from "@/lib/serverFailures";
import { requireSession } from "@/lib/session";

type Invite = InviteInput & { kind: "invite" };
export type Result = { ok: true; id?: string } | { ok: false; message: string };

export async function saveDirectory(input: DirectoryEdit | Invite): Promise<Result> {
  const session = await requireSession();
  try {
    const id = input.kind === "invite"
      ? await inviteMember(session, { name: input.name, email: input.email, role: input.role, teamId: input.teamId })
      : await editDirectory(session, input);
    serverEvent(input.kind === "invite" ? "member_provisioned" : "directory_updated");
    revalidatePath("/directory");
    revalidatePath("/clients");
    revalidatePath("/settings");
    return { ok: true, id };
  } catch (error) {
    if (error instanceof ValidationError || error instanceof AccessError) return { ok: false, message: error.message };
    serverFailure("DirectoryWrite");
    return { ok: false, message: "Daylens couldn’t save the change. Try again." };
  }
}
