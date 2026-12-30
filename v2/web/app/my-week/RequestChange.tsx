"use client";

import { useState, useTransition } from "react";
import type { MyWeek } from "@/lib/data/my-week";
import { Dialog, Field } from "../ui/controls";
import { disconnectRequests, requestChange } from "./actions";

export function RequestChange({ week, memberId }: { week: MyWeek; memberId: string }) {
  const [version, setVersion] = useState<number | null>(null);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, start] = useTransition();
  if (week.changeRequest) return <p className="week-note" role="status"><b>Change requested</b>{week.changeRequest}</p>;
  const send = () => {
    if (version === null || busy || !reason.trim()) return;
    setError(null);
    start(async () => {
      const problem = await requestChange(memberId, week.weekStart, version, reason).catch(() => "Check your connection and try again.");
      if (problem) return setError(problem);
      setVersion(null);
      setReason("");
    });
  };
  return (
    <div className="week-sub">
      <button className="btn secondary small" onClick={() => { setVersion(week.version); setError(null); }}>Request a change</button>
      {version !== null && <Dialog title="Request a change" onClose={() => !busy && setVersion(null)} onSubmit={send}>
        <p>Ask your reviewer to send this week back so you can edit your hours.</p>
        <Field label="What do you need to correct?" error={error ?? undefined}>
          <textarea className="field" rows={4} aria-invalid={!!error} maxLength={1000} disabled={busy} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
        <div className="dialog-actions">
          <button className="btn quiet small" type="button" disabled={busy} onClick={() => setVersion(null)}>Cancel</button>
          <button className="btn primary small" disabled={busy || !reason.trim()}>{busy ? "Sending…" : "Send request"}</button>
        </div>
      </Dialog>}
    </div>
  );
}

export function ClaudeRequests({ origin, connected, memberId }: { origin: string; connected: boolean; memberId: string }) {
  const [busy, start] = useTransition();
  const [error, setError] = useState(false);
  const url = origin + "/mcp";
  const add = "https://claude.ai/customize/connectors?" + new URLSearchParams({ modal: "add-custom-connector", connectorName: "Daylens", connectorUrl: url });
  return (
    <details className="week-claude">
      <summary>{connected ? "Claude is connected for change requests" : "Request changes through Claude"}</summary>
      <p>Give Claude the Monday of your week and the correction you need. It can ask your reviewer to return the week. It can’t read or change your hours.</p>
      {connected ? (
        <button className="btn secondary small" disabled={busy} onClick={() => start(async () => {
          setError(false);
          try { await disconnectRequests(memberId); } catch { setError(true); }
        })}>{busy ? "Disconnecting…" : "Disconnect requests"}</button>
      ) : <>
        <p>Add <code>{url}</code> in Claude and choose “Allow timesheet requests” when you sign in.</p>
        <a className="btn secondary small" href={add} target="_blank" rel="noreferrer">Connect Claude</a>
      </>}
      {error && <p role="alert">Couldn’t disconnect Claude. Try again.</p>}
    </details>
  );
}
