"use client";

import { usePathname, useRouter } from "next/navigation";
import { useState, useTransition, type ReactNode } from "react";
import { Daylight } from "../../../app/renderer/src/screens/onboarding/Daylight";
import { Sky } from "../../../app/renderer/src/screens/onboarding/Sky";
import { useWideStage } from "../sign-in/SignInStage";
import { ToastView, useToast } from "../ui/controls";
import { finish } from "./actions";
import { SKY, STEPS, stepHref, type Step } from "./steps";

export const saveFailed = () => ({ ok: false as const, message: "We couldn’t save that. Check your connection and try again." });

const useStep = () => {
  const name = usePathname().split("/")[2];
  return STEPS.find((step) => step === name);
};

/** The sky stays mounted between steps, so the sun moves on instead of starting again. */
export function SetupFrame({ children }: { children: ReactNode }) {
  const named = useStep();
  const ready = usePathname() === "/setup/ready";
  const step: Step | "ready" = ready ? "ready" : named ?? STEPS[0];
  const wide = useWideStage();
  const router = useRouter();
  const [busy, start] = useTransition();
  const [toast, notify] = useToast();
  return (
    <main className={step === "firm" ? "welcome setup painted" : "welcome setup"} data-step={step}>
      {step === "firm" ? <Daylight /> : <div className="wl-stage" aria-hidden="true">{wide && <Sky phase={SKY[step]} />}</div>}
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

/** A step whose words take a narrow column: its content in the middle, and where the owner is at the bottom. */
export function Narrow({ step, foot, children }: { step: Step; foot?: ReactNode; children: ReactNode }) {
  return (
    <div className={step === "firm" ? "paper-pane" : "setup-left"}>
      {step !== "firm" && <span role="img" aria-label="Daylens" className="login-logo" />}
      <div className="wl-spacer" />
      {children}
      <div className="wl-spacer" />
      <footer className="setup-foot">
        <div className="wl-steps" role="img" aria-label={`Step ${STEPS.indexOf(step) + 1} of ${STEPS.length}`}>
          {STEPS.map((x) => <span key={x} className={x === step ? "on" : undefined} />)}
        </div>
        {foot}
      </footer>
    </div>
  );
}

/** What Continue does before the step is finished. `save` answers true to go on, false to stay, or what went wrong. */
export type Go = { label?: string; disabled?: boolean; save: () => boolean | string | Promise<boolean | string> };

export type StepProps = { title: string; line?: string; tools?: ReactNode; card: ReactNode; go?: Go; skip?: boolean; onBack?: () => void; children: ReactNode };

/** One step: its heading and list on the left, its card on the sky, and the way on at the bottom. */
export function SetupStep({ title, line, tools, card, go, skip, onBack, children }: StepProps) {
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
      <div className="setup-left">
        <span role="img" aria-label="Daylens" className="login-logo" />
        <div className="wl-heading">
          <h1>{title}</h1>
          {line && <p>{line}</p>}
        </div>
        {tools && <div className="setup-tools" inert={busy || added}>{tools}</div>}
        <div className="setup-body" inert={busy || added}>{children}</div>
        <footer className="setup-foot">
          <div className="wl-steps" role="img" aria-label={`Step ${STEPS.indexOf(step!) + 1} of ${STEPS.length}`}>
            {STEPS.map((x) => <span key={x} className={x === step ? "on" : undefined} />)}
          </div>
          <div className="wl-actions">
            {(onBack || back) && <button type="button" className="btn quiet" disabled={busy} onClick={onBack ?? (() => router.push(back!))}>Back</button>}
            {skip && <button type="button" className="btn quiet" disabled={busy} onClick={() => leave()}>Skip for now</button>}
            <button type="button" className="btn primary" aria-busy={busy} disabled={busy || go?.disabled} onClick={() => leave(go?.save)}>{go?.label ?? "Continue"}</button>
          </div>
        </footer>
      </div>
      <aside className="setup-card" aria-hidden="true">{card}</aside>
      <ToastView toast={toast} />
    </>
  );
}
