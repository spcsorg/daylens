"use client";

import { useState, useTransition, type ReactNode } from "react";
import type { FirmRow } from "@/lib/data/firms";
import { Dialog, Field } from "../ui/controls";
import { Header } from "../ui/parts";
import { open } from "./actions";

/** A whole page load, so the browser keeps nothing of the page it had for another firm. */
const goIn = () => window.location.assign("/overview");

type Firm = Omit<FirmRow, "lastReceived"> & { lastReceived: string | null };

const odoo = (f: Firm) => (!f.odoo ? "Not connected" : f.leaveFailing ? "Leave isn’t coming in" : f.leaveSync ? "Connected, with leave" : "Connected");

export function FirmsScreen({ firms, exit }: { firms: Firm[]; exit: ReactNode }) {
  const [opening, setOpening] = useState<Firm | null>(null);
  return (
    <>
      <Header title="Firms" sub={`${firms.length} ${firms.length === 1 ? "firm" : "firms"} on Daylens`}>{exit}</Header>
      <div className="scroll">
        <table className="table">
          <thead>
            <tr><th>Firm</th><th className="r">People</th><th className="r">Signed in</th><th className="r">Computers</th><th>App</th><th>Last received</th><th className="r">Last week sent</th><th>Odoo</th><th /></tr>
          </thead>
          <tbody>
            {firms.map((f) => (
              <tr key={f.id}>
                <td><b>{f.name}</b></td>
                <td className="r" data-label="People">{f.people}</td>
                <td className="r" data-label="Signed in">{f.signedIn ?? "—"}</td>
                <td className="r" data-label="Computers">{f.computers}</td>
                <td data-label="App">{f.versions.join(", ") || "—"}</td>
                <td data-label="Last received">{f.lastReceived ?? "—"}</td>
                <td className="r" data-label="Last week sent">{f.weeksIn}</td>
                <td data-label="Odoo">{odoo(f)}</td>
                <td className="r">
                  {f.open ? <button type="button" className="btn secondary small" onClick={goIn}>Go back in</button>
                    : <button type="button" className="btn secondary small" aria-label={`Open ${f.name}`} onClick={() => setOpening(f)}>Open</button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {opening && <OpenDialog firm={opening} onClose={() => setOpening(null)} />}
    </>
  );
}

function OpenDialog({ firm, onClose }: { firm: Firm; onClose: () => void }) {
  const [reason, setReason] = useState("");
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, start] = useTransition();
  const submit = () => start(async () => {
    const refused = await open(firm.id, reason).catch(() => "Daylens didn’t answer. Try again.");
    setFailed(refused);
    if (!refused) goIn();
  });
  return (
    <Dialog title={`Open ${firm.name}`} onClose={onClose} onSubmit={submit}>
      <Field label="Why">
        <input className="field" required maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} />
      </Field>
      <p className="muted" style={{ font: "var(--caption)" }}>{firm.name} sees this in its audit log. You’re only looking, for up to an hour.</p>
      {failed && <p className="form-error" role="alert">{failed}</p>}
      <div className="dialog-actions">
        <button type="button" className="btn quiet small" onClick={onClose}>Cancel</button>
        <button type="submit" className="btn primary small" disabled={busy || !reason.trim()} aria-busy={busy}>Open</button>
      </div>
    </Dialog>
  );
}
