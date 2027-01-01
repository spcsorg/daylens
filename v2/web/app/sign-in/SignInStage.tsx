"use client";

import { useSyncExternalStore, type ReactNode } from "react";
import { Daylight } from "../../../app/renderer/src/screens/onboarding/Daylight";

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

/** The lake beside every page for signing in. */
export function SignInShell({ children }: { children: ReactNode }) {
  return (
    <main className="welcome painted">
      <Daylight />
      <div className="paper-pane">{children}</div>
    </main>
  );
}
