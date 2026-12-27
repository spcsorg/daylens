import type { ReactNode } from "react";
import { SetupFrame } from "./SetupFrame";
import "./setup.css";

export const dynamic = "force-dynamic";

export default function SetupLayout({ children }: { children: ReactNode }) {
  return <SetupFrame>{children}</SetupFrame>;
}
