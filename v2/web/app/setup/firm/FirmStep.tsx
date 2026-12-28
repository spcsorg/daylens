"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import type { Setup } from "@/lib/data/setup";
import { teamInUse } from "@/lib/domain/lists";
import { Avatar } from "../../ui/Avatar";
import { TeamIcon } from "../TeamIcon";
import { Icon } from "../../ui/Icon";
import { saveYourFirm } from "../actions";
import { Narrow } from "../SetupFrame";
import { forget, useKept } from "../useKept";

const fields = (d: Setup) => ({ name: d.name, shortName: d.firm });
type Fields = ReturnType<typeof fields>;
/** Only what the owner has changed, so a change made elsewhere in the meantime isn't undone. */
type Edits = { set: Partial<Fields>; renamed: Record<string, string>; removed: string[]; added: { key: number; name: string }[] };
const NONE: Edits = { set: {}, renamed: {}, removed: [], added: [] };

export function FirmStep({ data }: { data: Setup }) {
  const router = useRouter();
  const [edits, setEdits] = useKept<Edits>("firm", NONE);
  const [shortOpen, setShortOpen] = useState(() => !(edits.set.shortName ?? data.firm).trim());
  const [failed, setFailed] = useState("");
  const [busy, start] = useTransition();
  const f = { ...fields(data), ...edits.set };
  const set = (change: Partial<Fields>) => setEdits((e) => ({ ...e, set: { ...e.set, ...change } }));
  const teams = [
    ...data.teams.filter((x) => !edits.removed.includes(x.id)).map((x) => ({
      key: x.id,
      members: data.seen.filter((person) => person.teamIds.includes(x.id)).slice(0, 3),
      name: edits.renamed[x.id] ?? x.name,
      rename: (name: string) => setEdits((e) => ({ ...e, renamed: { ...e.renamed, [x.id]: name } })),
      leave: (name: string) => {
        if (!name.trim()) setEdits((e) => ({ ...e, renamed: Object.fromEntries(Object.entries(e.renamed).filter(([id]) => id !== x.id)) }));
      },
      remove: teamInUse(x) ? undefined : () => setEdits((e) => ({ ...e, removed: [...e.removed, x.id] })),
    })),
    ...edits.added.map((x) => {
      const remove = () => setEdits((e) => ({ ...e, added: e.added.filter((y) => y.key !== x.key) }));
      return {
        key: `new-${x.key}`,
        members: [],
        name: x.name,
        rename: (name: string) => setEdits((e) => ({ ...e, added: e.added.map((y) => (y.key === x.key ? { ...y, name } : y)) })),
        leave: (name: string) => {
          if (!name.trim()) remove();
        },
        remove,
      };
    }),
  ];
  const ready = f.name.trim() && f.shortName.trim() && teams.some((x) => x.name.trim());

  const save = () => start(async () => {
    setFailed("");
    const r = await saveYourFirm({
      ...edits.set,
      teams: { renamed: edits.renamed, removed: edits.removed, added: edits.added.map((x) => x.name).filter((x) => x.trim()) },
    }).catch(() => ({ ok: false as const, message: "We couldn’t save that. Check your connection and try again." }));
    if (!r.ok) return setFailed(r.message);
    forget("firm");
    router.push("/setup/clients");
  });

  return (
    <Narrow step="firm">
      <form
        className="wl-content setup-firm"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (ready && !busy) save();
        }}
      >
        <div className="wl-heading">
          <h1>Your firm</h1>
          <p>Let’s set up {data.firm}. Check the name and teams.</p>
        </div>
        <section>
          <h2>Firm name</h2>
          <div className="setup-sheet">
            <div className="setup-row">
              <Icon name="grid" size={20} />
              <input aria-label="Firm name" value={f.name} maxLength={120} autoComplete="off" onChange={(e) => set({ name: e.target.value })} />
              <button type="button" aria-label="Short name" aria-expanded={shortOpen} disabled={!f.shortName.trim()} onClick={() => setShortOpen(!shortOpen)}><Icon name={shortOpen ? "minus" : "chevron-down"} /></button>
            </div>
            {shortOpen && <label className="setup-row">Short name<input value={f.shortName} maxLength={40} autoComplete="off" onChange={(e) => set({ shortName: e.target.value })} /></label>}
          </div>
        </section>
        <section>
          <h2>Teams
            <button type="button" aria-label="Add a team" onClick={() => setEdits((e) => ({ ...e, added: [...e.added, { key: Math.max(0, ...e.added.map((x) => x.key)) + 1, name: "" }] }))}><Icon name="plus" size={20} /></button>
          </h2>
          <div className="setup-sheet">
            {teams.map((x) => (
              <div key={x.key} className="setup-row">
                <TeamIcon name={x.name} />
                <input
                  aria-label="Team name"
                  value={x.name}
                  placeholder="Team name"
                  maxLength={120}
                  autoFocus={!x.name}
                  onChange={(e) => x.rename(e.target.value)}
                  onBlur={(e) => x.leave(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key !== "Enter") return;
                    e.preventDefault();
                    e.currentTarget.blur();
                  }}
                />
                {x.remove ? <button type="button" aria-label={`Remove ${x.name}`} onClick={x.remove}><Icon name="x" /></button> : (
                  <span className="setup-faces">{x.members.map((p) => <Avatar key={p.id} id={p.id} name={p.name} title={p.name} />)}</span>
                )}
              </div>
            ))}
          </div>
        </section>
        {failed && <p className="setup-failed" role="alert">{failed}</p>}
        <div className="wl-actions"><button type="submit" className="btn primary wl-continue" aria-busy={busy} disabled={busy || !ready}>Continue</button></div>
      </form>
    </Narrow>
  );
}
