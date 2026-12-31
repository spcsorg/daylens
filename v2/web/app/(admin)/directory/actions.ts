"use server";

import { revalidatePath } from "next/cache";
import { AccessError } from "@/lib/data/access";
import { ValidationError } from "@/lib/data/catalog";
import { editDirectory, giveClient, type DirectoryEdit } from "@/lib/data/directory";
import { addPerson, setPersonRole } from "@/lib/data/setup";
import { ROLES, type GivenRole } from "@/lib/domain/roles";
import { serverEvent } from "@/lib/serverEvents";
import { serverFailure } from "@/lib/serverFailures";
import { requireSession } from "@/lib/session";

type Invite = { kind: "invite"; name: string; email: string; role: GivenRole; teamId: string | null };
type RoleChange = { kind: "role"; memberId: string; role: GivenRole; teamId: string | null };
/** `team`: the one that keeps someone on a client they were just taken off. */
export type Result = { ok: true; id?: string; team?: string } | { ok: false; message: string };

export async function saveDirectory(input: DirectoryEdit | Invite | RoleChange): Promise<Result> {
  const session = await requireSession();
  let team: string | null = null;
  try {
    if ((input.kind === "invite" || input.kind === "role") && !ROLES.some((r) => r.value === input.role)) throw new ValidationError({ role: "Pick a role." });
    const id = input.kind === "invite"
      ? await addPerson(session, { name: input.name, email: input.email, role: input.role, teamId: input.teamId })
      : input.kind === "role"
        ? await setPersonRole(session, input.memberId, input.role, input.teamId)
        : input.kind === "client"
          ? void (team = await giveClient(session, input))
          : await editDirectory(session, input);
    serverEvent(input.kind === "invite" ? "member_provisioned" : "directory_updated");
    revalidatePath("/directory");
    revalidatePath("/clients");
    revalidatePath("/settings");
    return { ok: true, id: id ?? undefined, ...(team && { team }) };
  } catch (error) {
    if (error instanceof ValidationError || error instanceof AccessError) return { ok: false, message: error.message };
    serverFailure("DirectoryWrite");
    return { ok: false, message: "Daylens couldn’t save the change. Try again." };
  }
}
