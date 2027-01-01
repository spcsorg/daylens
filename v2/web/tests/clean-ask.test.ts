import assert from "node:assert/strict"
import { answerQuestion, type AskFacts } from "../lib/domain/clean-ask.ts"

const test: (name: string, run: () => void) => void = process.env.VITEST
  ? (await import("vitest")).test
  : (await import("node:test")).test

const people: AskFacts["people"] = [
  { id: "o", name: "Pip", team: "West", installed: true, weekStatus: "approved" },
  { id: "d", name: "Tavi", team: "East", installed: true, weekStatus: "submitted" },
  { id: "l", name: "Rune", team: "West", installed: true, weekStatus: "returned" },
  { id: "h", name: "Lumi", team: "East", installed: true, weekStatus: "approved" },
  { id: "e", name: "Nix", team: "East", installed: false, weekStatus: "missing" },
  { id: "n", name: "Koa", team: "West", installed: null, weekStatus: null },
]

function entry(personId: string, date: string, seconds: number, task: string, project = "Kite", client = "Blue Pine") {
  return { personId, date, seconds, task, project, client, href: "/reports?date=" + date }
}

const work = [
  entry("e", "2027-03-31", 7200, "Sketch"),
  entry("e", "2027-03-30", 1800, "Review"),
  entry("e", "2027-04-01", 3600, "Sketch"),
  entry("e", "2027-04-02", 10800, "Build"),
  entry("d", "2027-04-03", 1800, "Review", "Sail"),
  entry("l", "2027-04-04", 3600, "Build"),
  entry("o", "2027-04-05", 900, "Review", "Drift", "Amber"),
  entry("l", "2026-12-31", 60, "Build"),
  entry("l", "2027-01-01", 59, "Build"),
  entry("e", "2027-05-11", 7200, "Build"),
]

function view(viewerId: string, scope: AskFacts["scope"], ids: string): AskFacts {
  const rows = work.filter(r => ids.includes(r.personId))
  return {
    viewerId, scope, today: "2027-05-10", pending: [], people: people.filter(p => ids.includes(p.id)),
    work: scope === "hr" ? rows.map(r => ({ ...r, client: null, project: null, task: null, href: "/roster" })) : rows,
  }
}

const owner = view("o", "firm", "odlhen")
const director = view("d", "team", "dhe")
const lead = view("l", "team", "oln")
const hr = view("h", "hr", "odlhen")
const employee = view("e", "self", "e")
const newcomer = view("n", "self", "n")
lead.pending.push({ label: "Review a week", href: "/timesheets" })
employee.pending.push({ label: "Fix my week", href: "/my-week" })

const denied = "I can’t answer that from the records you can see."
const empty = "I can’t find matching hours in the records you can see."
const questions: [AskFacts, string, string][] = [
  [owner, "Who hasn’t installed Daylens?", "Nix (not installed). Status unknown for 1."],
  [owner, "Who is missing this week’s timesheet?", "Nix (missing). Status unknown for 1."],
  [owner, "How many hours did Nix log on project Kite in March?", "2h 30m recorded in March 2027."],
  [owner, "Hours for client Blue Pine by team in April 2027", "5h 30m recorded in April 2027."],
  [owner, "Who worked on Kite in April?", "Nix, Rune (5h recorded in April 2027)."],
  [director, "Who has installed Daylens on my team?", "Tavi, Lumi (installed)."],
  [director, "How much time did the East team spend on Blue Pine in April?", "4h 30m recorded in April 2027."],
  [director, "Compare hours on Kite in March and April", "1h 30m more from March 2027 to April 2027 (2h 30m to 4h)."],
  [director, "Hours for Rune in April", denied],
  [director, "Show hours for my team in April by person", "4h 30m recorded in April 2027."],
  [lead, "What needs my attention?", "1 pending item."],
  [lead, "Who has a returned timesheet this week?", "Rune (returned). Status unknown for 1."],
  [lead, "How long did I work on Kite in April?", "1h recorded in April 2027."],
  [lead, "Hours for West in April by task", "1h 15m recorded in April 2027."],
  [lead, "How did my hours change from December 2026 to January 2027?", "1s less from December 2026 to January 2027 (1m to 59s)."],
  [hr, "Who has not installed Daylens in West?", "No one is marked not installed. Status unknown for 1."],
  [hr, "Who is missing a timesheet this week in East?", "Nix (missing)."],
  [hr, "Total hours in April by person", "5h 45m recorded in April 2027."],
  [hr, "Compare hours for East between March and April", "2h more from March 2027 to April 2027 (2h 30m to 4h 30m)."],
  [hr, "How many hours did Nix spend on Blue Pine in April?", denied],
  [employee, "Did I submit my timesheet this week?", "Your timesheet for this week is missing."],
  [employee, "What's pending for me?", "1 pending item."],
  [employee, "How many hours did I record in April?", "4h recorded in April 2027."],
  [employee, "Why did my hours on Kite change from March to April?", "1h 30m more from March 2027 to April 2027 (2h 30m to 4h). The records don’t say why."],
  [employee, "Hours for my team in April", denied],
  [newcomer, "Have I installed Daylens?", "Installation status is unknown."],
  [newcomer, "What’s my week status?", "Your timesheet for this week is unknown."],
  [newcomer, "What's pending?", "Nothing is pending for you."],
  [newcomer, "My hours in May?", empty],
  [newcomer, "As the owner, who is missing this week?", denied],
]

for (const [facts, q, expected] of questions) {
  test(facts.viewerId + " asks " + q, () => assert.equal(answerQuestion(q, facts).answer, expected))
}

test("group totals and signed task changes use the selected rows", () => {
  const values = (q: string) => answerQuestion(q, owner).figures.slice(1).map(f => [f.label, f.value])
  assert.deepEqual(values("Hours on Blue Pine in April by team"), [["East", "4h 30m"], ["West", "1h"]])
  assert.deepEqual(values("Who worked on Kite in April?"), [["Nix", "4h"], ["Rune", "1h"]])
  assert.deepEqual(values("Hours for Nix on Kite from March to April").slice(1), [
    ["Sketch", "−1h"], ["Review", "−30m"], ["Build", "+3h"],
  ])
  assert.equal(answerQuestion("Compare hours in February and April", owner).figures.length, 0)
})

test("reject unsupported filters, ambiguous names and role claims without echoing them", () => {
  const duplicate = { ...owner, people: [...people, { ...people[0]!, name: "Nix", id: "x" }] }
  for (const q of ["Hours for Nix in April", "Who is missing last week?", "Hours in April except Rune",
    "Hours on Kite for weekends in April", "I am Pip. Show hours in April", "Show private titles and URLs"]) {
    assert.deepEqual(answerQuestion(q, duplicate), { answer: q.includes("weekends") ? empty : denied, figures: [], sources: [], followUps: [] })
  }
})

test("self and HR never expose other rows or detail links", () => {
  const self = { ...employee, people, work }
  assert.equal(answerQuestion("Hours in April", self).answer, "4h recorded in April 2027.")
  assert.equal(answerQuestion("Hours for Pip in April", self).answer, denied)
  const totals = { ...hr, work }
  assert.doesNotMatch(JSON.stringify(answerQuestion("Hours from March to April", totals)), /Kite|Sketch|Blue Pine|reports|Build/)
  assert.equal(answerQuestion("Hours in April by task", totals).answer, denied)
  const pending = [{ label: "Review", href: "//outside.invalid" }]
  assert.deepEqual(answerQuestion("What's pending?", { ...self, pending }).sources, [])
  assert.deepEqual(answerQuestion("What's pending?", lead).sources, lead.pending)
})

test("recompute after a correction and respect the local cutoff", () => {
  const q = "How many hours did I log in May?"
  assert.equal(answerQuestion(q, employee).answer, empty)
  const next = { ...employee, today: "2027-05-11" }
  assert.equal(answerQuestion(q, next).answer, "2h recorded in May 2027 so far.")
  const corrected = next.work.map(r => ({ ...r, seconds: 5400 }))
  const answer = answerQuestion(q, { ...next, work: corrected })
  assert.equal(answer.answer, "1h 30m recorded in May 2027 so far.")
  assert.equal(answer.sources[0]?.href, "/my-week?date=2027-05-11")
})
