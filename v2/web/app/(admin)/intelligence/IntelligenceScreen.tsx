"use client";

import { AskMotion } from "../../../../app/renderer/src/screens/ask/AskMotion";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import type { Answer } from "@/lib/data/askReports";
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
  if (answer.records) {
    const { figures, sources } = answer.records;
    return <div className="report-answer">
      {!!figures.length && <div className="report-comparison"><table aria-label="Records behind the answer">
        <tbody>{figures.map((f, i) => <tr key={i}>
          <td>{f.href ? <Link href={f.href}>{f.label}</Link> : f.label}</td><td>{f.value}</td>
        </tr>)}</tbody>
      </table></div>}
      {sources.filter(s => !figures.some(f => f.href === s.href)).map(s => <Link key={s.href} href={s.href}>{s.label}</Link>)}
    </div>;
  }
  if (answer.evidence?.people.length) {
    const { people, range, from } = answer.evidence;
    return (
      <div className="report-answer">
        <div className="report-comparison">
          <table aria-label="Recorded time by person">
            <thead><tr><th>People</th><th>Recorded time</th></tr></thead>
            <tbody>{people.map(p => (
              <tr key={p.id}>
                <td><Link href={`/people/${p.id}?range=${range}&date=${from}`}>{p.name}</Link></td>
                <td>{hrs(p.seconds)}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      </div>
    );
  }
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

/** Each answer comes back with the same scope and totals used to write its audit entry. */
export function IntelligenceScreen({ data, now, team, client }: ReportProps) {
  const { weekStart } = data;
  const last = lastWeek(data);
  const [pending, setPending] = useState("");
  const [question, setQuestion] = useState("");
  const [error, setError] = useState("");
  const [chat, setChat] = useState<{ question: string; answer: Answer }[]>([]);
  const input = useRef<HTMLInputElement>(null);
  const messages = useRef<HTMLDivElement>(null);

  useEffect(() => {
    input.current?.focus();
    if (messages.current) messages.current.scrollTop = messages.current.scrollHeight;
  }, [chat, pending]);

  async function ask(text: string) {
    const question = text.trim();
    if (!question || pending) return;
    void webEvent("reports_asked");
    setError("");
    setPending(question);
    setQuestion("");
    const previous = chat.slice(chat.findLastIndex(message => message.answer.evidence || message.answer.records) + 1);
    try {
      const result = await logAsk({ date: weekStart, team, client, questions: [...previous.map(m => m.question), question] });
      if (result.ok) setChat([...chat, { question, answer: result.answer }]);
      else {
        setError(result.error);
        setQuestion(question);
      }
    } catch {
      setError("Daylens couldn’t reach the report. Check your connection and try again.");
      setQuestion(question);
    } finally {
      setPending("");
    }
  }

  return (
    <div className="reports report-ask">
      <Header title="Intelligence" sub={reportSub({ data, now, team, client })}>
        {(pending || chat.length > 0) && <AskMotion key={chat.length} stage={pending ? "thinking" : "answered"} />}
        <ReportFilters path="/intelligence" data={data} now={now} team={team} client={client} />
      </Header>
      <div ref={messages} className="report-messages" role="log" aria-label="Conversation">
        {!chat.length && !pending && <>
          <p>Ask about {dayRange(weekStart, addDays(weekStart, 6))} or the week before. You can also ask who worked on a client last month.</p>
          {[...(client && client !== "unattributed" ? ["How much time did this client take?"] : []), "How many hours did we record?", "Which client grew most this week?", "Who recorded the most hours?", "How much was billable?", "Which app did we use most?", ...(data.people[0] ? [`How many hours did ${data.people[0].name} work?`] : [])].map((q) => (
            <button key={q} onClick={() => ask(q)}>{q}</button>
          ))}
        </>}
        {chat.map(({ question, answer }, i) => (
          <div key={i}>
            <p className="report-question">{question}</p>
            <p className={!pending && i === chat.length - 1 ? "report-reply" : undefined}>{answer.text}</p>
            <AnswerView answer={answer} last={last} />
            {!answer.personId && !answer.client && (answer.metric || answer.rows) &&
              <Link href={`/reports?${reportQuery({ date: weekStart, team, client })}`}>See the report for {dayRange(weekStart, addDays(weekStart, 6))}</Link>}
            {answer.personId && <Link href={`/people/${answer.personId}?range=week&date=${weekStart}`}>See the full week in People</Link>}
            {answer.client && <Link href={`/reports?${reportQuery({ date: weekStart, team, client: answer.client.id ?? "unattributed" })}`}>See {answer.client.name} in Reports</Link>}
            {!pending && i === chat.length - 1 && <>
              {answer.records?.followUps.map(q => <button key={q} onClick={() => ask(q)}>{q}</button>)}
              {answer.metric && !answer.comparison && <button onClick={() => ask("Compare that with last week")}>Compare with last week</button>}
              {answer.topic === "client" && <button onClick={() => ask("Show projects")}>Show projects</button>}
              {answer.topic === "projects" && <button onClick={() => ask("Who worked on it?")}>Who worked on it?</button>}
            </>}
          </div>
        ))}
        {pending && <div><p className="report-question">{pending}</p><p role="status">Checking recorded time…</p></div>}
      </div>
      {error && <p className="faint" role="alert">{error}</p>}
      <form onSubmit={(e) => { e.preventDefault(); ask(question); }}>
        <input readOnly={!!pending} ref={input} value={question} onChange={(e) => setQuestion(e.target.value)} aria-label="Ask a question" placeholder="Ask a question" maxLength={500} />
        <button aria-label="Send question" disabled={!!pending || !question.trim()}><Icon name="arrow-right" /></button>
      </form>
    </div>
  );
}
