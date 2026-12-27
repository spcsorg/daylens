import type { ReactNode } from "react";
import { loadAdmin } from "@/lib/session";
import { Shell } from "../ui/Shell";

/** Owners and admins keep the dashboard's sidebar on My week. Everyone else has only this page, or Approvals beside it. */
export default async function MyWeekLayout({ children }: { children: ReactNode }) {
  const me = await loadAdmin();
  return me ? <Shell me={me}>{children}</Shell> : children;
}
