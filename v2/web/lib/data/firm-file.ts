import { eq, sql } from "drizzle-orm";
import { saveChatCap } from "../chat";
import type { Db } from "../db/client";
import { chatCaps } from "../db/schema";
import { goesBy, madeCode, same } from "../domain/lists";
import { ValidationError } from "./catalog";
import { connectFirm, firmLinks, linkCounts } from "./firm-links";
import { editDirectory } from "./directory";
import { createOrg } from "./invite";
import { setAccess } from "./settings";
import { addClients, addPerson, getSetup, openOwnWorkToAll, setWhoSees } from "./setup";

/**
 * A whole firm from one private file: the firm and its owner, its departments, clients, people and what Chat may cost.
 * Running it again adds only what was never there, so a run that stopped halfway is finished by the next, and what the owner
 * has since removed or changed stays as they left it.
 */
export type FirmFile = {
  name: string;
  shortName?: string;
  domains: string[];
  timeZone: string;
  owner: { name: string; email: string; reportsTo?: string | null };
  departments?: string[];
  clients?: { name: string; departments?: string[]; projects?: string[]; billable?: boolean; private?: boolean }[];
  people?: { name: string; email: string; role?: FileRole; department?: string; alsoDirects?: string[]; reportsTo?: string | null }[];
  projectAssignments?: { client: string; project: string; assignedPeople: string[] }[];
  /** US dollars a month. */
  chat?: { firm: number; person: number };
};
const ROLES = ["staff", "approver", "director", "admin", "hr"] as const;
type FileRole = (typeof ROLES)[number];

export type FirmCounts = { departments: number; clients: number; people: number; /** On clients the firm already has. */ projects?: number; reportingLines?: number; assignments?: number };

/** Every fault in the file, named by its place in it and never by what it says, so the list can be shown to anyone. */
export function firmFaults(value: unknown): string[] {
  return checkFirm(value).faults;
}

function checkFirm(value: unknown) {
  const f = (value ?? {}) as Partial<FirmFile>;
  const faults: string[] = [];
  const text = (x: unknown, at: string) => typeof x === "string" && x.trim() && x.length <= 120 ? x.trim() : (faults.push(`${at}: needs up to 120 characters`), "");
  const listOf = <T>(x: T[] | undefined, at: string): T[] => x === undefined ? [] : Array.isArray(x) ? x : (faults.push(`${at}: needs a list`), []);
  text(f.name, "name");
  text(f.timeZone, "timeZone");
  text(f.owner?.name, "owner.name");
  text(f.owner?.email, "owner.email");
  const domains = listOf(f.domains, "domains").map((d) => String(d).trim().toLowerCase());
  if (!domains.length) faults.push("domains: needs at least one");
  const departments = listOf(f.departments, "departments").map((d, i) => text(d, `departments[${i}]`));
  departments.forEach((d, i) => { if (d && departments.findIndex((x) => same(x, d)) < i) faults.push(`departments[${i}]: is there twice`); });
  const known = (d: unknown, at: string) => { if (typeof d !== "string" || !departments.some((x) => same(x, d.trim()))) faults.push(`${at}: isn’t one of the departments`); };
  const clients = listOf(f.clients, "clients");
  clients.forEach((c, i) => {
    const name = text(c?.name, `clients[${i}].name`);
    if (name && clients.findIndex((x) => typeof x?.name === "string" && same(x.name.trim(), name)) < i) faults.push(`clients[${i}].name: is there twice`);
    listOf(c?.departments, `clients[${i}].departments`).forEach((d, n) => known(d, `clients[${i}].departments[${n}]`));
    listOf(c?.projects, `clients[${i}].projects`).forEach((p, n) => text(p, `clients[${i}].projects[${n}]`));
  });
  const emails = [String(f.owner?.email ?? "").trim().toLowerCase()];
  listOf(f.people, "people").forEach((p, i) => {
    text(p?.name, `people[${i}].name`);
    const email = String(p?.email ?? "").trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+$/.test(email) || !domains.includes(email.split("@")[1]!)) faults.push(`people[${i}].email: needs a work email on one of the domains`);
    else if (emails.includes(email)) faults.push(`people[${i}].email: is there twice`);
    emails.push(email);
    if (p?.role !== undefined && !ROLES.includes(p.role)) faults.push(`people[${i}].role: needs ${ROLES.join(", ")}`);
    if (p?.department !== undefined) known(p.department, `people[${i}].department`);
    listOf(p?.alsoDirects, `people[${i}].alsoDirects`).forEach((d, n) => known(d, `people[${i}].alsoDirects[${n}]`));
    if (p?.alsoDirects?.length && p.role !== "director") faults.push(`people[${i}].alsoDirects: only a director has these`);
    if (p?.department === undefined && p?.role === "director") faults.push(`people[${i}].department: a director needs one`);
  });
  if (f.chat !== undefined) {
    const { firm, person } = f.chat ?? {};
    if (typeof firm !== "number" || typeof person !== "number" || !(firm >= 0 && firm <= 10_000) || !(person >= 0) || person > firm) faults.push("chat: needs firm and person in US dollars a month, up to 10,000, person no more than firm");
  }
  return { faults, links: firmLinks(f, faults) };
}

/** The people in the file it gives no project, so they couldn't add a line to a timesheet. The firm's own work, unbilled and for no department in particular, is for all of them. */
function idle(f: FirmFile) {
  const shared = (f.clients ?? []).filter((c) => !c.private);
  const all = shared.filter((c) => c.billable === false && !c.departments?.length);
  const named = new Set((f.projectAssignments ?? []).flatMap((p) => p.assignedPeople.map((x) => x.trim().toLowerCase())));
  return [{ ...f.owner, department: undefined }, ...(f.people ?? [])].filter(({ email, department }) => {
    const own = department?.trim();
    if (named.has(email.trim().toLowerCase()) || (own && all.length)) return false;
    // Outside every department, only the firm's own work reaches them, and with two such clients nothing says which that is.
    return own ? !shared.some((c) => c.departments?.some((d) => same(d.trim(), own))) : all.length !== 1;
  }).map(({ name, email }) => ({ name, email: email.trim().toLowerCase() }));
}

export async function setUpFirm(file: FirmFile, db: Db, { apply = false } = {}): Promise<{ applied: boolean; created: boolean; added: FirmCounts; withoutProject: string[] }> {
  const { faults, links } = checkFirm(file);
  if (faults.length) throw new ValidationError({ file: faults.join("\n") });
  const hasLinks = links.reports.length || links.placements.length;
  const domains = file.domains.map((d) => d.trim().toLowerCase());
  const { rows: [there] } = await db.execute<{ owner: string }>(sql`
    select m.id as owner from orgs o join members m on m.org_id = o.id
    where m.role = 'owner' and m.status = 'active' and not m.support and lower(btrim(m.email)) = ${file.owner.email.trim().toLowerCase()}
      and exists (select 1 from unnest(o.domains) d where lower(btrim(d)) = ${domains[0]!}) limit 1`);
  const wanted = { departments: file.departments ?? [], clients: file.clients ?? [], people: file.people ?? [] };
  let memberId = there?.owner;
  if (!memberId) {
    const plan = await createOrg({ name: file.name, shortName: file.shortName, domains, timeZone: file.timeZone, ownerName: file.owner.name, ownerEmail: file.owner.email }, db, { apply });
    if (!plan.ownerId) return { applied: false, created: false, added: { departments: wanted.departments.length, clients: wanted.clients.length, people: wanted.people.length, ...linkCounts(links) }, withoutProject: idle(file).map((p) => p.name) };
    memberId = plan.ownerId;
  }
  const session = { memberId };
  const now = await getSetup(session, db);
  const departments = wanted.departments.map((d) => d.trim()).filter((d) => !now.teams.some((t) => same(t.name, d)));
  const clients = wanted.clients.filter((c) => ![...now.clients, ...now.archived].some((x) => same(x.name, c.name.trim())));
  // A client the firm has gets the projects it never had, for the departments it's under now, or for nobody yet, whatever the file says.
  // It turns private only when the file says so, and while nobody could have been working on it.
  const { rows: had } = await db.execute<{ client: string; name: string; odooName: string | null }>(sql`select client_id as client, name, odoo_name as "odooName" from projects where org_id = (select org_id from members where id = ${memberId})`);
  const grown = wanted.clients.flatMap((c, i) => {
    const there = now.clients.find((x) => same(x.name, c.name.trim()));
    const projects = there ? (c.projects ?? []).filter((p) => !had.some((x) => x.client === there.id && goesBy(x, p.trim()))) : [];
    if (projects.length && c.private && !there!.private && there!.projects.length) throw new ValidationError({ [`clients[${i}].private`]: "The firm has this client, and it isn’t private." });
    return there && projects.length ? [{ name: there.name, code: there.code, billable: c.billable ?? there.billable, private: !!c.private && !there.projects.length, teamIds: [], projects, added: c.private || !there.teamIds.length ? "nobody" as const : "departments" as const }] : [];
  });
  const people = wanted.people.filter((p) => ![...now.emails, ...now.deactivatedEmails].includes(p.email.trim().toLowerCase()));
  const added: FirmCounts = { departments: departments.length, clients: clients.length, people: people.length, ...(grown.length && { projects: grown.reduce((n, c) => n + c.projects.length, 0) }) };
  if (hasLinks) Object.assign(added, await connectFirm(db, memberId, links, false));
  if (!apply) {
    const left = idle(file), listed = [file.owner, ...wanted.people].map((p) => p.email.trim().toLowerCase());
    const joining = new Set(people.map((p) => p.email.trim().toLowerCase()));
    // Someone already in the firm may have a project there; someone who isn't in the file gets nothing from it.
    const names = [...now.withoutProject.filter((m) => !listed.includes(m.email) || left.some((p) => p.email === m.email)), ...left.filter((p) => joining.has(p.email))].map((p) => p.name);
    return { applied: false, created: false, added, withoutProject: names };
  }

  if (there) await openOwnWorkToAll(session, db);
  for (const name of departments) await editDirectory(session, { kind: "createTeam", name }, db);
  const { teams, clients: before, archived } = await getSetup(session, db);
  const team = (name: string) => teams.find((t) => same(t.name, name.trim()))!.id;
  const codes = [...before, ...archived].map((c) => c.code);
  await addClients(session, clients.map((c) => {
    const code = madeCode(c.name.trim(), codes);
    codes.push(code);
    return { name: c.name.trim(), code, billable: c.billable ?? true, private: c.private ?? false, teamIds: (c.departments ?? []).map(team), projects: c.projects ?? [] };
  }), db);
  if (grown.length) await addClients(session, grown, db);
  for (const { name, email, role = "staff", department, alsoDirects = [] } of people) {
    const person = { name, email, teamId: department ? team(department) : null };
    if (alsoDirects.length) await db.transaction(async (tx) => {
      const id = await addPerson(session, { ...person, role: "director" }, tx);
      await setWhoSees(session, id, { teams: Object.fromEntries(alsoDirects.map((d) => [team(d), "everything" as const])) }, tx);
    });
    else if (role !== "hr") await addPerson(session, { ...person, role }, db);
    // Both or neither: someone left as staff here would be passed over by the next run.
    else await db.transaction(async (tx) => {
      const id = await addPerson(session, { ...person, role: "staff" }, tx);
      await setAccess(session, id, { hr: true, firm: null, teams: {}, leave: false, approve: false, export: false, add: false }, tx);
    });
  }
  if (hasLinks) Object.assign(added, await connectFirm(db, memberId, links, true));
  await openOwnWorkToAll(session, db);
  if (file.chat) {
    const { rows: [org] } = await db.execute<{ id: string }>(sql`select org_id as id from members where id = ${memberId}`);
    const [cap] = await db.select().from(chatCaps).where(eq(chatCaps.orgId, org!.id));
    if (!cap) await saveChatCap(session, file.chat, db);
  }
  return { applied: true, created: !there, added, withoutProject: (await getSetup(session, db)).withoutProject.map((p) => p.name) };
}
