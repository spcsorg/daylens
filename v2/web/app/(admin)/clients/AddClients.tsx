"use client";

import { createContext, useContext, useMemo, useTransition } from "react";
import type { Connector } from "../../setup/clients/ClaudeDialog";
import type { Catalog } from "@/lib/data/queries";
import { NewClients } from "../../setup/clients/ClientsStep";
import type { StepProps } from "../../setup/SetupFrame";
import { Dialog, ToastView, useToast } from "../../ui/controls";
import { Icon } from "../../ui/Icon";
import "../../setup/list.css";

const Close = createContext(() => {});

/** Setup's clients step, in a dialog. Enter never sends it, because Enter also finishes the words being edited. */
function InDialog({ title, line, tools, go, onBack, children }: StepProps) {
  const close = useContext(Close);
  const [busy, start] = useTransition();
  const [toast, notify] = useToast();
  return (
    <>
      <Dialog
        title={title}
        heading={
          <div className="dialog-head">
            <h2 className="grow">{title}</h2>
            <button type="button" className="icon-btn" aria-label="Close" onClick={close}><Icon name="x" /></button>
          </div>
        }
        wide
        onClose={close}
        onSubmit={() => {}}
      >
        {line && <p className="muted">{line}</p>}
        {tools && <div className="setup-tools">{tools}</div>}
        <div className="setup-body">{children}</div>
        <div className="dialog-actions">
          <button type="button" className="btn quiet small" disabled={busy} onClick={onBack ?? close}>{onBack ? "Back" : "Cancel"}</button>
          <button
            type="button"
            className="btn primary small"
            aria-busy={busy}
            disabled={busy || go?.disabled}
            onClick={() => start(async () => {
              const wrong = await go?.save();
              if (typeof wrong === "string") notify({ text: wrong, error: true });
            })}
          >
            {go?.label ?? "Continue"}
          </button>
        </div>
      </Dialog>
      <ToastView toast={toast} />
    </>
  );
}

export function AddClients({ data, onClose, onAdded, claude }: { claude?: Connector; data: Catalog; onClose: () => void; onAdded: (count: number) => void }) {
  const firm = useMemo(() => ({
    firm: data.firm,
    you: data.you,
    teams: data.teams,
    clients: data.clients.filter((c) => !c.archived).map((c) => ({ ...c, own: false, teamIds: c.teamIds.filter((id) => data.teams.some((t) => t.id === id)), projects: c.projects.filter((p) => !p.archived) })),
    archived: data.clients.filter((c) => c.archived),
  }), [data]);
  return <Close value={onClose}><NewClients claude={claude} data={firm} Frame={InDialog} onDone={onAdded} /></Close>;
}
