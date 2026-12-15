"use client";

import { Header } from "../../ui/parts";
import { LoadProblem } from "../../ui/LoadProblem";

export default function Failed({ reset }: { reset: () => void }) {
  return <><Header title="Reports" sub="" /><div className="scroll"><LoadProblem what="reports" reset={reset} /></div></>;
}
