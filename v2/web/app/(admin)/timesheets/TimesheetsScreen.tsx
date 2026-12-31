"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useState, useTransition } from "react";
import type { OdooResult } from "@/lib/data";
import type { Me, QueueRow, TimesheetQueue, TimesheetReview } from "@/lib/data/queries";
import { addDays, localDate } from "@/lib/domain/time";
import { clock, dayOfMonth, hrs, monthName, shortDate, weekdayName, weekdayShort } from "@/lib/format";
import type { Period } from "@/lib/period";
import { inTab, timesheetFlags, type Tab } from "@/lib/tables";
import { Avatar } from "../../ui/Avatar";
import { Dialog, Field, ToastView, useToast, type Toast } from "../../ui/controls";
import { ExportButtons } from "../../ui/ExportButtons";
import { Icon } from "../../ui/Icon";
import { Header, Steps } from "../../ui/parts";
import { approve, reopen, sendBack, sendOdoo, type Result } from "./actions";
import { reviewRows, statuses, tabs } from "./queue";
import "./approvals.css";

type Notify = (t: Toast) => void;
const failed = (): Result => ({ ok: false, message: "Daylens didn’t answer. Check your connection and try again." });

const duration = (hours: number) => hrs(hours * 3600);

function useLink() {
  const path = usePathname();
  const params = useSearchParams();
  return (changes: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    next.delete("sheet");
    for (const [k, v] of Object.entries(changes)) {
      if (v) next.set(k, v);
      else next.delete(k);
    }
    return `${path}?${next}`;
  };
}

export function TimesheetsScreen({ queue, review, problem, tab, week, timeZone, teams, teamId, canExport, odoo, requests }: {
  requests?: React.ReactNode;
  queue: TimesheetQueue;
  review: TimesheetReview | null;
  problem: string | null;
  tab: Tab | "all";
  week: Period;
  timeZone: string;
  teams: Me["teams"] | null;
  teamId?: string;
  canExport: boolean;
  odoo: boolean;
}) {
  const link = useLink();
  const router = useRouter();
  const explicit = useSearchParams().has("sheet");
  const [toast, notify] = useToast();
  const [busy, start] = useTransition();
  const [picking, setPicking] = useState(false);
  const [sending, setSending] = useState(false);
  const [picked, setPicked] = useState(new Map<string, number>());
  const rows = reviewRows(queue.people, tab);
  const row = rows.find((r) => r.sheet?.id === review?.id);
  const selectable = rows.flatMap((r) => r.sheet && !r.changeRequested && r.status === "submitted" ? [r.sheet] : []);
  const selected = selectable.filter((s) => picked.get(s.id) === s.version);
  const all = selectable.length > 0 && selected.length === selectable.length;
  const earlier = queue.waitingElsewhere[0];
  const elsewhere = queue.waitingElsewhere.reduce((a, w) => a + w.count, 0);
  const close = () => router.replace(link({}), { scroll: false });
  const bulk = () =>
    start(async () => {
      const r = await approve(selected.map(({ id, version }) => ({ id, version }))).catch(failed);
      if (!r.ok) return notify({ text: r.message, error: true });
      notify({ text: `Approved ${selected.length} timesheet${selected.length === 1 ? "" : "s"}.` });
      setPicked(new Map());
      setPicking(false);
      if (explicit) close();
    });

  return (
    <div className="approvals">
      <Header title="Approvals" sub={`Week of ${dayOfMonth(week.from)} ${monthName(week.from)}`}>
        {requests}
        <Steps earlier={link({ date: week.earlier })} later={week.later && link({ date: week.later })} />
        {canExport && <ExportButtons table="timesheets" params={{ date: week.from, team: teamId, tab }} />}
      </Header>
      <div className="approval-split">
        <section className="approval-queue" aria-label="Weekly approvals">
          <h2 className="approval-next">Up next{rows.length > (row ? 1 : 0) && <small>{rows.length - (row ? 1 : 0)} more</small>}</h2>
          <div className="approval-filters">
            <select className="field small" aria-label="Status" value={tab} onChange={(e) => router.push(link({ tab: e.target.value }))}>
              <option value="all">All statuses</option>
              {tabs.map((key) => <option key={key} value={key}>{statuses[key]} ({reviewRows(queue.people, key).length})</option>)}
            </select>
            {teams && <select className="field small" aria-label="Team" value={teamId ?? ""} onChange={(e) => router.push(link({ team: e.target.value }))}>
              <option value="">All teams</option>
              {teams.map((team) => <option key={team.id} value={team.id}>{team.name}</option>)}
            </select>}
          </div>
          {picking && <div className="approval-bulk">
            <label><input type="checkbox" checked={all} disabled={busy}
              onChange={() => setPicked(all ? new Map() : new Map(selectable.map((s) => [s.id, s.version])))} />Select all</label>
            <button className="btn primary small" type="button" disabled={!selected.length || busy} onClick={bulk}>Approve {selected.length || ""}</button>
          </div>}
          {problem && <div className="notice problem" role="alert">{problem}</div>}
          <div className="approval-rows">
            {rows.map((r) => {
              const sheet = r.sheet;
              const active = !!sheet && sheet.id === review?.id;
              const waiting = r.status === "submitted" || r.changeRequested;
              const content = <>
                <Avatar id={r.memberId} name={r.name} aria-hidden="true" />
                <span className="grow">
                  <b>{r.name}</b>
                  <small>
                    <span className="approval-hours">{sheet ? duration(r.hours) : "No timesheet"}</span>
                    {r.changeRequested && <span>Change requested</span>}
                    {!waiting && <span>{r.status === "draft" ? "Draft" : statuses[r.status]}</span>}
                  </small>
                </span>
                {waiting && <span className="approval-dot" role="img" aria-label="To review" />}
                <span className="approval-end">{sheet ? duration(r.hours) : "No timesheet"}<Icon name="chevron-right" /></span>
              </>;
              const href = sheet ? link({ sheet: sheet.id }) : teams ? `/people/${r.memberId}?range=week&date=${week.from}` : null;
              return (
                <div key={r.memberId} className="approval-entry" data-active={active}>
                  {picking && sheet && waiting && !r.changeRequested && <input type="checkbox" aria-label={`Select ${r.name}`}
                    checked={picked.get(sheet.id) === sheet.version} disabled={busy} onChange={(e) => {
                      const next = new Map(picked);
                      if (e.target.checked) next.set(sheet.id, sheet.version);
                      else next.delete(sheet.id);
                      setPicked(next);
                    }} />}
                  {href ? <Link className="approval-person" aria-current={active ? "page" : undefined} href={href} scroll={false} prefetch={false}>{content}</Link>
                    : <div className="approval-person">{content}</div>}
                </div>
              );
            })}
            {!rows.length && <p className="empty">{queue.people.length ? "No timesheets match these filters." : teams ? "No one is in this team yet." : "No one has sent you a timesheet for this week."}</p>}
          </div>
          {earlier && <Link className="approval-earlier" href={link({ date: earlier.weekStart, tab: null })}>
            {elsewhere} waiting in other weeks · Open {shortDate(earlier.weekStart)}
          </Link>}
          {(!!selectable.length || odoo) && <div className="approval-footer">
            {!!selectable.length && <button type="button" className="btn quiet small" disabled={busy} onClick={() => {
              setPicking(!picking);
              setPicked(new Map());
            }}>{picking ? "Cancel" : "Select"}</button>}
            <span className="grow" />
            {odoo && <button type="button" className="btn secondary small" disabled={busy || !queue.people.some((r) => inTab("approved", r) && !r.changeRequested)}
              onClick={() => setSending(true)}>Send to Odoo</button>}
          </div>}
        </section>
        {review && row ? (
          <Review key={review.id + review.version} review={review} row={row} admin={!!teams} timeZone={timeZone} onClose={close} notify={notify} />
        ) : (
          <section className="approval-review">
            <p className="empty">{problem || "Nothing to review this week."}</p>
          </section>
        )}
      </div>
      {sending && <OdooDialog weekStart={week.from} teamId={teamId} onClose={() => setSending(false)} />}
      <ToastView toast={toast} />
    </div>
  );
}

/** Sends the week's approved timesheets when asked, then says what Odoo took, who it couldn't take, or Odoo's own error. */
function OdooDialog({ weekStart, teamId, onClose }: { weekStart: string; teamId?: string; onClose: () => void }) {
  const [outcome, setOutcome] = useState<{ ok: true; result: OdooResult } | { ok: false; message: string } | null>(null);
  const [busy, start] = useTransition();
  const send = () => start(async () => setOutcome(await sendOdoo(weekStart, teamId ?? "").catch(() => ({ ok: false as const, message: "Couldn’t send to Odoo: Daylens didn’t answer. Try again." }))));
  const result = outcome?.ok ? outcome.result : null;
  const lines = result?.sent.reduce((a, x) => a + x.lines, 0) ?? 0;
  const skipped = new Map<string, string[]>();
  for (const x of result?.skipped ?? []) skipped.set(x.reason, [...(skipped.get(x.reason) ?? []), x.name]);
  return (
    <Dialog title="Send approved timesheets to Odoo" onClose={() => !busy && onClose()} onSubmit={outcome?.ok ? onClose : send}>
      {!outcome && <p className="muted">Approved timesheets for the week of {dayOfMonth(weekStart)} {monthName(weekStart)}{teamId ? " in this team" : ""} go to Odoo as timesheet lines. Sending again updates them instead of adding copies.</p>}
      {outcome && !outcome.ok && <p className="form-error" role="alert" style={{ whiteSpace: "pre-line" }}>{outcome.message}</p>}
      {result && <p>{result.sent.length ? `Sent ${result.sent.length} timesheet${result.sent.length === 1 ? "" : "s"}, ${lines} line${lines === 1 ? "" : "s"} in all.` : "Nothing was sent."}</p>}
      {!!result?.skipped.length && <>
        <p className="muted">Not sent, until Odoo has a match:</p>
        <ul className="odoo-skipped">
          {[...skipped].map(([reason, names]) => <li key={reason}>{reason} <b>{names.join(", ")}</b></li>)}
        </ul>
      </>}
      <div className="dialog-actions">
        {outcome?.ok ? <button type="submit" className="btn primary small">Done</button> : <>
          <button type="button" className="btn quiet small" disabled={busy} onClick={onClose}>Cancel</button>
          <button type="submit" className="btn primary small" disabled={busy} aria-busy={busy}>{outcome ? "Try again" : "Send"}</button>
        </>}
      </div>
    </Dialog>
  );
}

function Review({ review, row, admin, timeZone, onClose, notify }: {
  review: TimesheetReview; row: QueueRow; admin: boolean; timeZone: string; onClose: () => void; notify: Notify;
}) {
  const [step, setStep] = useState<"review" | "send-back" | "reopen">("review");
  const [busy, start] = useTransition();
  const name = review.member.name.split(" ")[0];
  const seen = { id: review.id, version: review.version };
  const total = review.claimed.reduce((a, x) => a + x, 0);
  const tracked = review.trackedSeconds.reduce((a, x) => a + x, 0);
  const clients = new Set(review.rows.map((r) => r.project.clientId)).size;
  const flags = timesheetFlags(row);
  const day = (ms: number) => weekdayName(localDate(ms, timeZone));
  const done = (text: string) => {
    notify({ text });
    if (new URLSearchParams(window.location.search).get("sheet") === review.id) onClose();
  };
  const doApprove = () => start(async () => {
    const result = await approve([seen]).catch(failed);
    if (!result.ok) return notify({ text: result.message, error: true });
    done(`Approved ${review.member.name}’s timesheet.`);
  });
  const last = review.lastReview;

  return (
    <section className="approval-review" aria-label="Week details">
      <div className="approval-head">
        <div className="grow">
          <h2>{review.member.name}</h2>
          <p>{hrs(tracked)} recorded · {row.billableHours ? `${duration(row.billableHours)} billable` : "none billable"} on the timesheet · {clients} {clients === 1 ? "client" : "clients"}</p>
        </div>
        <div className="approval-actions">
          {review.status === "submitted" && <>
            <button type="button" className={review.changeRequest ? "btn primary small" : "btn secondary small"} disabled={busy} onClick={() => setStep("send-back")}>Send back</button>
            <button type="button" className={review.changeRequest ? "btn secondary small" : "btn primary small"} disabled={busy || !!review.changeRequest} aria-busy={busy} onClick={doApprove}>Approve week</button>
          </>}
          {admin && review.status === "approved" && <button type="button" className={review.changeRequest ? "btn primary small" : "btn secondary small"} onClick={() => setStep("reopen")}>Reopen</button>}
        </div>
      </div>
      {review.changeRequest && <p className="notice correction">
        <strong>Change requested</strong> · {review.changeRequest}
        {review.status === "approved" && (admin ? " Reopen this week, then send it back." : " An admin can reopen this week.")}
      </p>}
      {!review.rows.length ? <p className="empty">No hours on it yet.</p> : <>
        <WeekList review={review} />
        <div className="approval-grid" role="region" aria-label="Hours by client and day" tabIndex={0}>
          <table className="table">
            <thead>
              <tr>
                <th>Client and project</th>
                {review.days.map((d) => <th key={d}>{weekdayShort(d)} {dayOfMonth(d)}</th>)}
                <th>Total</th>
              </tr>
            </thead>
            <tbody>
              {review.rows.map((r) => (
                <tr key={r.taskId ?? r.projectId}>
                  <th scope="row">
                    {r.project.clientName}
                    <small>
                      {r.project.name}{r.taskName && ` · ${r.taskName}`}
                      {!!r.descriptions.length && <details><summary>{r.descriptions.length} {r.descriptions.length === 1 ? "note" : "notes"}</summary>{r.descriptions.join(" · ")}</details>}
                    </small>
                  </th>
                  {r.hours.map((h, i) => <td key={i}>{h ? duration(h) : "–"}</td>)}
                  <td>{duration(r.total)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th scope="row">Total</th>
                {review.claimed.map((h, i) => <td key={i}>{duration(h)}</td>)}
                <td>{duration(total)}</td>
              </tr>
              <tr>
                <th scope="row">Recorded by Daylens</th>
                {review.trackedSeconds.map((s, i) => <td key={i}>{s ? hrs(s) : "–"}</td>)}
                <td>{hrs(tracked)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      </>}
      {review.note && <p className="notice">
        {last && (last.by === "you" ? "You " : last.by + " ")}
        {last?.reopened ? "reopened" : "sent back"}{last ? " on " + day(last.at) : ""}. “{review.note}”
      </p>}
      {review.status === "approved" && <p className="notice">
        Approved{review.approved?.by ? ` by ${review.approved.by}` : ""}{review.approved ? ` on ${day(review.approved.at)}` : ""} · locked
      </p>}
      {review.status === "rejected" && <p className="notice">Waiting for {name} to send it again.</p>}
      {review.status === "draft" && <p className="notice">{name} hasn’t sent it yet.</p>}
      {!!flags.length && <p className="notice">{flags.join(" · ")}</p>}
      <div className="approval-meta">
        <span>{[row.teams.join(", "), row.sheet?.submittedAt ? `sent ${weekdayName(localDate(row.sheet.submittedAt, timeZone))} at ${clock(row.sheet.submittedAt, timeZone)}` : ""].filter(Boolean).join(" · ")}</span>
        {admin && <Link className="approval-open" href={`/people/${review.member.id}?range=week&date=${review.weekStart}`}>
          Open {name}’s week <Icon name="arrow-right" />
        </Link>}
      </div>
      {step === "send-back" && <NoteDialog
        title={`Send ${name}’s timesheet back`} label="What should change?"
        placeholder="Which entry needs changing?" hint={`${name} can correct the week and send it again.`}
        action="Send back" field="comment" onCancel={() => setStep("review")}
        save={(note) => sendBack(seen, note)} done={() => done(`Sent back to ${name}.`)} onFail={notify}
      />}
      {admin && step === "reopen" && <NoteDialog
        title={`Reopen ${name}’s timesheet`} label="Why does it need reopening?"
        placeholder="Explain what needs to change" hint="The week unlocks and returns to review. The reason goes in the audit log."
        action="Reopen" field="reason" onCancel={() => setStep("review")}
        save={(note) => reopen(seen, note)} done={() => done("Reopened. The reason is in the audit log.")} onFail={notify}
      />}
    </section>
  );
}

/** "Monday", "Tuesday to Friday" or "Monday, Wednesday to Thursday": the runs of back-to-back dates where `on` holds. */
function dayRuns(days: string[], on: (i: number) => boolean) {
  const runs: string[][] = [];
  days.forEach((d, i) => {
    if (!on(i)) return;
    const run = runs.at(-1);
    if (run && addDays(run.at(-1)!, 1) === d) run.push(d);
    else runs.push([d]);
  });
  return runs.map((r) => (r.length === 1 ? weekdayName(r[0]!) : `${weekdayName(r[0]!)} to ${weekdayName(r.at(-1)!)}`)).join(", ");
}

/** The phone's week in place of the grid: each project with its days, client and notes, the days with nothing on them, then the total. */
export function WeekList({ review }: { review: Pick<TimesheetReview, "days" | "rows" | "claimed"> }) {
  const empty = (i: number) => !review.claimed[i];
  return (
    <ul className="approval-list" aria-label="Hours by project">
      {review.rows.map((r) => (
        <li key={r.taskId ?? r.projectId}>
          <span className="grow">
            <b>{r.project.name}{r.taskName && ` · ${r.taskName}`}</b>
            <small>{[dayRuns(review.days, (i) => !!r.hours[i]), r.project.clientName].filter(Boolean).join(" · ")}</small>
            {!!r.descriptions.length && <small className="approval-notes">{r.descriptions.join(" · ")}</small>}
          </span>
          {duration(r.total)}
        </li>
      ))}
      {review.days.some((_, i) => empty(i)) && <li>
        <span className="grow"><b>Nothing entered</b><small>{dayRuns(review.days, empty)}</small></span>
        {duration(0)}
      </li>}
      <li className="approval-total"><b className="grow">Total</b><b>{duration(review.claimed.reduce((a, x) => a + x, 0))}</b></li>
    </ul>
  );
}

function NoteDialog({
  title,
  label,
  placeholder,
  hint,
  action,
  field,
  onCancel,
  save,
  done,
  onFail,
}: {
  title: string;
  label: string;
  placeholder: string;
  hint: string;
  action: string;
  field: string;
  onCancel: () => void;
  save: (note: string) => Promise<Result>;
  done: () => void;
  onFail: Notify;
}) {
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, start] = useTransition();
  const submit = () => {
    if (!note.trim()) return setError(field === "comment" ? "Say what should change, so they know what to fix." : "Say why it needs reopening. It goes in the audit log.");
    start(async () => {
      const r = await save(note).catch(failed);
      if (r.ok) return done();
      if (r.fields?.[field]) return setError(r.fields[field]);
      onFail({ text: r.message, error: true });
      onCancel();
    });
  };
  return (
    <Dialog title={title} onClose={onCancel} onSubmit={submit}>
      <Field label={label} error={error ?? undefined}>
        <textarea className="field" rows={4} aria-invalid={!!error} value={note} placeholder={placeholder} onChange={(e) => setNote(e.target.value)} />
      </Field>
      <p className="muted" style={{ font: "var(--caption)" }}>{hint}</p>
      <div className="dialog-actions">
        <button type="button" className="btn quiet small" onClick={onCancel}>Cancel</button>
        <button type="submit" className="btn primary small" disabled={busy} aria-busy={busy}>{action}</button>
      </div>
    </Dialog>
  );
}
