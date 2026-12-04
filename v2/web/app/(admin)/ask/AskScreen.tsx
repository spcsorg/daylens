"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import type { Answer } from "@/lib/ask/shared";
import { Icon } from "../../ui/Icon";
import { Empty, Header, Share } from "../../ui/parts";

type Turn = { id: number; question: string; text: string; answer: Answer | null; error: string | null; done: boolean };

const SUGGESTIONS = [
  "Who worked on Lakeside Breweries last month?",
  "How much time did the audit team spend in email this week?",
  "Who hasn’t sent this week’s timesheet?",
  "Who worked the most evenings this week?",
];

/** Question text for the follow-up conversation: link markers out, names in. */
const plain = (text: string) => text.replace(/\[\[[\w-]+\]\]/g, "").replace(/\[\[\/\]\]/g, "");

export function AskScreen({ org, scope, setUp }: { org: string; scope: string[] | null; setUp: boolean }) {
  const [thread, setThread] = useState<Turn[]>([]);
  const [text, setText] = useState("");
  const nextId = useRef(1);
  const scroller = useRef<HTMLDivElement>(null);

  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: "smooth" });
  }, [thread]);

  async function send(q: string) {
    const question = q.trim();
    if (!question) return;
    setText("");
    const id = nextId.current++;
    const earlier = thread
      .filter((t) => t.answer)
      .slice(-4)
      .map((t) => ({ question: t.question, answer: plain(t.answer!.text) }));
    setThread((th) => [...th, { id, question, text: "", answer: null, error: null, done: false }]);
    const patch = (p: Partial<Turn>) => setThread((th) => th.map((t) => (t.id === id ? { ...t, ...p } : t)));
    try {
      const res = await fetch("/ask/answer", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ question, earlier }),
      });
      if (!res.ok || !res.body) throw new Error(`ask ${res.status}`);
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split("\n");
        buf = lines.pop()!;
        for (const line of lines) {
          if (!line) continue;
          const m = JSON.parse(line) as
            | { type: "text"; text: string }
            | { type: "done"; kind: "answer"; answer: Answer }
            | { type: "done"; kind: "failed"; message: string };
          if (m.type === "text") patch({ text: m.text });
          else if (m.kind === "answer") patch({ answer: m.answer, done: true });
          else patch({ error: m.message, done: true });
        }
      }
      setThread((th) => th.map((t) => (t.id === id && !t.done ? { ...t, error: "Couldn’t answer: Daylens didn’t answer. Try again.", done: true } : t)));
    } catch {
      patch({ error: "Couldn’t answer: the dashboard can’t be reached. Try again.", done: true });
    }
  }

  const retry = (t: Turn) => {
    setThread((th) => th.filter((x) => x.id !== t.id));
    void send(t.question);
  };

  if (!setUp) {
    return (
      <>
        <Header title="Ask" sub={`Answers come from ${org}’s time records`} />
        <div className="scroll">
          <Empty
            lede="Ask isn’t set up for this firm"
            line="Ask answers questions about your teams’ time with Claude, and the dashboard has no Anthropic API key. Whoever runs it needs to set ANTHROPIC_API_KEY and restart; every other screen works as usual."
          />
        </div>
      </>
    );
  }

  return (
    <>
      <Header title="Ask" sub={`Answers come from ${org}’s time records`}>
        {thread.length > 0 && (
          <button type="button" className="btn quiet small" onClick={() => setThread([])}>
            New question
          </button>
        )}
      </Header>
      <div className="ask">
        <div className="ask-scroll" ref={scroller}>
          {thread.length === 0 ? (
            <div className="ask-start">
              <p className="ask-start-lede">What do you want to know?</p>
              <p className="muted" style={{ font: "var(--body-large)" }}>
                {scope ? "About anyone in your teams, any client or project, any week." : "About anyone in the firm, any client or project, any week."}
              </p>
              <div className="ask-try">
                {SUGGESTIONS.map((s) => (
                  <button type="button" key={s} className="ask-suggestion" onClick={() => void send(s)}>
                    {s}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="ask-thread">
              {thread.map((t) => (
                <Exchange key={t.id} turn={t} onRetry={() => retry(t)} />
              ))}
            </div>
          )}
        </div>
        <div className="ask-bottom">
          <form
            className="ask-composer"
            onSubmit={(e) => {
              e.preventDefault();
              void send(text);
            }}
          >
            <input className="ask-field" placeholder="Ask about time, people, clients or projects" value={text} autoFocus onChange={(e) => setText(e.target.value)} />
            <button type="submit" className="ask-send" aria-label="Ask" disabled={!text.trim()}>
              <Icon name="arrow-up" />
            </button>
          </form>
        </div>
        <p className="ask-note">
          {scope ? "Ask only sees people in your teams" : "Ask sees the whole firm"} · every number is counted from the record, not estimated.
        </p>
      </div>
    </>
  );
}

function Exchange({ turn, onRetry }: { turn: Turn; onRetry: () => void }) {
  const a = turn.answer;
  return (
    <>
      <div className="bubble mine">{turn.question}</div>
      {!turn.done && !turn.text && <Typing />}
      {(a || (!turn.done && turn.text)) && (
        <div className="bubble theirs">{a ? <Linked answer={a} /> : turn.text}</div>
      )}
      {a?.card && (
        <div className="ask-card">
          <div className="ask-card-head">
            <span className="ask-card-title">{a.card.title}</span>
            <span className="ask-card-total">{a.card.total}</span>
          </div>
          {a.card.rows.map((r, i) => {
            const body = (
              <>
                <span className="ask-row-line">
                  <span className="grow">{r.label}</span>
                  <span className="ask-row-value">{r.value}</span>
                </span>
                {r.share !== null && <Share value={r.share} color={i < 3 ? `var(--work-${i + 1})` : "var(--work-other)"} />}
              </>
            );
            return r.href ? (
              <Link key={i} className="ask-row" href={r.href}>
                {body}
              </Link>
            ) : (
              <div key={i} className="ask-row">
                {body}
              </div>
            );
          })}
        </div>
      )}
      {a && a.sources.length > 0 && (
        <div className="ask-sources">
          {a.sources.map((s) => (
            <Link key={s.href} className="ask-chip" href={s.href}>
              <Icon name={s.icon} size={14} />
              <span>{s.label}</span>
              <Icon name="arrow-right" size={12} />
            </Link>
          ))}
        </div>
      )}
      {turn.done && turn.error && (
        <div className="bubble theirs problem" role="alert">
          {turn.error}{" "}
          <button type="button" className="notice-action" onClick={onRetry}>
            Try again
          </button>
        </div>
      )}
    </>
  );
}

/** The answer's words, with its [[id]]Name[[/]] links resolved to the dashboard views behind them. */
function Linked({ answer }: { answer: Answer }) {
  const parts = answer.text.split(/(\[\[[\w-]+\]\][^\[]+?\[\[\/\]\])/g);
  return (
    <>
      {parts.map((p, i) => {
        const m = /^\[\[([\w-]+)\]\](.+?)\[\[\/\]\]$/.exec(p);
        const href = m ? answer.links[m[1]!] : undefined;
        if (!m || !href) return <span key={i}>{m ? m[2] : p}</span>;
        return (
          <Link key={i} href={href}>
            {m[2]}
          </Link>
        );
      })}
    </>
  );
}

function Typing() {
  return (
    <div className="bubble theirs typing" aria-label="Answering">
      <span />
      <span />
      <span />
    </div>
  );
}
