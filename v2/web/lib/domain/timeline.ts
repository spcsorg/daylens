import type { Block } from "./model";

export type Entry =
  | {
      kind: "work";
      start: number;
      end: number;
      label: string;
      summary?: string;
      apps: string[];
      clean?: boolean;
      clientId?: string;
      attribution?: Block["attribution"];
      projectId?: string;
      confidence?: number;
      evidence: string[];
      // The blocks joined into this entry, in order: what was open and when.
      parts: { app?: string; title: string; start: number; end: number }[];
    }
  | { kind: "idle" | "away"; start: number; end: number };

/** Joins back-to-back blocks of the same piece of work, and of the same kind of gap, into one entry. */
export function timeline(blocks: Block[]): Entry[] {
  const out: Entry[] = [];
  let previousGroup: string | undefined;
  for (const b of blocks) {
    if (b.deleted) continue;
    const last = out.at(-1);
    if (b.kind !== "work") {
      if (last && last.kind === b.kind && last.end === b.start) last.end = b.end;
      else out.push({ kind: b.kind, start: b.start, end: b.end });
      continue;
    }
    const label = b.label ?? b.title ?? b.app ?? "Untitled";
    const part = { app: b.app, title: b.title ?? b.app ?? label, start: b.start, end: b.end };
    const group = b.evidence?.[0]?.startsWith("clean:") ? b.evidence[0] : undefined;
    const same = group === previousGroup;
    previousGroup = group;
    if (last && last.kind === "work" && same && last.end <= b.start && b.start - last.end <= (group ? 120_000 : 0) &&
        last.label === label && last.projectId === b.projectId && last.clientId === b.clientId && last.attribution === b.attribution) {
      last.end = b.end;
      last.parts.push(part);
      if (b.app && !last.apps.includes(b.app)) last.apps.push(b.app);
      if (b.confidence !== undefined) last.confidence = Math.min(last.confidence ?? 1, b.confidence);
      continue;
    }
    out.push({
      kind: "work",
      start: b.start,
      end: b.end,
      label,
      summary: b.summary,
      apps: b.app ? [b.app] : [],
      clientId: b.clientId,
      attribution: b.attribution,
      projectId: b.projectId,
      confidence: b.confidence,
      ...(group && { clean: true }),
      evidence: group ? [] : b.evidence ?? [],
      parts: [part],
    });
  }
  return out;
}

export function activeSeconds(entry: Extract<Entry, { kind: "work" }>) {
  if (!entry.parts.length) return (entry.end - entry.start) / 1000;
  return entry.parts.reduce((sum, p) => sum + p.end - p.start, 0) / 1000;
}

export function timeByApp(entry: Extract<Entry, { kind: "work" }>) {
  const totals = new Map<string, number>();
  for (const { app, start, end } of entry.parts) {
    if (app) totals.set(app, (totals.get(app) ?? 0) + (end - start) / 1000);
  }
  return [...totals].sort((a, b) => b[1] - a[1]);
}

/** Seconds per key across work blocks, largest first. */
export function totalsBy(blocks: Block[], key: (b: Block) => string | undefined, limit: number) {
  const sums = new Map<string, number>();
  for (const b of blocks) {
    const k = key(b);
    if (b.deleted || b.kind !== "work" || !k) continue;
    sums.set(k, (sums.get(k) ?? 0) + (b.end - b.start) / 1000);
  }
  return [...sums]
    .map(([name, seconds]) => ({ name, seconds }))
    .sort((a, b) => b.seconds - a.seconds)
    .slice(0, limit);
}
