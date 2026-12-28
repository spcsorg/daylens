"use client";

import { AskMotion } from "../../../../app/renderer/src/screens/ask/AskMotion";
import Link from "next/link";
import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { answerKey, replayAsk, restoreAnswer, visibleRows, type Answer, type Presentation } from "@/lib/data/askReports";
import { addDays } from "@/lib/domain/time";
import { dayRange, hoursText, hrs } from "@/lib/format";
import { webEvent } from "@/lib/productEvents";
import { ExportButtons } from "../../ui/ExportButtons";
import { Icon } from "../../ui/Icon";
import { Header } from "../../ui/parts";
import { Bar, lastWeek, Metric, ReportFilters, reportQuery, reportSub, type ReportProps } from "../reports/parts";
import { logAsk } from "./actions";
import "../reports/reports.css";

type Kept = { answer: string } & Required<Presentation>;
type AnswerProps = Pick<ReportProps, "data" | "team" | "client"> & {
  answer: Answer; canExport: boolean; kept: Kept[]; initial?: Kept; onKeep: (item: Kept, remove: boolean) => void;
};

function AnswerView({ answer, data, team, client, canExport, kept, initial, onKeep }: AnswerProps) {
  const { metric, rows, dimension, comparison } = answer;
  const last = lastWeek(data);
  const menu = useId();
  const [view, setView] = useState(initial?.view ?? (comparison ? "table" : "chart"));
  const [sort, setSort] = useState(initial?.sort ?? "seconds");
  const [asc, setAsc] = useState(initial?.dir === "asc");
  const key = answerKey(answer);
  if (!key) return null;
  const item = { answer: key, view, sort, dir: asc ? "asc" : "desc" };
  const saved = kept.find(k => k.answer === key);
  const same = saved?.view === view && (view !== "table" || (saved.sort === sort && saved.dir === item.dir));
  const visible = visibleRows(answer, item);
  const max = view === "chart" ? visible.reduce((n, r) => Math.max(n, r.seconds, r.previousSeconds), 1) * 1.04 : 1;
  const total = !!metric || answer.topic === "approved";
  const summary = total ? "Just the total" : dimension === "People" ? "Top person" : "Top project";
  const choices: [string, string][] = rows?.length ? [["chart", "Chart"], ["table", "Table"], ["summary", summary]]
    : total ? [["chart", "Show total"], ["summary", "Text only"]] : [];
  const compact = view !== "summary" ? metric : rows?.length ? metric ?? visible[0] : undefined;
  return (
    <div className="report-answer">
      {compact && <Metric label={compact.name} value={hoursText(compact.seconds)} unit="h" previous={hrs(compact.previousSeconds)} last={last} />}
      {answer.topic === "approved" && view !== "summary" && <Metric label="Weeks approved" value={String(data.current.approved)} unit={`of ${data.people.length}`} previous={String(data.previous.approved)} last="Last week" />}
      {view !== "summary" && !!visible.length && (view === "table" ? (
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
            <tbody>{visible.map((r, i) => (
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
      <div className="answer-actions">
        <button className="btn secondary small" aria-pressed={same} title={same ? "Remove from kept answers" : "Keep in this browser"} onClick={() => onKeep(item, same)}>
          {same ? "Kept" : saved ? "Update kept answer" : "Keep"}
        </button>
        {canExport && <ExportButtons table="intelligence" params={{ date: data.weekStart, team, client, ...item }} />}
        {!!choices.length && <>
          <button className="btn secondary small" popoverTarget={menu}>Ask for a change</button>
          <div id={menu} className="answer-changes" popover="auto">
            {choices.map(([mode, label]) => mode !== view && <button className="menu-item" key={mode} onClick={e => {
              e.currentTarget.parentElement?.hidePopover();
              setView(mode);
            }}>{label}</button>)}
          </div>
        </>}
      </div>
    </div>
  );
}

function subscribe(onChange: () => void) {
  window.addEventListener("storage", onChange);
  return () => window.removeEventListener("storage", onChange);
}

function readKept(key: string) {
  try {
    return localStorage.getItem(key) ?? "[]";
  } catch {
    return null;
  }
}

function parseKept(raw: string | null): Kept[] | null {
  try {
    const items = raw && JSON.parse(raw);
    return Array.isArray(items) && items.every(k => typeof k?.answer === "string" && ["chart", "table", "summary"].includes(k.view)
      && ["seconds", "previousSeconds"].includes(k.sort) && ["asc", "desc"].includes(k.dir)) ? items : null;
  } catch {
    return null;
  }
}

/** Questions about one week's report, answered from its numbers. */
export function IntelligenceScreen({ data, now, team, client, storageKey, canExport }: ReportProps & { storageKey: string; canExport: boolean }) {
  const { weekStart } = data;
  const raw = useSyncExternalStore(subscribe, () => readKept(storageKey), () => "[]");
  const kept = useMemo(() => parseKept(raw), [raw]);
  const [failed, setFailed] = useState(false);
  const [showKept, setShowKept] = useState(false);
  const [answered, setAnswered] = useState(false);
  const [question, setQuestion] = useState("");
  const [questions, setQuestions] = useState<string[]>([]);
  const [unlogged, setUnlogged] = useState(false);
  const chat = useMemo(() => replayAsk(data, questions), [questions, data]);
  const input = useRef<HTMLInputElement>(null);
  const messages = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (showKept) return;
    input.current?.focus();
    if (messages.current) messages.current.scrollTop = messages.current.scrollHeight;
  }, [chat, showKept]);

  function onKeep(item: Kept, remove: boolean) {
    if (!kept) return;
    const next = kept.filter(k => k.answer !== item.answer);
    if (!remove) next.unshift(item);
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
      window.dispatchEvent(new Event("storage"));
      setFailed(false);
      if (!next.length) setShowKept(false);
    } catch {
      setFailed(true);
    }
  }

  const actions = { data, team, client, canExport, kept: kept ?? [], onKeep };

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
        {answered && !showKept && <AskMotion key={chat.length} stage="answered" />}
        {(showKept || !!kept?.length) && <button className="btn secondary small" onClick={() => setShowKept(!showKept)}>
          {showKept ? "Back to questions" : `Kept (${kept?.length})`}
        </button>}
        <ReportFilters path="/intelligence" data={data} now={now} team={team} client={client} />
      </Header>
      {showKept && <div className="report-messages">
        <p>Saved in this browser for the selected week and filters.</p>
        {kept?.map(item => {
          const answer = restoreAnswer(data, item.answer);
          return <div key={item.answer}>
            <p>{answer?.text ?? "This answer is no longer available in this report."}</p>
            {answer ? <AnswerView {...actions} answer={answer} initial={item} /> : <button onClick={() => onKeep(item, true)}>Remove from kept answers</button>}
          </div>;
        })}
      </div>}
      <div hidden={showKept} ref={messages} className="report-messages" role="log" aria-label="Conversation">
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
            <AnswerView {...actions} answer={answer} />
            {answer.client && <Link href={`/reports?${reportQuery({ date: weekStart, team, client: answer.client.id ?? "unattributed" })}`}>See {answer.client.name} in Reports</Link>}
            {i === chat.length - 1 && <>
              {answer.metric && !answer.comparison && <button onClick={() => ask("Compare that with last week")}>Compare with last week</button>}
              {(answer.topic === "client" || answer.topic === "contributors") && <button onClick={() => ask("Show projects")}>Show projects</button>}
              {answer.topic === "projects" && <button onClick={() => ask("Who worked on it?")}>Who worked on it?</button>}
            </>}
          </div>
        ))}
      </div>
      {(!kept || failed) && <p className="notice problem" role="alert">Daylens couldn’t {kept ? "save" : "read"} kept answers in this browser.</p>}
      {unlogged && <p className="faint" role="status">Daylens couldn’t add a question from this conversation to your firm’s log.</p>}
      {!showKept && <form onSubmit={(e) => { e.preventDefault(); ask(question); }}>
        <input ref={input} value={question} onChange={(e) => setQuestion(e.target.value)} aria-label="Ask a question" placeholder="Ask a question" maxLength={500} />
        <button aria-label="Send question" disabled={!question.trim()}><Icon name="arrow-right" /></button>
      </form>}
    </div>
  );
}
