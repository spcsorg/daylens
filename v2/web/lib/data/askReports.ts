import { addDays } from "../domain/time";
import type { ReportClient, Reports } from "./reports";

type Topic = "hours" | "billable" | "people" | "client" | "projects" | "unattributed" | "approved";
type Pair = { name: string; seconds: number; previousSeconds: number };
export type Answer = {
  text: string;
  topic?: Topic;
  client?: ReportClient;
  metric?: Pair;
  rows?: Pair[];
  dimension?: "Clients" | "People" | "Projects";
  comparison?: boolean;
};

function hours(seconds: number) {
  const s = Math.round(seconds);
  const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60;
  return [h && h + "h", m && m + "m", s % 60 && s % 60 + "s"].filter(Boolean).join(" ") || "0h";
}

/** Last week's side of every comparison: the same days while this week is under way. */
const lastWeek = (data: Reports) => data.previousThrough < addDays(data.previousWeekStart, 6) ? "at this point last week" : "last week";

function describe(client: ReportClient, last: string): Answer {
  const change = client.seconds - client.previousSeconds;
  const project = client.projects[0];
  const names = client.contributors.filter((p) => p.seconds > 0).slice(0, 2).map((p) => `${p.name} (${hours(p.seconds)})`);
  const details = [change
    ? `${client.name}, ${change > 0 ? "up" : "down"} ${hours(Math.abs(change))} to ${hours(client.seconds)} from ${hours(client.previousSeconds)} ${last}.`
    : `${client.name} accounted for ${hours(client.seconds)} in both weeks.`];
  if (project?.seconds) details.push(`${project.name} accounted for ${hours(project.seconds)}.`);
  if (names.length) details.push(`${names.join(" and ")} logged the most time for this client.`);
  return { text: details.join(" "), client, topic: "client", metric: client, rows: client.contributors, dimension: "People" };
}

function projects(client: ReportClient): Answer {
  const text = client.projects.length ? `Projects with time recorded for ${client.name}. Direct client time is excluded.` : `No project hours were recorded for ${client.name}.`;
  return { text, client, topic: "projects", dimension: "Projects", rows: client.projects, comparison: true };
}

function aboutClient(client: ReportClient, q: string, last: string): Answer | undefined {
  if (/^(?:which projects|show (?:the )?projects|(?:break (?:it |that )?down )?by project)(?: (?:for|of|on) (?:it|that|that client))?$/.test(q)) return projects(client);
  if (/^(who (?:worked on|contributed to) (?:it|that|that client)|show (?:the )?contributors|by person)$/.test(q)) {
    return { ...describe(client, last), comparison: true, text: `People who recorded time for ${client.name} in either week.` };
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
  if (comparison && prior?.topic && (!prior.client || subject)) {
    const base = subject ? describe(subject, last) : askReports(data, {
      hours: "total hours", billable: "billable", people: "top people", approved: "approvals", unattributed: "unattributed",
      client: "", projects: "",
    }[prior.topic]);
    const currentAnswer = prior.topic === "projects" && subject ? projects(subject) : base;
    const metric = currentAnswer.metric;
    if (!metric) return currentAnswer;
    const delta = metric.seconds - metric.previousSeconds;
    const text = delta ? `${metric.name} was ${hours(Math.abs(delta))} ${delta > 0 ? "higher" : "lower"} than ${last}.` : `${metric.name} was the same as ${last}.`;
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
    const change = (c: ReportClient) => (c.seconds - c.previousSeconds) * (down ? -1 : 1);
    const best = clients.sort((a, b) => change(b) - change(a))[0];
    if (!best || change(best) <= 0) return { text: `None of the clients recorded ${down ? "fewer" : "more"} hours than ${last}.` };
    return describe(best, last);
  }
  if (/^(which|what) client (had|has|recorded|took|logged) (the )?most (time|hours)$/.test(q)) {
    return clients[0]?.seconds ? describe(clients[0], last) : { text: "No client hours were recorded this week." };
  }
  if (/^(who (worked|recorded|logged|had) (the )?most( time| hours)?|top people)$/.test(q)) {
    const top = people.filter((p) => p.seconds > 0).slice(0, 3);
    return { topic: "people", rows: top, dimension: "People", comparison: true, text: top.length ? top.map((p) => `${p.name} recorded ${hours(p.seconds)}, compared with ${hours(p.previousSeconds)} ${last}.`).join(" ") : "No one recorded time this week." };
  }
  if (/^(how much (time )?was billable|what (percentage|share) (of (our )?(time|hours) )?was billable|billable( hours| share)?)$/.test(q)) {
    const share = (s: typeof current) => s.seconds ? `${Math.round(100 * s.billableSeconds / s.seconds)}% (${hours(s.billableSeconds)})` : "no recorded time";
    return { topic: "billable", metric: { name: "Billable time", seconds: current.billableSeconds, previousSeconds: previous.billableSeconds },
      rows: people.map(p => ({ name: p.name, seconds: p.billableSeconds, previousSeconds: p.previousBillableSeconds })).filter(p => p.seconds || p.previousSeconds).sort((a, b) => b.seconds - a.seconds), dimension: "People",
      text: `Billable time was ${share(current)} this week, compared with ${share(previous)} ${last}.` };
  }
  if (/^(how many (weeks|timesheets) (are|were) approved|weeks approved|approvals)$/.test(q)) {
    return { topic: "approved", text: `${current.approved} of ${people.length} weeks were approved, compared with ${previous.approved} last week.` };
  }
  if (/^(how much time (is|was) unattributed|how many hours (are|were) unattributed|unattributed( hours| time)?|how much time had no client|(?:time with )?no client( hours| time)?)$/.test(q)) {
    return { topic: "unattributed", metric: { name: "Time with no client", seconds: current.unattributedSeconds, previousSeconds: previous.unattributedSeconds }, text: `${hours(current.unattributedSeconds)} had no client, compared with ${hours(previous.unattributedSeconds)} ${last}.` };
  }
  if (/^(how many hours (did (we|the firm|our firm|the team) (record|log|work)|were (recorded|logged))|(?:total |firm )?hours(?: by client)?|hours recorded|(?:break (?:it |that )?down )?by client|show (?:the )?(?:top )?clients)$/.test(q)) {
    return { topic: "hours", metric: { name: "Recorded time", seconds: current.seconds, previousSeconds: previous.seconds },
      rows: data.clients, dimension: "Clients", text: `The team recorded ${hours(current.seconds)} this week.` };
  }
  return { text: "I can’t answer that from this report. I can compare hours, clients, top people, billable time, approved weeks and time with no client for the two weeks shown." };
}

/** Answers each question in turn, a follow-up from the last answer with a topic, as the Reports screen and its log do. */
export function replayAsk(data: Reports, questions: string[]) {
  let prior: Answer | undefined;
  return questions.map((question) => {
    const answer = askReports(data, question, prior);
    if (answer.topic) prior = answer;
    return { question, answer };
  });
}
