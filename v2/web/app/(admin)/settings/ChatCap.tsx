"use client";

import { useState, useTransition } from "react";
import { Dialog, Field, ToastView, useToast } from "../../ui/controls";
import { saveCap } from "./actions";

/** What firm Chat may cost in a month, for the firm and for each person. It spends the firm's money, so it says so and is confirmed. */
export function ChatCap({ firm, person, keyed }: { firm: number; person: number; keyed: boolean }) {
  const [open, setOpen] = useState(false);
  const [limits, setLimits] = useState({ firm: "", person: "" });
  const [error, setError] = useState("");
  const [busy, start] = useTransition();
  const [toast, notify] = useToast();
  const save = () => start(async () => {
    setError("");
    const r = await saveCap(Number(limits.firm || 0), Number(limits.person || 0)).catch(() => ({ ok: false as const, message: "Couldn’t save: Daylens didn’t answer. Try again." }));
    if (!r.ok) return setError(r.message);
    setOpen(false);
    notify({ text: Number(limits.firm) && Number(limits.person) ? "Limits saved" : "Firm Chat is off" });
  });
  return (
    <>
      <button type="button" className="btn small secondary" onClick={() => {
        setLimits({ firm: firm ? String(firm) : "", person: person ? String(person) : "" });
        setError("");
        setOpen(true);
      }}>{firm ? "Change" : "Set limits"}</button>
      {open && (
        <Dialog title="Monthly limits for firm Chat" onClose={() => { if (!busy) setOpen(false); }} onSubmit={save}>
          <p>{keyed ? "Firm Chat is paid for by your firm. It stops when a limit is reached and starts again next month." : "This server has no AI key yet, so firm Chat stays off until one is added. You can set the limits now."}</p>
          <div className="form-row">
            <Field label="Whole firm, US dollars a month">
              <input className="field" type="number" inputMode="decimal" min={0} max={10000} step="0.01" placeholder="0" value={limits.firm} onChange={(e) => setLimits({ ...limits, firm: e.target.value })} />
            </Field>
            <Field label="Each person, US dollars a month">
              <input className="field" type="number" inputMode="decimal" min={0} max={10000} step="0.01" placeholder="0" value={limits.person} onChange={(e) => setLimits({ ...limits, person: e.target.value })} />
            </Field>
          </div>
          <p className="muted">0 for either turns firm Chat off.</p>
          {error && <p role="alert" className="form-error">{error}</p>}
          <div className="dialog-actions">
            <button type="button" className="btn quiet small" disabled={busy} onClick={() => setOpen(false)}>Cancel</button>
            <button type="submit" className="btn primary small" disabled={busy} aria-busy={busy}>Save</button>
          </div>
        </Dialog>
      )}
      <ToastView toast={toast} />
    </>
  );
}
