import { Suspense } from "react";
import { AccessError } from "@/lib/data/access";
import { chooseClient, clientRequest, clientText, getClientOptions, getClientSummary, MAX_DAYS, rangeProblem, type ClientFacts } from "@/lib/data/client-summary";
import { addDays } from "@/lib/domain/time";
import { loadMe, requireSession, today } from "@/lib/session";
import { summaryProvider, writeSummary } from "@/lib/summary-provider";
import { Empty, Header } from "../../../ui/parts";
import { ClientSummaryView } from "./ClientSummary";
import { CopyText, RangeForm } from "./SummaryControls";

type Params = Record<string, string | undefined>;

async function Rewritten({ facts }: { facts: ClientFacts }) {
  return <CopyText text={(await writeSummary(clientRequest(facts))).text} />;
}

/** FR-45: a client's work over a range, with the words for a bill a click away. The range defaults to last month. */
export default async function ClientSummaryPage({ searchParams }: { searchParams: Promise<Params> }) {
  const params = await searchParams;
  const [session, me, now] = [await requireSession(), await loadMe(), await today()];
  const lastMonthEnd = addDays(now.slice(0, 8) + "01", -1);
  const from = params.from ?? lastMonthEnd.slice(0, 8) + "01";
  const to = params.to ?? lastMonthEnd;
  const { client, options, problem: unknown } = chooseClient(await getClientOptions(session), params.client);
  const problem = unknown ?? rangeProblem(from, to);
  let facts: ClientFacts | null = null;
  let denied: string | null = null;
  if (client && !problem) {
    try {
      facts = await getClientSummary(session, { clientId: client.id, from, to });
    } catch (e) {
      if (!(e instanceof AccessError)) throw e;
      denied = e.message;
    }
  }
  const sub = me.member.scope ? `Your teams’ time only · ${me.member.scope.join(", ")}` : "One client’s time over a range, ready for a bill";

  return (
    <>
      <Header title="Client summary" sub={sub}>
        {facts && (summaryProvider() ? (
          <Suspense fallback={<CopyText text={clientText(facts)} />}><Rewritten facts={facts} /></Suspense>
        ) : (
          <CopyText text={clientText(facts)} />
        ))}
      </Header>
      <div className="scroll">
        {!client && !unknown ? (
          <Empty lede="No clients yet." />
        ) : (
          <>
            <RangeForm key={`${client?.id}:${from}:${to}`} client={client?.id} options={options} from={from} to={to} />
            {problem || denied ? (
              <p className="notice problem" role="alert">{problem ?? denied}</p>
            ) : (
              facts && <ClientSummaryView facts={facts} />
            )}
            <p className="summary-note">Hours come from people’s computers. Only approved timesheet hours count for billing. Up to {MAX_DAYS} days at a time.</p>
          </>
        )}
      </div>
    </>
  );
}
