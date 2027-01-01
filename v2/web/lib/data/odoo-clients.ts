import { eq } from "drizzle-orm";
import type { Db } from "../db/client";
import { odooClients, orgs } from "../db/schema";
import { nameKey } from "../domain/alike";
import { NAME_MOST } from "../domain/lists";
import { ValidationError } from "./catalog";

/** Reads what was exported from Odoo into the list a director searches. */

type Exported = { odooClientId: number; name: string; clientInOdoo: boolean; mayBeAPerson: boolean; looksLikeSameAs: number[] };
type ExportedProject = { projectId: number; project: string; stage: string; archived: boolean; createdOn: string };
export type OdooExport = {
  clients: Exported[];
  /** Which client each project is for, where it's known. */
  owners?: { client: string; odooClientIds: number[]; projectIds: number[] }[];
  projects?: ExportedProject[];
  /** Clear names for the projects Odoo calls by an order's number. */
  names?: { projectId: number; shortName: string | null }[];
};
type Row = Omit<typeof odooClients.$inferInsert, "orgId">;

const OPEN = ["In Progress", "Scheduled"];
/** A name that came from another project of the same order is a guess. */
const clear = (p: ExportedProject, names: OdooExport["names"] = [], guessed: Set<number>) => {
  const short = guessed.has(p.projectId) ? null : names.find((n) => n.projectId === p.projectId)?.shortName?.trim();
  const order = p.project.match(/\bS\d{3,}\b/)?.[0];
  return short ? [short, order && !short.includes(order) && order].filter(Boolean).join(" · ") : p.project.trim();
};

export function odooRows({ clients, owners = [], projects = [], names }: OdooExport, guessed = new Set<number>()): Row[] {
  const all = new Map(clients.map((c) => [c.odooClientId, c]));
  const work = new Map<number, ExportedProject>();
  const rank = (p: ExportedProject) => `${OPEN.length - OPEN.indexOf(p.stage)} ${p.createdOn}`;
  for (const o of owners) {
    const [now] = projects.filter((p) => o.projectIds.includes(p.projectId) && !p.archived && OPEN.includes(p.stage)).sort((a, b) => rank(b).localeCompare(rank(a)));
    if (!now) continue;
    let id = o.odooClientIds.find((x) => all.has(x)) ?? clients.find((c) => nameKey(c.name) === nameKey(o.client))?.odooClientId;
    if (id === undefined) {
      id = o.odooClientIds[0]!;
      all.set(id, { odooClientId: id, name: o.client, clientInOdoo: true, mayBeAPerson: false, looksLikeSameAs: [] });
    }
    const other = work.get(id);
    if (!other || rank(now) > rank(other)) work.set(id, now);
  }

  // Records that look like one company, or have its exact name, each joined to the others through any of them.
  const company = new Map([...all.keys()].map((id) => [id, id]));
  const root = (id: number): number => (company.get(id) === id ? id : root(company.get(id)!));
  for (const c of all.values()) for (const x of c.looksLikeSameAs) if (all.has(x)) company.set(root(x), root(c.odooClientId));
  const called = new Map<string, number>();
  for (const c of all.values()) {
    const key = nameKey(c.name);
    const same = called.get(key);
    if (key && same !== undefined) company.set(root(c.odooClientId), root(same));
    else called.set(key, c.odooClientId);
  }
  const groups = new Map<number, Exported[]>();
  for (const c of all.values()) groups.set(root(c.odooClientId), [...(groups.get(root(c.odooClientId)) ?? []), c]);

  return [...groups.values()].flatMap((group) => {
    const [shown] = [...group].sort((a, b) => Number(work.has(b.odooClientId)) - Number(work.has(a.odooClientId)) || Number(b.clientInOdoo) - Number(a.clientInOdoo) || a.odooClientId - b.odooClientId);
    return group.map((c) => {
      const p = work.get(c.odooClientId);
      const title = p && clear(p, names, guessed).slice(0, NAME_MOST);
      return {
        odooId: c.odooClientId, name: c.name.replace(/\s+/g, " ").trim().slice(0, NAME_MOST), isClient: c.clientInOdoo, maybePerson: c.mayBeAPerson, shownAs: shown!.odooClientId,
        projectName: title ?? null, projectOdooName: p && title !== p.project ? p.project : null,
      };
    });
  });
}

/** Puts the list in place of the one before, for the firm of this exact name. It changes none of the firm's clients. */
export function loadOdooClients(db: Db, firm: string, rows: Row[], { apply = false } = {}) {
  return db.transaction(async (tx) => {
    const found = await tx.select({ id: orgs.id }).from(orgs).where(eq(orgs.name, firm));
    if (found.length !== 1) throw new ValidationError({ name: found.length ? "Two firms have that name. Rename one first." : "No firm has that name." });
    const orgId = found[0]!.id;
    const before = await tx.$count(odooClients, eq(odooClients.orgId, orgId));
    if (apply) {
      await tx.delete(odooClients).where(eq(odooClients.orgId, orgId));
      for (let i = 0; i < rows.length; i += 500) await tx.insert(odooClients).values(rows.slice(i, i + 500).map((r) => ({ ...r, orgId })));
    }
    return { before, records: rows.length, companies: new Set(rows.map((r) => r.shownAs)).size, withProject: rows.filter((r) => r.projectName && r.odooId === r.shownAs).length };
  }, apply ? undefined : { accessMode: "read only" });
}
