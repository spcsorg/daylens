import { Suspense, type CSSProperties } from "react";
import { factsText, summarise, type SummaryFacts } from "@/lib/data/summaries";
import { summaryProvider } from "@/lib/summary-provider";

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

/** A person's day or week in words. The facts text paints at once; a provider's rewrite streams in over it when there is one. */
export function Summary({ facts, style }: { facts: SummaryFacts; style?: CSSProperties }) {
  const plain = <Digest text={factsText(facts)} byAI={false} style={style} />;
  if (!summaryProvider()) return plain;
  return (
    <Suspense fallback={plain}>
      <Rewritten facts={facts} style={style} />
    </Suspense>
  );
}
