"use client";

import { useState, useTransition } from "react";
import type { Person } from "@/lib/data/queries";
import { localDate } from "@/lib/domain/time";
import { clock, weekdayName } from "@/lib/format";
import { Dialog, ToastView, useToast } from "../../../ui/controls";
import { Icon } from "../../../ui/Icon";
import { Panel } from "../../../ui/parts";
import { revokeComputer } from "./actions";

type Computer = Person["computers"][number];

const PLATFORM: Record<string, string> = { windows: "Windows", macos: "macOS", linux: "Linux" };

function seen(lastSeenAt: number, tz: string, now: number): string {
  if (now - lastSeenAt < 5 * 60_000) return "Active now";
  const day = localDate(lastSeenAt, tz);
  const today = localDate(now, tz);
  const when = day === today ? "today" : day === localDate(now - 86_400_000, tz) ? "yesterday" : weekdayName(day);
  return `Last seen ${when} at ${clock(lastSeenAt, tz)}`;
}

/** The person's computers and when Daylens last ran on each, with Sign out for a lost or replaced one. */
export function Computers({ first, computers, tz, now }: { first: string; computers: Computer[]; tz: string; now: number }) {
  const [toast, notify] = useToast();
  const [signingOut, setSigningOut] = useState<Computer | null>(null);
  const [busy, run] = useTransition();
  if (!computers.length) return null;

  const confirm = () =>
    run(async () => {
      const computer = signingOut!;
      const r = await revokeComputer(computer.id).catch(() => ({ ok: false as const, message: "Couldn’t sign that computer out: Daylens didn’t answer. Try again." }));
      if (!r.ok) return notify({ text: r.message, error: true });
      setSigningOut(null);
      notify({ text: `Signed out ${computer.name}` });
    });

  return (
    <Panel title="Computers">
      {computers.map((c) => (
        <div className="app-row" key={c.id}>
          <span className="app-icon" style={{ background: "var(--sel)", color: "var(--text-2)" }}>
            <Icon name="computer" size={14} />
          </span>
          <span className="app-row-text">
            <span className="app-row-name" style={{ font: "var(--label)" }}>{c.name}</span>
            <span className="app-row-detail">
              {PLATFORM[c.platform] ?? c.platform} · Daylens {c.appVersion} · {seen(c.lastSeenAt, tz, now)}
            </span>
          </span>
          <button type="button" className="btn quiet small" onClick={() => setSigningOut(c)}>
            Sign out
          </button>
        </div>
      ))}
      {signingOut && (
        <Dialog title={`Sign out ${signingOut.name}?`} onClose={() => setSigningOut(null)} onSubmit={confirm}>
          <p className="muted">
            Daylens on {signingOut.name} is signed out of the firm at once and stops sharing. {first} can connect it again any time from Daylens Settings on that computer.
          </p>
          <div className="dialog-actions">
            <button type="button" className="btn quiet small" onClick={() => setSigningOut(null)}>Cancel</button>
            <button type="submit" className="btn primary small" disabled={busy} aria-busy={busy}>Sign out</button>
          </div>
        </Dialog>
      )}
      <ToastView toast={toast} />
    </Panel>
  );
}
