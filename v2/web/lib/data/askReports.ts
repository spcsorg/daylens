import type { ReportClient, Reports } from "./reports";

type Answer = { text: string; client?: ReportClient };

function hours(seconds: number) {
  const s = Math.round(seconds);
  const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60;
  return [h && h + "h", m && m + "m", s % 60 && s % 60 + "s"].filter(Boolean).join(" ") || "0h";
}

function describe(client: ReportClient): Answer {
  const change = client.seconds - client.previousSeconds;
  const project = client.projects[0];
  const names = client.contributors.filter((p) => p.seconds > 0).slice(0, 2).map((p) => `${p.name} (${hours(p.seconds)})`);
  const details = [change
    ? `${client.name}, ${change > 0 ? "up" : "down"} ${hours(Math.abs(change))} to ${hours(client.seconds)} from ${hours(client.previousSeconds)} last week.`
    : `${client.name} accounted for ${hours(client.seconds)} in both weeks.`];
  if (project?.seconds) details.push(`${project.name} accounted for ${hours(project.seconds)}.`);
  if (names.length) details.push(`${names.join(" and ")} logged the most time for this client.`);
  return { text: details.join(" "), client };
}

/** Answers only the questions this filtered, two-week report can substantiate. */
export function askReports(data: Reports, question: string): Answer {
  const q = question.toLowerCase().trim().replace(/[?.!]+$/, "").replace(/\s+/g, " ").replace(/ this week$/, "");
  const { current, previous, people } = data;
  const clients = data.clients.filter((c) => c.id && !c.internal);
  if (/^(which|what) client (grew|increased|gained|fell|dropped|declined)( by)? (the )?most( hours)?$/.test(q)) {
    const down = /fell|dropped|declined/.test(q);
    const change = (c: ReportClient) => (c.seconds - c.previousSeconds) * (down ? -1 : 1);
    const best = clients.sort((a, b) => change(b) - change(a))[0];
    if (!best || change(best) <= 0) return { text: `No client recorded ${down ? "fewer" : "more"} hours than last week.` };
    return describe(best);
  }
  if (/^(which|what) client (had|has|recorded|took|logged) (the )?most (time|hours)$/.test(q)) {
    return clients[0]?.seconds ? describe(clients[0]) : { text: "No client hours were recorded this week." };
  }
  if (/^(who (worked|recorded|logged|had) (the )?most( time| hours)?|top people)$/.test(q)) {
    const top = people.filter((p) => p.seconds > 0).slice(0, 3);
    return { text: top.length ? top.map((p) => `${p.name} recorded ${hours(p.seconds)}, compared with ${hours(p.previousSeconds)} last week.`).join(" ") : "No one recorded time this week." };
  }
  if (/^(how much (time )?was billable|what (percentage|share) (of (our )?(time|hours) )?was billable|billable( hours| share)?)$/.test(q)) {
    const share = (s: typeof current) => s.seconds ? `${Math.round(100 * s.billableSeconds / s.seconds)}% (${hours(s.billableSeconds)})` : "no recorded time";
    return { text: `Billable time was ${share(current)} this week, compared with ${share(previous)} last week.` };
  }
  if (/^(how many (weeks|timesheets) (are|were) approved|weeks approved|approvals)$/.test(q)) {
    return { text: `${current.approved} of ${people.length} weeks were approved, compared with ${previous.approved} last week.` };
  }
  if (/^(how much time (is|was) unattributed|how many hours (are|were) unattributed|unattributed( hours| time)?)$/.test(q)) {
    return { text: `${hours(current.unattributedSeconds)} was unattributed, compared with ${hours(previous.unattributedSeconds)} last week.` };
  }
  if (/^(how many hours (did we (record|log|work)|were (recorded|logged))|total hours|hours recorded)$/.test(q)) {
    return { text: `The team recorded ${hours(current.seconds)}, compared with ${hours(previous.seconds)} last week.` };
  }
  return { text: "I can’t answer that from this report. I can compare hours, clients, top people, billable time, approved weeks and unattributed time for the two weeks shown." };
}
