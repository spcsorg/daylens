"use client";

import { Header } from "../../ui/parts";
import { LoadProblem } from "../../ui/LoadProblem";

export default function Failed({ reset }: { reset: () => void }) {
  return <><Header title="Intelligence" sub="" /><div className="scroll"><LoadProblem what="Intelligence" reset={reset} /></div></>;
}
