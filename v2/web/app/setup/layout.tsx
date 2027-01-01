import type { ReactNode } from "react";
import { loadPhotos, loadTeamSetup } from "@/lib/session";
import { Photos } from "../ui/Avatar";
import { SetupFrame } from "./SetupFrame";
import "./list.css";
import "./setup.css";

export const dynamic = "force-dynamic";

export default async function SetupLayout({ children }: { children: ReactNode }) {
  return <Photos saved={await loadPhotos()}><SetupFrame flow={(await loadTeamSetup()) ? "team" : "firm"}>{children}</SetupFrame></Photos>;
}
