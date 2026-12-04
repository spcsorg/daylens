import type { Directory } from "../data/ask";

/** What the Ask screen and the tool layer share; safe for the browser (no server imports). */

export type Kind = "person" | "team" | "client" | "project";
export type Name = { kind: Kind; id: string; name: string };
export type Names = { byAlias: Map<string, Name>; alias: Map<string, string> };

export type Chip = { label: string; href: string; icon: "people" | "briefcase" | "timesheet" | "calendar" | "overview" };
export type CardRow = { label: string; value: string; share: number | null; href: string | null };
export type Card = { title: string; total: string; rows: CardRow[] };
/** A tool result the answer can cite: the dashboard view behind it, the card it can show, and the range it covers. */
export type Result = { ref: string; view: Chip; card: Card | null; range: { from: string; to: string } };

/** The answer as the screen shows it: [[id]]Name[[/]] markers in the text, resolved through links. */
export type Answer = { text: string; links: Record<string, string>; card: Card | null; sources: Chip[] };

export const projectName = (p: { name: string; clientName: string; internal: boolean }) => (p.internal ? p.name : `${p.clientName} · ${p.name}`);

/** Short ids in a stable order, so the same directory always gives the same prompt. */
export function names(dir: Directory): Names {
  const byAlias = new Map<string, Name>();
  const alias = new Map<string, string>();
  const add = (prefix: string, kind: Kind, xs: { id: string; name: string }[]) =>
    [...xs]
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
      .forEach((x, i) => {
        byAlias.set(`${prefix}${i + 1}`, { kind, id: x.id, name: x.name });
        alias.set(x.id, `${prefix}${i + 1}`);
      });
  add("p", "person", dir.people);
  add("t", "team", dir.teams);
  add("c", "client", dir.clients);
  add("j", "project", dir.projects.map((p) => ({ id: p.id, name: projectName(p) })));
  return { byAlias, alias };
}
