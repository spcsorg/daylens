import type { ReportPerson } from "@/lib/data/reports";

export const columns = { name: "Name", team: "Team", seconds: "Hours", billable: "Billable", change: "vs last" };
export type Sort = keyof typeof columns;

export function orderedPeople(people: ReportPerson[], sort: string, dir: string) {
  function value(p: ReportPerson) {
    if (sort === "name" || sort === "team") return p[sort];
    if (sort === "billable") return p.seconds ? p.billableSeconds / p.seconds : -1;
    return sort === "change" ? p.seconds - p.previousSeconds : p.seconds;
  }
  return [...people].sort((a, b) => {
    const x = value(a), y = value(b);
    const order = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), "en");
    return (dir === "asc" ? order : -order) || a.name.localeCompare(b.name, "en") || a.id.localeCompare(b.id);
  });
}
