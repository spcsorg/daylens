"use client";

import { LoadProblem } from "../../ui/LoadProblem";
import { Header } from "../../ui/parts";

export default function Failed({ reset }: { reset: () => void }) {
  return (
    <>
      <Header title="Approvals" sub="" />
      <div className="scroll">
        <LoadProblem what="the timesheets" reset={reset} />
      </div>
    </>
  );
}
