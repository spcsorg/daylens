// What the reader returns to the screens and the actions they send. Times are wall-clock milliseconds; days are local
// dates (YYYY-MM-DD). Shared by every screen and the shell; each screen's own reads and actions live in its own file.
import type { PageAction } from './page.ts'
import type { AgentsAction, AgentsQuery, AgentsResults } from './agents.ts'
import type { AiAction, AskEvent, AskQuery, AskResults } from './ai.ts'
import type { AppsQuery, AppsResults } from './apps.ts'
import type { AssistantsAction, AssistantsQuery, AssistantsResults } from './assistants.ts'
import type { FirmAction, FirmQuery, FirmResults } from './firm.ts'
import type { OnboardingAction, WorkMember } from './onboarding.ts'
import type { ChatEvent, ChatQuery, ChatResults } from './chat.ts'
import type { SearchQuery, SearchResultsByQuery } from './search.ts'
import type { SessionsQuery, SessionsResults } from './sessions.ts'
import type { SettingsAction, SettingsQuery, SettingsResults } from './settings.ts'
import type { TodayAction, TodayQuery, TodayResults } from './today.ts'
import type { UpdateView } from './update.ts'

export type { WorkMember } from './onboarding.ts'

export interface AppTime {
  id: string
  name: string
  ms: number
}

export type GapReason = 'asleep' | 'locked' | 'idle' | 'paused' | 'excluded' | 'not_running' | 'stopped' | 'nothing'

export interface HourFacts {
  apps: AppTime[]
  // Window titles and page titles, longest first.
  titles: string[]
}

export interface HourRow {
  start_ms: number
  end_ms: number
  current: boolean
  // Written by the engine; null while the hour is facts.
  title: string | null
  summary: string | null
  edited: boolean
  facts: HourFacts
  gap: GapReason | null
  // Paused or stopped inside the current hour: recorded up to here.
  recorded_until_ms: number | null
  // Filled in from browser history alone: the pages opened, with no time spent.
  from_history: boolean
}

export interface DayView {
  date: string
  today: string
  hours: HourRow[]
  total_ms: number
  first_day: string | null
}

export interface Source {
  // visit: a page opened, from browser history; it has no time of its own.
  kind: 'window' | 'page' | 'visit'
  app: AppTime
  title: string
  url: string | null
  site: string | null
  first_ms: number
  last_ms: number
  ms: number
}

export interface PauseInfo {
  since_ms: number
  until_ms: number | null
}

export interface RecordingView {
  pause: PauseInfo | null
  // An open gap where titles could not be read, and why.
  titles: 'ok' | 'no_permission' | 'degraded' | 'stalled' | null
  stopped_since_ms: number | null
  last_heartbeat_ms: number | null
  first_day: string | null
  // Earliest recorded moment of the current day, and whether earlier hours came from history.
  today_first_ms: number | null
  agents: { agent: string; state: string }[]
  // Browsers whose history Daylens reads.
  browsers: { name: string; app_id: string; state: 'ok' | 'unreadable' }[]
}

// Reads every screen or the shell makes; a screen's own reads are in its file.
type CoreQuery = { q: 'day'; date: string } | { q: 'recorded_days'; month: string } | { q: 'recording' } | { q: 'title_apps' } | { q: 'quiet_browsers' } | { q: 'app_path'; id: string } | { q: 'site_icon'; site: string } | { q: 'document'; app_id: string; title: string }

interface CoreResults {
  day: DayView
  recorded_days: string[]
  recording: RecordingView
  title_apps: string[]
  quiet_browsers: string[]
  app_path: string | null
  // PNG or SVG bytes, as the browser kept them.
  site_icon: Uint8Array | null
  // The newest file a window with this title showed, and the app that showed it.
  document: { path: string; app_path: string | null } | null
}

export type Query = CoreQuery | TodayQuery | SessionsQuery | AppsQuery | AgentsQuery | SearchQuery | SettingsQuery | AskQuery | ChatQuery | AssistantsQuery | FirmQuery

export interface QueryResult extends CoreResults, TodayResults, SessionsResults, AppsResults, AgentsResults, SearchResultsByQuery, SettingsResults, AskResults, ChatResults, AssistantsResults, FirmResults {}

// Changes the reader announces so screens refetch: activity (new observations), or a shared-state change.
export type ReaderEvent = { e: 'changed'; kinds: string[] } | { e: 'activity' } | AskEvent | ChatEvent

export type DeleteWhat =
  | { kind: 'last'; ms: number }
  | { kind: 'range'; from_wall_ms: number; to_wall_ms: number }
  | { kind: 'app'; app_id: string; from_wall_ms?: number; to_wall_ms?: number }
  | { kind: 'site'; site: string; from_wall_ms?: number; to_wall_ms?: number }
  | { kind: 'everything' }

// Actions more than one screen, the menu bar or the shell sends; a screen's own actions are in its file.
type CoreAction =
  | { a: 'pause'; until: 'hour' | 'tomorrow' | 'until_resumed' }
  | { a: 'resume' }
  | { a: 'delete'; what: DeleteWhat; never?: { match: 'app_id' | 'site'; value: string; label: string } }
  | { a: 'exclude'; rule: { match: 'app_id' | 'exe' | 'site'; value: string; label: string } }
  | { a: 'open_url'; url: string }
  // With a window title, opens the file that window showed when it still exists; otherwise the app, and says why.
  | { a: 'open_app'; id: string; title?: string | null }
  | { a: 'open_settings_privacy' }
  // Opens an email to us in the person's own email app, with nothing of theirs in it.
  | { a: 'report_answer' }
  // The same, naming only the version and the system.
  | { a: 'report_problem' }
  | { a: 'restart_capture' }
  // Closes this Daylens and opens the other on this computer in its place. `place`: where to come back to.
  | { a: 'switch_app'; place: Place; review?: boolean }
  | { a: 'transfer_history'; step: 'preview' | 'cancel' | 'import'; token?: string }
  | { a: 'install_enterprise'; place: Place }
  | { a: 'cancel_enterprise_install' }
  // The page is behind a dialog, and so is the title bar.
  | { a: 'dim'; on: boolean }
  | { a: 'check_update' }
  | { a: 'restart_to_update' }
  | { a: 'bench'; marks: Record<string, number> }

export type Action = CoreAction | SettingsAction | OnboardingAction | AiAction | AssistantsAction | TodayAction | AgentsAction | PageAction | FirmAction

export interface WorkSyncStatus {
  state: 'syncing' | 'offline' | 'synced' | 'denied'
  lastSyncMs: number | null
}

export type InstallFailure = 'offline' | 'unavailable' | 'refused' | 'incomplete' | 'space' | 'outdated' | 'failed'
export type InstallStep = { step: 'download'; percent: number } | { step: 'check' } | { step: 'install' }

export interface ShellState {
  workAccount?: { member: WorkMember | null; error?: string; sync?: WorkSyncStatus }
  platform: string
  appProtection?: boolean
  // null when Windows owns it: the Store package's startup task, which only Windows Settings turns on and off. 'approval'
  // when macOS has it switched off in System Settings › Login Items.
  login_item: boolean | 'approval' | null
  appearance: 'light' | 'dark' | 'system'
  onboarded: boolean
  // Enterprise only: whether the person has pressed Start Daylens.
  saw_firm?: boolean
  // Null until the person has seen the choice; absent in Enterprise, whose firm decides.
  sharing?: boolean | null
  helper: { running: boolean; accessibility: string | null; titles: string | null; windows: boolean | null }
  capture: 'starting' | 'running' | 'stopped' | 'failed'
  capture_error: string | null
  // Nothing recorded can be written, most often because the disk is full.
  not_saving?: boolean
  browser_host_error: string | null
  // A Wayland session on GNOME or KDE, whose add-on can show Daylens the window in front, and whether it is installed.
  wayland_addon: { desktop: 'gnome' | 'kde'; on: boolean } | null
  bench: boolean
  version: string
  // Absent where something else updates Daylens: the Store, a package manager, or nothing.
  update?: UpdateView
  // Both personal Daylens and Daylens Enterprise are on this computer.
  connecting?: boolean
  other_app: boolean
  review_history?: boolean
  /** Personal Daylens: whether Enterprise can be installed from here, and how an install is going. */
  enterprise_install?: { offered: boolean; step?: InstallStep; failed?: InstallFailure }
  // Where the person was when they last switched away, on switching back.
  place?: Place
}

export interface Place { screen: string; date: string; scope: string }

// `message`: what the firm's server says to the person, shown as it is.
export type ActionResult = { ok: true; result?: unknown } | { ok: false; error: string; message?: string }
