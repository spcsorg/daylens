import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { loadPhotos, loadWeekAdmin, requireSession } from "@/lib/session";
import { Photos } from "../ui/Avatar";
import { Shell } from "../ui/Shell";

/** Owners and admins keep the dashboard's sidebar on My week. Everyone else has only this page, or Approvals beside it. */
export default async function MyWeekLayout({ children }: { children: ReactNode }) {
  const session = await requireSession();
  if (session.visit) redirect("/overview");
  const me = await loadWeekAdmin();
  return <Photos saved={await loadPhotos()}>{me ? <Shell me={me} you={session.memberId}>{children}</Shell> : children}</Photos>;
}
