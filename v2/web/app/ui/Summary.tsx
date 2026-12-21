import { Suspense, type CSSProperties } from "react";
import { AccessError } from "@/lib/data/access";
import { serverFailure } from "@/lib/serverFailures";
import { summaryProvider, writeSummary, type SummaryRequest } from "@/lib/summary-provider";

type Props = { load: () => Promise<SummaryRequest>; style?: CSSProperties };

function Digest({ text, byAI, style }: { text: string; byAI: boolean; style?: CSSProperties }) {
  return (
    <p className="digest" style={style}>
      {text}
      {byAI && <small className="digest-by">Written from these numbers by AI</small>}
    </p>
  );
}

async function Rewritten({ req, style }: { req: SummaryRequest; style?: CSSProperties }) {
  const { text, byAI } = await writeSummary(req);
  return <Digest text={text} byAI={byAI} style={style} />;
}

async function Loaded({ load, style }: Props) {
  let req: SummaryRequest;
  try {
    req = await load();
  } catch (e) {
    if (!(e instanceof AccessError)) serverFailure("NextRender");
    const message = e instanceof AccessError ? e.message : "The summary couldn’t load. Reload the page to try again.";
    return <p className="digest digest-failed" style={style} role="status">{message}</p>;
  }
  const plain = <Digest text={req.fallback} byAI={false} style={style} />;
  if (!summaryProvider()) return plain;
  return (
    <Suspense fallback={plain}>
      <Rewritten req={req} style={style} />
    </Suspense>
  );
}

/**
 * A summary in words, loaded on its own so the rest of the page paints first and a failure here stays here.
 * The facts text shows as soon as the facts are in; a provider's rewrite streams in over it when there is one.
 */
export function Summary({ load, style }: Props) {
  return (
    <Suspense fallback={<p className="digest digest-loading" style={style} aria-busy="true" />}>
      <Loaded load={load} style={style} />
    </Suspense>
  );
}
