// Settings' reads and actions: what is kept out, how long history is kept, login and appearance.
import type { AppTime } from './types.ts'
import type { StudyAction } from './study.ts'

/** Where "Share crash reports and usage" starts, in setup and for someone who already has Daylens. Nothing is sent until they have seen it. */
export const SHARE_BY_DEFAULT = true
export const REVIEW_EXCLUSIONS = 'Daylens couldn’t read all your old app and site exclusions. Add any missing ones under Never record before you resume. Resuming imports your history.'

export interface Exclusion {
  match: 'app_id' | 'exe' | 'site'
  value: string
  label: string
  is_default: boolean
}

export interface PrivacyView {
  review_exclusions: boolean
  exclusions: Exclusion[]
  retention_days: number | null
  // Apps seen recently, to pick one to keep out.
  seen_apps: AppTime[]
  // The rules Daylens starts with, so the ones taken out can be added back.
  defaults: Omit<Exclusion, 'is_default'>[]
}

// One send to an AI: an hour's summary, an answer in Ask Daylens, or a follow-up's rewrite before it is answered, with
// the question when its read is still kept. provider is as recorded: 'claude-cli', 'codex' or 'anthropic'. state:
// sending while it is out, then answered, or failed when no answer came back.
export interface AiSend {
  id: number
  kind: 'hour' | 'answer' | 'rewrite'
  provider: string
  at_wall_ms: number
  hour_start_wall_ms: number | null
  question: string | null
  state: 'sending' | 'answered' | 'failed'
}

export interface Previous {
  id: number
  kind: string
  title: string
  body: string
  start_ms: number
  end_ms: number
  generated: number
}

export function previousDate(item: Pick<Previous, 'kind' | 'start_ms' | 'end_ms'>, locale?: string): string {
  const date = (ms: number) => new Date(ms).toLocaleDateString(locale, { day: 'numeric', month: 'short', year: 'numeric' })
  const clock = (ms: number) => new Date(ms).toLocaleTimeString(locale, { hour: 'numeric', minute: '2-digit' })
  const { start_ms: start, end_ms: end } = item
  const day = date(start)
  if (item.kind === 'Day' || item.kind === 'Summary') {
    const last = date(end - 1)
    return last === day ? day : day + ' – ' + last
  }
  if (end <= start + 1) return day + ' · ' + clock(start)
  return day + ' · ' + clock(start) + ' – ' + (day === date(end) ? '' : date(end) + ' · ') + clock(end)
}

export type SettingsQuery = { q: 'privacy' } | { q: 'ai_sent' }
  | { q: 'has_previous' }
  | { q: 'previous'; search: string; offset: number }
  | { q: 'previous_item'; id: number }

export interface SettingsResults {
  has_previous: boolean
  previous: Omit<Previous, 'body'>[]
  previous_item: Previous | null
  privacy: PrivacyView
  ai_sent: AiSend[]
}

export type SettingsAction =
  | { a: 'history_preview'; folder: boolean }
  | { a: 'history_cancel'; token: string }
  | { a: 'history_import'; token: string }
  | StudyAction
  | { a: 'export_previous'; id: number }
  | { a: 'remove_previous'; id: number }
  | { a: 'browser_hosts_retry' }
  | { a: 'unexclude'; match: 'app_id' | 'exe' | 'site'; value: string }
  | { a: 'pick_app' }
  | { a: 'retention'; days: number | null }
  | { a: 'login_item'; on: boolean }
  | { a: 'open_login_items' }
  | { a: 'share_usage'; on: boolean }
  | { a: 'appearance'; mode: 'light' | 'dark' | 'system' }
  // Under Wayland on GNOME or KDE: installs and enables, or disables and removes, the add-on that shows Daylens the window in front.
  | { a: 'wayland_addon'; on: boolean }
