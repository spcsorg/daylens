import { Suspense, type CSSProperties } from "react";
import { factsText, summarise, type SummaryFacts } from "@/lib/data/summaries";
import { summaryProvider } from "@/lib/summary-provider";

type Props = { load: () => Promise<SummaryFacts>; style?: CSSProperties };

function Digest({ text, byAI, style }: { text: string; byAI: boolean; style?: CSSProperties }) {
  return (
    <p className="digest" style={style}>
      {text}
      {byAI && <small className="digest-by">Written from these numbers by AI</small>}
    </p>
  );
}

async function Rewritten({ facts, style }: { facts: SummaryFacts; style?: CSSProperties }) {
  const { text, byAI } = await summarise(facts);
  return <Digest text={text} byAI={byAI} style={style} />;
}

async function Loaded({ load, style }: Props) {
  let facts: SummaryFacts;
  try {
    facts = await load();
  } catch (e) {
    console.error(e);
    return <p className="digest digest-failed" style={style} role="status">The summary couldn’t load. Reload the page to try again.</p>;
  }
  const plain = <Digest text={factsText(facts)} byAI={false} style={style} />;
  if (!summaryProvider()) return plain;
  return (
    <Suspense fallback={plain}>
      <Rewritten facts={facts} style={style} />
    </Suspense>
  );
}

/**
 * A person's day or week in words, loaded on its own so the rest of the page paints first and a failure here stays here.
 * The facts text shows as soon as the facts are in; a provider's rewrite streams in over it when there is one.
 */
export function Summary({ load, style }: Props) {
  return (
    <Suspense fallback={<p className="digest digest-loading" style={style} aria-busy="true" />}>
      <Loaded load={load} style={style} />
    </Suspense>
  );
}
