import type { Setup, SetupClient, SetupPerson } from "../data/setup";
import { ROLES } from "./roles";

/** Turns a pasted or uploaded list into rows for someone to check. It runs in the browser, and nothing here saves anything. */

export const CODE = /^[A-Z0-9][A-Z0-9._-]{0,31}$/;
export const NAME_MOST = 120;

/** One table of cells: what a box holds, or one sheet of a file. Lines go to its team unless they name another. */
export type Sheet = { teamId: string | null; rows: string[][] };
/**
 * `made` is a code Daylens made up. `here` is a client the firm already has, getting the projects and teams the list adds.
 * `unknownTeam` is what the list called a team the firm doesn't have.
 */
export type DraftClient = SetupClient & { made?: boolean; here?: boolean; unknownTeam?: string };
export type DraftPerson = SetupPerson & { unknownTeam?: string };
export type Problem = { field: "name" | "code" | "email" | "team"; text: string };
type Team = { id: string; name: string };

export const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

const amount = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
/** Why a team can't be removed yet, or null when nobody and nothing is in it. */
export function teamInUse({ name, people, clients }: { name: string; people: number; clients: number }) {
  const what = [people && amount(people, "person", "people"), clients && amount(clients, "client", "clients")].filter(Boolean).join(" and ");
  return what ? `${name} still has ${what}.` : null;
}

const tidy = (cell: unknown) => String(cell ?? "").normalize("NFC").replace(/\s+/g, " ").replace(/[\p{Cc}\p{Cf}]/gu, "").trim();
const filled = (rows: unknown[][]) => rows.map((row) => row.map(tidy)).filter((row) => row.some(Boolean));

let made = 0;
const newId = () => `new-${++made}`;

/** Splits text copied from a sheet, a CSV file or an email into cells. */
export function cells(text: string): string[][] {
  const lines = text.replace(/\r\n?/g, "\n");
  const count = (mark: string) => lines.split(mark).length;
  const mark = lines.includes("\t") ? "\t" : count(";") > count(",") ? ";" : ",";
  const rows = [[""]];
  let quoted = false;
  for (let i = 0; i < lines.length; i++) {
    const c = lines[i]!;
    const row = rows.at(-1)!;
    const at = row.length - 1;
    if (quoted && c === '"' && lines[i + 1] === '"') row[at] += lines[i++]!;
    else if (quoted && c === '"') quoted = false;
    else if (quoted) row[at] += c;
    else if (c === '"' && !row[at]!.trim()) quoted = true;
    else if (c === mark) row.push("");
    else if (c === "\n") rows.push([""]);
    else row[at] += c;
  }
  // A quote that never closes is only a quote.
  return quoted ? cells(lines.replaceAll('"', "")) : filled(rows);
}

/** Reads an Excel or text file where it is: the file itself never leaves the computer. */
export async function readFile(file: File, teams: Team[]): Promise<Sheet[]> {
  if (/\.xlsx$/i.test(file.name)) {
    const { default: read } = await import("read-excel-file/web-worker");
    return (await read(file)).map(({ sheet, data }) => ({ teamId: teamNamed(teams, sheet), rows: filled(data) }));
  }
  if (!/\.(csv|tsv|txt)$/i.test(file.name)) throw new Error("Not a list we can read");
  const bytes = await file.arrayBuffer();
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    text = new TextDecoder("windows-1252").decode(bytes);
  }
  if (text.includes("\0")) throw new Error("Not text");
  return [{ teamId: null, rows: cells(text) }];
}

const teamNamed = (teams: Team[], name: string) => teams.find((t) => same(t.name, name.trim()))?.id ?? null;

const TEAM = /^(team|department|unit)s?$/i;
const CLIENT = {
  name: /^((client|customer|company|account)s?( names?)?|names?)$/i,
  project: /^(project|engagement|job)s?( names?)?$/i,
  code: /^((client|customer) )?(code|id|ref|reference)$/i,
  team: TEAM,
  billable: /^billable\??$/i,
  private: /^(private|confidential)\??$/i,
};
const PERSON = {
  email: /^((work|company) )?e-?mail( address)?$/i,
  name: /^((full|employee) )?names?$|^(employee|person)$/i,
  first: /^(first|given) names?$/i,
  last: /^((last|family) names?|surname)$/i,
  role: /^role$/i,
  team: TEAM,
};

/** Finds the row of column titles, if there is one: it names the first column of the kind and is near the top. */
function titled<K extends string>(rows: string[][], titles: Record<K, RegExp>) {
  const kinds = Object.keys(titles) as K[];
  const found = rows.slice(0, 10).map((row, i) => ({ i, at: Object.fromEntries(kinds.map((k) => [k, row.findIndex((x) => titles[k].test(x))])) as Record<K, number> }));
  const score = (at: Record<K, number>) => (at[kinds[0]!] < 0 ? 0 : kinds.filter((k) => at[k] >= 0).length);
  const best = found.reduce<(typeof found)[number] | undefined>((a, b) => (score(b.at) > (a ? score(a.at) : 0) ? b : a), undefined);
  return best && { body: rows.slice(best.i + 1), has: (key: K) => best.at[key] >= 0, read: (row: string[], key: K) => (best.at[key] < 0 ? "" : row[best.at[key]] ?? "") };
}

/** A file's other sheets are often notes, so when some have titles or a team's name, only those are read. */
function lists(sheets: Sheet[], titles: Record<string, RegExp>) {
  const sure = sheets.filter((x) => x.teamId || titled(x.rows, titles));
  return sure.length ? sure : sheets.filter((x) => x.rows.length).slice(0, 1);
}

/**
 * Every line of the lists, with the team it falls under. A line that is only a team's name is a heading. Where the list has a column for
 * the client, it could also be a client called that, so it's a heading only when the list starts with one and has no column for teams.
 */
function* linesOf<K extends string>(sheets: Sheet[], titles: Record<K, RegExp>, teams: Team[]) {
  for (const sheet of lists(sheets, titles)) {
    const table = titled(sheet.rows, titles);
    let teamId = sheet.teamId;
    const lone = (row: string[] = []) => {
      const words = row.filter(Boolean);
      return words.length === 1 ? teamNamed(teams, words[0]!) : null;
    };
    const [main] = Object.keys(titles) as K[];
    const sections = !table || (!table.has("team" as K) && !!lone(table.body[0]));
    for (const row of table?.body ?? sheet.rows) {
      const heading = sections || !table.read(row, main!) ? lone(row) : null;
      if (heading) teamId = heading;
      else yield { row, teamId, inTeam: !!sheet.teamId, read: table && ((key: K) => table.read(row, key)) };
    }
  }
}

const bare = (name: string) => name.replace(/^([•·▪◦*–-]|\d{1,3}[.)])\s+/, "");
const ENDING = /^(ltd|limited|inc|llc|llp|plc|gmbh|sarl|sa|co|corp)\.?$/i;
/** Puts back a company's ending that the comma cut off, as in "Hollin Estates, Ltd". */
const withEndings = (row: string[]) => row.reduce<string[]>((out, x) => (out.length && ENDING.test(x) ? [...out.slice(0, -1), `${out.at(-1)}, ${x}`] : [...out, x]), []);

/** What a yes or no column says, or null when it's empty or says there's nothing to say. Any other word is a yes, so an odd one never makes a client public. */
const flag = (cell: string) => (/^(|n\/?a|none|unknown|tbc|tbd|[-–—?.]+)$/i.test(cell) ? null : !/^(no?|false|0|public|open)$/i.test(cell));

/** Up to three letters of the name and a number, so it's never a word. */
export function madeCode(name: string, taken: string[]) {
  const letters = name.normalize("NFKD").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 3) || "C";
  const used = new Set(taken.map((x) => x.toUpperCase()));
  for (let n = 1; ; n++) {
    const code = `${letters}${n}`;
    if (!used.has(code)) return code;
  }
}

export type FirmClients = Pick<Setup, "clients"> & { archived: { name: string; code: string; private?: boolean; billable?: boolean }[]; teams: Team[] };
const spaced = (s: string) => s.replace(/\s+/g, " ").trim();

/** Whether this is the project's name here or in Odoo, whose spacing nobody types the same way. */
export const goesBy = (p: { name: string; odooName?: string | null }, name: string) => same(p.name, name) || (!!p.odooName && same(spaced(p.odooName), spaced(name)));

/** The projects a name means: the ones called that here, or else the ones Odoo calls that. */
export function projectsCalled<P extends { name: string; odooName?: string | null }>(projects: P[], name: string) {
  const here = projects.filter((p) => same(p.name, name));
  return here.length ? here : projects.filter((p) => goesBy(p, name));
}

/** Whether a search finds this client: by its name or code, or a project's name, code or name in Odoo. */
export const findsClient = (q: string, c: { name: string; code: string; projects: { name: string; code?: string; odooName?: string }[] }) =>
  [c.name, c.code, ...c.projects.flatMap((p) => [p.name, p.code ?? "", p.odooName ?? ""])].some((x) => spaced(x).toLowerCase().includes(spaced(q).toLowerCase()));

/** Codes nothing new can take. A client that was removed and is on the list again takes its own back. */
export const codesTaken = ({ clients, archived }: FirmClients, rows: DraftClient[], name = "") =>
  [...clients, ...archived.filter((x) => !same(x.name, name)), ...rows].map((x) => x.code).filter(Boolean);

/**
 * Adds what the lists say to the rows already waiting. A client on several lines becomes one, with every team and project. A line with
 * another code or privacy than the client it names stays a row of its own, and clientProblems holds them both until someone settles it.
 */
export function clientsFrom(sheets: Sheet[], firm: FirmClients, have: DraftClient[] = []) {
  const rows = have.map((c) => ({ ...c, teamIds: [...c.teamIds], projects: [...c.projects] }));
  const here = new Set<string>();
  let found = 0;
  for (const { row: line, teamId, inTeam, read } of linesOf(sheets, CLIENT, firm.teams)) {
    const [first = "", ...rest] = withEndings(line);
    const name = bare(read ? read("name") : first);
    // In a team's own box the cells after the name are all projects, even one called Audit.
    const called = read ? read("team") : (!inTeam && rest.find((x) => teamNamed(firm.teams, x))) || "";
    const team = called ? teamNamed(firm.teams, called) : teamId;
    const unknownTeam = called && !team && firm.teams.length ? called : undefined;
    const code = read ? read("code").toUpperCase().replace(/\s+/g, "-") : "";
    const hidden = read ? flag(read("private")) : null;
    const clashes = (c: DraftClient) => (!!code && !!c.code && !c.made && !same(c.code, code)) || (hidden !== null && hidden !== c.private);
    const projects = (read ? [read("project")] : rest.filter((x) => inTeam || !teamNamed(firm.teams, x))).filter(Boolean);
    if (!name && !projects.length && !code) continue;
    found++;
    const known = firm.clients.find((c) => same(c.name, name) && !clashes(c));
    let row = rows.find((c) => name && same(c.name, name) && !clashes(c));
    const isNew = (project: string) => ![...(known?.projects ?? []), ...(row?.projects ?? [])].some((x) => goesBy(x, project));
    if (!row) {
      if (known && !unknownTeam && (!team || known.teamIds.includes(team)) && !projects.some(isNew)) {
        here.add(known.id);
        continue;
      }
      const before = firm.archived.find((x) => same(x.name, name));
      row = known
        ? { ...known, id: newId(), here: true, teamIds: [...known.teamIds], projects: [] }
        : {
            id: newId(), name, code, own: false, teamIds: [], projects: [],
            // A removed client comes back as it was, unless the list says otherwise.
            billable: (read && flag(read("billable"))) ?? before?.billable ?? true,
            private: hidden ?? before?.private ?? false,
          };
      rows.push(row);
    }
    if (code && (row.made || !row.code)) Object.assign(row, { code, made: false });
    if (team && !row.teamIds.includes(team)) row.teamIds.push(team);
    row.unknownTeam ??= unknownTeam;
    for (const project of projects) if (isNew(project)) row.projects.push({ id: newId(), name: project });
  }
  for (const c of rows) {
    if (c.code || !c.name) continue;
    const before = firm.archived.find((x) => same(x.name, c.name));
    c.code = before?.code ?? madeCode(c.name, codesTaken(firm, rows));
    c.made = !before;
  }
  return { rows, found, here: here.size };
}

const strange = (team: string) => `“${team}” isn’t one of your teams. Pick one.`;

/** What has to change before a row can be added. */
export function clientProblems(rows: DraftClient[], firm: FirmClients) {
  const problems: Record<string, Problem> = {};
  rows.forEach((c, i) => {
    const before = rows.slice(0, i);
    const say = (field: Problem["field"], text: string) => (problems[c.id] ??= { field, text });
    if (!c.name) say("name", "This line has no client name.");
    if ([c.name, ...c.projects.map((p) => p.name)].some((x) => x.length > NAME_MOST)) say("name", `Keep names under ${NAME_MOST} characters.`);
    if (c.unknownTeam) say("team", strange(c.unknownTeam));
    if (c.here) return;
    const known = firm.clients.find((x) => same(x.name, c.name));
    if (known) say("name", `${c.name} is already here${!same(known.code, c.code) ? `, with the code ${known.code}` : known.private === c.private ? "" : known.private ? ", and it’s private" : ", and it isn’t private"}.`);
    if (c.name && rows.some((x) => x !== c && same(x.name, c.name))) say("name", `${c.name} is on this list twice.`);
    if (!CODE.test(c.code)) say("code", "Use letters, numbers and dashes in the code, up to 32.");
    if (codesTaken(firm, before, c.name).some((x) => same(x, c.code))) say("code", `Two clients have the code ${c.code}. Change one.`);
  });
  return problems;
}

const EMAIL = /[^\s<>()",;]+@[^\s<>()",;]+/;
export const DEACTIVATED_EMAIL = "This person is deactivated. An owner can reactivate them in Settings › Members.";
type FirmPeople = Pick<Setup, "domains" | "emails" | "deactivatedEmails"> & { teams: Team[] };

/** Adds the people the lists name to the rows already waiting. It reads columns, "Name, email, team" lines and addresses copied from an email. */
export function peopleFrom(sheets: Sheet[], firm: FirmPeople, have: DraftPerson[] = []) {
  const rows = [...have];
  let found = 0;
  let here = 0;
  const take = (person: { name: string; email: string; role: string; teamId: string | null; unknownTeam?: string }) => {
    if (!person.name && !person.email) return;
    found++;
    const email = person.email.replace(/^'(.+)'$/, "$1").trim().toLowerCase();
    if (email && firm.emails.includes(email)) {
      here++;
      return;
    }
    const given = ROLES.find((r) => same(r.label, person.role))?.value;
    const { name, teamId, unknownTeam } = person;
    // The same person twice is one row, unless the second line says something else about them.
    if (email && !unknownTeam && rows.some((p) => p.email === email && same(p.name, name) && (!given || given === p.role) && (!teamId || teamId === p.teamId))) return;
    const role = given ?? "staff";
    rows.push({ id: newId(), name, email, role, teamId, approverId: null, managerId: null, leads: leadsFor(role, teamId), approvesAll: role === "admin", unknownTeam });
  };
  for (const { row, teamId, read } of linesOf(sheets, PERSON, firm.teams)) {
    if (read) {
      const name = read("name") || [read("first"), read("last")].filter(Boolean).join(" ");
      const called = read("team");
      const team = called ? teamNamed(firm.teams, called) : teamId;
      take({ name, email: read("email"), role: read("role"), teamId: team, unknownTeam: called && !team && firm.teams.length ? called : undefined });
      continue;
    }
    const withEmail = row.filter((x) => EMAIL.test(x));
    // Several addresses on one line are several people, as an email's "To" copies.
    for (const line of withEmail.length > 1 ? withEmail.map((x) => [x]) : [row]) {
      const email = line.map((x) => x.match(EMAIL)?.[0]).find(Boolean) ?? "";
      const words = line.map((x) => bare(tidy(x.replace(email, "").replace(/[<>()]/g, "")))).filter(Boolean);
      const teamAt = words.findIndex((x) => teamNamed(firm.teams, x));
      const role = words.find((x, i) => i !== teamAt && ROLES.some((r) => same(r.label, x))) ?? "";
      const [name = "", ...rest] = words.filter((x, i) => x !== role && i !== teamAt);
      const inTeam = teamNamed(firm.teams, words[teamAt] ?? "") ?? teamId;
      take({ name, email, role, teamId: inTeam, unknownTeam: inTeam || !firm.teams.length ? undefined : rest.at(-1) });
    }
  }
  return { rows, found, here };
}

export const leadsFor = (role: SetupPerson["role"], teamId: string | null) => (role === "director" && teamId ? [teamId] : []);

/** What has to change before someone can be added. */
export function peopleProblems(rows: DraftPerson[], firm: FirmPeople) {
  const problems: Record<string, Problem> = {};
  rows.forEach((p) => {
    const say = (field: Problem["field"], text: string) => (problems[p.id] ??= { field, text });
    const [, domain = ""] = p.email.split("@");
    if (firm.deactivatedEmails.includes(p.email)) say("email", DEACTIVATED_EMAIL);
    if (!p.name) say("name", "This line has no name.");
    if (p.name.length > NAME_MOST) say("name", `Keep names under ${NAME_MOST} characters.`);
    if (!p.email) say("email", `${p.name} needs a work email.`);
    if (!firm.domains.some((d) => same(d, domain))) say("email", `Use a work email that ends in ${firm.domains.join(" or ")}.`);
    if (firm.emails.includes(p.email)) say("email", "This work email is already here.");
    if (p.email && rows.some((x) => x !== p && x.email === p.email)) say("email", "This work email is on this list twice.");
    if (p.unknownTeam) say("team", strange(p.unknownTeam));
    if (p.role === "director" && !p.teamId) say("team", "Pick their team first.");
  });
  return problems;
}
