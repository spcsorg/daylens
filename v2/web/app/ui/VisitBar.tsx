"use client";

import { useTransition } from "react";
import { leave, makeChanges } from "../firms/actions";
import { ToastView, useToast } from "./controls";

/** Over every page while Daylens support is in a firm. */
export function VisitBar({ firm, canChange, until }: { firm: string; canChange: boolean; until: string }) {
  const [busy, start] = useTransition();
  const [toast, notify] = useToast();
  const run = (call: typeof leave) => start(async () => {
    const failed = await call();
    if (failed) notify({ text: failed, error: true });
  });
  return (
    <div className="notice visit-bar" role="status">
      <span className="grow">You’re in {firm} as Daylens support until {until}. {canChange ? "You can make changes." : "You’re only looking."}</span>
      {!canChange && <button type="button" className="btn quiet small" disabled={busy} onClick={() => run(makeChanges)}>Make changes</button>}
      <button type="button" className="btn secondary small" disabled={busy} onClick={() => run(leave)}>Leave</button>
      <ToastView toast={toast} />
    </div>
  );
}
