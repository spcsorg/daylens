import { useState } from "react";
import { clientTones } from "@/lib/colors";
import type { DraftClient, Problem } from "@/lib/domain/lists";
import type { ClientEdits } from "./ClientsList";

/** What's searched for, which rows need a look, and dragging a client from one team to another. */
export function useClientList(clients: DraftClient[], problems: Record<string, Problem>, errors: Record<string, string>, edits: ClientEdits) {
  const [q, setQ] = useState("");
  const [adding, setAdding] = useState<string | null>(null);
  const [dragged, setDragged] = useState<{ id: string; from: string } | null>(null);
  const [over, setOver] = useState<string | null>(null);

  const needle = q.trim().toLowerCase();
  const shown = clients.filter((c) => !needle || [c.name, c.code, ...c.projects.map((p) => p.name)].some((x) => x.toLowerCase().includes(needle)));
  const teamUnknown = clients.filter((c) => problems[c.id]?.field === "team");
  const wrong = clients.filter((c) => problems[c.id] && !teamUnknown.includes(c));
  const right = shown.filter((c) => !problems[c.id]);

  const drop = (teamId: string) => {
    const c = dragged && clients.find((x) => x.id === dragged.id);
    if (c && dragged.from !== teamId) void edits.change(c, { teamIds: [...new Set([...c.teamIds.filter((x) => x !== dragged.from), teamId])] });
    setDragged(null);
    setOver(null);
  };

  return {
    q, setQ, adding, setAdding, dragged, setDragged, over, setOver, needle, shown, wrong, right, drop,
    tone: clientTones(clients),
    ready: clients.length - wrong.length - teamUnknown.length,
    teamless: [...teamUnknown, ...right.filter((c) => !c.teamIds.length)],
    bare: clients.filter((c) => !c.projects.length && !c.here && !problems[c.id]).length,
    problemOf: (c: DraftClient) => errors[c.id] || problems[c.id]?.text,
  };
}
