import { sql } from "drizzle-orm";
import type { Tx } from "../db/client";
import { workOnce } from "../db/store";
import type { Tables } from "../domain/model";
import { addDays, dayStart, mondayOf } from "../domain/time";
import { dayRange, hrs } from "../format";
import { period } from "../period";
import { membersInScope, type Access } from "./access";
import type { Answer } from "./askReports";

type Filters = { teamId?: string; clientId?: string };
const mail = ["outlook", "microsoft outlook", "mail", "apple mail", "thunderbird", "gmail"];

/** Questions needing a different period or a narrower scope than the open report. */
export function evidenceQuestion(question: string) {
  const q = question.trim().toLowerCase().replace(/[?.!]+$/, "").replace(/\s+/g, " ");
  const client = /^who (?:worked on|contributed to) (.+?) (last month|this month|last week)$/.exec(q);
  if (client) return { client: client[1]!, when: client[2]! };
  const app = /^how (?:much time|many hours) did (?:the )?(.+?) team (?:work|spend) in (.+?)(?: (this week|last week|this month|last month))?$/.exec(q);
  if (app) return { team: app[1]!, app: app[2]!, when: app[3] ?? "this week" };
}

export async function reportEvidence(tx: Tx, t: Tables, access: Access, filters: Filters, now: string, week: string,
  query: NonNullable<ReturnType<typeof evidenceQuestion>>): Promise<Answer> {
  const missing = { text: "I can’t answer that from the selected teams and clients. Check the name or adjust the filters." };
  const { org, teamIds } = access;
  const { timeZone } = org.policy;
  const teams = t.teams.filter(team => (!teamIds || teamIds.includes(team.id)) && (!filters.teamId || filters.teamId === team.id)
    && team.name.toLowerCase() === query.team);
  const clients = t.clients.filter(c => (!filters.clientId || filters.clientId === c.id) && c.name.toLowerCase() === query.client);
  if ((query.team && teams.length !== 1) || (query.client && clients.length !== 1)) return missing;
  const members = membersInScope(t, access, teams[0]?.id ?? filters.teamId, true);
  const client = clients[0]?.id ?? filters.clientId;
  const only = [];
  if (client === "unattributed") only.push(sql`b.client_id is null and b.project_id is null`);
  else if (client) {
    if (!t.clients.some(c => c.id === client)) return missing;
    only.push(sql`((b.project_id is null and b.client_id = ${client}) or b.project_id in (select id from projects where client_id = ${client}))`);
  }
  const email = query.app === "email" || query.app === "e-mail";
  if (query.app) only.push(sql`lower(b.app) in ${email ? mail : [query.app]}`);
  const range = query.when.endsWith("month") ? "month" : "week";
  const anchor = week === mondayOf(now) ? now : week;
  const current = period(range, anchor, now);
  const { from, to } = query.when.startsWith("last") ? period(range, current.earlier, now) : current;
  const start = dayStart(from, timeZone), end = dayStart(addDays(to, 1), timeZone);
  const names = new Map(members.map(m => [m.id, m.name]));
  const { rows } = members.length ? await tx.execute<{ id: string; seconds: number }>(sql`
    select member_id as id,
      sum(extract(epoch from least(finish, ${new Date(end).toISOString()}::timestamptz) -
        greatest(beginning, ${new Date(start).toISOString()}::timestamptz)))::float8 as seconds
    from (${workOnce(org.id, [...names.keys()], start, end, sql.join(only, sql` and `))}) w
    where beginning < ${new Date(end).toISOString()}::timestamptz and finish > ${new Date(start).toISOString()}::timestamptz
    group by member_id order by seconds desc, member_id`) : { rows: [] };
  const total = rows.reduce((n, r) => n + r.seconds, 0);
  const subject = query.client ? `for ${clients[0]!.name}` : `in ${email ? "email apps" : query.app} on the ${teams[0]!.name} team`;
  const people = rows.map(row => ({ ...row, name: names.get(row.id)! }));
  const count = people.length === 1 ? people[0]!.name : `${people.length} people`;
  const text = people.length ? `${count} recorded ${hrs(total)} ${subject}.` : `No time was recorded ${subject}.`;
  return {
    text: `${text} ${dayRange(from, to)}.${email ? " This counts named mail apps only. Browser tabs are excluded." : ""}`,
    evidence: { range, from, people },
  };
}
