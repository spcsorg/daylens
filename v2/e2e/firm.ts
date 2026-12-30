// An invented firm's week, as its server sends it, for the specs and pictures of the firm's pages.
import type { Firm, FirmAnswers, FirmPage, QueueRow, Review } from '../app/shared/firm.ts'

export const MONDAY = '2031-03-03'
const days = Array.from({ length: 7 }, (_, i) => `2031-03-0${i + 3}`)
const H = 3600

const clients = [
  { id: 'harbor', name: 'Harbor Studio', billable: true, projects: [['harbor-books', 'Monthly books'], ['harbor-tax', 'Tax return']] },
  { id: 'larkspur', name: 'Larkspur Foods', billable: true, projects: [['larkspur-audit', 'Year-end audit']] },
  { id: 'kestrel', name: 'Kestrel Travel', billable: true, projects: [['kestrel-payroll', 'Payroll']] },
  { id: 'internal', name: 'Example Firm', billable: false, projects: [['training', 'Training']] },
] as const

const people = [
  { id: 'p1', name: 'Amara Quill', title: 'Senior accountant', team: 'Audit', hours: [7.5, 6.25], sent: 'submitted' },
  { id: 'p2', name: 'Benno Hale', title: 'Accountant', team: 'Audit', hours: [8, 5], sent: 'submitted' },
  { id: 'p3', name: 'Cleo Marsh', title: 'Tax adviser', team: 'Tax', hours: [6, 6.5], sent: 'approved' },
  { id: 'p4', name: 'Dorian Pike', title: 'Trainee', team: 'Tax', hours: [4, 0], sent: 'draft' },
  { id: 'p5', name: 'Elif Brandt', title: 'Payroll specialist', team: 'Payroll', hours: [7, 7], sent: 'rejected' },
  { id: 'p6', name: 'Felix Rowe', title: 'Accountant', team: 'Payroll', hours: [0, 0], sent: 'missing' },
] as const

type PersonOf = (typeof people)[number]
const total = (p: PersonOf) => p.hours[0] + p.hours[1]
const label = (client: number, project = 0) => ({ name: clients[client]!.projects[project]![1], clientId: clients[client]!.id, clientName: clients[client]!.name })

const queue: QueueRow[] = people.map((p) => ({
  memberId: p.id,
  name: p.name,
  teams: [p.team],
  sheet: p.sent === 'missing' ? null : { id: `sheet-${p.id}`, version: 3, submittedAt: p.sent === 'draft' ? null : Date.UTC(2031, 2, 4, 14) },
  status: p.sent,
  hours: total(p),
  billableHours: total(p) * 0.75,
  trackedSeconds: (p.id === 'p2' ? total(p) - 2.5 : total(p)) * H,
  unattributedSeconds: 0,
}))

const review = (p: PersonOf): Review => ({
  id: `sheet-${p.id}`,
  version: 3,
  status: p.sent === 'missing' ? 'draft' : p.sent,
  approved: p.sent === 'approved' ? { by: 'you', at: Date.UTC(2031, 2, 4, 15) } : null,
  note: p.sent === 'rejected' ? 'Please split payroll from the training hours.' : null,
  days: days.slice(0, 5),
  rows: [
    { projectId: 'larkspur-audit', project: label(1), hours: [p.hours[0], 0, 0, 0, 0], descriptions: ['Stock count and bank letters'], total: p.hours[0] },
    { projectId: 'harbor-books', project: label(0), hours: [0, p.hours[1], 0, 0, 0], descriptions: ['February close'], total: p.hours[1] },
  ],
  claimed: [p.hours[0], p.hours[1], 0, 0, 0],
  tracked: [p.hours[0], p.id === 'p2' ? p.hours[1] - 2.5 : p.hours[1], 0, 0, 0],
})

const at = (day: number, hour: number) => Date.UTC(2031, 2, day, hour + 7)

const person = (p: PersonOf): FirmAnswers['person'] => ({
  projects: { 'larkspur-audit': label(1), 'harbor-books': label(0) },
  totals: { seconds: total(p) * H, billableSeconds: total(p) * H * 0.75 },
  byClient: [
    { clientId: clients[1].id, name: clients[1].name, seconds: p.hours[0] * H },
    { clientId: clients[0].id, name: clients[0].name, seconds: p.hours[1] * H },
  ].filter((x) => x.seconds > 0),
  byProject: [
    { projectId: 'larkspur-audit', seconds: p.hours[0] * H },
    { projectId: 'harbor-books', seconds: p.hours[1] * H },
  ].filter((x) => x.seconds > 0),
  days: days.map((date, i) => ({ date, seconds: (p.hours[i] ?? 0) * H })),
  entries: [
    { kind: 'work', start: at(3, 9), end: at(3, 12), label: 'Stock count', projectId: 'larkspur-audit' },
    { kind: 'idle', start: at(3, 12), end: at(3, 13) },
    { kind: 'work', start: at(3, 13), end: at(3, 17), label: 'Bank letters', projectId: 'larkspur-audit' },
    { kind: 'work', start: at(4, 9), end: at(4, 15), label: 'February close', projectId: 'harbor-books' },
  ],
  apps: total(p) ? [{ name: 'Excel', seconds: total(p) * H * 0.6 }, { name: 'Outlook', seconds: total(p) * H * 0.25 }] : [],
  timesheet: p.sent === 'missing' ? null : { status: p.sent },
})

const clientHours = [24.75, 32.5, 9, 3]
const all = people.reduce((n, p) => n + total(p), 0)

/** Every answer by its page, or by its page and id. */
export const answers: Partial<Record<string, FirmAnswers[keyof FirmAnswers]>> = {
  'my-week': {
    weekStart: MONDAY,
    timeZone: 'America/Phoenix',
    workingDays: [1, 2, 3, 4, 5],
    version: 0,
    status: 'draft',
    reviewNote: null,
    projects: clients.flatMap((c) => c.projects.map(([id, name]) => ({ id, name, clientName: c.name, billable: c.billable, dates: days }))),
    tracked: days.map((date, i) => ({
      date,
      seconds: ([8, 7.5][i] ?? 0) * H,
      unassignedSeconds: 0,
      projects: i ? [] : [{ projectId: 'harbor-books', seconds: 5 * H }, { projectId: 'larkspur-audit', seconds: 0.1 * H }, { projectId: 'gone', seconds: H }],
    })),
    lines: [
      { date: days[0]!, projectId: 'harbor-books', hours: 5, description: 'February close' },
      { date: days[0]!, projectId: 'training', hours: 2.5, description: 'New tax rules' },
      { date: days[1]!, projectId: 'larkspur-audit', hours: 7.5, description: 'Stock count' },
    ],
  },
  approvals: { people: queue, waitingElsewhere: [{ weekStart: '2031-02-24', count: 1 }], due: Date.UTC(2031, 2, 8, 1) },
  clients: {
    showsHours: true,
    clients: clients.map((c, i) => ({
      id: c.id,
      name: c.name,
      billable: c.billable,
      archived: false,
      seconds: clientHours[i]! * H,
      projects: c.projects.map(([id, name], n) => ({ id, name, billable: c.billable, archived: false, seconds: (n ? 0.25 : c.projects.length > 1 ? 0.75 : 1) * clientHours[i]! * H, assignments: [{ id: `${id}-a`, team: n === 0, name: n ? 'Cleo Marsh' : 'Audit' }] })),
    })),
  },
  people: people.map((p) => ({ memberId: p.id, name: p.name, title: p.title, teams: [p.team], seconds: total(p) * H, billableShare: total(p) ? 0.75 : null })),
  reports: {
    current: { seconds: all * H, billableSeconds: all * H * 0.75, approved: 1, unattributedSeconds: 2 * H },
    previous: { seconds: 81 * H, billableSeconds: 58 * H, approved: 5, unattributedSeconds: 3.5 * H },
    clients: [
      ...clients.map((c, i) => ({ id: c.id, name: c.name, seconds: clientHours[i]! * H, previousSeconds: (clientHours[i]! + 4) * H, contributors: people.slice(0, 3).map((p, n) => ({ id: p.id, name: p.name, seconds: (6 - n) * H, previousSeconds: 5 * H })) })),
      { id: null, name: 'No client', seconds: 2 * H, previousSeconds: 3.5 * H, contributors: [] },
    ],
    people: people.map((p) => ({ id: p.id, name: p.name, seconds: total(p) * H, previousSeconds: 14 * H, billableSeconds: total(p) * H * 0.75 })),
  },
  directory: { people: people.map((p) => ({ id: p.id, email: `${p.name.split(' ')[0]!.toLowerCase()}@example.com`, approver: 'Example Employee', clients: [{ id: 'larkspur', name: 'Larkspur Foods' }, { id: 'harbor', name: 'Harbor Studio' }] })) },
  ...Object.fromEntries(people.flatMap((p) => [[`person ${p.id}`, person(p)], [`approval sheet-${p.id}`, review(p)]])),
}

const pages = { admin: ['my-week', 'approvals', 'clients', 'people', 'reports', 'directory'], approver: ['my-week', 'approvals'], employee: ['my-week'] } satisfies Record<string, FirmPage[]>

export const firmOf = (role: keyof typeof pages): Firm => ({ pages: pages[role], waiting: role === 'employee' ? 0 : 2, chat: false, me: role === 'admin' ? {} : null, timeZone: role === 'employee' ? null : 'America/Phoenix' })
