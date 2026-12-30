"use client";

import { useSyncExternalStore, type ReactNode } from "react";
import { Daylight } from "../../../app/renderer/src/screens/onboarding/Daylight";
import { Preview } from "../../../app/renderer/src/screens/onboarding/Preview";
import { Sky } from "../../../app/renderer/src/screens/onboarding/Sky";

export type SignInStep = "email" | "code";

const WIDE_STAGE_QUERY = "(min-width: 801px)";

function subscribeWideStage(onChange: () => void) {
  const media = window.matchMedia(WIDE_STAGE_QUERY);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

function getWideStageSnapshot() {
  return window.matchMedia(WIDE_STAGE_QUERY).matches;
}

function getServerWideStageSnapshot() {
  return false;
}

/** Whether there's room for the sky beside the words. */
export const useWideStage = () => useSyncExternalStore(subscribeWideStage, getWideStageSnapshot, getServerWideStageSnapshot);

// Preview phase 0 is empty on desktop; pair dawn sky with the day card on email, then advance both on code.
export function signInPhases(step: SignInStep): { sky: number; preview: number } {
  return step === "code" ? { sky: 1, preview: 2 } : { sky: 0, preview: 1 };
}

export function SignInShell({ step = "email", children, desktop }: { step?: SignInStep; children: ReactNode; desktop?: boolean }) {
  const { sky, preview } = signInPhases(step);
  const showSky = useWideStage();
  if (desktop) return (
    <main className="welcome painted">
      <Daylight />
      <div className="paper-pane">{children}</div>
    </main>
  );
  return (
    <main className="welcome web-login" data-phase={sky}>
      <div className="wl-left">
        <span role="img" aria-label="Daylens" className="login-logo" />
        <div className="wl-spacer" />
        {children}
        <div className="wl-spacer" />
      </div>
      <div className="wl-stage" data-sky-phase={sky} data-preview-phase={preview} aria-hidden="true">
        {showSky && <Sky phase={sky} />}
        <Preview phase={preview} />
      </div>
    </main>
  );
}
