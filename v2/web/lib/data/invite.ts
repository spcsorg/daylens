import { randomUUID } from "node:crypto";
import { createClerkClient } from "@clerk/backend";
import { parsePublishableKey } from "@clerk/shared/keys";
import { sql } from "drizzle-orm";
import { appDb, type Db } from "../db/client";
import { DEACTIVATED_EMAIL } from "../domain/lists";
import { validZone } from "../domain/time";
import { devSignInEnabled } from "../web-config";
import { auditLog, members, orgs, teamMembers } from "../db/schema";
import { AccessError, requirePower, type Session } from "./access";
import { asWriter, audit, DOMAIN, type Fields, ValidationError } from "./catalog";

export type InviteInput = { name: string; email: string; role: "employee" | "approver"; teamId: string | null };

export async function provision(email: string) {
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
    if (access.member.hr) {
      if (input.role !== "employee" || input.teamId !== null) throw new AccessError("HR can only add staff without assigning access.");
    } else {
      if (access.teamIds !== null) throw new AccessError("Only admins with access to the whole firm can add people.");
      requirePower(access, "add");
    }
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
    } else {
      const existing = t.members.find((m) => m.email.trim().toLowerCase() === email);
      if (existing) errors.email = existing.status === "deactivated" ? DEACTIVATED_EMAIL : "This work email is already in your directory.";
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
    if (teamId) await tx.insert(teamMembers).values({ orgId, teamId, memberId: id });
    await audit(tx, access, "member.added", `member:${id}`, role);
    return id;
  });
}

// Anyone can have an address at these, so none of them can stand for a firm.
export const PUBLIC_MAIL = new RegExp(`^(?:${[
  "(?:yahoo|hotmail|outlook|gmx)\\.[a-z]{2,3}(?:\\.[a-z]{2})?",
  "live\\.(?:com|co\\.uk|fr|nl|be|co\\.za)",
  "(?:gmail|googlemail|msn|ymail|rocketmail|icloud|me|mac|aol|protonmail|mail|email|zoho|zohomail|yandex|fastmail|hushmail|tutanota|tuta|qq|163|126)\\.com",
  "proton\\.me", "pm\\.me", "yandex\\.ru", "mail\\.ru", "web\\.de", "orange\\.fr", "free\\.fr",
].join("|")})$`);

export type OrgInput = { name: string; shortName?: string; domains: string[]; timeZone: string; ownerName: string; ownerEmail: string };

export type OrgPlan = {
  applied: boolean;
  org: Pick<typeof orgs.$inferInsert, "name" | "shortName" | "domains" | "policy" | "retention">;
  owner: { name: string; email: string };
  orgId?: string;
  ownerId?: string;
};

/**
 * A new firm and its first owner, for the operator setting a firm up. Without apply it only checks and returns what it
 * would write. Runs on the server's own connection: there's no admin yet.
 */
export async function createOrg(input: OrgInput, db: Db = appDb(), { apply = false } = {}): Promise<OrgPlan> {
  const errors: Fields = {};
  const name = input.name.trim();
  const shortName = input.shortName?.trim() || name;
  const domains = [...new Set(input.domains.map((d) => d.trim().toLowerCase()).filter(Boolean))];
  const timeZone = input.timeZone.trim();
  const ownerName = input.ownerName.trim();
  const ownerEmail = input.ownerEmail.trim().toLowerCase();
  if (!name || name.length > 120) errors.name = "Enter the firm’s name.";
  else if (shortName.length > 40) errors.shortName = "Give a short name of up to 40 characters with --short-name.";
  const bad = domains.find((d) => !DOMAIN.test(d));
  const open = domains.find((d) => PUBLIC_MAIL.test(d));
  if (!domains.length) errors.domains = "Give at least one email domain, like firm.com.";
  else if (bad) errors.domains = `“${bad}” isn’t a domain like firm.com.`;
  else if (open) errors.domains = `Anyone can have an address at ${open}. Use the firm’s own domain, like firm.com.`;
  if (!validZone(timeZone)) errors.timeZone = "Use a time zone like Africa/Kigali.";
  if (!ownerName || ownerName.length > 120) errors.ownerName = "Enter the owner’s name.";
  if (ownerEmail.length > 254 || !/^[^\s@]+@[^\s@]+$/.test(ownerEmail) || (!errors.domains && !domains.includes(ownerEmail.split("@")[1]!))) {
    errors.ownerEmail = "Use an owner email on one of the firm’s domains.";
  }
  if (Object.keys(errors).length) throw new ValidationError(errors);
  const plan: OrgPlan = {
    applied: false,
    org: {
      name, shortName, domains,
      policy: { timeZone, coreStart: 8 * 60, coreEnd: 17 * 60, workingDays: [1, 2, 3, 4, 5], leaveTypes: ["Annual leave", "Sick leave"], deadlineDay: 5, deadlineTime: 18 * 60 },
      retention: { activityMonths: 13, timesheetYears: 7 },
    },
    owner: { name: ownerName, email: ownerEmail },
  };

  return db.transaction(async (tx) => {
    // Two firms set up at once can't both claim a domain.
    if (apply) await tx.execute(sql`select pg_advisory_xact_lock(hashtext('orgs:domains'))`);
    const { rows: [taken] } = await tx.execute<{ name: string; domain: string }>(sql`
      select o.name, lower(btrim(d)) as domain from orgs o, unnest(o.domains) d
      where lower(btrim(d)) in ${sql`(${sql.join(domains.map((d) => sql`${d}`), sql`, `)})`} limit 1`);
    if (taken) throw new ValidationError({ domains: `${taken.domain} is already used by ${taken.name}.` });
    if (!apply) return plan;

    const subject = await provision(ownerEmail);
    const orgId = randomUUID();
    const ownerId = randomUUID();
    await tx.insert(orgs).values({ id: orgId, ...plan.org });
    const added = await tx.insert(members).values({ id: ownerId, orgId, clerkSubject: subject, email: ownerEmail, name: ownerName, title: "", role: "owner", status: "active" })
      .onConflictDoNothing().returning({ id: members.id });
    if (!added.length) throw new ValidationError({ ownerEmail: "This work email already signs in to another firm." });
    // The operator did this, not a member, so the row has no actor.
    await tx.insert(auditLog).values({ orgId, action: "org.created", target: `org:${orgId}`, detail: `domains ${domains.join(", ")}; owner ${ownerEmail}` });
    return { ...plan, applied: true, orgId, ownerId };
  }, apply ? undefined : { accessMode: "read only" });
}
