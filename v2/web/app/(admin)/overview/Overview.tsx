import type { Overview } from "@/lib/data/queries";
import { hrs, pct, roundHours } from "@/lib/format";
import { Panel, RankedBars } from "../../ui/parts";

/** "276.50 h logged by 40 people so far, 209.25 h of it billable. Lakeside Breweries leads with 74.00 h." */
export function leadSentence(o: Pick<Overview, "totalSeconds" | "billableSeconds" | "logged" | "byClient">, current: boolean) {
  const people = `${o.logged} ${o.logged === 1 ? "person" : "people"}`;
  const billable = roundHours(o.billableSeconds) ? `${hrs(o.billableSeconds)} of it billable` : "none of it billable";
  const top = o.byClient.find((c) => c.billable);
  return `${hrs(o.totalSeconds)} logged by ${people}${current ? " so far" : ""}, ${billable}.${top ? ` ${top.name} leads with ${hrs(top.seconds)}.` : ""}`;
}

export function ByClient({ clients }: { clients: Overview["byClient"] }) {
  const total = clients.reduce((a, c) => a + c.seconds, 0);
  return (
    <Panel title="By client" figure={hrs(total)}>
      {!clients.length && <p className="quiet-line">No client time yet.</p>}
      <RankedBars
        rows={clients.map((c) => ({
          key: c.id,
          name: c.name,
          seconds: c.seconds,
          label: hrs(c.seconds),
          detail: `${pct(c.seconds / total)}${c.billable ? "" : " · non-billable"}`,
          muted: !c.billable,
        }))}
      />
    </Panel>
  );
}
