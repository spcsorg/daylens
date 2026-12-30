import type { QueueRow } from "@/lib/data/queries";
import { inTab, type Tab } from "@/lib/tables";

export const statuses: Record<Tab, string> = { submitted: "To review", rejected: "Sent back", approved: "Approved", missing: "Not sent yet" };
export const tabs = Object.keys(statuses) as Tab[];

export function reviewRows(people: QueueRow[], tab: Tab | "all") {
  if (tab === "submitted") return people.filter((row) => row.changeRequested || inTab(tab, row));
  return (tab === "all" ? tabs : [tab]).flatMap((key) => people.filter((row) => inTab(key, row)));
}
