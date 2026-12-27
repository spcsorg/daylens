"use client";

import { LoadProblem } from "../ui/LoadProblem";

export default function Failed({ reset }: { reset: () => void }) {
  return (
    <div className="setup-left">
      <span role="img" aria-label="Daylens" className="login-logo" />
      <LoadProblem what="this step" reset={reset} />
    </div>
  );
}
