"use client";

import Link from "next/link";
import { useTransition } from "react";
import { ToastView, useToast } from "../../ui/controls";
import { disconnect } from "./actions";

const MESSAGE = "Look at the clients I serve, from the reports I review or have sent and the people I email. Make a list of 10 to 20 clients. Show me the list and wait for me to say which ones are right. Then send those to Daylens.";
const CHAT = `https://claude.ai/new?${new URLSearchParams({ q: MESSAGE })}`;

/** Connecting this person's own Claude, and ending it. */
export function ClaudeTab({ connected, address, waiting }: { connected: boolean; address: string | null; waiting: number }) {
  const [busy, run] = useTransition();
  const [toast, notify] = useToast();
  if (!address) return <p className="empty">Claude isn’t set up here.</p>;
  const add = `https://claude.ai/customize/connectors?${new URLSearchParams({ modal: "add-custom-connector", connectorName: "Daylens", connectorUrl: address })}`;
  const end = () =>
    run(async () => {
      const r = await disconnect().catch(() => ({ ok: false as const, message: "Couldn’t disconnect Claude: Daylens didn’t answer. Try again." }));
      notify(r.ok ? { text: "Claude is disconnected" } : { text: r.message, error: true });
    });
  return (
    <div className="settings-stack">
      <div className="settings-card">
        <div className="settings-row">
          <div className="settings-row-text">
            <span className="settings-row-label">{connected ? "Claude is connected" : "Connect Claude"}</span>
            <span className="settings-row-detail">Claude sees what you can see in Daylens, and can send you a list of clients to check. It can’t change or approve hours.</span>
          </div>
          {connected ? (
            <span className="toolbar">
              <button type="button" className="btn quiet small" disabled={busy} aria-busy={busy} onClick={end}>Disconnect</button>
              <a className="btn primary small" href={CHAT} target="_blank" rel="noreferrer">Open in Claude</a>
            </span>
          ) : (
            <a className="btn primary small" href={add} target="_blank" rel="noreferrer">Connect</a>
          )}
        </div>
        <div className="settings-row">
          <div className="settings-row-text">
            <span className="settings-row-label">Address</span>
            <span className="settings-row-detail">For adding Daylens in Claude yourself.</span>
          </div>
          <input className="field small" style={{ width: 320 }} readOnly value={address} aria-label="Address" onFocus={(e) => e.target.select()} />
        </div>
        {waiting > 0 && (
          <div className="settings-row">
            <div className="settings-row-text"><span className="settings-row-label">{waiting} from Claude to check</span></div>
            <Link href="/clients/check" className="btn secondary small">Check</Link>
          </div>
        )}
      </div>
      <ToastView toast={toast} />
    </div>
  );
}
