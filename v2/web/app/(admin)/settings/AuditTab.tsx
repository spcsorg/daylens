import type { AuditView } from "@/lib/data/audit";
import { Empty } from "../../ui/parts";

/** The audit log (FR-11): who did what, to what, and when, newest first, for the month and filters in the URL. */
export function AuditTab({ view, month }: { view: AuditView; month: string }) {
  if (!view.rows.length) {
    return <Empty lede={`Nothing recorded in ${month}`} line="Changes to people, timesheets, leave, clients and settings show here, with who made them." />;
  }
  return (
    <>
      <table className="table audit-log">
        <thead>
          <tr>
            <th>When</th>
            <th>Who</th>
            <th>What</th>
            <th>About</th>
            <th>Detail</th>
          </tr>
        </thead>
        <tbody>
          {view.rows.map((r) => (
            <tr key={r.id}>
              <td className="muted">{r.when}</td>
              <td>{r.who}</td>
              <td>{r.what}</td>
              <td>{r.target}</td>
              <td className="muted">{r.detail || "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {view.total > view.rows.length && (
        <p className="faint" style={{ marginTop: 16 }}>
          Showing the newest {view.rows.length} of {view.total}. Export to get them all, or narrow the filters.
        </p>
      )}
    </>
  );
}
