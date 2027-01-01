"use client";

import { useEffect, useRef, useState } from "react";
import type { Found, Search, TeamSetup } from "@/lib/data/team-setup";
import { Icon } from "../../ui/Icon";
import { addTeamClient, removeTeamClient, searchClients } from "../actions";
import { saveFailed, SetupStep } from "../SetupFrame";
import { SheetHead, SheetSearch } from "../Sheet";

const PAUSE_MS = 150;
const where = (c: Found) => (c.removed ? "Removed" : c.everyone ? "In every team" : c.teams.length ? `In ${c.teams.join(", ")}` : null);
/** What's asked before a client that's new to the firm is added, when it may be one that's there. */
const question = (c: Found) => `Did you mean ${c.name}?${c.removed ? " It was removed." : c.everyone ? " It’s in every team." : c.teams.length ? ` It’s in ${c.teams.join(" and ")}.` : ""}`;

function Ask({ near, answer, busy, onAnswer }: { near: Found; answer: string; busy: boolean; onAnswer: () => void }) {
  return (
    <>
      <p className="setup-row" role="alert">{question(near)}</p>
      <div className="setup-choices"><button type="button" disabled={busy} onClick={onAnswer}>{answer}</button></div>
    </>
  );
}

/** A director's clients, with one box to find another or create it. */
export function TeamClients({ data }: { data: TeamSetup }) {
  const [q, setQ] = useState("");
  const [result, setResult] = useState<{ q: string; found: Search | null } | null>(null);
  const [asking, setAsking] = useState<{ key: string; near: Found } | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const latest = useRef(0);
  const body = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(0);
  const name = q.replace(/\s+/g, " ").trim();
  // Typed without a capital, as people search, it still reads as a name.
  const fresh = name === name.toLowerCase() ? name.replace(/(^|\s)\p{Ll}/gu, (x) => x.toUpperCase()) : name;

  useEffect(() => {
    const request = ++latest.current;
    if (name.length < 2) return;
    const wait = setTimeout(async () => {
      const found = await searchClients(name).catch(() => null);
      if (request === latest.current) setResult({ q: name, found });
    }, PAUSE_MS);
    return () => clearTimeout(wait);
  }, [name]);

  const type = (next: string) => {
    // What's found takes the list's place without moving the box.
    if (name.length < 2) setHeight(body.current!.offsetHeight);
    setQ(next);
    setAsking(null);
    setError("");
    if (next.trim().length < 2) setResult(null);
  };
  const act = async (key: string, call: () => ReturnType<typeof addTeamClient>) => {
    if (busy) return;
    setBusy(key);
    setError("");
    const r = await call().catch(saveFailed);
    setBusy("");
    if (!r.ok) setError(r.message);
    else if ("near" in r && r.near) setAsking({ key, near: r.near });
    else type("");
  };
  const add = (c: Found, sure = false) => act(c.key, () => addTeamClient({ key: c.key, sure }));
  const create = (sure = false) => act("create", () => addTeamClient({ name: fresh, sure }));
  const found = result?.found;

  return (
    <SetupStep
      title={data.clients.length ? `Your ${data.clients.length === 1 ? "client is" : `${data.clients.length} clients are`} here` : "No clients yet"}
      tools={<SheetSearch label="Search or add a client" value={q} onChange={type} />}
    >
      <div ref={body} className="team-clients" style={{ minHeight: name.length >= 2 ? height : undefined }}>
        {error && <p className="sheet-problem" role="alert">{error}</p>}
        {name.length >= 2 ? (result && (
          <div className="setup-sheet team-found" aria-busy={!!busy || result.q !== name} aria-live="polite">
            {!found && <p className="setup-row" role="alert">We couldn’t search. Check your connection and try again.</p>}
            {found?.found.map((c) => (
              <div key={c.key} className="sheet-item">
                <div className="setup-row">
                  <span className="sheet-name"><b>{c.name}</b><small>{[c.odoo && "From Odoo", c.project].filter(Boolean).join(" · ")}</small></span>
                  {where(c)
                    ? <span className="sheet-value">{where(c)}</span>
                    : <button type="button" className="btn secondary small" aria-label={`Add ${c.name}`} aria-busy={busy === c.key} disabled={!!busy} onClick={() => add(c)}>Add</button>}
                </div>
                {asking?.key === c.key && <Ask near={asking.near} answer={`Add ${c.name}`} busy={!!busy} onAnswer={() => add(c, true)} />}
              </div>
            ))}
            {found?.create && result.q === name && (
              <div className="sheet-item">
                {asking?.key === "create" ? <Ask near={asking.near} answer={`Create ${fresh}`} busy={!!busy} onAnswer={() => create(true)} /> : (
                  <button type="button" className="setup-row team-create" aria-busy={busy === "create"} disabled={!!busy} onClick={() => (found.near ? setAsking({ key: "create", near: found.near }) : create())}>
                    <Icon name="plus" size={20} /><b>Create “{fresh}”</b>
                  </button>
                )}
              </div>
            )}
          </div>
        )) : data.clients.length > 0 && (
          <section>
            <SheetHead>{data.team}</SheetHead>
            <div className="setup-sheet">
              {data.clients.map((c) => (
                <div key={c.id} className="sheet-item">
                  <div className="setup-row">
                    <span className="tone-dot" data-tone={c.tone} />
                    <span className="sheet-name"><b>{c.name}</b><small title={c.projects.join(", ")}>{c.projects.join(" · ")}</small></span>
                    {c.removable && <button type="button" className="btn quiet small" aria-label={`Remove ${c.name}`} aria-busy={busy === c.id} disabled={!!busy} onClick={() => act(c.id, () => removeTeamClient(c.id))}>Remove</button>}
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}
      </div>
    </SetupStep>
  );
}
