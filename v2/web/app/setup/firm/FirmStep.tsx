"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import type { Setup } from "@/lib/data/setup";
import { teamInUse } from "@/lib/domain/lists";
import { clockOf, weekdayName } from "@/lib/format";
import { Icon } from "../../ui/Icon";
import { saveYourFirm } from "../actions";
import { STEPS } from "../steps";
import { forget, useKept } from "../useKept";

const WEEK = [1, 2, 3, 4, 5, 6, 7];
/** Monday to Sunday by number; past 7 it's the week after. */
const weekday = (n: number) => weekdayName(`2026-06-0${((n - 1) % 7) + 1}`);
const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const minutes = (v: string) => (/^\d{2}:\d{2}$/.test(v) ? Number(v.slice(0, 2)) * 60 + Number(v.slice(3)) : NaN);
const at = (v: string) => (v ? clockOf(minutes(v)) : "");

const fields = (d: Setup) => ({
  name: d.name, shortName: d.firm, timeZone: d.timeZone, start: hhmm(d.coreStart), end: hhmm(d.coreEnd), workingDays: d.workingDays, dueDay: d.dueDay, dueTime: hhmm(d.dueTime),
});
type Fields = ReturnType<typeof fields>;
/** Only what the owner has changed, so a change made elsewhere in the meantime isn't undone. */
type Edits = { set: Partial<Fields>; renamed: Record<string, string>; removed: string[]; added: { key: number; name: string }[] };
const NONE: Edits = { set: {}, renamed: {}, removed: [], added: [] };

export function FirmStep({ data }: { data: Setup }) {
  const router = useRouter();
  const [edits, setEdits] = useKept<Edits>("firm", NONE);
  const [note, setNote] = useState("");
  const [failed, setFailed] = useState("");
  const [busy, start] = useTransition();
  const f = { ...fields(data), ...edits.set };
  const set = (change: Partial<Fields>) => setEdits((e) => ({ ...e, set: { ...e.set, ...change } }));
  const zones = [...new Set([f.timeZone, ...Intl.supportedValuesOf("timeZone")])].sort();
  const teams = [
    ...data.teams.filter((x) => !edits.removed.includes(x.id)).map((x) => ({
      key: x.id,
      name: edits.renamed[x.id] ?? x.name,
      rename: (name: string) => setEdits((e) => ({ ...e, renamed: { ...e.renamed, [x.id]: name } })),
      leave: (name: string) => {
        if (!name.trim()) setEdits((e) => ({ ...e, renamed: Object.fromEntries(Object.entries(e.renamed).filter(([id]) => id !== x.id)) }));
      },
      remove: () => {
        const used = teamInUse(x);
        setNote(used ?? "");
        if (!used) setEdits((e) => ({ ...e, removed: [...e.removed, x.id] }));
      },
    })),
    ...edits.added.map((x) => {
      const remove = () => setEdits((e) => ({ ...e, added: e.added.filter((y) => y.key !== x.key) }));
      return {
        key: `new-${x.key}`,
        name: x.name,
        rename: (name: string) => setEdits((e) => ({ ...e, added: e.added.map((y) => (y.key === x.key ? { ...y, name } : y)) })),
        leave: (name: string) => {
          if (!name.trim()) remove();
        },
        remove,
      };
    }),
  ];
  const backwards = !!f.start && !!f.end && minutes(f.end) <= minutes(f.start);
  const ready = f.name.trim() && f.shortName.trim() && f.start && f.end && f.dueTime && !backwards && f.workingDays.length && teams.some((x) => x.name.trim());

  const save = () => start(async () => {
    setFailed("");
    const { start: from, end: to, dueTime, dueDay, ...rest } = edits.set;
    const r = await saveYourFirm({
      ...rest,
      ...(from !== undefined && { coreStart: minutes(from) }),
      ...(to !== undefined && { coreEnd: minutes(to) }),
      ...(dueDay !== undefined && { deadlineDay: dueDay }),
      ...(dueTime !== undefined && { deadlineTime: minutes(dueTime) }),
      teams: { renamed: edits.renamed, removed: edits.removed, added: edits.added.map((x) => x.name).filter((x) => x.trim()) },
    }).catch(() => ({ ok: false as const, message: "We couldn’t save that. Check your connection and try again." }));
    if (!r.ok) return setFailed(r.message);
    forget("firm");
    router.push("/setup/clients");
  });

  return (
    <>
      <div className="setup-left">
        <span role="img" aria-label="Daylens" className="login-logo" />
        <div className="wl-spacer" />
        <form
          className="wl-content setup-firm"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            if (ready && !busy) save();
          }}
        >
          <div className="wl-heading">
            <h1>Let’s set up {data.firm}</h1>
            <p>Check these first. Days and deadlines follow them.</p>
          </div>
          <div className="setup-pair">
            <label className="field-label">Firm name<input className="field" value={f.name} maxLength={120} autoComplete="off" onChange={(e) => set({ name: e.target.value })} /></label>
            <label className="field-label">Short name<input className="field" value={f.shortName} maxLength={40} autoComplete="off" onChange={(e) => set({ shortName: e.target.value })} /></label>
          </div>
          <div className="field-label" role="group" aria-label="Teams">
            Teams
            <div className="chips">
              {teams.map((x) => (
                <span key={x.key} className="chip-x">
                  <input
                    aria-label="Team name"
                    value={x.name}
                    size={Math.max(x.name.length, 3)}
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
                  <button type="button" aria-label={`Remove ${x.name}`} onClick={x.remove}><Icon name="x" size={12} /></button>
                </span>
              ))}
              <button type="button" className="setup-plus" aria-label="Add a team" onClick={() => setEdits((e) => ({ ...e, added: [...e.added, { key: Math.max(0, ...e.added.map((x) => x.key)) + 1, name: "" }] }))}><Icon name="plus" size={12} /></button>
            </div>
            {note && <span className="field-error" role="alert">{note}</span>}
          </div>
          <label className="field-label">
            Time zone
            <select className="field" value={f.timeZone} onChange={(e) => set({ timeZone: e.target.value })}>{zones.map((z) => <option key={z}>{z}</option>)}</select>
          </label>
          <div className="field-label" role="group" aria-label="Working days">
            Working days
            <div className="setup-days">
              {WEEK.map((n) => {
                const on = f.workingDays.includes(n);
                return <button key={n} type="button" aria-label={weekday(n)} aria-pressed={on} onClick={() => set({ workingDays: on ? f.workingDays.filter((x) => x !== n) : [...f.workingDays, n].sort() })}>{weekday(n)[0]}</button>;
              })}
            </div>
          </div>
          <div className="field-label" role="group" aria-label="Hours">
            Hours
            <div className="setup-hours">
              <input className="field" type="time" step={300} aria-label="The day starts" value={f.start} onChange={(e) => set({ start: e.target.value })} />
              <span>to</span>
              <input className="field" type="time" step={300} aria-label="The day ends" aria-invalid={backwards} value={f.end} onChange={(e) => set({ end: e.target.value })} />
            </div>
            {backwards && <span className="field-error" role="alert">The day has to end after it starts.</span>}
          </div>
          <div className="field-label" role="group" aria-label="Weeks are due">
            Weeks are due
            <div className="setup-pair">
              <select className="field" aria-label="Day weeks are due" value={f.dueDay} onChange={(e) => set({ dueDay: Number(e.target.value) })}>
                <optgroup label="The same week">{WEEK.map((n) => <option key={n} value={n}>{weekday(n)}</option>)}</optgroup>
                <optgroup label="The week after">{WEEK.map((n) => <option key={n} value={n + 7}>{weekday(n)} after</option>)}</optgroup>
              </select>
              <input className="field" type="time" step={300} aria-label="Time weeks are due" value={f.dueTime} onChange={(e) => set({ dueTime: e.target.value })} />
            </div>
          </div>
          {failed && <p className="setup-failed" role="alert">{failed}</p>}
          <div className="wl-actions"><button type="submit" className="btn primary wl-continue" aria-busy={busy} disabled={busy || !ready}>Continue</button></div>
        </form>
        <div className="wl-spacer" />
        <footer className="setup-foot">
          <div className="wl-steps" role="img" aria-label={`Step 1 of ${STEPS.length}`}>{STEPS.map((x) => <span key={x} className={x === "firm" ? "on" : undefined} />)}</div>
        </footer>
      </div>
      <aside className="setup-card setup-week" aria-hidden="true">
        <header><b>Your week</b><span>{f.start && f.end && `${at(f.start)} to ${at(f.end)}`}</span></header>
        <div>{WEEK.map((n) => <span key={n} data-on={f.workingDays.includes(n)}>{weekday(n)[0]}<i /></span>)}</div>
        <p><Icon name="flag" />Weeks are due {weekday(f.dueDay)}{f.dueDay > 7 && " after"}{f.dueTime && `, ${at(f.dueTime)}`}</p>
      </aside>
    </>
  );
}
