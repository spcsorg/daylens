// Org mode: a person's Daylens connected to their firm (v2/protocol/ORG.md once the org server lands it). The firm's
// projects and its view of the person's time come from the org server; everything else stays on this computer.

export interface OrgClient {
  id: string
  name: string
  code: string
  aliases: string[]
  domains: string[]
  emailDomains: string[]
}

export interface OrgProject {
  id: string
  code: string
  name: string
  billable: boolean
  keywords: string[]
  client: OrgClient
}

export interface OrgMe {
  org: { id: string; name: string; shortName: string; policy: { timeZone: string; coreStart: number; coreEnd: number; workingDays: number[] } }
  member: { id: string; name: string; email: string; role: string }
  sharing: { titles: 'full' | 'minimised' }
  projects: OrgProject[]
  timesheetDeadline: { weekday: number; minutes: number }
}

export interface Block {
  id: string
  revision: number
  start: string
  end: string
  kind: 'work' | 'idle' | 'away'
  label: string | null
  summary: string | null
  app: string | null
  title: string | null
  siteDomain: string | null
  projectId: string | null
  confidence: number
  evidence: string[]
  deleted: boolean
}

export type TimesheetStatus = 'missing' | 'draft' | 'submitted' | 'approved' | 'rejected'

export interface TimesheetLine {
  date: string
  projectId: string
  hours: number
  description: string
}

export interface Timesheet {
  status: TimesheetStatus
  version: number
  reviewNote: string | null
  submittedAt: string | null
  lines: TimesheetLine[]
}

/** What the reader hands the org service: focus time with nothing kept out, and the hours as written. */
export interface OrgSpan {
  s: number
  e: number
  app_id: string
  app: string
  title: string | null
  site: string | null
}

export interface OrgSpans {
  spans: OrgSpan[]
  hours: { start_ms: number; title: string | null; summary: string | null }[]
  // Older than this is past retention on this computer: gone here, kept by the firm.
  cutoff_ms: number | null
}

export type OrgQuery = { q: 'org_spans'; from: number; to: number }

export interface OrgResults {
  org_spans: OrgSpans
}

// Why Daylens isn't connected or can't send, in words the org tab shows.
export type OrgProblem = 'signed_out' | 'deactivated' | 'not_in_org' | 'offline' | 'unavailable' | 'cancelled' | 'timed_out' | 'failed'

export interface OrgView {
  state: 'none' | 'connecting' | 'connected'
  // Set when the last connect or the last call failed; cleared by the next success.
  problem: OrgProblem | null
  org: { name: string; shortName: string } | null
  member: { name: string; email: string } | null
  sharing: OrgMe['sharing'] | null
  projects: OrgProject[]
  deadline: OrgMe['timesheetDeadline'] | null
  joined_ms: number | null
  last_sent_ms: number | null
  // Uploads have failed since then; what's recorded waits on this computer.
  failing_since_ms: number | null
  // Stretches this week Daylens couldn't put on a project.
  to_confirm: number
}

/** A run of time Daylens couldn't put on a project, with its best guesses first. */
export interface Stretch {
  from_ms: number
  to_ms: number
  ms: number
  date: string
  what: string
  suggested: string[]
}

export interface DraftLine {
  projectId: string
  description: string
  // Hours by date, quarter hours.
  hours: Record<string, number>
}

export interface OrgWeek {
  start: string
  days: string[]
  // Null when the firm couldn't be reached; the draft still shows.
  timesheet: Timesheet | null
  timesheet_error: OrgProblem | null
  lines: DraftLine[]
  // Time without a project, by date, in quarter hours.
  needs: Record<string, number>
  stretches: Stretch[]
}

export interface OrgDayHour {
  start_ms: number
  // The project with most of the hour's time, or null when most of it has none.
  project_id: string | null
}

export interface PreviewBlock {
  start_ms: number
  end_ms: number
  label: string
  app: string | null
  title: string | null
  project_id: string | null
}

export type OrgAction =
  | { a: 'org_connect' }
  | { a: 'org_cancel_connect' }
  | { a: 'org_sign_out' }
  | { a: 'org_send_now' }
  | { a: 'org_week'; start: string }
  | { a: 'org_day'; date: string }
  | { a: 'org_preview'; date: string }
  | { a: 'org_pick'; from_ms: number; to_ms: number; project_id: string }
  | { a: 'org_edit_week'; start: string; edit: WeekEdit }
  | { a: 'org_submit'; start: string; version: number }
  | { a: 'org_take_back'; start: string; version: number }

/** A person's change to a week's draft, kept on this computer until the timesheet is sent. */
export type WeekEdit =
  | { kind: 'cell'; projectId: string; date: string; hours: number }
  | { kind: 'description'; projectId: string; text: string }
  | { kind: 'add'; projectId: string }
  | { kind: 'remove'; projectId: string }
