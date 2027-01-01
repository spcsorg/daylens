import Link from "next/link";
import type { Overview } from "@/lib/data/queries";
import { hrs, pct, roundHours } from "@/lib/format";
import { Avatar } from "../../ui/Avatar";
import { Icon } from "../../ui/Icon";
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

export function ActiveNow({ o }: { o: Pick<Overview, "active" | "activeCount" | "people"> }) {
  if (!o.activeCount) {
    return (
      <Panel title="Active now">
        <p className="quiet-line">No one’s working right now.</p>
      </Panel>
    );
  }
  return (
    <Panel title="Active now" figure={`${o.activeCount} working · ${o.people - o.activeCount} away`}>
      <div className="active-list">
        {o.active.map((a) => (
          <Link prefetch={false} className="app-row" key={a.memberId} href={`/people/${a.memberId}?range=day`}>
            <Avatar id={a.memberId} name={a.name} />
            <span className="app-row-text">
              <span className="app-row-name">{a.name}</span>
              <span className="app-row-detail">{a.project ? (a.project.internal ? a.project.name : `${a.project.clientName} · ${a.project.name}`) : "Needs a project"}</span>
            </span>
            <span className="app-row-ms">{hrs(a.seconds)} today</span>
          </Link>
        ))}
      </div>
      <Link className="link-more" href="/people">
        Everyone
        <Icon name="arrow-right" />
      </Link>
    </Panel>
  );
}
