import type { ReactNode } from "react";
import { loadPhotos } from "@/lib/session";
import { Photos } from "../ui/Avatar";
import { SetupFrame } from "./SetupFrame";
import "./list.css";
import "./setup.css";

export const dynamic = "force-dynamic";

export default async function SetupLayout({ children }: { children: ReactNode }) {
  return <Photos saved={await loadPhotos()}><SetupFrame>{children}</SetupFrame></Photos>;
}
