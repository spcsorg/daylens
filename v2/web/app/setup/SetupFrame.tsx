"use client";

import { usePathname, useRouter } from "next/navigation";
import { useTransition, type ReactNode } from "react";
import { Sky } from "../../../app/renderer/src/screens/onboarding/Sky";
import { useWideStage } from "../sign-in/SignInStage";
import { ToastView, useToast } from "../ui/controls";
import { finish } from "./actions";
import { SKY, STEPS, stepHref, type Step } from "./steps";

const useStep = () => {
  const name = usePathname().split("/")[2];
  return STEPS.find((step) => step === name);
};

/** The sky stays mounted between steps, so the sun moves on instead of starting again. */
export function SetupFrame({ children }: { children: ReactNode }) {
  const step: Step = useStep() ?? STEPS[0];
  const wide = useWideStage();
  const router = useRouter();
  const [busy, start] = useTransition();
  const [toast, notify] = useToast();
  return (
    <main className="welcome setup" data-step={step}>
      <div className="wl-stage" aria-hidden="true">{wide && <Sky phase={SKY[step]} />}</div>
      {children}
      <button
        type="button"
        className="btn small setup-later"
        aria-busy={busy}
        disabled={busy}
        onClick={() => start(async () => {
          const r = await finish("welcome");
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

/** One step: its heading and list on the left, its card on the sky, and the way on at the bottom. */
export function SetupStep({ title, line, tools, card, children }: { title: string; line?: string; tools?: ReactNode; card: ReactNode; children: ReactNode }) {
  const step = useStep();
  const router = useRouter();
  const [busy, start] = useTransition();
  const [toast, notify] = useToast();
  const back = stepHref(step, -1);
  return (
    <>
      <div className="setup-left">
        <span role="img" aria-label="Daylens" className="login-logo" />
        <div className="wl-heading">
          <h1>{title}</h1>
          {line && <p>{line}</p>}
        </div>
        {tools && <div className="setup-tools">{tools}</div>}
        <div className="setup-body">{children}</div>
        <footer className="setup-foot">
          <div className="wl-steps" role="img" aria-label={`Step ${STEPS.indexOf(step!) + 1} of ${STEPS.length}`}>
            {STEPS.map((x) => <span key={x} className={x === step ? "on" : undefined} />)}
          </div>
          <div className="wl-actions">
            {back && <button type="button" className="btn quiet" onClick={() => router.push(back)}>Back</button>}
            <button
              type="button"
              className="btn primary"
              aria-busy={busy}
              disabled={busy}
              onClick={() => start(async () => {
                const r = await finish(step!);
                if (r.ok) router.push(stepHref(step, 1) ?? "/overview");
                else notify({ text: r.message, error: true });
              })}
            >
              Continue
            </button>
          </div>
        </footer>
      </div>
      <aside className="setup-card" aria-hidden="true">{card}</aside>
      <ToastView toast={toast} />
    </>
  );
}
