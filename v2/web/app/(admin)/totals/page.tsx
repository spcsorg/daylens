import { getTotals } from "@/lib/data";
import { hoursText, hrs } from "@/lib/format";
import { period } from "@/lib/period";
import { openPage, requireSession, today } from "@/lib/session";
import { ExportButtons } from "../../ui/ExportButtons";
import { Header, RankedBars, Stat, Steps } from "../../ui/parts";

export default async function TotalsPage({ searchParams }: { searchParams: Promise<{ date?: string }> }) {
  const { date } = await searchParams;
  const me = await openPage("/totals");
  const data = await getTotals(await requireSession(), { date });
  const week = period("week", data.weekStart, await today());
  return (
    <>
      <Header title="Team totals" sub={`Week of ${week.label}`}>
        <Steps earlier={`/totals?date=${data.earlier}`} later={data.later && `/totals?date=${data.later}`} />
        {me.can.export && <ExportButtons table="totals" params={{ date: data.weekStart }} />}
      </Header>
      <div className="scroll">
        <div className="stack">
          {data.scopes.map((x) => (
            <section key={x.id ?? "firm"}>
              <h2 className="section-title">{x.name}</h2>
              {x.hidden ? <p className="quiet-line">Too few people to show on its own.</p> : (
                <>
                  <div className="stats">
                    <Stat label="Total hours" value={hoursText(x.seconds)} unit="h" />
                    {x.billableSeconds !== null && <Stat label="Billable" value={Math.round((x.billableSeconds / x.seconds) * 100)} unit="%" share={x.billableSeconds / x.seconds} />}
                    {x.weeks && <Stat label="Weeks in" value={x.weeks.sent} unit={`of ${x.weeks.people}`} />}
                  </div>
                  <RankedBars rows={x.clients.map((c) => ({ key: c.name, name: c.name, seconds: c.seconds, label: hrs(c.seconds), muted: !c.billable }))} />
                </>
              )}
            </section>
          ))}
        </div>
      </div>
    </>
  );
}
