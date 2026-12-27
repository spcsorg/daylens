"use client";

import { useTransition } from "react";
import type { FirmAi } from "@/lib/domain/model";
import { ToastView, useToast } from "../../ui/controls";
import { pickAi } from "./actions";
import { Row } from "./SettingsScreen";

const NAMES = { claude: "Claude", codex: "Codex" };

/** The AI the firm's people ask in Chat. */
export function ChatAi({ ai, canEdit }: { ai: FirmAi | null; canEdit: boolean }) {
  const [busy, start] = useTransition();
  const [toast, notify] = useToast();
  const pick = (next: FirmAi | null) =>
    start(async () => {
      const r = await pickAi(next).catch(() => ({ ok: false as const, message: "Couldn’t change Chat: Daylens didn’t answer. Try again." }));
      notify(r.ok ? { text: next ? `Chat uses ${NAMES[next]}` : "Chat is off" } : { text: r.message, error: true });
    });
  return (
    <div className="settings-stack" style={{ marginTop: "var(--space-32)" }}>
      <div>
        <h2 className="settings-heading">Chat</h2>
        <div className="settings-card">
          <Row label="Chat uses" detail="Each person signs in to their own account, with Claude Code or Codex on their computer.">
            <select className="field small" style={{ width: 170 }} value={ai ?? ""} disabled={!canEdit || busy} aria-label="Chat uses" onChange={(e) => pick((e.target.value || null) as FirmAi | null)}>
              <option value="">Off</option>
              <option value="claude">Claude</option>
              <option value="codex">Codex</option>
            </select>
          </Row>
        </div>
      </div>
      <ToastView toast={toast} />
    </div>
  );
}
