// The firm's pages as the dashboard's server sends them (web/lib/desktop-firm.ts), with only the parts the app shows.
// web/tests/desktop-firm-shape.test.ts keeps the two the same.
export type FirmPage = 'my-week' | 'approvals' | 'clients' | 'people' | 'reports' | 'directory'

export type FirmAi = 'claude' | 'codex'

// The desktop asks the server only after the person accepts its offer of firm Claude.
export const CLAUDE_FIRST = 'claude-first'

export type Hosted = 'daylens' | typeof CLAUDE_FIRST | null

export function hostedFor(firm: Firm | null): Hosted {
  if (firm?.chat !== true) return null
  if (firm.ai == null) return 'daylens'
  return firm.ai === 'claude' && firm.claudeFirst === true ? CLAUDE_FIRST : null
}

export interface Firm {
  pages: FirmPage[]
  // Timesheets waiting for this person; null when they couldn't be counted.
  waiting: number | null
  // Whether Chat can answer this person through the firm's server.
  chat: boolean
  claudeFirst?: boolean
  // The AI the firm picked for Chat, which each person signs in to on their own computer. It comes before `chat`.
  ai?: FirmAi | null
  // An owner's or admin's own rights; null for everyone else.
  me: object | null
  timeZone: string | null
  // Where the person adds Daylens to their own Claude, and whether they have. A server from before it leaves it out.
  claude?: { url: string; connected: boolean }
}

/** A choice this version doesn't know counts as none. */
export const pickedAi = (firm: Pick<Firm, 'ai'> | null | undefined): FirmAi | null => (firm?.ai === 'claude' || firm?.ai === 'codex' ? firm.ai : null)

export type SheetStatus = 'draft' | 'submitted' | 'approved' | 'rejected'

export interface WeekLine {
  date: string
  projectId: string
  // Whose time it is while the project is still to choose, '' when nobody knows. Never sent.
  clientId?: string
  taskId?: string
  hours: number
  description: string
}

export interface MyWeek {
  projectRequest?: ProjectRequest | null
  weekStart: string
  timeZone: string
  workingDays: number[]
  version: number
  status: SheetStatus
  reviewNote: string | null
  changeRequest?: string
  // `otherName`, what the firm called a project before, is only for finding it in the list. It never says whose work a title is.
  projects: { id: string; name: string; otherName?: string; clientId?: string; clientName: string; billable: boolean; dates: string[]; tasks?: { id: string; name: string; archived: boolean }[] }[]
  // `projects`, what was recorded for each, is missing from a server before 2.0.0-beta.4.
  tracked: { date: string; seconds: number; unassignedSeconds: number; projects?: { projectId: string; seconds: number }[] }[]
  // Time on no project they can use, by the client it was for, while the week can still be changed.
  clientTime?: { date: string; clientId: string; clientName: string; seconds: number }[]
  lines: WeekLine[]
}

export interface QueueRow {
  changeRequested?: boolean
  memberId: string
  name: string
  teams: string[]
  sheet: { id: string; version: number; submittedAt: number | null } | null
  status: SheetStatus | 'missing'
  hours: number
  billableHours: number
  trackedSeconds: number
  unattributedSeconds: number
}

export interface Approvals {
  projectInbox?: ProjectInbox
  people: QueueRow[]
  waitingElsewhere: { weekStart: string; count: number }[]
  due: number
}

export type ProjectRequest = { status: 'pending'; with: string } | { status: 'assigned' | 'declined' }
export type ProjectInbox = {
  requests: { id: string; name: string; reason: string; weekStart: string; canForward: boolean }[]
  projects: { id: string; name: string; client: string }[]
}
export type ProjectDecision = { id: string; action: 'assign'; projectId: string } | { id: string; action: 'forward' | 'decline' }

export interface Review {
  changeRequest?: string
  id: string
  version: number
  status: SheetStatus
  approved: { by: string | null; at: number } | null
  note: string | null
  days: string[]
  rows: { projectId: string; taskId?: string; taskName?: string | null; project: { name: string; clientName: string }; hours: number[]; descriptions: string[]; total: number }[]
  claimed: number[]
  trackedSeconds?: number[]
  tracked: number[]
}

export interface FirmClients {
  // Someone who sees only a team's totals gets the clients without hours.
  showsHours: boolean
  clients: {
    id: string
    name: string
    billable: boolean
    archived: boolean
    seconds: number
    projects: { id: string; name: string; billable: boolean; archived: boolean; seconds: number; assignments: { id: string; team: boolean; name: string }[] }[]
  }[]
}

export interface PersonRow {
  memberId: string
  name: string
  title: string
  teams: string[]
  seconds: number
  billableShare: number | null
}

export interface PersonWork {
  projects: Record<string, { name: string; clientId: string; clientName: string }>
  totals: { seconds: number; billableSeconds: number }
  byClient?: { clientId: string | null; name: string; seconds: number }[]
  byProject: { projectId: string | null; seconds: number }[]
  days: { date: string; seconds: number }[]
  entries: ({ kind: 'work'; start: number; end: number; label: string; summary?: string | null; projectId?: string | null } | { kind: 'idle' | 'away'; start: number; end: number })[]
  apps: { name: string; seconds: number }[]
  timesheet: { status: SheetStatus } | null
}

export interface FirmDirectory {
  people: { id: string; email: string; approver: string | null; clients: { id: string; name: string }[] }[]
}

interface Compared {
  id: string
  name: string
  seconds: number
  previousSeconds: number
}

interface ReportTotals {
  seconds: number
  billableSeconds: number
  approved: number
}

export interface Reports {
  current: ReportTotals
  previous: ReportTotals
  clients: (Omit<Compared, 'id'> & { id: string | null; contributors: Compared[] })[]
  people: (Compared & { billableSeconds: number })[]
}

/** What each read answers with. `approval` and `person` belong to the page before them. */
export interface FirmAnswers {
  'my-week': MyWeek
  approvals: Approvals
  approval: Review
  clients: FirmClients
  people: PersonRow[]
  person: PersonWork
  reports: Reports
  directory: FirmDirectory
}

export type FirmRead = keyof FirmAnswers

export type FirmChange =
  | { change: 'request-project'; body: { weekStart: string; reason: string } }
  | { change: 'review-project'; body: ProjectDecision }
  | { change: 'request-change'; body: { weekStart: string; version: number; reason: string } }
  | { change: 'my-week'; body: { weekStart: string; version: number; submit: boolean; lines: WeekLine[] } }
  | { change: 'approve'; body: { sheets: { id: string; version: number }[] } }
  | { change: 'send-back'; body: { sheet: { id: string; version: number }; comment: string } }
  | { change: 'reopen'; body: { sheet: { id: string; version: number }; reason: string } }

export type WeekDraft = { version: number; lines: WeekLine[] }
/** What this computer keeps of a week: changes not saved yet, and the recorded work they have already seen. */
export type KeptWeek = Partial<WeekDraft> & { seen?: Record<string, number> }

export type ReviewChoice = { startMs: number; key: string; projectId: string | null }

export type FirmAction =
  | ({ a: 'firm_review' } & ReviewChoice)
  | { a: 'firm_draft'; weekStart: string; draft?: KeptWeek | null }
  // Without a page, which pages this person has.
  | { a: 'firm_read'; page?: FirmRead; query?: Record<string, string> }
  | ({ a: 'firm_change' } & FirmChange)
  // Keeps a stretch private, taking back what the firm had of it; `on` false lets the firm have it.
  | { a: 'firm_keep'; start_ms: number; end_ms: number; on: boolean }
  // The same for one thing in a session, for as long as it's in front that day.
  | { a: 'firm_keep_item'; start_ms: number; end_ms: number; keys: string[]; on: boolean }
  // Sends a day's work before the day is over, and answers once the firm has it.
  | { a: 'firm_release'; date: string }

/** Local only. A suggestion is never an assignment. */
export interface WorkReview {
  key: string
  startMs: number
  endMs: number
  activeMs: number
  task: string
  apps: string[]
  clientId: string | null
  options: string[]
  earlierDays: number
  projectId?: string
}

export interface FirmDay {
  reviews?: WorkReview[]
  date: string
  here_ms: number
  waits_ms: number
}

/** What the firm gets of a session: nothing, or its time for these clients, `waits` once the day is over. */
export interface FirmShare {
  state: 'here' | 'private' | 'firm'
  clients: string[]
  waits: boolean
  partial_ms?: number
}

// Answered on this computer, from the clients the firm last sent. Null before it has sent any.
export type FirmQuery = ({ q: 'firm_review' } & ReviewChoice) | { q: 'firm_days'; start: string } | { q: 'firm_share'; start_ms: number; end_ms: number } | { q: 'firm_shares'; spans: { start_ms: number; end_ms: number }[] } | { q: 'firm_keep'; start_ms: number; end_ms: number; on: boolean } | { q: 'firm_items'; start_ms: number; end_ms: number; items: string[][] } | { q: 'firm_keep_item'; start_ms: number; end_ms: number; keys: string[]; on: boolean } | { q: 'firm_release'; date: string; until?: number }

export interface FirmResults {
  firm_review: boolean
  firm_days: FirmDay[] | null
  firm_share: FirmShare | null
  // One for each span asked about, all of one day.
  firm_shares: (FirmShare & { start_ms: number })[] | null
  firm_keep: null
  // One for each thing in a session: for these clients, or kept from them.
  firm_items: FirmShare[] | null
  firm_keep_item: null
  // Up to when the day could go before.
  firm_release: number
}
