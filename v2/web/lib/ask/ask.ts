import type Anthropic from "@anthropic-ai/sdk";
import { getDirectory, recordAsk } from "../data";
import { AccessError, type Session } from "../data/access";
import type { Db } from "../db/client";
import { addDays, localDate, mondayOf } from "../domain/time";
import { clockOf, longDate, monthName, weekdayName } from "../format";
import { AskFailure, ASK_MODEL, ASK_RATE, type AskModel } from "./claude";
import { names, type Answer, type Name } from "./shared";
import { clientHref, overviewHref, personHref, runTool, TOOLS, type Ctx } from "./tools";

/**
 * One question, answered by the model with tools over the admin's own scope, and written to the audit log.
 * The model names people, teams, clients and projects by short directory ids; [Name](id) links in its answer are
 * checked against the directory before they reach the screen, and sources and the card come from cited tool results.
 */

export type AskOutput = { kind: "answer"; answer: Answer } | { kind: "failed"; message: string };
export type Earlier = { question: string; answer: string };

const ANSWER_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    text: {
      type: "string",
      description:
        "The answer, the way you'd tell a colleague. Lead with it, group by the work, numbers with units. The first mention of each person, team, client or project the answer names is a markdown link with its directory id: [Grace Mukamana](p3), [Lakeside Breweries](c1), [the Audit team](t1). Never write an id outside a link.",
    },
    card: {
      type: ["string", "null"],
      description: "The one source ref whose data is worth showing as a small table (people ranked by time, a project by day, a client by person), or null.",
    },
    sources: { type: "array", items: { type: "string" }, description: "The refs of every tool result the answer's facts come from, in the order used." },
  },
  required: ["text", "card", "sources"],
  additionalProperties: false,
};

const MAX_ROUNDS = 6;

function system(dir: Awaited<ReturnType<typeof getDirectory>>, now: number): string {
  const { timeZone, coreStart, coreEnd, workingDays } = dir.org.policy;
  const today = localDate(now, timeZone);
  const monday = mondayOf(today);
  const days = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
  const scope = dir.admin.scope ? `only the ${dir.admin.scope.join(" and ")} teams` : "the whole firm";
  const list = (title: string, xs: { id: string; name: string }[], alias: Map<string, string>) =>
    `${title}: ${xs.map((x) => `${x.name} (${alias.get(x.id)})`).join(", ")}`;
  const n = names(dir);
  return `You are Ask in the Daylens admin dashboard at ${dir.org.name}. ${dir.admin.name} asks questions about their teams' recorded time; you answer from the firm's activity record through the tools, which see ${scope}. Nothing else exists: if it isn't in the tools or the directory, the record can't answer it.

How Daylens talks:
- Lead with the answer, then a short supporting line. Group by the work, never by clock hour. No lists of window titles or file names; describe the work in the record's own words when a stretch's label helps.
- Numbers with units, one decimal at most: "41.5 hours", "about 9%", "7 people". Don't round away a number that matters.
- Link the first mention of each person, team, client or project you name, with its directory id: [Grace Mukamana](p3). Never mention an id any other way, and never mention tools, refs or this format.
- Two or three sentences for a direct question, up to six for a summary. If the record can't answer, say so in one sentence and say what it can show: who worked on which client or project, in which apps, for how long, plus timesheets and leave.

Reading questions:
- Today is ${weekdayName(today)} ${longDate(today)} in the firm's time zone (${timeZone}). This week is Monday ${monday} to Sunday ${addDays(monday, 6)}; a timesheet week starts on Monday. This month is ${monthName(today)}.
- Core hours are ${clockOf(coreStart)}–${clockOf(coreEnd)}, ${workingDays.map((d) => days[d - 1]).join(", ")}. "Mornings" end at noon, "afternoons" at 6 PM; "evenings" and "late" mean after ${clockOf(coreEnd)}, weekends count too.
- Timesheet words: "waiting" means submitted, "sent back" means rejected, "not sent yet" means draft or not started. Email is Outlook; meetings and chat are Teams.
- A follow-up question keeps the time and people of what it refers to unless it names its own. If it can't stand on its own, use the conversation to make it so, then answer from the tools.

The directory of what ${dir.admin.name} may name:
${list("Teams", dir.teams, n.alias)}
${list("People", dir.people.map((p) => ({ id: p.id, name: `${p.name} — ${p.title}, ${p.teams.join(" and ") || "no team"}` })), n.alias)}
${list("Clients", dir.clients.map((c) => ({ id: c.id, name: `${c.name} (${c.code}${c.billable ? "" : ", non-billable"}${c.archived ? ", archived" : ""})` })), n.alias)}
${list("Projects", dir.projects.map((p) => ({ id: p.id, name: `${projectLabel(p)} (${p.code}${p.billable ? "" : ", non-billable"}${p.archived ? ", archived" : ""})` })), n.alias)}`;
}

function projectLabel(p: { name: string; clientName: string; internal: boolean }): string {
  return p.internal ? p.name : `${p.clientName} · ${p.name}`;
}

/** Up to the first '"' of the text value, with the JSON preamble stripped; then the closing quote bounds what streams. */
const TEXT_START = /[^{]*\{[^}]*?"text"\s*:\s*"/;

/** Streams just the answer's text out of the structured JSON as it arrives, decoded, as the full text so far. */
function streamText(onText: (soFar: string) => void): (chunk: string) => void {
  let raw = "";
  let start = -1;
  return (chunk) => {
    raw += chunk;
    if (start < 0) {
      const m = TEXT_START.exec(raw);
      if (!m) return;
      start = m[0].length;
    }
    let end = -1;
    for (let i = start; i < raw.length; i++) {
      if (raw[i] === "\\") i++;
      else if (raw[i] === '"') {
        end = i;
        break;
      }
    }
    if (end < 0) {
      end = raw.length;
      const bs = raw.lastIndexOf("\\");
      if (bs >= start && end - bs < 6) end = bs;
    }
    if (end <= start) return;
    try {
      onText(JSON.parse(`"${raw.slice(start, end)}"`) as string);
    } catch {
      // A split \u escape; the next chunk completes it.
    }
  };
}

/** [Name](id) links become [[id]]Name[[/]] for the screen, and only for ids the admin's directory holds. */
function linkify(text: string, ctx: Ctx): { text: string; links: Record<string, string>; linked: Name[] } {
  const links: Record<string, string> = {};
  const linked = new Map<string, Name>();
  const range = ctx.results.find((r) => r.card)?.range ?? ctx.results[0]?.range ?? { from: mondayOf(localDate(ctx.now, ctx.dir.org.policy.timeZone)), to: mondayOf(localDate(ctx.now, ctx.dir.org.policy.timeZone)) };
  const href = (n: Name) =>
    n.kind === "person" ? personHref(n.id, { from: range.from, to: range.to })
    : n.kind === "client" ? clientHref(ctx.dir, n.id)
    : n.kind === "project" ? `/clients?project=${n.id}`
    : overviewHref({ from: range.from, to: range.to }, { team: n.id });
  const out = text.replace(/\[([^\]\n]{1,160})\]\(([\w-]+)\)/g, (_m, label: string, id: string) => {
    const n = ctx.names.byAlias.get(id);
    if (!n) return label;
    links[id] ??= href(n);
    linked.set(id, n);
    return `[[${id}]]${label}[[/]]`;
  });
  return { text: out, links, linked: [...linked.values()] };
}

function finish(raw: string, ctx: Ctx): Answer {
  let parsed: { text?: unknown; card?: unknown; sources?: unknown };
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new AskFailure("Claude’s answer didn’t come through cleanly. Try again.");
  }
  if (typeof parsed?.text !== "string" || !parsed.text.trim()) throw new AskFailure("Claude’s answer didn’t come through cleanly. Try again.");
  const { text, links } = linkify(parsed.text, ctx);
  const cited = new Set(Array.isArray(parsed.sources) ? parsed.sources.filter((s): s is string => typeof s === "string") : []);
  const seen = new Set<string>();
  const sources = ctx.results.filter((r) => cited.has(r.ref)).map((r) => r.view).filter((v) => !seen.has(v.href) && (seen.add(v.href), true));
  const cardRef = typeof parsed.card === "string" && cited.has(parsed.card) ? parsed.card : null;
  const card = cardRef ? (ctx.results.find((r) => r.ref === cardRef)?.card ?? null) : null;
  return { text, links, card, sources };
}

export async function answerAsk(opts: {
  session: Session;
  question: string;
  earlier?: Earlier[];
  model: AskModel;
  db?: Db;
  onText?: (text: string) => void;
  signal?: AbortSignal;
}): Promise<AskOutput> {
  const { session, question, model } = opts;
  const dir = await getDirectory(session, opts.db);
  const ctx: Ctx = { session, db: opts.db, dir, names: names(dir), now: Date.now(), results: [] };
  const messages: Anthropic.MessageParam[] = [];
  for (const e of (opts.earlier ?? []).slice(-4)) {
    messages.push({ role: "user", content: e.question.slice(0, 500) });
    messages.push({ role: "assistant", content: e.answer.slice(0, 2000) });
  }
  messages.push({ role: "user", content: question });
  let inputTokens = 0;
  let outputTokens = 0;
  const usage = () => ({ model: ASK_MODEL, inputTokens, outputTokens, costMicroUsd: inputTokens * ASK_RATE.input + outputTokens * ASK_RATE.output });
  const emit = streamText(opts.onText ?? (() => {}));
  const audit = (answered: boolean) => recordAsk(session, question.slice(0, 500), answered, usage(), opts.db).catch((e) => console.error("ask.asked audit failed", e));
  try {
    for (let round = 0; round < MAX_ROUNDS; round++) {
      const turn = await model.turn({ system: system(dir, ctx.now), tools: TOOLS, messages, schema: ANSWER_SCHEMA }, emit, opts.signal);
      inputTokens += turn.inputTokens;
      outputTokens += turn.outputTokens;
      if (!turn.calls.length) {
        const answer = finish(turn.text, ctx);
        await audit(true);
        return { kind: "answer", answer };
      }
      messages.push({ role: "assistant", content: turn.content });
      const results: Anthropic.ToolResultBlockParam[] = [];
      for (const call of turn.calls) {
        const r = await runTool(ctx, call.name, call.input);
        results.push({ type: "tool_result", tool_use_id: call.id, content: r.content, is_error: r.isError || undefined });
      }
      messages.push({ role: "user", content: results });
    }
    throw new AskFailure("That took too many looks at the record. Try a narrower question.");
  } catch (e) {
    if (!(e instanceof AskFailure) && !(e instanceof AccessError)) console.error(e);
    await audit(false);
    const message = e instanceof AskFailure ? e.message : "Couldn’t answer: Daylens didn’t answer. Try again.";
    return { kind: "failed", message };
  }
}
