import Link from "next/link";
import type { PersonRow } from "@/lib/data/queries";
import { hrs, pct } from "@/lib/format";
import { PEOPLE_COLUMNS as COLUMNS, STATUS } from "@/lib/tables";
import { Avatar } from "../../ui/Avatar";
import { Share, TimesheetStatus } from "../../ui/parts";

const dash = <span className="faint">—</span>;
const time = (seconds: number, least: number) => (seconds >= least ? hrs(seconds) : dash);

/** The People report: one table on a computer, one row per person with hours and billable on the right on a phone. */
export function PeopleTable({ rows, sort, dir, sortHref, personHref }: {
  rows: PersonRow[];
  sort: string;
  dir: "asc" | "desc";
  sortHref: (key: string, dir?: "asc" | "desc") => string;
  personHref: (memberId: string) => string;
}) {
  return (
    <>
      <div className="people-table" role="region" aria-label="People and hours" tabIndex={0}>
        <table className="table">
          <thead>
            <tr>
              {COLUMNS.flatMap(([key, label, right]) => [
                key === "seconds" ? <th key="team">Team</th> : null,
                <th key={key} className={right ? "r" : undefined} aria-sort={key === sort ? (dir === "asc" ? "ascending" : "descending") : undefined}>
                  <Link href={sortHref(key, key === sort ? (dir === "asc" ? "desc" : "asc") : undefined)}>
                    {label}
                    {key === sort ? (dir === "asc" ? " ↑" : " ↓") : ""}
                  </Link>
                </th>,
              ])}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.memberId}>
                <td>
                  <div className="who">
                    <Avatar id={r.memberId} name={r.name} />
                    <div>
                      <Link className="row-link" href={personHref(r.memberId)}>{r.name}</Link>
                      <small>{r.title}</small>
                    </div>
                  </div>
                </td>
                <td className="muted">{r.teams.join(", ")}</td>
                <td className="r">{hrs(r.seconds)}</td>
                <td className="r">{r.billableShare === null ? dash : pct(r.billableShare)}</td>
                <td>
                  {r.coverage === null ? dash : (
                    <span className="mini-bar">
                      <Share value={r.coverage} />
                      {pct(r.coverage)}
                    </span>
                  )}
                </td>
                <td className="r">{hrs(r.idleSeconds)}</td>
                <td className="r">{time(r.outsideCoreSeconds, 900)}</td>
                <td className="r">{time(r.unattributedSeconds, 60)}</td>
                <td>{r.timesheet && <TimesheetStatus status={r.timesheet} />}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul className="people-list" aria-label="People and hours">
        {rows.map((r) => (
          <li key={r.memberId}>
            <Link className="app-row" href={personHref(r.memberId)}>
              <Avatar id={r.memberId} name={r.name} />
              <span className="app-row-text">
                <span className="app-row-name">{r.name}</span>
                <span className="app-row-detail">{[...r.teams, r.timesheet && STATUS[r.timesheet]].filter(Boolean).join(" · ")}</span>
              </span>
              <span className="people-list-end">
                <b>{hrs(r.seconds)}</b>
                {r.billableShare !== null && <small>{pct(r.billableShare)} billable</small>}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}
