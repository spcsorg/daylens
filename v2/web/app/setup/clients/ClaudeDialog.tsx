"use client";

import { useEffect, useState } from "react";
import { claudeChat, connectClaude, waitForClaude, type Result, type WaitFor } from "@/lib/claude-list";
import { claudeList } from "../../(admin)/clients/check/actions";
import { CheckScreen } from "../../(admin)/clients/check/CheckScreen";
import { Dialog } from "../../ui/controls";

export type Connector = { memberId: string; address: string; connected?: boolean; waiting?: number };

export function ClaudeDialog({ connector, onClose }: { connector: Connector; onClose: (added: number) => void }) {
  const [waiting, setWaiting] = useState<WaitFor>(connector.waiting ? "checking" : connector.connected ? "waiting" : "connecting");
  const [result, setResult] = useState<Result | null>(null);
  const cancel = () => onClose(0);
  const wait = (next: WaitFor) => {
    setWaiting(next);
    setResult(null);
  };

  useEffect(() => {
    if (!result) return waitForClaude(waiting, () => claudeList(connector.memberId), setResult);
  }, [connector.memberId, waiting, result]);

  if (Array.isArray(result)) return <CheckScreen rows={result} onClose={onClose} />;
  const step = result ?? waiting;
  return (
    <Dialog title="Open in Claude" onClose={cancel} onSubmit={() => {}}>
      {step === "checking" && <p role="status">Checking for a list…</p>}
      {step === "connect" && <p>Connect Daylens in Claude. Claude can see team and client names and send a list here for you to check.</p>}
      {step === "connecting" && <p role="status">Waiting for you to connect Daylens in Claude…</p>}
      {step === "chat" && <p>Send the prefilled message in Claude. Confirm which clients to send to Daylens, then come back here.</p>}
      {step === "waiting" && <p role="status">Waiting for Claude to send the list…</p>}
      {step === "timeout" && <p role="status">{waiting === "connecting" ? "Daylens isn’t connected yet." : "No new clients yet. Check that Claude sent the list. Clients with no new projects may already be here."}</p>}
      {step === "failed" && <p className="form-error" role="alert">We couldn’t check for a list. Check your connection and try again.</p>}
      <div className="dialog-actions">
        <button type="button" className="btn quiet small" onClick={cancel}>Cancel</button>
        {step === "connect" && <a className="btn primary small" href={connectClaude(connector.address)} target="_blank" rel="noreferrer" onClick={() => wait("connecting")}>Connect</a>}
        {step === "chat" && <a className="btn primary small" href={claudeChat} target="_blank" rel="noreferrer" onClick={() => wait("waiting")}>Open in Claude</a>}
        {(step === "failed" || step === "timeout") && <button type="button" className="btn primary small" onClick={() => wait(waiting)}>Try again</button>}
      </div>
    </Dialog>
  );
}
