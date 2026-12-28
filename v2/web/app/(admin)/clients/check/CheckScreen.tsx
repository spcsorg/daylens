"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import type { WaitingClient } from "@/lib/data/waiting";
import { Dialog, ToastView, Toggle, useToast } from "../../../ui/controls";
import { Icon } from "../../../ui/Icon";
import { Empty, Header } from "../../../ui/parts";
import { answerList } from "./actions";

/** The clients Claude sent, waiting. Each row says what adding it makes. */
export function CheckScreen({ rows, onClose }: { rows: WaitingClient[]; onClose?: (added: number) => void }) {
  const [skipped, setSkipped] = useState<string[]>([]);
  const [hidden, setHidden] = useState<string[]>([]);
  const [busy, run] = useTransition();
  const [toast, notify] = useToast();
  const picked = rows.filter((r) => !skipped.includes(r.id));
  const flip = (id: string) => setSkipped(skipped.includes(id) ? skipped.filter((x) => x !== id) : [...skipped, id]);

  const answer = (add: boolean) =>
    run(async () => {
      const r = await answerList(add, picked.map(({ id, project, teamIds, name }) => ({ id, project, teamIds, makePrivate: hidden.includes(name.toLowerCase()) }))).catch(() => ({ ok: false as const, message: "Daylens didn’t answer. Try again." }));
      if (!r.ok) return notify({ text: r.message, error: true });
      if (onClose) return onClose(add ? picked.length : 0);
      notify({ text: `${add ? "Added" : "Discarded"} ${picked.length}` });
    });

  const actions = picked.length > 0 && (
    <>
      <button type="button" className="btn quiet small" disabled={busy} onClick={() => answer(false)}>Discard</button>
      <button type="button" className="btn primary small" disabled={busy} aria-busy={busy} onClick={() => answer(true)}>Add {picked.length}</button>
    </>
  );
  const list = (
    <table className="table">
      <thead>
        <tr><th aria-label="Picked" style={{ width: 42 }} /><th>Client</th><th>Project</th><th>Team</th><th>Private</th></tr>
      </thead>
      <tbody>
        {rows.map((r) => {
          const on = !skipped.includes(r.id);
          const key = r.name.toLowerCase();
          const hide = hidden.includes(key);
          return (
            <tr key={r.id}>
              <td>
                <button type="button" className="check" role="checkbox" aria-checked={on} aria-label={r.name} disabled={busy} onClick={() => flip(r.id)}>
                  {on && <Icon name="check" size={12} />}
                </button>
              </td>
              <td>{r.name}{!r.isNew && <small className="muted"> already here</small>}</td>
              <td>{r.project ?? "—"}</td>
              <td>{hide ? "—" : r.team ?? "—"}</td>
              <td>{r.isNew ? <Toggle label={`Keep ${r.name} private`} checked={hide} disabled={busy || !on} onChange={(next) => setHidden(next ? [...hidden, key] : hidden.filter((x) => x !== key))} /> : "—"}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );

  if (onClose) {
    const cancel = () => { if (!busy) onClose(0); };
    return (
      <Dialog title="Check the list" wide onClose={cancel} onSubmit={() => {}}>
        <p className="muted">Choose which clients from Claude to add.</p>
        <div style={{ overflow: "auto", maxHeight: "50dvh" }}>{list}</div>
        {toast && <p className="form-error" role="alert">{toast.text}</p>}
        <div className="dialog-actions">
          <button type="button" className="btn quiet small" disabled={busy} onClick={cancel}>Cancel</button>
          {actions}
        </div>
      </Dialog>
    );
  }
  return (
    <>
      <Header title="Clients from Claude" sub={rows.length ? "Check them, then add the ones that are right." : ""}>{actions}</Header>
      <div className="scroll">
        {rows.length ? list : (
          <Empty lede="Nothing to check." action={<Link href="/clients" className="btn secondary small">See clients</Link>} />
        )}
      </div>
      <ToastView toast={toast} />
    </>
  );
}
