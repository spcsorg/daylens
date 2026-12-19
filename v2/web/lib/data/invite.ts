import { randomUUID } from "node:crypto";
import { createClerkClient } from "@clerk/backend";
import { parsePublishableKey } from "@clerk/shared/keys";
import { sql } from "drizzle-orm";
import { appDb, type Db } from "../db/client";
import { devSignInEnabled } from "../web-config";
import { members, orgs, teamMembers } from "../db/schema";
import { AccessError, type Session } from "./access";
import { asWriter, audit, DOMAIN, type Fields, ValidationError } from "./catalog";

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

export type OrgInput = { name: string; shortName?: string; domains: string[]; timeZone: string; ownerName: string; ownerEmail: string };

function validZone(zone: string) {
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone: zone });
    return zone.length > 0;
  } catch {
    return false;
  }
}

/** A new firm and its first owner, for the operator setting a firm up. Runs on the server's own connection: there's no admin yet. */
export function createOrg(input: OrgInput, db: Db = appDb()) {
  const errors: Fields = {};
  const name = input.name.trim();
  const shortName = input.shortName?.trim() || name;
  const domains = [...new Set(input.domains.map((d) => d.trim().toLowerCase()).filter(Boolean))];
  const timeZone = input.timeZone.trim();
  const ownerName = input.ownerName.trim();
  const ownerEmail = input.ownerEmail.trim().toLowerCase();
  if (!name || name.length > 120) errors.name = "Enter the firm’s name.";
  if (shortName.length > 40) errors.shortName = "Keep the short name to 40 characters.";
  const bad = domains.find((d) => !DOMAIN.test(d));
  if (!domains.length) errors.domains = "Give at least one email domain, like firm.com.";
  else if (bad) errors.domains = `“${bad}” isn’t a domain like firm.com.`;
  if (!validZone(timeZone)) errors.timeZone = "Use a time zone like Africa/Kigali.";
  if (!ownerName || ownerName.length > 120) errors.ownerName = "Enter the owner’s name.";
  if (ownerEmail.length > 254 || !/^[^\s@]+@[^\s@]+$/.test(ownerEmail) || (!errors.domains && !domains.includes(ownerEmail.split("@")[1]!))) {
    errors.ownerEmail = "Use an owner email on one of the firm’s domains.";
  }
  if (Object.keys(errors).length) return Promise.reject(new ValidationError(errors));

  return db.transaction(async (tx) => {
    // Two firms set up at once can't both claim a domain.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('orgs:domains'))`);
    const { rows: [taken] } = await tx.execute<{ name: string; domain: string }>(sql`
      select o.name, lower(btrim(d)) as domain from orgs o, unnest(o.domains) d
      where lower(btrim(d)) in ${sql`(${sql.join(domains.map((d) => sql`${d}`), sql`, `)})`} limit 1`);
    if (taken) throw new ValidationError({ domains: `${taken.domain} is already used by ${taken.name}.` });

    const subject = await provision(ownerEmail);
    const orgId = randomUUID();
    const ownerId = randomUUID();
    await tx.insert(orgs).values({
      id: orgId, name, shortName, domains,
      policy: { timeZone, coreStart: 8 * 60, coreEnd: 17 * 60, workingDays: [1, 2, 3, 4, 5], leaveTypes: ["Annual leave", "Sick leave"], deadlineDay: 5, deadlineTime: 18 * 60 },
      retention: { activityMonths: 13, timesheetYears: 7 },
    });
    const added = await tx.insert(members).values({ id: ownerId, orgId, clerkSubject: subject, email: ownerEmail, name: ownerName, title: "", role: "owner", status: "active" })
      .onConflictDoNothing().returning({ id: members.id });
    if (!added.length) throw new ValidationError({ ownerEmail: "This work email already signs in to another firm." });
    await audit(tx, { org: { id: orgId }, member: { id: ownerId } }, "org.created", `org:${orgId}`, `domains ${domains.join(", ")}; owner ${ownerEmail}`);
    return { orgId, ownerId };
  });
}
