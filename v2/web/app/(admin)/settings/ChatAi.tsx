"use client";

import { useTransition } from "react";
import type { ChatChoice as Choice } from "@/lib/domain/model";
import { ToastView, useToast } from "../../ui/controls";
import { pickAi } from "./actions";
import { Row } from "./SettingsScreen";

const NAMES = { "claude-first": "Claude Code first", hosted: "Firm-hosted Claude", claude: "Claude", codex: "Codex" };

/** The AI the firm's people ask in Chat. */
export function ChatAi({ ai, canEdit, hosted }: { ai: Choice | null; hosted: boolean; canEdit: boolean }) {
  const [busy, start] = useTransition();
  const [toast, notify] = useToast();
  const pick = (next: Choice | null) =>
    start(async () => {
      const r = await pickAi(next).catch(() => ({ ok: false as const, message: "Couldn’t change Chat: Daylens didn’t answer. Try again." }));
      notify(r.ok ? { text: next ? `Chat uses ${NAMES[next]}` : "Chat is off" } : { text: r.message, error: true });
    });
  return (
    <div className="settings-stack" style={{ marginTop: "var(--space-32)" }}>
      <div>
        <h2 className="settings-heading">Chat</h2>
        <div className="settings-card">
          <Row label="Chat uses" detail={hosted ? "With Claude Code first, people use their signed-in account. Others can choose firm-hosted Claude. Your server sends hosted chats and relevant activity to Anthropic at your firm’s expense." : ai === "hosted" || ai === "claude-first" ? "Firm-hosted Chat is unavailable. Check the provider and monthly caps." : "Each person signs in to Claude Code or Codex on their computer."}>
            <select className="field small" style={{ width: 170 }} value={ai ?? ""} disabled={!canEdit || busy} aria-label="Chat uses" onChange={(e) => pick((e.target.value || null) as Choice | null)}>
              <option value="">Off</option>
              {(hosted || ai === "hosted") && <option value="hosted" disabled={!hosted}>Firm-hosted Claude</option>}
              {(hosted || ai === "claude-first") && <option value="claude-first" disabled={!hosted}>Claude Code first</option>}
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
