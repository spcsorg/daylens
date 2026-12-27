"use client";

import { LoadProblem } from "../ui/LoadProblem";

export default function Failed({ reset }: { reset: () => void }) {
  return (
    <div className="paper-pane">
      <div className="wl-content"><LoadProblem what="this step" reset={reset} /></div>
    </div>
  );
}
