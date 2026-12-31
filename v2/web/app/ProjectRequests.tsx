"use client";

import { useState, useTransition } from "react";
import type { ProjectInbox, ProjectRequest, ProjectDecision } from "../../app/shared/firm";
import { dayRange } from "@/lib/format";
import { addDays } from "@/lib/domain/time";
import { Dialog, Field } from "./ui/controls";
import { projectAction } from "./project-actions";

function useRequest(memberId: string) {
  const [open, show] = useState(false);
  const [busy, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const close = () => { if (!busy) show(false); };
  const run = (input: ProjectDecision | { weekStart: string; reason: string }) => {
    if (busy) return;
    setError(null);
    start(async () => {
      const failed = await projectAction(memberId, input).catch(() => "Check your connection and try again.");
      if (failed) return setError(failed);
      show(false);
    });
  };
  return { open, show, close, busy, error, run };
}

export function AskForProject({ memberId, weekStart, request }: { memberId: string; weekStart: string; request: ProjectRequest | null }) {
  const { open, show, close, busy, error, run } = useRequest(memberId);
  const [reason, setReason] = useState("");
  if (request?.status === "pending") return <span role="status">Project request with {request.with}</span>;
  return <>
    {request && <span role="status">{request.status === "assigned" ? "Project assigned" : "Project request declined"}</span>}
    <button type="button" className="btn quiet small" onClick={() => { setReason(""); show(true); }}>Request a project</button>
    {open && <Dialog title="Request a project" onClose={close} onSubmit={() => reason.trim() && run({ weekStart, reason })}>
      <Field label="What did you work on?" error={error ?? undefined}>
        <textarea className="field" rows={4} disabled={busy} maxLength={1000} value={reason} onChange={e => setReason(e.target.value)} />
      </Field>
      <div className="dialog-actions">
        <button className="btn quiet small" type="button" disabled={busy} onClick={close}>Cancel</button>
        <button className="btn primary small" disabled={busy || !reason.trim()}>Send request</button>
      </div>
    </Dialog>}
  </>;
}

export function ReviewProject({ memberId, inbox }: { memberId: string; inbox: ProjectInbox }) {
  const { open, show, close, busy, error, run } = useRequest(memberId);
  const [projectId, pick] = useState("");
  const request = inbox.requests[0];
  if (!request) return null;
  const { id, name, reason, weekStart, canForward } = request;
  return <>
    <button type="button" className="btn secondary small" onClick={() => show(true)}>Project requests · {inbox.requests.length}</button>
    {open && <Dialog title="Project request" onClose={close} onSubmit={() => projectId && run({ id, action: "assign", projectId })}>
      <b>{name} · {dayRange(weekStart, addDays(weekStart, 6))}</b>
      <p style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{reason}</p>
      {!!inbox.projects.length && <Field label="Project">
        <select className="field" disabled={busy} value={projectId} onChange={e => pick(e.target.value)}>
          <option disabled value="">Choose a project</option>
          {inbox.projects.map(p => <option key={p.id} value={p.id}>{p.client} · {p.name}</option>)}
        </select>
      </Field>}
      {error && <p role="alert" className="field-error">{error}</p>}
      <div className="dialog-actions">
        <button className="btn quiet small" type="button" disabled={busy} onClick={() => run({ id, action: "decline" })}>Decline</button>
        {canForward && <button className="btn secondary small" type="button" disabled={busy} onClick={() => run({ id, action: "forward" })}>Send to admin</button>}
        {!!inbox.projects.length && <button className="btn primary small" disabled={busy || !projectId}>Assign for this week</button>}
      </div>
    </Dialog>}
  </>;
}
