"use client";

import { usePathname, useRouter } from "next/navigation";
import { useState, useTransition, type ReactNode } from "react";
import { Daylight } from "../../../app/renderer/src/screens/onboarding/Daylight";
import { ToastView, useToast } from "../ui/controls";
import { Icon } from "../ui/Icon";
import { finish } from "./actions";
import { STEPS, SUN, stepHref, type Step } from "./steps";

export const saveFailed = () => ({ ok: false as const, message: "We couldn’t save that. Check your connection and try again." });

const useStep = () => {
  const name = usePathname().split("/")[2];
  return STEPS.find((step) => step === name);
};

/** The painting beside every step, and the way out. */
export function SetupFrame({ children }: { children: ReactNode }) {
  const named = useStep();
  const ready = usePathname() === "/setup/ready";
  const step: Step | "ready" = ready ? "ready" : named ?? STEPS[0];
  const router = useRouter();
  const [busy, start] = useTransition();
  const [toast, notify] = useToast();
  return (
    <main className="welcome setup painted" data-step={step}>
      <Daylight initial={SUN[step]} />
      {children}
      <button
        type="button"
        className="btn small setup-later"
        aria-busy={busy}
        disabled={busy}
        onClick={() => start(async () => {
          const r = await finish("welcome").catch(saveFailed);
          if (r.ok) router.push("/overview");
          else notify({ text: r.message, error: true });
        })}
      >
        Finish later
      </button>
      <ToastView toast={toast} />
    </main>
  );
}

/** Where the owner is in the steps. */
function Progress({ step }: { step: Step }) {
  return (
    <footer className="setup-foot">
      <div className="wl-steps" role="img" aria-label={`Step ${STEPS.indexOf(step) + 1} of ${STEPS.length}`}>
        {STEPS.map((x) => <span key={x} className={x === step ? "on" : undefined} />)}
      </div>
    </footer>
  );
}

export function Back({ disabled, onClick }: { disabled?: boolean; onClick: () => void }) {
  return <button type="button" className="btn secondary setup-back" aria-label="Back" title="Back" disabled={disabled} onClick={onClick}><Icon name="arrow-right" size={20} /></button>;
}

/** A step that fits on the paper: its content in the middle, and where the owner is at the top. */
export function Narrow({ step, children }: { step: Step; children: ReactNode }) {
  return (
    <div className="paper-pane">
      <div className="wl-spacer" />
      {children}
      <div className="wl-spacer" />
      <Progress step={step} />
    </div>
  );
}

/** What Continue does before the step is finished. `save` answers true to go on, false to stay, or what went wrong. */
export type Go = { label?: string; disabled?: boolean; save: () => boolean | string | Promise<boolean | string> };

export type StepProps = { title: string; line?: string; tools?: ReactNode; bar?: ReactNode; go?: Go; skip?: boolean; onBack?: () => void; children: ReactNode };

/** A step with a list: the list scrolls between its heading and the way on. */
export function SetupStep({ title, line, tools, bar, go, skip, onBack, children }: StepProps) {
  const step = useStep();
  const router = useRouter();
  const [busy, start] = useTransition();
  const [toast, notify] = useToast();
  const back = stepHref(step, -1);
  const [added, setAdded] = useState(false);
  const leave = (save?: Go["save"]) => start(async () => {
    // Adding the list and finishing the step are separate requests. Retry only the one that failed.
    if (save && !added) {
      const saved = await save();
      if (typeof saved === "string") return notify({ text: saved, error: true });
      if (!saved) return;
      setAdded(true);
    }
    const r = await finish(step!).catch(saveFailed);
    if (r.ok) router.push(stepHref(step, 1) ?? "/overview");
    else notify({ text: r.message, error: true });
  });
  return (
    <>
      <div className="paper-pane">
        <div className="wl-content setup-list">
          <div className="wl-heading">
            <h1>{title}</h1>
            {line && <p>{line}</p>}
          </div>
          {tools && <div inert={busy || added}>{tools}</div>}
          <div className="setup-body" inert={busy || added}>{children}</div>
          {!busy && !added && bar}
          <div className="wl-actions">
            {(onBack || back) && <Back disabled={busy} onClick={onBack ?? (() => router.push(back!))} />}
            {skip && <button type="button" className="btn quiet" disabled={busy} onClick={() => leave()}>Skip for now</button>}
            <button type="button" className="btn primary wl-continue" aria-busy={busy} disabled={busy || (!added && go?.disabled)} onClick={() => leave(go?.save)}>{added ? "Continue" : go?.label ?? "Continue"}</button>
          </div>
        </div>
        <Progress step={step!} />
      </div>
      <ToastView toast={toast} />
    </>
  );
}
