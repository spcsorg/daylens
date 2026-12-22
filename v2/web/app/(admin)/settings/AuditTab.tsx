import type { AuditView } from "@/lib/data/audit";

/** The audit log (FR-11): who did what, to what, and when, newest first, for the month and filters in the URL. */
export function AuditTab({ view, month }: { view: AuditView; month: string }) {
  if (!view.rows.length) return <p className="empty">Nothing changed in {month}.</p>;
  return (
    <>
      <table className="table audit-log">
        <thead>
          <tr>
            <th>When</th>
            <th>Who</th>
            <th>What</th>
            <th>About</th>
          </tr>
        </thead>
        <tbody>
          {view.rows.map((r) => (
            <tr key={r.id}>
              <td className="muted">{r.when}</td>
              <td>{r.who}</td>
              <td>
                {r.what}
                {r.detail && <small>{r.detail}</small>}
              </td>
              <td className="muted">{r.target}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {view.total > view.rows.length && (
        <p className="faint" style={{ marginTop: 16 }}>
          The newest {view.rows.length} of {view.total}. Export to get them all.
        </p>
      )}
    </>
  );
}
