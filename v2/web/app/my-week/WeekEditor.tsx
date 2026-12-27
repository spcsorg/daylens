"use client";

import { useEffect, useState, useTransition, type ReactNode } from "react";
import type { MyWeek, WeekLine } from "@/lib/data/my-week";
import { addDays, isoWeekday } from "@/lib/domain/time";
import { dayRange, dueAt, hrs, longDate } from "@/lib/format";
import { Icon } from "../ui/Icon";
import { Header, Steps } from "../ui/parts";
import { saveWeek } from "./actions";

const states = { draft: "Draft", submitted: "Waiting for approval", rejected: "Sent back", approved: "Approved" };
/** How far into the tab's history this page is, in browsers that say. */
const historyIndex = () => (window as { navigation?: { currentEntry: { index: number } | null } }).navigation?.currentEntry?.index;
const hours = (lines: WeekLine[]) => hrs(lines.reduce((sum, line) => sum + line.hours * 3600, 0));

export function WeekEditor({ week, current, summary }: { week: MyWeek; current: string; summary: ReactNode }) {
  const [draft, setDraft] = useState<WeekLine[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [everyDay, setEveryDay] = useState(false);
  const [busy, start] = useTransition();
  const { weekStart, status, projects } = week;
  const lines = draft ?? week.lines;
  const editable = status === "draft" || status === "rejected";
  const end = addDays(weekStart, 6);
  const recorded = week.tracked.reduce((sum, day) => sum + day.seconds, 0);
  const unused = !projects.some((project) => project.dates.length);
  // With nothing recorded or saved, the summary's sentence leads and says so once.
  const blank = !recorded && !week.lines.length;
  const link = (offset: number) => "/my-week?date=" + addDays(weekStart, offset);

  useEffect(() => {
    if (!draft && !busy) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    const discard = () => !busy && window.confirm("Discard your unsaved changes?");
    const leave = (event: MouseEvent) => {
      if (!(event.target as Element).closest("a, [data-leaves]") || discard()) return;
      event.preventDefault();
      event.stopPropagation();
    };
    // Back and Forward report a move already made. To stay, refuse it before the router acts (instrumentation-client.ts) and undo it.
    let here = historyIndex();
    let returning = false;
    const moved = (event: Event) => {
      const now = historyIndex();
      if (!returning && discard()) {
        here = now;
        return;
      }
      event.preventDefault();
      returning = !returning;
      if (returning) window.history.go(here === undefined || now === undefined ? 1 : here - now);
    };
    window.addEventListener("beforeunload", warn);
    window.addEventListener("daylens:moved", moved);
    document.addEventListener("click", leave, true);
    return () => {
      window.removeEventListener("beforeunload", warn);
      window.removeEventListener("daylens:moved", moved);
      document.removeEventListener("click", leave, true);
    };
  }, [draft, busy, week]);

  function change(next: WeekLine[]) {
    setError(null);
    setSaved(false);
    // Taking back the only entry of an unsaved week leaves nothing to save.
    setDraft(next.length || week.lines.length ? next : null);
  }

  function save(submit: boolean) {
    setError(null);
    start(async () => {
      const failure = await saveWeek({ weekStart, version: week.version, lines, submit })
        .catch(() => "We couldn’t reach Daylens. Check your connection and try again.");
      if (failure) return setError(failure);
      setDraft(null);
      setSaved(!submit);
    });
  }

  // The firm's working days and any day with time; the rest of the week shows on request, so weekend work can be entered.
  const days = week.tracked.filter(({ date, seconds }) => everyDay || seconds > 0 || lines.some((l) => l.date === date) || week.workingDays.includes(isoWeekday(date)));

  return (
    <>
      <Header title="My week" sub={dayRange(weekStart, end) + (lines.length || recorded ? ` · ${hours(lines)} entered, ${hrs(recorded)} recorded` : "")}>
        <span className={`week-state ${status}`}>{states[status]}</span>
        <Steps earlier={link(-7)} later={weekStart < current ? link(7) : null} />
      </Header>
      <div className="scroll">
        {blank && summary}
        <form onSubmit={(event) => {
          event.preventDefault();
          if (editable && !busy) save((event.nativeEvent as SubmitEvent).submitter?.getAttribute("name") === "submitWeek");
        }}>
          {editable && (week.late || !blank) && <p className={week.late ? "week-sub week-late" : "week-sub"}>{week.late ? "Late: it was due" : "Due"} {dueAt(week.due, week.timeZone)}</p>}
          {week.reviewNote && <p className="week-note"><b>{status === "rejected" ? "Sent back for changes" : "Reopened for review"}</b>{week.reviewNote}</p>}
          {editable && unused && <p className="week-sub">No projects are assigned to you this week.</p>}
          {error && <p role="alert" className="notice problem">{error}</p>}
          <fieldset disabled={busy}>
            {!(blank && unused) && days.map(({ date, seconds, unassignedSeconds }) => {
              const day = longDate(date);
              const rows = lines.filter((line) => line.date === date);
              const available = projects.filter((p) => p.dates.includes(date));
              const choices = available.filter((p) => !rows.some((r) => r.projectId === p.id));
              const add = editable && !!choices.length && !rows.some((r) => !r.projectId) && <button type="button" className="btn quiet small" onClick={() =>
                change([...lines, { date, projectId: "", description: "", hours: 0 }])}>
                <Icon name="plus" />Add entry
              </button>;
              if (!rows.length && !seconds) return (
                <div className="week-empty" key={date}>
                  <h2 className="grow">{day}</h2>
                  {add || (!blank && "Nothing yet")}
                </div>
              );
              return (
                <section className="week-card" key={date} aria-label={day}>
                  <div className="week-day-head">
                    <div className="grow">
                      <h2>{day}</h2>
                      {editable && <small>{hrs(seconds)} recorded{!!unassignedSeconds && ` · ${hrs(unassignedSeconds)} without a project`}</small>}
                    </div>
                    <strong>{hours(rows)}</strong>
                    {add}
                  </div>
                  {(editable ? rows : [...rows].sort((a, b) => b.hours - a.hours)).map((line, i) => {
                    const project = projects.find((p) => p.id === line.projectId);
                    const label = project ? project.clientName + " · " + project.name : "Unavailable project";
                    const expired = !!line.projectId && !project?.dates.includes(date);
                    const update = (patch: Partial<WeekLine>) => change(lines.map((r) => r === line ? { ...line, ...patch } : r));
                    if (!editable) return (
                      <div className="week-detail" key={line.projectId}>
                        <div className="grow"><b>{label}</b>{line.description && <p>{line.description}</p>}</div>
                        {hrs(line.hours * 3600)}
                      </div>
                    );
                    return (
                      <div className="week-line" key={i}>
                        <select required className="field" aria-label={`Project for ${day}, entry ${i + 1}`} value={line.projectId}
                          aria-invalid={expired} onChange={(e) => update({ projectId: e.target.value })}>
                          <option value="" disabled>Choose a project</option>
                          {expired && <option disabled value={line.projectId}>{label}</option>}
                          {available.map((p) => <option key={p.id} value={p.id} disabled={p.id !== line.projectId && !choices.includes(p)}>
                            {p.clientName} · {p.name}
                          </option>)}
                        </select>
                        <input required className="field" type="number" min="0.25" max="24" step="0.25" inputMode="decimal"
                          aria-label={`Hours for ${day}, entry ${i + 1}`} placeholder="Hours" value={line.hours || ""}
                          onChange={(e) => update({ hours: Number(e.target.value) })} />
                        <textarea className="field" rows={1} maxLength={2000} aria-label={`Description for ${day}, entry ${i + 1}`}
                          placeholder="What did you work on?" value={line.description} onChange={(e) => update({ description: e.target.value })} />
                        <button type="button" className="icon-btn" aria-label={`Remove entry ${i + 1} for ${day}`} title="Remove entry"
                          onClick={() => change(lines.filter((r) => r !== line))}><Icon name="x" /></button>
                        {expired && <p className="field-error">This project is no longer assigned. Choose another project or remove this entry.</p>}
                      </div>
                    );
                  })}
                </section>
              );
            })}
            {editable && !(blank && unused) && days.length < week.tracked.length && (
              <button type="button" className="btn quiet small week-more" onClick={() => setEveryDay(true)}>Add another day</button>
            )}
          </fieldset>
          {editable && (lines.length > 0 || draft || saved) && <div className="week-actions">
            <span className="grow" role="status">{busy ? "Saving…" : draft ? "Unsaved changes" : saved ? "Draft saved" : ""}</span>
            <button type="submit" className="btn secondary small" disabled={busy}>Save draft</button>
            {lines.length > 0 && <button type="submit" name="submitWeek" className="btn primary small" disabled={busy}>
              {status === "rejected" ? "Resubmit week" : "Submit week"}
            </button>}
          </div>}
        </form>
        {!blank && summary}
      </div>
    </>
  );
}
