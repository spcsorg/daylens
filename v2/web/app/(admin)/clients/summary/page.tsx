import { chooseClient, clientRequest, getClientOptions, getClientSummary, MAX_DAYS, rangeProblem } from "@/lib/data/client-summary";
import { addDays } from "@/lib/domain/time";
import { loadMe, requireSession, today } from "@/lib/session";
import { Summary } from "../../../ui/Summary";
import { Empty, Header } from "../../../ui/parts";

type Params = Record<string, string | undefined>;

/** FR-45: a client's work over a range in words, to write a bill from. The range defaults to last month. */
export default async function ClientSummaryPage({ searchParams }: { searchParams: Promise<Params> }) {
  const params = await searchParams;
  const [session, me, now] = [await requireSession(), await loadMe(), await today()];
  const lastMonthEnd = addDays(now.slice(0, 8) + "01", -1);
  const from = params.from ?? lastMonthEnd.slice(0, 8) + "01";
  const to = params.to ?? lastMonthEnd;
  const { client, options, problem: unknown } = chooseClient(await getClientOptions(session), params.client);
  const problem = unknown ?? rangeProblem(from, to);

  return (
    <>
      <Header title="Client summary" sub={me.member.scope ? `Your teams’ time only · ${me.member.scope.join(", ")}` : "The firm’s time for one client"} />
      <div className="scroll">
        {!client && !unknown ? (
          <Empty lede="No clients yet" line="Add the firm’s clients and their projects on Clients first." />
        ) : (
          <>
            <form className="summary-range" action="/clients/summary" aria-label="Client and dates">
              <label>Client<select className="field small" name="client" defaultValue={client?.id}>
                {options.map((c) => <option key={c.id} value={c.id}>{c.name}{c.archived ? " (archived)" : ""}</option>)}
              </select></label>
              <label>From<input className="field small" type="date" name="from" defaultValue={from} required /></label>
              <label>To<input className="field small" type="date" name="to" defaultValue={to} required /></label>
              <button type="submit" className="btn small secondary">Show</button>
            </form>
            {problem ? (
              <p className="notice problem" role="alert" style={{ marginBottom: "var(--space-16)" }}>{problem}</p>
            ) : (
              client && <Summary key={`${client.id}:${from}:${to}`} load={async () => clientRequest(await getClientSummary(session, { clientId: client.id, from, to }))} />
            )}
            <p className="summary-note">
              Tracked hours come from people’s computers. Only hours on approved timesheets are approved for billing; a week partly inside the dates counts just its days inside. Up to {MAX_DAYS} days at a time.
            </p>
          </>
        )}
      </div>
    </>
  );
}
