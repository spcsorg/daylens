import { duration } from "../format.ts"
import { addDays, mondayOf } from "./time.ts"

export type AskFacts = {
  weekStart?: string
  selectedClient?: string
  today: string
  viewerId: string
  scope: "firm" | "team" | "hr" | "self"
  people: {
    id: string
    name: string
    team: string
    installed: boolean | null
    weekStatus: "missing" | "submitted" | "approved" | "returned" | null
  }[]
  work: {
    automatic?: boolean
    personId: string
    date: string
    seconds: number
    client: string | null
    project: string | null
    task: string | null
    href: string
  }[]
  pending: { label: string, href: string }[]
}

export type AskResult = {
  answer: string
  figures: { label: string, value: string, href: string | null }[]
  sources: { label: string, href: string }[]
  followUps: string[]
}

type Person = AskFacts["people"][number]
type Row = AskFacts["work"][number]
const months = "January February March April May June July August September October November December".split(" ")
const normalize = (s: string) => s.trim().toLowerCase().replace(/[’]/g, "'").replace(/\s+/g, " ")

const clientTime = /^how (?:much time|long|many hours) did (.+?) take(?: (this week|last week|this month|last month|in [a-z]+(?: \d{4})?))?$/
const monthRequest = new RegExp("\\b(?:in|from|between|for) (?:" + months.join("|") + ")\\b", "i")

// Keep weekly report questions in their existing conversation, and limit the work read for client totals.
export function questionRange(question: string, week: string) {
  const q = normalize(question).replace(/[?.]$/, "")
  const took = q.match(clientTime)
  if (took && (!took[2] || took[2].endsWith("week"))) {
    const from = took[2] === "last week" ? addDays(week, -7) : week
    return { from, until: addDays(from, 7) }
  }
  if (took || monthRequest.test(q) || /^which clients (take|took|are taking) more time/.test(q)) return {}
  if (/installed daylens|daylens installed|^who(?:se)? .*?(missing|timesheet|submitted)/.test(q) ||
      /^what('s| is) (pending|waiting for me)|^what needs my attention/.test(q)) return { directory: true }
}

function month(text: string, today: string) {
  const [name, explicit] = text.split(" ")
  const index = months.findIndex(m => m.toLowerCase() === name)
  const year = explicit ?? String(Number(today.slice(0, 4)) - Number(index + 1 > Number(today.slice(5, 7))))
  const key = year + "-" + String(index + 1).padStart(2, "0")
  if (index < 0 || key > today.slice(0, 7)) return
  return { key, label: months[index] + " " + year + (key === today.slice(0, 7) ? " so far" : "") }
}

function installation(p: Person) {
  return p.installed === null ? null : p.installed ? "installed" : "not installed"
}

function selectPeople(name: string, people: Person[], facts: AskFacts) {
  if (!name) return people
  if (/^(i|me|myself)$/.test(name)) return people.filter(p => p.id === facts.viewerId)
  if (facts.scope === "self") return []
  if (name === "my team") {
    const team = people.find(p => p.id === facts.viewerId)?.team
    return team ? people.filter(p => p.team === team) : []
  }
  const team = name.replace(/^(the )?(.+) team$/, "$2").replace(/^team /, "")
  const members = people.filter(p => p.team && normalize(p.team) === team)
  const named = people.filter(p => normalize(p.name) === name)
  if (named.length) return named.length === 1 && !members.length ? named : []
  return members
}

function filterWork(rows: Row[], filter: string) {
  if (!filter) return rows
  const fields = ["client", "project"] as const
  const matches: Row[] = []
  let matched: keyof Row | undefined
  for (const row of rows) {
    for (const field of fields) {
      const name = row[field]
      if (!name) continue
      const key = normalize(name)
      if (key !== filter && field + " " + key !== filter) continue
      const first = matches[0]
      if (first && (matched !== field || first[field] !== name || first.client !== row.client)) return []
      matched = field
      matches.push(row)
    }
  }
  return matches
}

export function answerQuestion(question: string, facts: AskFacts): AskResult {
  const { scope, today, viewerId } = facts
  const denied: AskResult = { answer: "I can’t answer that from the records you can see.", figures: [], sources: [], followUps: [] }
  if (!["firm", "team", "hr", "self"].includes(scope) || !viewerId || question.length > 240) return denied
  const self = scope === "self"
  const hr = scope === "hr"
  const people = facts.people.filter(p => !self || p.id === viewerId)
  const q = normalize(question).replace(/[?.]$/, "")
    .replace(/^who has daylens installed$/, "who has installed daylens")
    .replace(/^whose week is still missing$/, "who is missing this week")
    .replace(/^what('s| is) waiting for me$/, "what is pending for me")
    .replace(/^what did (.+?) do for (.+) in ([a-z]+(?: \d{4})?)$/, "hours for $1 on $2 in $3 by task")
  const status = self ? "What’s my week status?" : "Who is missing this week’s timesheet?"
  const current = months[Number(today.slice(5, 7)) - 1]
  const followUps = [status, `How many hours in ${current}?`].filter(s => normalize(s).slice(0, -1) !== q)
  const page = self ? "/my-week" : hr || scope === "firm" ? "/roster" : "/people"
  const result = (answer: string, figures: AskResult["figures"], label: string, href: string = page): AskResult => ({
    answer, figures, sources: [{ label, href }], followUps,
  })

  function link(path: string) {
    const allowed = self ? ["my-week"] : hr ? ["roster"] : ["my-week", "reports", "timesheets", "team", "people", "clients"]
    const match = path.match(/^\/([a-z-]+)(?:\?date=\d{4}-\d\d-\d\d)?$/)
    return match && allowed.includes(match[1]!) ? path : null
  }

  if (/^what('s| is) pending( for me)?$|^what needs my attention$/.test(q)) {
    if (hr) return denied
    const figures = facts.pending.map(({ label, href }) => ({
      label, value: "Pending", href: link(href),
    }))
    const count = figures.length
    const sources = figures.flatMap(({ label, href }) => href ? [{ label, href }] : [])
    return { answer: count ? `${count} pending ${count === 1 ? "item" : "items"}.` : "Nothing is pending for you.", figures, sources, followUps }
  }

  if (/^(have i installed daylens|what('s| is) my week status|did i submit my timesheet this week)$/.test(q)) {
    const me = people.find(p => p.id === viewerId)
    if (!me) return denied
    const install = q.startsWith("have")
    const value = (install ? installation(me) : me.weekStatus) ?? "unknown"
    if (install) return result(value === "unknown" ? "Installation status is unknown." : `Daylens is ${value}.`, [], "Installation")
    return result(`Your timesheet for this week is ${value}.`, [], "My week", "/my-week")
  }

  const list = q.match(/^who (has(?:n't| not)? installed daylens|has(?:n't| not) (?:submitted|sent) (?:their (?:timesheet|week) )?this week|is missing (?:this week's timesheet|a timesheet this week|this week)|has (?:a returned|an approved|a submitted) timesheet this week)(?: (?:in|on) (.+))?$/)
  if (list && !self) {
    const group = selectPeople(list[2] ?? "", people, facts)
    if (!group.length) return denied
    const ask = list[1]!
    const install = ask.includes("installed")
    const target = install ? (ask.startsWith("has installed") ? "installed" : "not installed")
      : ask.match(/^has an? (returned|approved|submitted)/)?.[1] ?? "missing"
    const read = install ? installation : (p: Person) => p.weekStatus
    const figures = group.filter(p => read(p) === target).map(p => ({ label: p.name, value: target, href: page }))
    const unknown = group.filter(p => read(p) === null).length
    const names = figures.map(f => f.label).join(", ")
    const label = install ? "Daylens installation" : "This week’s timesheets"
    const answer = names ? `${names} (${target}).` : `No one is marked ${target}.`
    return result(answer + (unknown ? ` Status unknown for ${unknown}.` : ""), figures, label)
  }

  const took = q.match(clientTime)
  if (took) {
    if (hr) return denied
    const name = took[1] === "this client" ? facts.selectedClient : took[1]!.replace(/^client /, "")
    if (!name) return { ...denied, answer: "Choose a client or include its full name in your question." }
    const when = took[2] ?? "this week"
    const week = facts.weekStart ?? mondayOf(today)
    const start = when === "last week" ? addDays(week, -7) : week
    const previous = addDays(today.slice(0, 8) + "01", -1)
    const period = when.startsWith("in ") ? month(when.slice(3), today)?.key :
      when.endsWith("month") ? (when === "last month" ? previous : today).slice(0, 7) : undefined
    if (!period && !when.endsWith("week")) return denied
    const end = addDays(start, 6)
    const roster = new Map(people.map(p => [p.id, p.name]))
    const target = normalize(name)
    const rows = facts.work.filter(r => roster.has(r.personId) && /^[\w-]+$/.test(r.personId) && /^\d{4}-\d{2}-\d{2}$/.test(r.date) && r.client && normalize(r.client) === target &&
      r.date <= today && (period ? r.date.startsWith(period + "-") : r.date >= start && r.date <= end))
    if (new Set(rows.map(r => r.client)).size > 1) return denied
    if (!rows.length) return { ...denied, answer: "I can’t find matching hours in the records you can see." }
    const sum = (items: Row[]) => items.reduce((n, r) => n + r.seconds, 0)
    const automatic = sum(rows.filter(r => r.automatic))
    const open = sum(rows.filter(r => !r.project))
    const range = period ?? ("the week of " + start)
    const answer = [duration(sum(rows)) + " recorded for " + rows[0]!.client + " in " + range + ".",
      automatic === sum(rows) ? "Daylens matched all of this time automatically." :
        automatic ? duration(automatic) + " matched automatically." : "",
      open ? duration(open) + " still needs a project." : ""].filter(Boolean).join(" ")
    const figures = rows.map(r => ({
      label: [r.date, !self && roster.get(r.personId), r.project || "Needs a project",
        r.task !== r.project && (r.task === "Client work" ? "Task unclear" : r.task),
        r.automatic && "Automatic"].filter(Boolean).join(" · "),
      value: duration(r.seconds),
      href: self ? "/my-week?date=" + r.date : "/people/" + r.personId + "?range=day&date=" + r.date,
    }))
    const sources = [...new Map(figures.map(f => [f.href, { label: f.label, href: f.href }])).values()]
    return { answer, figures, sources, followUps }
  }

  if (/^which clients (take|took|are taking) more time than last month(,? and why)?$/.test(q)) {
    if (hr) return denied
    const key = today.slice(0, 7)
    const prev = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 2, 1)).toISOString().slice(0, 7)
    const ids = new Set(people.map(p => p.id))
    const clients = new Map<string, { totals: [number, number], tasks: Map<string, number> }>()
    for (const row of facts.work) {
      if (!row.client || !ids.has(row.personId) || row.date > today) continue
      const month = row.date.slice(0, 7)
      if (month !== key && month !== prev) continue
      const entry = clients.get(row.client) ?? { totals: [0, 0] as [number, number], tasks: new Map<string, number>() }
      entry.totals[month === key ? 1 : 0] += row.seconds
      if (row.task) entry.tasks.set(row.task, (entry.tasks.get(row.task) ?? 0) + (month === key ? 1 : -1) * row.seconds)
      clients.set(row.client, entry)
    }
    const figures = []
    const href = self ? "/my-week" : "/reports"
    for (const [label, { totals: [before, after], tasks }] of clients) {
      if (!before || after <= before) continue
      const top = [...tasks].filter(([, value]) => value > 0).sort((a, b) => b[1] - a[1])[0]
      const reason = top ? `; ${top[0]} +${duration(top[1])}` : ""
      figures.push({ label, value: `+${duration(after - before)} (${duration(before)} to ${duration(after)})${reason}`, href })
    }
    if (!figures.length) return { ...denied, answer: "No increase found for clients with recorded hours in both months." }
    return result(`${prev} vs ${key} so far: ${figures.map(f => `${f.label} ${f.value}`).join(", ")}. The records don’t say why.`,
      figures, "Client hours", href)
  }
  const ordered = q.replace(/ by (person|team|task) (in|from|between) (.+)$/, " $2 $3 by $1")
  const period = ordered.match(/^(.+?) (in|for|from|between) ([a-z]+(?: \d{4})?)(?: (?:to|and|vs|versus) ([a-z]+(?: \d{4})?))?(?: by (team|person|task))?$/)
  if (!period) return denied
  const [, request = "", prep, start = "", end, by] = period
  if (!end && (prep === "from" || prep === "between")) return denied
  const first = month(start, today)
  const last = end ? month(end, today) : undefined
  if (!first || (end && (!last || last.key === first.key))) return denied
  const phrase = request.replace(/^compare /, "").replace(/^(?:how|why) did (.+) (?:change|increase|decrease|go up|go down)$/, "$1")
  const hours = phrase.match(/^(?:how many |show |total )?(my )?hours(?: for (.+?))?(?: on (.+))?$/)
  const spent = phrase.match(/^(?:how many hours|how much time|how long) did (.+?) (?:log|spend|work|record)(?: on (.+))?$/)
  const who = phrase.match(/^who worked on (.+)$/)
  if (!hours && !spent && !who) return denied
  if (phrase !== request && !last) return denied
  if (prep === "between" && phrase === request) return denied
  const forWork = /^(client|project) /.test(hours?.[2] ?? "")
  if (forWork && hours?.[3]) return denied
  const actor = hours?.[1] ? "me" : forWork ? "" : hours?.[2] ?? spent?.[1] ?? ""
  const filter = forWork ? hours![2]! : hours?.[3] ?? spent?.[2] ?? who?.[1] ?? ""
  const split = who ? "person" : by
  if ((hours?.[1] && hours[2]) || (who && (by || last))) return denied
  if (self && (split === "person" || split === "team")) return denied
  if (hr && (filter || split === "task")) return denied
  const group = selectPeople(actor, people, facts)
  if (!group.length) return denied
  const roster = new Map(group.map(p => [p.id, p]))
  const visible = facts.work.filter(r => roster.has(r.personId) && r.date <= today &&
    (r.date.startsWith(first.key + "-") || (last && r.date.startsWith(last.key + "-"))))
  const rows = filterWork(visible, filter)
  if (!rows.length) return { ...denied, answer: "I can’t find matching hours in the records you can see." }
  const field = split ?? (last && !hr ? "task" : undefined)
  const totals = [0, 0] as [number, number]
  const counts = new Map<string | null, [number, number]>()
  const evidence = new Map<number, Row>()
  for (const row of rows) {
    const i = row.date.startsWith(first.key) ? 0 : 1
    totals[i] += row.seconds
    if (!evidence.has(i)) evidence.set(i, row)
    if (!field) continue
    const person = roster.get(row.personId)!
    const key = field === "person" ? person.id : field === "team" ? person.team : row.task
    const pair: [number, number] = counts.get(key) ?? [0, 0]
    pair[i] += row.seconds
    counts.set(key, pair)
  }
  const href = hr ? "/roster" : self ? "/my-week" : "/reports"
  const source = (index: number) => {
    const row = evidence.get(index)!
    if (!self && !hr && /^[\w-]+$/.test(row.personId) &&
        (row.href === "/people/" + row.personId || row.href === `/people/${row.personId}?range=day&date=${row.date}`)) return row.href
    return (!hr && link(row.href)) || href + "?date=" + row.date
  }
  if (last && evidence.size < 2) return { ...denied, answer: "I need recorded hours in both months to compare them." }
  const figures: AskResult["figures"] = [{ label: first.label, value: duration(totals[0]), href: source(0) }]
  let answer = `${duration(totals[0])} recorded in ${first.label}.`
  if (last) {
    figures.push({ label: last.label, value: duration(totals[1]), href: source(1) })
    const delta = totals[1] - totals[0]
    const change = delta ? duration(delta) + (delta > 0 ? " more" : " less") : "No change"
    answer = `${change} from ${first.label} to ${last.label} (${duration(totals[0])} to ${duration(totals[1])}).`
    if (request.startsWith("why")) answer += " The records don’t say why."
  }
  for (const [key, [a, b]] of counts) {
    const label = field === "person" ? roster.get(key!)!.name : key || (field === "team" ? "No team" : "No task")
    const value = last ? (b > a ? "+" : b < a ? "−" : "") + duration(b - a) : duration(a)
    figures.push({ label, value, href })
  }
  if (who) answer = figures.slice(1).map(f => f.label).join(", ") + " (" + answer.slice(0, -1) + ")."
  if (/^what did /i.test(question.trim()) && by === "task" && !last) {
    answer += " " + figures.slice(1).map(f => `${f.label}: ${f.value}`).join(", ") + "."
  }
  if (rows.some(r => r.automatic)) answer += " Includes automatically matched time."
  const sources = figures.slice(0, evidence.size).map(f => ({ label: f.label, href: f.href! }))
  return { answer, figures, sources, followUps }
}
