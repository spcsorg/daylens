import { Suspense } from "react";
import { AccessError } from "@/lib/data/access";
import { serverFailure } from "@/lib/serverFailures";
import { summaryProvider, writeSummary, type SummaryRequest } from "@/lib/summary-provider";

type Props = { load: () => Promise<SummaryRequest> };

function Digest({ text, byAI }: { text: string; byAI: boolean }) {
  return (
    <p className="digest">
      {text}
      {byAI && <small className="digest-by">Written from these numbers by AI</small>}
    </p>
  );
}

async function Rewritten({ req }: { req: SummaryRequest }) {
  const { text, byAI } = await writeSummary(req);
  return <Digest text={text} byAI={byAI} />;
}

async function Loaded({ load }: Props) {
  let req: SummaryRequest;
  try {
    req = await load();
  } catch (e) {
    if (!(e instanceof AccessError)) serverFailure("NextRender");
    const message = e instanceof AccessError ? e.message : "The summary couldn’t load. Reload the page to try again.";
    return <p className="digest digest-failed" role="status">{message}</p>;
  }
  const plain = <Digest text={req.fallback} byAI={false} />;
  if (!summaryProvider()) return plain;
  return (
    <Suspense fallback={plain}>
      <Rewritten req={req} />
    </Suspense>
  );
}

/**
 * A summary in words, loaded on its own so the rest of the page paints first and a failure here stays here.
 * The facts text shows as soon as the facts are in; a provider's rewrite streams in over it when there is one.
 */
export function Summary({ load }: Props) {
  return (
    <Suspense fallback={<p className="digest digest-loading" aria-busy="true" />}>
      <Loaded load={load} />
    </Suspense>
  );
}
