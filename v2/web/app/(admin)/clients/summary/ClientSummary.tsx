import type { ClientFacts } from "@/lib/data/client-summary";
import { dayRange, hrs, initials } from "@/lib/format";
import { Stat } from "../../../ui/parts";

const n = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
const number = (seconds: number) => hrs(seconds).slice(0, -2);
const others = (count: number) => (count === 1 ? "1 other" : `${count} others`);

/** "6 people tracked 74 h for Lakeside Breweries 1–30 November, all of it approved." */
export function clientSentence(f: ClientFacts) {
  const range = dayRange(f.from, f.to);
  if (!Math.round(f.workedSeconds / 360)) return `No time tracked for ${f.client} ${range}.`;
  const approval = !f.approvedSeconds && !f.notApprovedSeconds
    ? "none of it on a timesheet yet"
    : !f.notApprovedSeconds ? "all of it approved"
      : !f.approvedSeconds ? "none of it approved yet"
        : `${hrs(f.approvedSeconds)} approved and ${hrs(f.notApprovedSeconds)} not yet`;
  return `${n(f.people, "person", "people")} tracked ${hrs(f.workedSeconds)} for ${f.client} ${range}, ${approval}.`;
}

/** One client over a range: a sentence, four numbers, then where the hours went by project and by person. */
export function ClientSummaryView({ facts: f }: { facts: ClientFacts }) {
  const billable = f.workedSeconds ? f.billableSeconds / f.workedSeconds : 0;
  const projects = f.projects.length + (f.otherProjects?.count ?? 0);
  const notes = new Map(f.notes.map((x) => [x.project, x.texts]));
  return (
    <>
      <p className="digest">{clientSentence(f)}</p>
      <div className="stats">
        <Stat label="Tracked" value={number(f.workedSeconds)} unit="h" note={n(f.people, "person", "people")} />
        <Stat label="Billable" value={Math.round(billable * 100)} unit="%" share={billable} note={billable === 1 ? "All of it" : billable ? `${hrs(f.billableSeconds)} of it` : "None of it"} />
        <Stat
          label="Approved on timesheets"
          value={number(f.approvedSeconds)}
          unit="h"
          note={f.notApprovedSeconds ? `${hrs(f.notApprovedSeconds)} not approved yet` : f.approvedSeconds ? "Every week approved" : "Nothing approved yet"}
        />
        <Stat label="Projects" value={projects} note={f.projects.map((p) => p.name).join(", ") || undefined} />
      </div>
      {f.projects.length > 0 && (
        <div className="grid-2 summary-tables">
          <section className="panel">
            <div className="panel-head"><h2>By project</h2></div>
            <table className="table">
              <thead>
                <tr><th>Project</th><th className="r">Tracked</th><th className="r">Approved</th></tr>
              </thead>
              <tbody>
                {f.projects.map((p) => (
                  <tr key={p.name} className="tall">
                    <td>
                      <b>{p.name}</b>
                      {notes.has(p.name) && <small className="row-note">{notes.get(p.name)!.join(" · ")}</small>}
                    </td>
                    <td className="r">{hrs(p.seconds)}</td>
                    <td className="r">{p.approvedSeconds ? hrs(p.approvedSeconds) : <span className="faint">—</span>}</td>
                  </tr>
                ))}
                {f.otherProjects && (
                  <tr><td className="muted">{others(f.otherProjects.count)}</td><td className="r muted">{hrs(f.otherProjects.seconds)}</td><td /></tr>
                )}
              </tbody>
            </table>
          </section>
          <section className="panel">
            <div className="panel-head"><h2>By person</h2></div>
            <ul className="people-hours">
              {f.members.map((m) => (
                <li key={m.name}>
                  <span className="avatar">{initials(m.name)}</span>
                  <span className="grow">{m.name}</span>
                  <span className="muted">{hrs(m.seconds)}</span>
                </li>
              ))}
              {f.otherMembers && (
                <li>
                  <span className="avatar more">+{f.otherMembers.count}</span>
                  <span className="grow muted">{others(f.otherMembers.count)}</span>
                  <span className="muted">{hrs(f.otherMembers.seconds)}</span>
                </li>
              )}
            </ul>
          </section>
        </div>
      )}
    </>
  );
}
