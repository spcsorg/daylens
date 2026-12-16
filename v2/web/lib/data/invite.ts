import { randomUUID } from "node:crypto";
import { createClerkClient } from "@clerk/backend";
import { parsePublishableKey } from "@clerk/shared/keys";
import { sql } from "drizzle-orm";
import { appDb, type Db } from "../db/client";
import { devSignInEnabled } from "../web-config";
import { teamMembers } from "../db/schema";
import { AccessError, type Session } from "./access";
import { asWriter, audit, type Fields, ValidationError } from "./catalog";

export type InviteInput = { name: string; email: string; role: "employee" | "approver"; teamId: string | null };

async function provision(email: string) {
  if (devSignInEnabled() && email.endsWith(".example")) return `sample:${randomUUID()}`;
  const publishableKey = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
  const secretKey = process.env.CLERK_SECRET_KEY;
  if (!parsePublishableKey(publishableKey) || !secretKey?.trim()) {
    throw new ValidationError({ form: "Set up work email sign-in before adding people." });
  }

  try {
    const { users } = createClerkClient({ publishableKey, secretKey, telemetry: { disabled: true } });
    // A previous attempt may have created the account before the database transaction failed.
    const { data, totalCount } = await users.getUserList({ emailAddress: [email], limit: 2 });
    if (totalCount !== data.length || data.length > 1) throw new ValidationError({ email: "Check this work email address." });
    const user = data[0] ?? await users.createUser({ emailAddress: [email], skipPasswordRequirement: true });
    const primary = user.primaryEmailAddress;
    if (!user.id || user.banned || user.locked || user.deprovisioned || primary?.verification?.status !== "verified" ||
        primary.emailAddress.trim().toLowerCase() !== email) {
      throw new ValidationError({ email: "This work email can’t be used for sign-in." });
    }
    return user.id;
  } catch (error) {
    if (error instanceof ValidationError) throw error;
    throw new ValidationError({ form: "Couldn’t set up work email sign-in. Try again." });
  }
}

export function inviteMember(session: Session, input: InviteInput, db: Db = appDb()) {
  return asWriter(session, db, async (tx, t, access) => {
    if (access.teamIds !== null) throw new AccessError("Only admins with access to the whole firm can add people.");
    const { role, teamId } = input;
    const name = input.name.trim();
    const email = input.email.trim().toLowerCase();
    const orgId = access.org.id;
    const errors: Fields = {};
    if (!name || name.length > 120) errors.name = "Enter a name of up to 120 characters.";
    if (role !== "employee" && role !== "approver") errors.role = "Choose Employee or Approver.";
    if (teamId !== null && !t.teams.some((team) => team.id === teamId && team.orgId === orgId)) errors.teamId = "Choose a team in your firm.";
    const domain = email.split("@")[1];
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+$/.test(email) || !access.org.domains.some((d) => d.trim().toLowerCase() === domain)) {
      errors.email = "Use a work email on one of your firm’s approved domains.";
    } else if (t.members.some((m) => m.email.trim().toLowerCase() === email)) {
      errors.email = "This work email is already in your directory.";
    }
    if (Object.keys(errors).length) throw new ValidationError(errors);

    const subject = await provision(email);
    const id = randomUUID();
    // Only these columns are writable when adding a member.
    const result = await tx.execute(sql`
      insert into members (id, org_id, clerk_subject, email, name, title, role, status)
      values (${id}, ${orgId}, ${subject}, ${email}, ${name}, '', ${role}, 'active')
      on conflict do nothing`);
    if (!result.rowCount) throw new ValidationError({ email: "This work email can’t be added." });
    if (teamId) await tx.insert(teamMembers).values({ orgId, teamId, memberId: id, isAdminScope: false });
    await audit(tx, access, "member.added", `member:${id}`, role);
    return id;
  });
}
