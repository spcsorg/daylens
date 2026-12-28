"use client";

import { useTransition } from "react";
import type { LeaveSyncState } from "@/lib/data/odoo-leave";
import { sentOn } from "@/lib/format";
import { Toggle, ToastView, useToast } from "../../ui/controls";
import { bringInLeave, switchLeaveSync, type Result } from "./actions";
import { Row } from "./SettingsScreen";

const failed = (): Result => ({ ok: false, message: "Daylens didn’t answer. Try again." });

/** Leave from Odoo: on or off, when it last came in, and for the owner what was left out. */
export function LeaveSync({ sync, canEdit, timeZone }: { sync: LeaveSyncState; canEdit: boolean; timeZone: string }) {
  const [busy, start] = useTransition();
  const [toast, notify] = useToast();
  const run = (call: () => Promise<Result>, done: string) =>
    start(async () => {
      const r = await call().catch(failed);
      notify(r.ok ? { text: done } : { text: r.message, error: true });
    });
  return (
    <div className="settings-stack" style={{ marginTop: "var(--space-32)" }}>
      <div>
        <h2 className="settings-heading">Leave</h2>
        <div className="settings-card">
          <Row label="Leave from Odoo" detail="Approved leave shows in Attendance, every day." error={sync.on ? sync.problem ?? undefined : undefined}>
            <Toggle checked={sync.on} label="Leave from Odoo" disabled={!canEdit || busy} onChange={(on) => run(() => switchLeaveSync(on), on ? "Leave is in from Odoo" : "Leave from Odoo is off")} />
          </Row>
          {sync.on && (
            <Row label="Last brought in" detail={sync.syncedAt ? sentOn(sync.syncedAt, timeZone) : "Not yet"}>
              {canEdit && <button type="button" className="btn secondary small" disabled={busy} aria-busy={busy} onClick={() => run(bringInLeave, "Leave is up to date")}>Sync now</button>}
            </Row>
          )}
          {sync.on && sync.skipped.map((x, i) => <Row key={i} label={x.name} detail={x.reason}>{null}</Row>)}
        </div>
      </div>
      <ToastView toast={toast} />
    </div>
  );
}
