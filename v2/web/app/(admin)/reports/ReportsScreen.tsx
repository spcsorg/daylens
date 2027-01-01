"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import type { AttributionShares, Reports } from "@/lib/data/reports";
import { hoursText, hrs, roundHours } from "@/lib/format";
import { webEvent } from "@/lib/productEvents";
import { Avatar } from "../../ui/Avatar";
import { Icon } from "../../ui/Icon";
import { AskButton, Header } from "../../ui/parts";
import { columns, orderedPeople, percentages, type Sort } from "./order";
import { Bar, lastWeek, Metric, ReportFilters, reportQuery, reportSub, type ReportProps, type ReportTable } from "./parts";
import "./reports.css";

const billable = (p: { seconds: number; billableSeconds: number }) => p.seconds ? Math.round(100 * p.billableSeconds / p.seconds) : null;
const share = (n: number | null) => n === null ? "–" : n + "%";

const worked = (p: AttributionShares) => p.autoSeconds + p.correctedSeconds + p.unattributedSeconds;
const SHARES = [
  ["autoSeconds", "Daylens"],
  ["correctedSeconds", "The person"],
  ["unattributedSeconds", "Nobody yet"],
] as const;

function Attribution({ data }: { data: Reports["attribution"] }) {
  const total = worked(data);
  const shown = SHARES.filter(([key]) => data[key] > 0 || key !== "unattributedSeconds");
  const split = (p: AttributionShares) => percentages(shown.map(([key]) => p[key]));
  const firm = split(data);
  return (
    <section className="report-card report-attribution" aria-labelledby="report-attribution">
      <div className="report-key"><h2 id="report-attribution">Who set the client</h2><small>Share of this week’s work time</small></div>
      {total ? <>
        <span className="attribution-bar" aria-hidden="true">
          {shown.map(([key]) => <span key={key} data-share={key} style={{ width: (100 * data[key] / total) + "%" }} />)}
        </span>
        <div className="attribution-shares">
          {shown.map(([key, label], i) => (
            <div key={key} data-share={key}>
              <h3>{label}</h3>
              <strong>{firm[i]}%</strong> <b>{hrs(data[key])}</b>
            </div>
          ))}
        </div>
        {data.inferredSeconds > 0 && <p className="attribution-note">
          {hrs(data.inferredSeconds)} came from older desktops that don’t say who set the client.
        </p>}
        <h3 className="attribution-people">By person ({data.people.length})</h3>
        <div className="report-table attribution-table">
          <table aria-label={`Who set the client, by person (${data.people.length})`}>
            <thead><tr><th>Person</th><th>Work</th>{shown.map(([key, label]) => <th key={key}>{label}</th>)}</tr></thead>
            <tbody>{data.people.map((p) => {
              const shares = split(p);
              return (
                <tr key={p.id}>
                  <td><span className="report-person"><Avatar id={p.id} name={p.name} aria-hidden="true" />{p.name}</span><small>{hrs(worked(p))}</small></td>
                  <td>{hrs(worked(p))}</td>
                  {shown.map(([key], i) => <td key={key}>{hrs(p[key])}<span>{shares[i]}%</span></td>)}
                </tr>
              );
            })}</tbody>
          </table>
        </div>
      </> : <p>No work recorded this week.</p>}
    </section>
  );
}

function People({ data, last, sort, dir, onSort }: { data: ReportTable; last: string; sort: Sort; dir: string; onSort: (key: Sort) => void }) {
  return (
    <section className="report-people">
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
                <td><span className="report-person"><Avatar id={p.id} name={p.name} aria-hidden="true" />{p.name}</span><small>{p.team}</small></td>
                <td>{p.team || "No team"}</td><td>{hrs(p.seconds)}</td><td>{share(billable(p))}</td>
                <td title={`${last} ${hrs(p.previousSeconds)}`}>{roundHours(Math.abs(delta)) === 0 ? "" : delta > 0 ? "↑ " : "↓ "}{hrs(Math.abs(delta))}</td>
              </tr>
            );
          })}</tbody>
        </table>
      </div>
      {!data.people.length && <p>No one matches these filters.</p>}
    </section>
  );
}

export function ReportsScreen({ data, now, team, client, canExport }: ReportProps<ReportTable> & { canExport: boolean }) {
  const { weekStart, people, current, previous, clients } = data;
  const last = lastWeek(data);
  const [sort, setSort] = useState<Sort>("seconds");
  const [dir, setDir] = useState("desc");
  const [exporting, setExporting] = useState(false);
  const [failed, setFailed] = useState(false);
  const params = reportQuery({ date: weekStart, team, client });
  const max = clients.reduce((n, c) => Math.max(n, c.seconds, c.previousSeconds), 1) * 1.04;
  const pct = billable(current), lastPct = billable(previous);

  useEffect(() => { void webEvent("reports_opened"); }, []);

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
    <div className="reports">
      <div className="report-body">
        <Header title="Reports" sub={reportSub({ data, now, team, client })}>
          <ReportFilters path="/reports" data={data} now={now} team={team} client={client} />
          {canExport && <><button className="btn secondary small" popoverTarget="report-export" disabled={exporting} aria-busy={exporting}>
            <Icon name="download" />Export
          </button>
          <div id="report-export" popover="auto">
            {(["csv", "pdf"] as const).map(format => <button key={format} type="button" className="menu-item" onClick={(e) => {
              e.currentTarget.parentElement?.hidePopover();
              void exportReport(format);
            }}>{format.toUpperCase()}</button>)}
          </div></>}
          <AskButton params={params} />
        </Header>
        {failed && <p className="notice problem" role="alert">Daylens couldn’t export this report. Check your connection and try again.</p>}
        {(client || team) && <Link className="clear-report" href={`/reports?date=${weekStart}`}>Clear filters <Icon name="x" /></Link>}
        <div className="report-metrics">
          <Metric label="Hours recorded" value={hoursText(current.seconds)} unit="h" previous={hrs(previous.seconds)} last={last} />
          <Metric label="Billable share of recorded time" value={pct === null ? "–" : String(pct)} unit={pct === null ? undefined : "%"} previous={share(lastPct)} last={last} points={pct === null || lastPct === null ? null : pct - lastPct} />
          <Metric label="Weeks approved" value={String(current.approved)} unit={`of ${people.length}`} previous={String(previous.approved)} last="Last week" />
          {current.unattributedSeconds + previous.unattributedSeconds > 0 && <Metric label="No client" value={hoursText(current.unattributedSeconds)} unit="h" previous={hrs(previous.unattributedSeconds)} last={last} />}
        </div>
        <div className="report-grid">
          <section className="report-clients">
            <div className="report-key"><h2>Hours by client</h2><span>This week</span><span>{last}</span></div>
            <div className="report-bars">
              {clients.map((row) => (
                <Link key={row.id ?? "unattributed"} prefetch={false} className="report-client" data-unattributed={!row.id} href={`/reports?${reportQuery({ date: weekStart, team, client: row.id ?? "unattributed" })}`}
                  aria-label={`Filter by ${row.name}, ${hrs(row.seconds)} this week, ${hrs(row.previousSeconds)} ${last.toLowerCase()}`} title={`${last} ${hrs(row.previousSeconds)}`}>
                  <span>{row.name}</span><b>{hrs(row.seconds)}</b>
                  <Bar row={row} max={max} />
                </Link>
              ))}
            </div>
            {!clients.length && <p>No hours recorded this week.</p>}
          </section>
          <People data={data} last={last} sort={sort} dir={dir} onSort={(key) => {
            setDir(sort === key ? dir === "asc" ? "desc" : "asc" : key === "name" || key === "team" ? "asc" : "desc");
            setSort(key);
          }} />
        </div>
        <Attribution data={data.attribution} />
      </div>
    </div>
  );
}
