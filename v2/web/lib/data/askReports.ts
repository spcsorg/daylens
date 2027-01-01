import { addDays } from "../domain/time";
import { hrs, roundHours } from "../format";
import type { ReportClient, Reports } from "./reports";

type Topic = "hours" | "billable" | "people" | "client" | "projects" | "unattributed" | "approved";
type Pair = { name: string; seconds: number; previousSeconds: number };
export type Answer = {
  text: string;
  records?: import("../domain/clean-ask").AskResult;
  topic?: Topic;
  client?: ReportClient;
  metric?: Pair;
  rows?: Pair[];
  dimension?: "Clients" | "People" | "Projects" | "Apps";
  personId?: string;
  evidence?: { range: "week" | "month"; from: string; people: { id: string; name: string; seconds: number }[] };
  detail?: string;
  comparison?: boolean;
};

/** Last week's side of every comparison: the same days while this week is under way. */
const lastWeek = (data: Reports) => data.previousThrough < addDays(data.previousWeekStart, 6) ? "at this point last week" : "last week";

function describe(client: ReportClient, last: string): Answer {
  const change = client.seconds - client.previousSeconds;
  const moved = roundHours(Math.abs(change)) !== 0;
  const project = client.projects[0];
  const names = client.contributors.filter((p) => p.seconds > 0).slice(0, 2).map((p) => `${p.name} (${hrs(p.seconds)})`);
  const details = [moved
    ? `${client.name}, ${change > 0 ? "up" : "down"} ${hrs(Math.abs(change))} to ${hrs(client.seconds)} from ${hrs(client.previousSeconds)} ${last}.`
    : `${client.name} accounted for ${hrs(client.seconds)} in both weeks.`];
  if (project?.seconds) details.push(`${project.name} accounted for ${hrs(project.seconds)}.`);
  if (names.length) details.push(`${names.join(" and ")} logged the most time for this client.`);
  return { text: details.join(" "), client, topic: "client", metric: client, rows: client.contributors, dimension: "People" };
}

function projects(client: ReportClient): Answer {
  const text = client.projects.length ? `Projects with time recorded for ${client.name}. Direct client time is excluded.` : `No project hours were recorded for ${client.name}.`;
  return { text, client, topic: "projects", dimension: "Projects", rows: client.projects, comparison: true };
}

function aboutClient(client: ReportClient, q: string, last: string): Answer | undefined {
  if (/^(?:how much time|how many hours) did (?:we|the team) (?:spend|work|log) (?:on|for|with) (?:it|that|that client)$/.test(q)) return describe(client, last);
  if (/^(?:which projects|show (?:the )?projects|(?:break (?:it |that )?down )?by project)(?: (?:for|of|on) (?:it|that|that client))?$/.test(q)) return projects(client);
  if (/^(who (?:worked on|contributed to) (?:it|that|that client)|show (?:the )?contributors|by person)$/.test(q)) {
    return { ...describe(client, last), comparison: true, text: `People who recorded time for ${client.name} in either week.` };
  }
}

function namedHours(data: Reports, q: string, last: string): Answer | undefined {
  const exact = <T extends { name: string }>(items: T[], name: string) => {
    const found = items.filter((item) => item.name.toLowerCase() === name);
    if (found.length === 1) return found[0];
  };
  const detail = (metric: Pair): Answer => ({
    detail: q, metric, comparison: true,
    text: `${metric.name} accounted for ${hrs(metric.seconds)} this week and ${hrs(metric.previousSeconds)} ${last}.`,
  });
  const app = /^(?:how much time|how many hours) did (?:we|the team) (?:spend|work) in (.+)$/.exec(q);
  if (app) {
    const found = exact(data.apps, app[1]!);
    if (found) return detail(found);
  }
  const person = /^how (?:many hours|much time) did (.+?) (?:work|record|log|spend)(?: (?:on|for|with) (.+))?$/.exec(q);
  if (person) {
    const who = exact(data.people, person[1]!);
    if (!who) return;
    if (!person[2]) return { ...detail(who), personId: who.id };
    const client = exact(data.clients.filter((c) => c.id), person[2]);
    const contribution = client?.contributors.find((c) => c.id === who.id);
    if (client && contribution) return {
      ...detail({ ...contribution, name: `${who.name} on ${client.name}` }), personId: who.id,
    };
  }
  if (/^(?:hours by app|which app (?:did we use (?:the )?most|had (?:the )?most (?:time|hours)))$/.test(q)) {
    const top = data.apps[0];
    return {
      detail: q, dimension: "Apps", rows: data.apps, comparison: true,
      text: top?.seconds ? `${top.name} had the most recorded time this week at ${hrs(top.seconds)}.` : "No apps were recorded this week.",
    };
  }
}

/** Answers only the questions this filtered, two-week report can substantiate. */
export function askReports(data: Reports, question: string, prior?: Answer): Answer {
  const q = question.toLowerCase().trim().replace(/[?.!]+$/, "").replace(/\s+/g, " ").replace(/ this week$/, "");
  const { current, previous, people } = data;
  const last = lastWeek(data);
  const clients = data.clients.filter((c) => c.id);
  // Resolve the subject again in the current scope. Never carry totals or names between filtered reports.
  const subject = prior?.client && clients.find(c => c.id === prior.client?.id);
  const comparison = /^(?:and )?(?:compare(?: (?:it|that|them|those|this))?(?: (?:to|with|against|vs))?|what about|how about|vs|how (?:does|did) (?:that|it|this) compare (?:to|with)) (?:last|the previous) week$/.test(q);
  const detail = namedHours(data, comparison && prior?.detail ? prior.detail : q, last);
  if (detail) return detail;
  if (comparison && prior?.topic && (!prior.client || subject)) {
    const base = subject ? describe(subject, last) : askReports(data, {
      hours: "total hours", billable: "billable", people: "top people", approved: "approvals", unattributed: "unattributed",
      client: "", projects: "",
    }[prior.topic]);
    const currentAnswer = prior.topic === "projects" && subject ? projects(subject) : base;
    const metric = currentAnswer.metric;
    if (!metric) return currentAnswer;
    const delta = metric.seconds - metric.previousSeconds;
    const text = roundHours(Math.abs(delta)) ? `${metric.name} was ${hrs(Math.abs(delta))} ${delta > 0 ? "higher" : "lower"} than ${last}.` : `${metric.name} was the same as ${last}.`;
    return { ...currentAnswer, comparison: true, text };
  }
  // A named client is the same question about "it"; a client called It or That must match case to stay apart from the pronoun.
  const spaced = (s: string) => ` ${s.replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;
  const said = spaced(question.trim());
  const named = clients.filter((c) => {
    const name = spaced(c.name);
    return [" it ", " that "].includes(name.toLowerCase()) ? said.includes(name) : said.toLowerCase().includes(name.toLowerCase());
  }).sort((a, b) => b.name.length - a.name.length)[0];
  const answer = named && aboutClient(named, spaced(q).replace(spaced(named.name).toLowerCase(), " it ").trim(), last);
  if (answer) return answer;
  const followUp = subject && aboutClient(subject, q, last);
  if (followUp) return followUp;
  if (/^(which|what) client (grew|increased|gained|fell|dropped|declined)( by)? (the )?most( hours)?$/.test(q)) {
    const down = /fell|dropped|declined/.test(q);
    const change = (c: ReportClient) => roundHours((c.seconds - c.previousSeconds) * (down ? -1 : 1));
    const best = clients.sort((a, b) => change(b) - change(a))[0];
    if (!best || change(best) <= 0) return { text: `None of the clients recorded ${down ? "fewer hours" : "more hours"} than ${last}.` };
    return describe(best, last);
  }
  if (/^(which|what) client (had|has|recorded|took|logged) (the )?most (time|hours)$/.test(q)) {
    return clients[0]?.seconds ? describe(clients[0], last) : { text: "No client hours were recorded this week." };
  }
  if (/^(who (worked|recorded|logged|had) (the )?most( time| hours)?|top people)$/.test(q)) {
    const top = people.filter((p) => p.seconds > 0).slice(0, 3);
    return { topic: "people", rows: top, dimension: "People", comparison: true, text: top.length ? top.map((p) => `${p.name} recorded ${hrs(p.seconds)}, compared with ${hrs(p.previousSeconds)} ${last}.`).join(" ") : "No one recorded time this week." };
  }
  if (/^(how much (time )?was billable|what (percentage|share) (of (our )?(time|hours) )?was billable|billable( hours| share)?)$/.test(q)) {
    const share = (s: typeof current) => s.seconds ? `${Math.round(100 * s.billableSeconds / s.seconds)}% (${hrs(s.billableSeconds)})` : "no recorded time";
    return { topic: "billable", metric: { name: "Billable time", seconds: current.billableSeconds, previousSeconds: previous.billableSeconds },
      rows: people.map(p => ({ name: p.name, seconds: p.billableSeconds, previousSeconds: p.previousBillableSeconds })).filter(p => p.seconds || p.previousSeconds).sort((a, b) => b.seconds - a.seconds), dimension: "People",
      text: `Billable time was ${share(current)} this week, compared with ${share(previous)} ${last}.` };
  }
  if (/^(how many (weeks|timesheets) (are|were) approved|weeks approved|approvals)$/.test(q)) {
    return { topic: "approved", text: `${current.approved} of ${people.length} weeks were approved, compared with ${previous.approved} last week.` };
  }
  if (/^(how much time (is|was) unattributed|how many hours (are|were) unattributed|unattributed( hours| time)?|how much time had no client|(?:time with )?no client( hours| time)?)$/.test(q)) {
    return { topic: "unattributed", metric: { name: "Time with no client", seconds: current.unattributedSeconds, previousSeconds: previous.unattributedSeconds }, text: `${hrs(current.unattributedSeconds)} had no client, compared with ${hrs(previous.unattributedSeconds)} ${last}.` };
  }
  if (/^(how many hours (did (we|the firm|our firm|the team) (record|log|work)|were (recorded|logged))|(?:total |firm )?hours(?: by client)?|hours recorded|(?:break (?:it |that )?down )?by client|show (?:the )?(?:top )?clients)$/.test(q)) {
    return { topic: "hours", metric: { name: "Recorded time", seconds: current.seconds, previousSeconds: previous.seconds },
      rows: data.clients, dimension: "Clients", text: `The team recorded ${hrs(current.seconds)} this week.` };
  }
  return { text: "I can’t answer that from this report. I can compare hours by person, client and app for the two weeks shown. Try a full name or choose a team above." };
}

/** Answers each question in turn, a follow-up from the last answer with a topic, as the Reports screen and its log do. */
export function replayAsk(data: Reports, questions: string[]) {
  let prior: Answer | undefined;
  return questions.map((question) => {
    const answer = askReports(data, question, prior);
    if (answer.topic || answer.detail) prior = answer;
    return { question, answer };
  });
}
