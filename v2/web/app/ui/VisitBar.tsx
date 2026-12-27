"use client";

import { useEffect, useTransition } from "react";
import { leave, makeChanges } from "../firms/actions";
import { loadPage } from "../firms/load";
import { ToastView, useToast } from "./controls";

/** Over every page while Daylens support is in a firm. Every request says which visit this is, from data-visit. */
export function VisitBar({ id, firm, canChange, until, msLeft }: { id: string; firm: string; canChange: boolean; until: string; msLeft: number }) {
  const [busy, start] = useTransition();
  const [toast, notify] = useToast();
  const run = (call: () => Promise<string | null>) => start(async () => {
    const failed = await call();
    if (failed) notify({ text: failed, error: true });
  });

  // Checked against the clock, because a timer stops while the computer sleeps.
  useEffect(() => {
    const from = Date.now();
    const timer = setInterval(() => { if (Date.now() - from >= msLeft) loadPage("/firms"); }, 5_000);
    return () => clearInterval(timer);
  }, [id, msLeft]);

  return (
    <div className="notice visit-bar" role="status" data-visit={id}>
      <span className="grow">You’re in {firm} as Daylens support until {until}. {canChange ? "You can make changes." : "You’re only looking."}</span>
      {!canChange && <button type="button" className="btn quiet small" disabled={busy} onClick={() => run(() => makeChanges(id))}>Make changes</button>}
      <button type="button" className="btn secondary small" disabled={busy} onClick={() => run(async () => {
        const failed = await leave(id);
        if (!failed) loadPage("/firms");
        return failed;
      })}>Leave</button>
      <ToastView toast={toast} />
    </div>
  );
}
