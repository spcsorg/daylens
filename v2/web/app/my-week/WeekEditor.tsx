"use client";

import { useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { allSeen, bringIn, choose, clientFirst, leftOut, sawEdit, sawLine, sawProjects, weekTasks, withoutProject, type Seen } from "../../../app/shared/weekTasks";
import type { MyWeek, WeekLine } from "@/lib/data/my-week";
import { addDays, isoWeekday } from "@/lib/domain/time";
import { dayRange, hrs, longDate } from "@/lib/format";
import { Icon } from "../ui/Icon";
import { Header, Steps } from "../ui/parts";
import { saveWeek } from "./actions";
import { holdPlace } from "./hold";

const states = { draft: "Draft", submitted: "Waiting for approval", rejected: "Sent back", approved: "Approved" };
const discard = (busy: boolean) => !busy && window.confirm("Discard your unsaved changes?");
const hours = (lines: WeekLine[]) => hrs(lines.reduce((sum, line) => sum + line.hours * 3600, 0));

export function WeekEditor({ week, current, summary, connector, request, project }: { week: MyWeek; current: string; summary: ReactNode; connector?: ReactNode; request?: ReactNode; project?: ReactNode }) {
  const [draft, setDraft] = useState<WeekLine[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [everyDay, setEveryDay] = useState(false);
  const [busy, start] = useTransition();
  const [seen, setSeen] = useState<Seen>({});
  const { weekStart, status, projects } = week;
  const lines = draft ?? week.lines;
  const editable = status === "draft" || status === "rejected";
  // A week whose time has no project yet is still one to send: sending puts that time on the sheet.
  const sendable = lines.length > 0 || leftOut(week, lines, seen).length > 0;
  const end = addDays(weekStart, 6);
  const recorded = week.tracked.reduce((sum, day) => sum + day.seconds, 0);
  const unused = !projects.some((project) => project.dates.length);
  // With nothing recorded or saved, the summary's sentence leads and says so once.
  const blank = !recorded && !week.lines.length;
  const link = (offset: number) => "/my-week?date=" + addDays(weekStart, offset);

  const hold = useRef<ReturnType<typeof holdPlace>>(null);
  useEffect(() => {
    hold.current = holdPlace();
    return hold.current.release;
  }, []);
  useEffect(() => {
    hold.current?.update(() => (!draft && !busy) || discard(busy));
  });

  useEffect(() => {
    if (!draft && !busy) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    const leave = (event: MouseEvent) => {
      if (!(event.target as Element).closest("a, [data-leaves]") || discard(busy)) return;
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener("beforeunload", warn);
    document.addEventListener("click", leave, true);
    return () => {
      window.removeEventListener("beforeunload", warn);
      document.removeEventListener("click", leave, true);
    };
  }, [draft, busy]);

  function change(next: WeekLine[]) {
    setError(null);
    setSaved(false);
    setSeen((before) => sawEdit(week, lines, next, before));
    // Taking back the only entry of an unsaved week leaves nothing to save.
    setDraft(next.length || week.lines.length ? next : null);
  }

  function save(submit: boolean) {
    setError(null);
    // Anything recorded that the week would leave out goes on the sheet first, for them to fill in or take off.
    const { lines: next, more } = submit ? bringIn(week, lines, seen) : { lines, more: [] };
    if (more.length) {
      change(next);
      requestAnimationFrame(() => document.querySelector(`.week-card[aria-label="${longDate(more[0]!.date)}"]`)?.scrollIntoView({ block: "nearest" }));
      setSeen(allSeen(week, lines));
      return setError(more.some((line) => !line.projectId) ? "Every entry needs a project and its time, in quarter hours." : "There’s more work for this week. Check it, then send.");
    }
    start(async () => {
      const failure = await saveWeek({ weekStart, version: week.version, lines, submit })
        .catch(() => "We couldn’t reach Daylens. Check your connection and try again.");
      if (failure) return setError(failure);
      setDraft(null);
      // If the week comes back, they're asked about all but the hours that went with it.
      if (submit) setSeen(sawProjects(week, lines));
      setSaved(!submit);
    });
  }

  // The firm's working days and any day with time; the rest of the week shows on request, so weekend work can be entered.
  const days = week.tracked.filter(({ date, seconds }) => everyDay || seconds > 0 || lines.some((l) => l.date === date) || week.workingDays.includes(isoWeekday(date)));

  return (
    <>
      <Header title="My week" sub={dayRange(weekStart, end) + (lines.length || recorded ? ` · ${hours(lines)} entered, ${hrs(recorded)} recorded` : "")}>
        {editable && project}
        <span className={`week-state ${status}`}>{week.changeRequest ? "Waiting for return" : states[status]}</span>
        <Steps earlier={link(-7)} later={weekStart < current ? link(7) : null} />
      </Header>
      <div className="scroll">
        {blank && summary}
        {!editable && request}
        <form onSubmit={(event) => {
          event.preventDefault();
          if (editable && !busy) save((event.nativeEvent as SubmitEvent).submitter?.getAttribute("name") === "submitWeek");
        }}>
          {week.reviewNote && <p className="week-note"><b>{status === "rejected" ? "Sent back for changes" : "Reopened for review"}</b>{week.reviewNote}</p>}
          {editable && unused && <p className="week-sub">No projects are assigned to you this week.</p>}
          <fieldset disabled={busy}>
            {!(blank && unused) && days.map(({ date, seconds, unassignedSeconds, projects: recordedFor }) => {
              const day = longDate(date);
              const rows = lines.filter((line) => line.date === date);
              const left = withoutProject(seconds, unassignedSeconds, rows.reduce((n, row) => row.projectId ? n + row.hours * 3600 : n, 0));
              const available = projects.filter((p) => p.dates.includes(date));
              const choices = available.filter((p) => weekTasks(p, rows).canAdd);
              const add = editable && !!choices.length && !rows.some((r) => !r.projectId) && <button type="button" className="btn quiet small" onClick={() =>
                change([...lines, { date, projectId: "", description: "", hours: 0 }])}>
                <Icon name="plus" />Add entry
              </button>;
              // Rounding to quarter hours can leave a short piece of work out of the day's entries.
              const missing = recordedFor.flatMap((r) => {
                const project = projects.find((p) => p.id === r.projectId);
                return project && r.seconds >= 60 && !rows.some((row) => row.projectId === r.projectId) ? [`${hrs(r.seconds)} for ${project.clientName} · ${project.name}`] : [];
              });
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
                      {editable && <small>{hrs(seconds)} recorded{!!left && ` · ${hrs(left)} without a project`}</small>}
                      {editable && !!missing.length && <small>Not entered: {missing.join(", ")}</small>}
                    </div>
                    <strong>{hours(rows)}</strong>
                    {add}
                  </div>
                  {(editable ? rows : [...rows].sort((a, b) => b.hours - a.hours)).map((line, i) => {
                    const project = projects.find((p) => p.id === line.projectId);
                    const tasks = weekTasks(project, rows, line);
                    const label = project ? project.clientName + " · " + project.name : "Unavailable project";
                    const client = week.clientTime?.find((c) => c.clientId === line.clientId)?.clientName;
                    const expired = !!line.projectId && !project?.dates.includes(date);
                    const update = (patch: Partial<WeekLine>) => change(lines.map((r) => r === line ? { ...line, ...patch } : r));
                    if (!editable) return (
                      <div className="week-detail" key={line.taskId ?? line.projectId}>
                        <div className="grow"><b>{label}{tasks.selected && ` · ${tasks.selected.name}`}</b>{line.description && <p>{line.description}</p>}</div>
                        {hrs(line.hours * 3600)}
                      </div>
                    );
                    return (
                      <div className="week-line" key={i}>
                        <div className="week-project">
                          <select required className="field" aria-label={`Project for ${day}, entry ${i + 1}`} value={line.projectId}
                            aria-invalid={expired} title={project && label} onChange={(e) => {
                              change(choose(week, lines, line, e.target.value));
                            }}>
                            <option value="" disabled>{client ? `${client} · Choose a project` : "Choose a project"}</option>
                            {expired && <option disabled value={line.projectId}>{label}</option>}
                            {clientFirst(available, line.clientId ?? project?.clientId).map((p) => <option key={p.id} value={p.id} disabled={line.clientId === undefined && p.id !== line.projectId && !choices.includes(p)}>
                              {p.clientName} · {p.name}
                            </option>)}
                          </select>
                          {(tasks.required || tasks.unavailable) && <select className="field" required={tasks.required}
                            aria-label={`Task for ${day}, entry ${i + 1}`} value={line.taskId ?? ""} title={tasks.selected?.name} aria-invalid={tasks.unavailable}
                            onChange={(e) => update({ taskId: e.target.value || undefined })}>
                            <option value="" disabled={tasks.required}>{tasks.required ? "Choose a task" : "No task"}</option>
                            {tasks.unavailable && <option value={line.taskId} disabled>{tasks.selected?.name ?? "Task"} (unavailable)</option>}
                            {tasks.choices.map((task) => <option key={task.id} value={task.id}>{task.name}</option>)}
                          </select>}
                        </div>
                        <input required className="field" type="number" min="0.25" max="24" step="0.25" inputMode="decimal"
                          aria-label={`Hours for ${day}, entry ${i + 1}`} placeholder="Hours" value={line.hours || ""}
                          onChange={(e) => update({ hours: Number(e.target.value) })} />
                        <textarea className="field" rows={1} maxLength={2000} aria-label={`Description for ${day}, entry ${i + 1}`}
                          placeholder="What did you work on?" value={line.description} onChange={(e) => update({ description: e.target.value })} />
                        <button type="button" className="icon-btn" aria-label={`Remove entry ${i + 1} for ${day}`} title="Remove entry"
                          onClick={() => {
                            change(lines.filter((r) => r !== line));
                            setSeen((before) => ({ ...before, ...sawLine(week, line) }));
                          }}><Icon name="x" /></button>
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
          {editable && (sendable || draft || saved) && <div className="week-actions">
            {error
              ? <span className="grow field-error" role="alert">{error}</span>
              : <span className="grow" role="status">{busy ? "Saving…" : draft ? "Unsaved changes" : saved ? "Draft saved" : ""}</span>}
            <button type="submit" className="btn secondary small" disabled={busy}>Save draft</button>
            {sendable && <button type="submit" name="submitWeek" className="btn primary small" disabled={busy}>
              {status === "rejected" ? "Resubmit week" : "Submit week"}
            </button>}
          </div>}
        </form>
        {!blank && summary}
        {connector}
      </div>
    </>
  );
}
