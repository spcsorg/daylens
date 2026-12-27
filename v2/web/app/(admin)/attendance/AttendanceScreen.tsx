"use client";

import Link from "next/link";
import { useCallback, useState, useTransition, type ReactNode } from "react";
import type { Attendance, AttendanceLeave } from "@/lib/data/queries";
import { dayOfMonth, hrs, longDate, shortDate, weekdayShort } from "@/lib/format";
import { Avatar } from "../../ui/Avatar";
import { Dialog, Field, ToastView, useToast, type Toast } from "../../ui/controls";
import { Icon } from "../../ui/Icon";
import { Header, Panel } from "../../ui/parts";
import { deleteLeave, saveLeave, type Result } from "./actions";

type Open = { kind: "new" } | { kind: "edit"; leave: AttendanceLeave } | null;

const first = (name: string) => name.split(" ")[0];
/** "10 Dec", "7 – 8 Dec" or "30 Nov – 4 Dec". */
const when = (from: string, to: string) =>
  from === to ? shortDate(from) : `${from.slice(0, 7) === to.slice(0, 7) ? dayOfMonth(from) : shortDate(from)} – ${shortDate(to)}`;
const people = (leave: AttendanceLeave[]) => new Set(leave.map((l) => l.memberId)).size;
const failed = (): Result => ({ ok: false, message: "Couldn’t save: Daylens didn’t answer. Try again." });
const dayLink = (memberId: string, date: string) => `/people/${memberId}?range=day&date=${date}`;
/** Worked days are Action, more opaque the longer the day: a short day reads pale, a long one full. */
const shade = (seconds: number) => `color-mix(in srgb, var(--ent-action) ${Math.round(Math.min(95, Math.max(30, 30 + (seconds / 3600 - 4) * 13)))}%, transparent)`;

export function AttendanceScreen({ data, month, sub, controls, filters, today }: { data: Attendance; month: string; sub: ReactNode; controls: ReactNode; filters: ReactNode; today: string }) {
  const [open, setOpen] = useState<Open>(null);
  const close = useCallback(() => setOpen(null), []);
  const [toast, notify] = useToast();

  const head = (
    <Header title="Attendance and leave" sub={sub} className="att-head">
      {controls}
      {data.people.some((p) => p.canLeave) && <button type="button" className="btn primary small att-record" onClick={() => setOpen({ kind: "new" })}>
        <Icon name="plus" />
        Record leave
      </button>}
    </Header>
  );

  return (
    <>
      {head}
      <div className="scroll">
        <div className="att-bar">
          {filters}
          {!!data.people.length && <div className="legend">
            {data.showsHours && <span><span className="swatch" style={{ background: "var(--ent-action)" }} />Worked, darker is longer</span>}
            <span><span className="swatch att-leave" />Leave</span>
            {data.showsHours && <span><span className="swatch none" />No activity</span>}
          </div>}
        </div>
        {data.people.length === 0 ? (
          <p className="empty">No one is in this team yet.</p>
        ) : (
          <>
            <div className={data.showsHours ? "grid-2 attendance-panels" : "attendance-panels"}>
              {data.showsHours && <Panel title="Doesn’t add up" figure={data.flags.length ? `${data.flags.length} day${data.flags.length === 1 ? "" : "s"}` : undefined}>
                {data.flags.length === 0 ? (
                  <p className="att-quiet">Every working day so far adds up.</p>
                ) : (
                  data.flags.map((f) => (
                    <Link key={f.memberId + f.date} className="app-row" href={dayLink(f.memberId, f.date)}>
                      <Avatar id={f.memberId} name={f.name} />
                      <span className="app-row-text">
                        <span className="app-row-name">{f.name} · {longDate(f.date)}</span>
                        <span className="app-row-detail">
                          {f.leaveType
                            ? `${f.leaveType}, but ${hrs(f.seconds)}${f.mostly ? ` on ${f.mostly.internal ? f.mostly.name : f.mostly.clientName}` : " active"}.`
                            : "Working day with no activity and no leave."}
                        </span>
                      </span>
                    </Link>
                  ))
                )}
              </Panel>}
              <Panel title={`Leave in ${month}`} figure={data.leave.length ? `${people(data.leave)} ${people(data.leave) === 1 ? "person" : "people"}` : undefined}>
                {data.leave.length === 0 ? (
                  <p className="att-quiet">No leave in {month}.</p>
                ) : (
                  data.leave.map((l) => (
                    <button key={l.id} type="button" className="app-row" disabled={!l.editable} aria-label={`Edit ${first(l.name)}’s ${l.type.toLowerCase()}`} onClick={() => setOpen({ kind: "edit", leave: l })}>
                      <Avatar id={l.memberId} name={l.name} />
                      <span className="app-row-text">
                        <span className="app-row-name">{l.name}</span>
                        <span className="app-row-detail">
                          {l.type} · {when(l.startsOn, l.endsOn)} · {l.days} day{l.days === 1 ? "" : "s"}{l.fromOdoo ? " · from Odoo" : ""}
                        </span>
                      </span>
                      {l.editable && <span className="att-edit">Edit</span>}
                    </button>
                  ))
                )}
              </Panel>
            </div>
            <div className="att-wrap">
              <table className="table att-table">
                <thead>
                  <tr>
                    <th className="att-sticky">Person</th>
                    {data.days.map((d) => (
                      <th key={d.date} className={`att-d${d.date === today ? " today" : ""}`}>
                        {weekdayShort(d.date)[0]}
                        <br />
                        {dayOfMonth(d.date)}
                      </th>
                    ))}
                    {data.showsHours && <th className="r">Days</th>}
                    <th className="r">Leave</th>
                  </tr>
                </thead>
                <tbody>
                  {data.people.map((p) => (
                    <tr key={p.memberId}>
                      <td className="att-sticky">
                        <div className="who">
                          <Avatar id={p.memberId} name={p.name} />
                          <div>
                            <b>{p.name}</b>
                            <small>{p.title}</small>
                            <span className="att-sum">{[p.daysWorked !== null && `${p.daysWorked} day${p.daysWorked === 1 ? "" : "s"}`, p.leaveDays > 0 && `${p.leaveDays} leave`].filter(Boolean).join(" · ")}</span>
                          </div>
                        </div>
                      </td>
                      {p.cells.map((c) => {
                        const label = `${longDate(c.date)}: ${
                          c.kind === "leave" ? (c.flag ? `${c.leaveType}, ${hrs(c.seconds)} active` : c.leaveType) : c.kind === "none" ? "no activity, no leave recorded" : c.seconds >= 60 ? hrs(c.seconds) : "nothing recorded"
                        }`;
                        const cls = `att-cell ${c.kind}`;
                        return (
                          <td key={c.date} className="att" title={label}>
                            {p.daysWorked !== null && (c.kind === "worked" || c.kind === "leave" || c.kind === "none") ? (
                              <Link className={cls} style={c.kind === "worked" ? { background: shade(c.seconds) } : undefined} href={dayLink(p.memberId, c.date)} aria-label={`${p.name}, ${label}`} />
                            ) : (
                              <span className={cls} />
                            )}
                          </td>
                        );
                      })}
                      {data.showsHours && <td className="r">{p.daysWorked ?? "—"}</td>}
                      <td className="r muted">{p.leaveDays || "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
      {open && <LeaveDialog open={open} data={data} today={today} onClose={close} notify={notify} />}
      <ToastView toast={toast} />
    </>
  );
}

function LeaveDialog({ open, data, today, onClose, notify }: { open: NonNullable<Open>; data: Attendance; today: string; onClose: () => void; notify: (t: Toast) => void }) {
  const editing = open.kind === "edit" ? open.leave : null;
  const types = editing && !data.leaveTypes.includes(editing.type) ? [...data.leaveTypes, editing.type] : data.leaveTypes;
  const people = data.people.filter((p) => p.canLeave);
  const [memberId, setMemberId] = useState(editing?.memberId ?? people[0]?.memberId ?? "");
  const [type, setType] = useState(editing?.type ?? types[0] ?? "");
  const [startsOn, setStartsOn] = useState(editing?.startsOn ?? today);
  const [endsOn, setEndsOn] = useState(editing?.endsOn ?? today);
  const [result, setResult] = useState<Result | null>(null);
  const [busy, start] = useTransition();
  const fields = result && !result.ok ? (result.fields ?? {}) : {};
  const name = editing?.name ?? data.people.find((p) => p.memberId === memberId)?.name ?? "";

  const save = () =>
    start(async () => {
      const r = await saveLeave(editing?.id ?? null, { memberId, type, startsOn, endsOn }).catch(failed);
      setResult(r);
      if (!r.ok) {
        if (!r.fields) notify({ text: r.message, error: true });
        return;
      }
      notify({ text: editing ? `Changed ${first(name)}’s leave` : `${type} recorded for ${name}` });
      onClose();
    });


  const remove = () =>
    start(async () => {
      const r = await deleteLeave(editing!.id).catch(failed);
      if (!r.ok) return notify({ text: r.message, error: true });
      notify({ text: `Removed ${first(name)}’s ${editing!.type.toLowerCase()}` });
      onClose();
    });

  return (
    <Dialog title={editing ? `${first(editing.name)}’s leave` : "Record leave"} onClose={onClose} onSubmit={save}>
      {editing ? (
        <p className="muted">{editing.name}</p>
      ) : (
        <Field label="Person" error={fields.memberId}>
          <select className="field" value={memberId} onChange={(e) => setMemberId(e.target.value)} aria-invalid={!!fields.memberId}>
            {people.map((p) => (
              <option key={p.memberId} value={p.memberId}>{p.name}</option>
            ))}
          </select>
        </Field>
      )}
      <Field label="Type" error={fields.type}>
        <select className="field" value={type} onChange={(e) => setType(e.target.value)} aria-invalid={!!fields.type}>
          {types.map((x) => (
            <option key={x}>{x}</option>
          ))}
        </select>
      </Field>
      <div className="form-row">
        <Field label="First day" error={fields.startsOn}>
          <input
            className="field"
            type="date"
            value={startsOn}
            aria-invalid={!!fields.startsOn}
            onChange={(e) => {
              setStartsOn(e.target.value);
              if (e.target.value > endsOn) setEndsOn(e.target.value);
            }}
          />
        </Field>
        <Field label="Last day" error={fields.endsOn}>
          <input className="field" type="date" value={endsOn} min={startsOn} aria-invalid={!!fields.endsOn} onChange={(e) => setEndsOn(e.target.value)} />
        </Field>
      </div>
      <p className="muted" style={{ font: "var(--caption)" }}>Only working days count as leave.</p>
      {fields.form && <p className="form-error">{fields.form}</p>}
      <div className="dialog-actions">
        {editing && (
          <button type="button" className="btn danger-quiet small" style={{ marginRight: "auto" }} disabled={busy} onClick={remove}>
            Remove
          </button>
        )}
        <button type="button" className="btn quiet small" disabled={busy} onClick={onClose}>Cancel</button>
        <button type="submit" className="btn primary small" disabled={busy} aria-busy={busy}>
          {editing ? "Save" : "Record leave"}
        </button>
      </div>
    </Dialog>
  );
}
