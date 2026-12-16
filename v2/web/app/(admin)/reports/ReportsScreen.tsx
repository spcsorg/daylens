"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { askReports } from "@/lib/data/askReports";
import type { ReportClient, Reports } from "@/lib/data/reports";
import { addDays, mondayOf } from "@/lib/domain/time";
import { dayOfMonth, initials, shortDate } from "@/lib/format";
import { webEvent } from "@/lib/productEvents";
import { Icon } from "../../ui/Icon";
import { Header } from "../../ui/parts";
import { columns, orderedPeople, type Sort } from "./order";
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

function Bar({ row, max }: { row: ReportClient; max: number }) {
  return (
    <span className="report-bar" aria-hidden="true">
      <span style={{ width: (100 * row.seconds / max) + "%" }} />
      <i style={{ left: (100 * row.previousSeconds / max) + "%" }} />
    </span>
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
  const [question, setQuestion] = useState("");
  const [exporting, setExporting] = useState(false);
  const [failed, setFailed] = useState(false);
  const [chat, setChat] = useState<({ question: string } & ReturnType<typeof askReports>)[]>([]);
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
    setChat((list) => [...list, { question: text.trim(), ...askReports(data, text) }]);
    setQuestion("");
  }

  async function exportCsv() {
    setExporting(true);
    setFailed(false);
    try {
      const response = await fetch(`/reports/export?${params}&sort=${sort}&dir=${dir}`);
      if (!response.ok || !response.headers.get("content-type")?.startsWith("text/csv")) throw new Error();
      const url = URL.createObjectURL(await response.blob());
      const link = Object.assign(document.createElement("a"), { href: url, download: `daylens-reports-${weekStart}.csv` });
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
          <button className="btn small" disabled={exporting} aria-busy={exporting} onClick={exportCsv}><Icon name="download" />Export</button>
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
      </div>
      {open && (
        <aside id="report-ask" aria-label="Ask Daylens">
          <header><h2>Ask Daylens</h2><button className="icon-btn" aria-label="Close Ask Daylens" onClick={toggleAsk}><Icon name="sidebar" /></button></header>
          <div ref={messages} className="report-messages" role="log" aria-label="Report conversation">
            {!chat.length && <>
              <p>Ask about the two weeks in this report.</p>
              {["Which client grew most this week?", "Who recorded the most hours?", "How much was billable?"].map((q) => (
                <button key={q} onClick={() => ask(q)}>{q}</button>
              ))}
            </>}
            {chat.map(({ question, text, client: row }, i) => (
              <div key={i}>
                <p className="report-question">{question}</p>
                <p>{text}</p>
                {row && <>
                  <div className="report-answer">
                    <b>{row.name}<span>{hours(row.seconds)}</span></b>
                    <Bar row={row} max={Math.max(1, row.seconds, row.previousSeconds) * 1.04} />
                    <small>Last week {hours(row.previousSeconds)}{row.projects.filter((p) => p.seconds > 0).map((p) => ` · ${p.name} ${hours(p.seconds)}`)}</small>
                  </div>
                  <Link href={filterBy(row.id ?? "unattributed")} onClick={toggleAsk}>Filter by {row.name}</Link>
                </>}
              </div>
            ))}
          </div>
          <form onSubmit={(e) => { e.preventDefault(); ask(question); }}>
            <input ref={input} value={question} onChange={(e) => setQuestion(e.target.value)} aria-label="Ask Daylens" placeholder="Ask Daylens" maxLength={500} />
            <button aria-label="Send question" disabled={!question.trim()}><Icon name="arrow-right" /></button>
          </form>
        </aside>
      )}
    </div>
  );
}
