import type { ReportPerson } from "@/lib/data/reports";

export const columns = { name: "Name", team: "Team", seconds: "Recorded", billable: "Billable %", change: "vs last" };
export type Sort = keyof typeof columns;

/** Whole percents of the total that add up to 100, by largest remainder. All zero when the total is. */
export function percentages(values: number[]): number[] {
  const total = values.reduce((n, v) => n + v, 0);
  if (!total) return values.map(() => 0);
  const exact = values.map((v) => 100 * v / total);
  const shares = exact.map(Math.floor);
  const order = exact.map((v, i) => i).sort((a, b) => (exact[b]! - shares[b]!) - (exact[a]! - shares[a]!) || a - b);
  const missing = 100 - shares.reduce((n, v) => n + v, 0);
  for (const i of order.slice(0, missing)) shares[i]! += 1;
  return shares;
}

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
