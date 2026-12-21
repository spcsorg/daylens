"use client";

import { AskMotion } from "../../../../app/renderer/src/screens/ask/AskMotion";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { replayAsk, type Answer } from "@/lib/data/askReports";
import type { AttributionShares, Reports } from "@/lib/data/reports";
import { addDays, mondayOf } from "@/lib/domain/time";
import { dayOfMonth, initials, shortDate } from "@/lib/format";
import { webEvent } from "@/lib/productEvents";
import { Icon } from "../../ui/Icon";
import { Header } from "../../ui/parts";
import { logAsk } from "./actions";
import { columns, orderedPeople, percentages, type Sort } from "./order";
import "./reports.css";

type Props = { data: Reports; now: string; team?: string; client?: string; initialAsk: boolean };
const hours = (seconds: number) => seconds > 0 && seconds < 180 ? "<0.1h" : (seconds / 3600).toLocaleString("en-GB", { maximumFractionDigits: 1 }) + "h";
const billable = (p: { seconds: number; billableSeconds: number }) => p.seconds ? Math.round(100 * p.billableSeconds / p.seconds) : null;
const share = (n: number | null) => n === null ? "No hours" : n + "%";
const growth = (n: number, old: number) => old ? Math.round(100 * (n - old) / old) : n ? null : 0;

function weekLabel(from: string) {
  const to = addDays(from, 6);
  return (from.slice(0, 7) === to.slice(0, 7) ? dayOfMonth(from) : shortDate(from)) + "–" + shortDate(to);
}

function Metric({ label, value, previous, change, unit = "", lower = false }: {
  label: string; value: string; previous: string; change: number | null; unit?: string; lower?: boolean;
}) {
  return (
    <div className="report-card metric">
      <h2>{label}</h2><strong>{value}</strong>
      <div>
        {change !== null && <span data-good={change !== 0 && (lower ? change < 0 : change > 0)}>
          {change > 0 ? "↑ " : change < 0 ? "↓ " : ""}{Math.abs(change)}{unit}
        </span>}
        vs {previous}
      </div>
    </div>
  );
}

function Bar({ row, max }: { row: { seconds: number; previousSeconds: number }; max: number }) {
  return (
    <span className="report-bar" aria-hidden="true">
      <span style={{ width: (100 * row.seconds / max) + "%" }} />
      <i style={{ left: (100 * row.previousSeconds / max) + "%" }} />
    </span>
  );
}

function AnswerView({ answer }: { answer: Answer }) {
  const { metric, rows, dimension, comparison } = answer;
  const [sort, setSort] = useState<"seconds" | "previousSeconds">("seconds");
  const [asc, setAsc] = useState(false);
  const visible = rows?.slice(0, 4) ?? [];
  const max = visible.reduce((n, r) => Math.max(n, r.seconds, r.previousSeconds), 1) * 1.04;
  if (!metric && !rows?.length) return null;
  return (
    <div className="report-answer">
      {metric && <Metric label={metric.name} value={hours(metric.seconds)} previous={hours(metric.previousSeconds)}
        change={growth(metric.seconds, metric.previousSeconds)} unit="%" lower={answer.topic === "unattributed"} />}
      {!!rows?.length && (comparison ? (
        <div className="report-comparison">
          <table aria-label={`${dimension} comparison`}>
            <thead><tr><th>{dimension}</th>
              {(["seconds", "previousSeconds"] as const).map(key => (
                <th key={key} aria-sort={key === sort ? asc ? "ascending" : "descending" : "none"}>
                  <button onClick={() => { setAsc(key === sort && !asc); setSort(key); }}>
                    {key === "seconds" ? "This week" : "Last week"}{key === sort && (asc ? " ↑" : " ↓")}
                  </button>
                </th>
              ))}
            </tr></thead>
            <tbody>{[...rows].sort((a,b) => (a[sort] - b[sort]) * (asc ? 1 : -1)).map((r, i) => (
              <tr key={i}><td>{r.name}</td><td>{hours(r.seconds)}</td><td>{hours(r.previousSeconds)}</td></tr>
            ))}</tbody>
          </table>
        </div>
      ) : (
        <>
          <div className="report-key"><h2>{dimension}</h2><span>This week</span><span>Last week</span></div>
          {visible.map((r, i) => <div key={i} className="answer-row" aria-label={`${r.name}, ${hours(r.seconds)} this week, ${hours(r.previousSeconds)} last week`}>
            <b>{r.name}<span>{hours(r.seconds)}</span></b>
            <Bar row={r} max={max} />
          </div>)}
        </>
      ))}
    </div>
  );
}

const worked = (p: AttributionShares) => p.autoSeconds + p.correctedSeconds + p.unattributedSeconds;
const SHARES = [
  ["autoSeconds", "Auto-attributed", "Daylens matched the client from the person’s assignments, client names and their past corrections."],
  ["correctedSeconds", "Corrected", "The person set the client or project themselves when they edited an hour."],
  ["unattributedSeconds", "Unattributed", "Work with no client, including hours a person’s edit left without one. Work with a client but no project counts as attributed."],
] as const;

function Attribution({ data }: { data: Reports["attribution"] }) {
  const total = worked(data);
  const split = (p: AttributionShares) => percentages(SHARES.map(([key]) => p[key]));
  const firm = split(data);
  return (
    <section className="report-card report-attribution" aria-labelledby="report-attribution">
      <div className="report-key"><h2 id="report-attribution">Attribution</h2><small>Share of this week’s work time</small></div>
      {total ? <>
        <span className="attribution-bar" aria-hidden="true">
          {SHARES.map(([key]) => <span key={key} data-share={key} style={{ width: (100 * data[key] / total) + "%" }} />)}
        </span>
        <div className="attribution-shares">
          {SHARES.map(([key, label, about], i) => (
            <div key={key} data-share={key}>
              <h3>{label}</h3>
              <strong>{firm[i]}%</strong> <b>{hours(data[key])}</b>
              <p>{about}</p>
            </div>
          ))}
        </div>
        {data.inferredSeconds > 0 && <p className="attribution-note">
          {hours(data.inferredSeconds)} of attributed work came from desktops too old to say who attributed it. Daylens counted
          it as corrected when it was set with full confidence, as an edit is, and as auto-attributed otherwise.
        </p>}
        <h3 className="attribution-people">Attribution by person ({data.people.length})</h3>
        <div className="report-table attribution-table">
          <table aria-label={`Attribution by person (${data.people.length})`}>
            <thead><tr><th>Person</th><th>Work</th>{SHARES.map(([key, label]) => <th key={key}>{label}</th>)}</tr></thead>
            <tbody>{data.people.map((p) => {
              const shares = split(p);
              return (
                <tr key={p.id}>
                  <td><span className="report-person"><span className="avatar" aria-hidden="true">{initials(p.name)}</span>{p.name}</span><small>{hours(worked(p))}</small></td>
                  <td>{hours(worked(p))}</td>
                  {SHARES.map(([key], i) => <td key={key}>{hours(p[key])}<span>{shares[i]}%</span></td>)}
                </tr>
              );
            })}</tbody>
          </table>
        </div>
      </> : <p>No work recorded this week.</p>}
    </section>
  );
}

function People({ data, sort, dir, onSort }: { data: Reports; sort: Sort; dir: string; onSort: (key: Sort) => void }) {
  return (
    <section className="report-card report-people">
      <h2>People</h2>
      <div className="report-table">
        <table aria-label="People">
          <thead><tr>{(Object.keys(columns) as Sort[]).map((key) => (
            <th key={key} aria-sort={sort === key ? dir === "asc" ? "ascending" : "descending" : "none"}>
              <button onClick={() => onSort(key)}>{columns[key]}
                {sort === key ? <span aria-hidden="true">{dir === "asc" ? "↑" : "↓"}</span> : <Icon name="chevrons" size={11} />}
              </button>
            </th>
          ))}</tr></thead>
          <tbody>{orderedPeople(data.people, sort, dir).map((p) => {
            const delta = p.seconds - p.previousSeconds;
            return (
              <tr key={p.id}>
                <td><span className="report-person"><span className="avatar" aria-hidden="true">{initials(p.name)}</span>{p.name}</span><small>{p.team}</small></td>
                <td>{p.team || "No team"}</td><td>{hours(p.seconds)}</td><td>{share(billable(p))}</td>
                <td title={`Last week ${hours(p.previousSeconds)}`}>{delta > 0 ? "↑ " : delta < 0 ? "↓ " : ""}{hours(Math.abs(delta))}</td>
              </tr>
            );
          })}</tbody>
        </table>
      </div>
      {!data.people.length && <p>No people match these filters.</p>}
    </section>
  );
}

export function ReportsScreen({ data, now, team, client, initialAsk }: Props) {
  const { weekStart, previousWeekStart, people, current, previous, clients } = data;
  const [sort, setSort] = useState<Sort>("seconds");
  const [dir, setDir] = useState("desc");
  const [open, setOpen] = useState(initialAsk);
  const [answered, setAnswered] = useState(false);
  const [question, setQuestion] = useState("");
  const [exporting, setExporting] = useState(false);
  const [failed, setFailed] = useState(false);
  const [questions, setQuestions] = useState<string[]>([]);
  const [unlogged, setUnlogged] = useState(false);
  const chat = useMemo(() => replayAsk(data, questions), [questions, data]);
  const input = useRef<HTMLInputElement>(null);
  const messages = useRef<HTMLDivElement>(null);
  const askButton = useRef<HTMLButtonElement>(null);
  const params = new URLSearchParams({ date: weekStart });
  if (team) params.set("team", team);
  if (client) params.set("client", client);
  const filterBy = (id: string) => {
    const next = new URLSearchParams(params);
    next.set("client", id);
    return "/reports?" + next;
  };
  const max = clients.reduce((n, c) => Math.max(n, c.seconds, c.previousSeconds), 1) * 1.04;
  const count = people.length + (people.length === 1 ? " person" : " people");
  const teamName = data.teams.find((t) => t.id === team)?.name;
  const sub = [data.orgName, count, teamName, client && (clients[0]?.name ?? "Filtered client")].filter(Boolean).join(" · ");
  const pct = billable(current), lastPct = billable(previous);

  useEffect(() => { void webEvent("reports_opened"); }, []);

  function toggleAsk() {
    if (!open) params.set("ask", "1");
    window.history.replaceState(null, "", "/reports?" + params);
    setAnswered(false);
    setOpen(!open);
    if (open) requestAnimationFrame(() => askButton.current?.focus());
  }

  useEffect(() => {
    if (open) input.current?.focus();
    if (messages.current) messages.current.scrollTop = messages.current.scrollHeight;
  }, [open, chat]);

  function ask(text: string) {
    if (!text.trim()) return;
    void webEvent("reports_asked");
    setAnswered(true);
    const next = [...questions, text.trim()];
    setQuestions(next);
    setQuestion("");
    void logAsk({ date: weekStart, team, client, questions: next }).then((r) => r.ok || setUnlogged(true), () => setUnlogged(true));
  }

  async function exportReport(format: "csv" | "pdf") {
    setExporting(true);
    setFailed(false);
    try {
      const response = await fetch(`/reports/export?${params}&sort=${sort}&dir=${dir}&format=${format}`);
      if (!response.ok || !response.headers.get("content-type")?.startsWith(format === "pdf" ? "application/pdf" : "text/csv")) throw new Error();
      const url = URL.createObjectURL(await response.blob());
      const link = Object.assign(document.createElement("a"), { href: url, download: `daylens-reports-${weekStart}.${format}` });
      link.click();
      URL.revokeObjectURL(url);
      void webEvent("report_exported");
    } catch {
      setFailed(true);
    } finally {
      setExporting(false);
    }
  }

  return (
    <div className="reports" data-ask={open} onKeyDown={(e) => {
      if (open && e.key === "Escape" && !e.currentTarget.querySelector(":popover-open")) toggleAsk();
    }}>
      <div className="report-body">
        <Header title="Reports" sub={sub}>
          <button className="btn small report-dates" popoverTarget="report-filters" aria-label="Choose week and filters">
            {weekLabel(weekStart)} <span>vs {weekLabel(previousWeekStart)}</span> <Icon name="chevron-down" size={12} />
          </button>
          {(["csv", "pdf"] as const).map(format => <button key={format} className="btn small report-export" disabled={exporting}
            aria-label={`Export ${format.toUpperCase()}`} aria-busy={exporting} onClick={() => exportReport(format)}>
            <Icon name="download" />{format.toUpperCase()}
          </button>)}
          <button ref={askButton} className="btn small" aria-expanded={open} aria-controls="report-ask" onClick={toggleAsk}>
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" aria-hidden="true">
              <path d="M5 13.3 2 14l.8-3A6 6 0 1 1 5 13.3Z" />
            </svg>
            Ask Daylens
          </button>
        </Header>
        {failed && <p className="notice problem" role="alert">Daylens couldn’t export this report. Check your connection and try again.</p>}
        <form id="report-filters" popover="auto" action="/reports" aria-label="Report filters">
          <h2>Week and filters</h2>
          <label>Week containing<input type="date" name="date" defaultValue={weekStart} max={now} required /></label>
          <label>Team<select name="team" defaultValue={team ?? ""}>
            <option value="">All teams</option>
            {data.teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select></label>
          <label>Client<select name="client" defaultValue={client ?? ""}>
            <option value="">All clients</option>
            {data.clientOptions.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select></label>
          <div><Link href={`/reports?date=${mondayOf(now)}`} onClick={(e) => e.currentTarget.closest("form")?.hidePopover()}>Reset</Link>
            <button type="submit" className="btn small">Apply</button></div>
        </form>
        {(client || team) && <Link className="clear-report" href={`/reports?date=${weekStart}`}>Clear filters <Icon name="x" /></Link>}
        <div className="report-metrics">
          <Metric label="Hours recorded" value={hours(current.seconds)} previous={hours(previous.seconds)} change={growth(current.seconds, previous.seconds)} unit="%" />
          <Metric label="Billable" value={share(pct)} previous={share(lastPct)} change={pct === null || lastPct === null ? null : pct - lastPct} unit=" pts" />
          <Metric label="Weeks approved" value={`${current.approved} of ${people.length}`} previous={String(previous.approved)} change={current.approved - previous.approved} />
          <Metric label="Unattributed" value={hours(current.unattributedSeconds)} previous={hours(previous.unattributedSeconds)} change={growth(current.unattributedSeconds, previous.unattributedSeconds)} unit="%" lower />
        </div>
        <div className="report-grid">
          <section className="report-card report-clients">
            <div className="report-key"><h2>Hours by client</h2><span>This week</span><span>Last week</span></div>
            <div className="report-bars">
              {clients.map((row) => {
                const change = growth(row.seconds, row.previousSeconds);
                return (
                  <Link key={row.id ?? "unattributed"} className="report-client" data-unattributed={!row.id} href={filterBy(row.id ?? "unattributed")}
                    aria-label={`Filter by ${row.name}, ${hours(row.seconds)} this week, ${hours(row.previousSeconds)} last week`} title={`Last week ${hours(row.previousSeconds)}`}>
                    <span>{row.name}</span><b>{hours(row.seconds)}</b>
                    <small>{change === null ? "New" : `${change > 0 ? "+" : ""}${change}%`}</small>
                    <Bar row={row} max={max} />
                  </Link>
                );
              })}
            </div>
            {!clients.length && <p>No hours recorded for these weeks.</p>}
          </section>
          <People data={data} sort={sort} dir={dir} onSort={(key) => {
            setDir(sort === key ? dir === "asc" ? "desc" : "asc" : key === "name" || key === "team" ? "asc" : "desc");
            setSort(key);
          }} />
        </div>
        <Attribution data={data.attribution} />
      </div>
      {open && (
        <aside id="report-ask" aria-label="Ask Daylens">
          <header>
            <h2>Ask Daylens</h2>
            {answered && <AskMotion key={chat.length} stage="answered" />}
            <button className="icon-btn" aria-label="Close Ask Daylens" onClick={toggleAsk}><Icon name="sidebar" /></button>
          </header>
          <div ref={messages} className="report-messages" role="log" aria-label="Report conversation">
            {!chat.length && <>
              <p>Ask about the two weeks in this report.</p>
              {["How many hours did the firm record?", "Which client grew most this week?", "Who recorded the most hours?", "How much was billable?"].map((q) => (
                <button key={q} onClick={() => ask(q)}>{q}</button>
              ))}
            </>}
            {chat.map(({ question, answer }, i) => (
              <div key={i}>
                <p className="report-question">{question}</p>
                <p className={answered && i === chat.length - 1 ? "report-reply" : undefined}>{answer.text}</p>
                <AnswerView answer={answer} />
                {answer.client && <Link href={filterBy(answer.client.id ?? "unattributed")} onClick={toggleAsk}>Filter by {answer.client.name}</Link>}
                {i === chat.length - 1 && <>
                  {answer.metric && !answer.comparison && <button onClick={() => ask("Compare that with last week")}>Compare with last week</button>}
                  {answer.topic === "client" && <button onClick={() => ask("Show projects")}>Show projects</button>}
                  {answer.topic === "projects" && <button onClick={() => ask("Who worked on it?")}>Who worked on it?</button>}
                </>}
              </div>
            ))}
          </div>
          {unlogged && <p className="faint" role="status" style={{ padding: "0 16px" }}>Daylens couldn’t add a question from this conversation to your firm’s log.</p>}
          <form onSubmit={(e) => { e.preventDefault(); ask(question); }}>
            <input ref={input} value={question} onChange={(e) => setQuestion(e.target.value)} aria-label="Ask Daylens" placeholder="Ask Daylens" maxLength={500} />
            <button aria-label="Send question" disabled={!question.trim()}><Icon name="arrow-right" /></button>
          </form>
        </aside>
      )}
    </div>
  );
}
