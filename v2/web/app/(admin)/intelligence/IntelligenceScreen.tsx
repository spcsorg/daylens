"use client";

import { AskMotion } from "../../../../app/renderer/src/screens/ask/AskMotion";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { replayAsk, type Answer } from "@/lib/data/askReports";
import { addDays } from "@/lib/domain/time";
import { dayRange, hoursText, hrs } from "@/lib/format";
import { webEvent } from "@/lib/productEvents";
import { Icon } from "../../ui/Icon";
import { Header } from "../../ui/parts";
import { Bar, lastWeek, Metric, ReportFilters, reportQuery, reportSub, type ReportProps } from "../reports/parts";
import { logAsk } from "./actions";
import "../reports/reports.css";

function AnswerView({ answer, last }: { answer: Answer; last: string }) {
  const { metric, rows, dimension, comparison } = answer;
  const [sort, setSort] = useState<"seconds" | "previousSeconds">("seconds");
  const [asc, setAsc] = useState(false);
  const visible = rows?.slice(0, 4) ?? [];
  const max = visible.reduce((n, r) => Math.max(n, r.seconds, r.previousSeconds), 1) * 1.04;
  if (!metric && !rows?.length) return null;
  return (
    <div className="report-answer">
      {metric && <Metric label={metric.name} value={hoursText(metric.seconds)} unit="h" previous={hrs(metric.previousSeconds)} last={last} />}
      {!!rows?.length && (comparison ? (
        <div className="report-comparison">
          <table aria-label={`${dimension} comparison`}>
            <thead><tr><th>{dimension}</th>
              {(["seconds", "previousSeconds"] as const).map(key => (
                <th key={key} aria-sort={key === sort ? asc ? "ascending" : "descending" : "none"}>
                  <button onClick={() => { setAsc(key === sort && !asc); setSort(key); }}>
                    {key === "seconds" ? "This week" : last}{key === sort && (asc ? " ↑" : " ↓")}
                  </button>
                </th>
              ))}
            </tr></thead>
            <tbody>{[...rows].sort((a,b) => (a[sort] - b[sort]) * (asc ? 1 : -1)).map((r, i) => (
              <tr key={i}><td>{r.name}</td><td>{hrs(r.seconds)}</td><td>{hrs(r.previousSeconds)}</td></tr>
            ))}</tbody>
          </table>
        </div>
      ) : (
        <>
          <div className="report-key"><h2>{dimension}</h2><span>This week</span><span>{last}</span></div>
          {visible.map((r, i) => <div key={i} className="answer-row" aria-label={`${r.name}, ${hrs(r.seconds)} this week, ${hrs(r.previousSeconds)} ${last.toLowerCase()}`}>
            <b>{r.name}<span>{hrs(r.seconds)}</span></b>
            <Bar row={r} max={max} />
          </div>)}
        </>
      ))}
    </div>
  );
}

/** Questions about one week's report, answered from its numbers. */
export function IntelligenceScreen({ data, now, team, client }: ReportProps) {
  const { weekStart } = data;
  const last = lastWeek(data);
  const [answered, setAnswered] = useState(false);
  const [question, setQuestion] = useState("");
  const [questions, setQuestions] = useState<string[]>([]);
  const [unlogged, setUnlogged] = useState(false);
  const chat = useMemo(() => replayAsk(data, questions), [questions, data]);
  const input = useRef<HTMLInputElement>(null);
  const messages = useRef<HTMLDivElement>(null);

  useEffect(() => {
    input.current?.focus();
    if (messages.current) messages.current.scrollTop = messages.current.scrollHeight;
  }, [chat]);

  function ask(text: string) {
    if (!text.trim()) return;
    void webEvent("reports_asked");
    setAnswered(true);
    const next = [...questions, text.trim()];
    setQuestions(next);
    setQuestion("");
    void logAsk({ date: weekStart, team, client, questions: next }).then((r) => r.ok || setUnlogged(true), () => setUnlogged(true));
  }

  return (
    <div className="reports report-ask">
      <Header title="Intelligence" sub={reportSub({ data, now, team, client })}>
        {answered && <AskMotion key={chat.length} stage="answered" />}
        <ReportFilters path="/intelligence" data={data} now={now} team={team} client={client} />
      </Header>
      <div ref={messages} className="report-messages" role="log" aria-label="Conversation">
        {!chat.length && <>
          <p>Ask about {dayRange(weekStart, addDays(weekStart, 6))} or the week before.</p>
          {["How many hours did the firm record?", "Which client grew most this week?", "Who recorded the most hours?", "How much was billable?"].map((q) => (
            <button key={q} onClick={() => ask(q)}>{q}</button>
          ))}
        </>}
        {chat.map(({ question, answer }, i) => (
          <div key={i}>
            <p className="report-question">{question}</p>
            <p className={answered && i === chat.length - 1 ? "report-reply" : undefined}>{answer.text}</p>
            <AnswerView answer={answer} last={last} />
            {answer.client && <Link href={`/reports?${reportQuery({ date: weekStart, team, client: answer.client.id ?? "unattributed" })}`}>See {answer.client.name} in Reports</Link>}
            {i === chat.length - 1 && <>
              {answer.metric && !answer.comparison && <button onClick={() => ask("Compare that with last week")}>Compare with last week</button>}
              {answer.topic === "client" && <button onClick={() => ask("Show projects")}>Show projects</button>}
              {answer.topic === "projects" && <button onClick={() => ask("Who worked on it?")}>Who worked on it?</button>}
            </>}
          </div>
        ))}
      </div>
      {unlogged && <p className="faint" role="status">Daylens couldn’t add a question from this conversation to your firm’s log.</p>}
      <form onSubmit={(e) => { e.preventDefault(); ask(question); }}>
        <input ref={input} value={question} onChange={(e) => setQuestion(e.target.value)} aria-label="Ask a question" placeholder="Ask a question" maxLength={500} />
        <button aria-label="Send question" disabled={!question.trim()}><Icon name="arrow-right" /></button>
      </form>
    </div>
  );
}
