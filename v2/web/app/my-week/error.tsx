"use client";

import { LoadProblem } from "../ui/LoadProblem";
import { Header } from "../ui/parts";

export default function Failed({ reset }: { reset: () => void }) {
  return (
    <>
      <Header title="My week" sub="" />
      <div className="scroll">
        <LoadProblem what="your week" reset={reset} />
      </div>
    </>
  );
}
