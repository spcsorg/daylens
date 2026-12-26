// Settings' reads and actions: what is kept out, how long history is kept, login and appearance.
import type { AppTime } from './types.ts'

export interface Exclusion {
  match: 'app_id' | 'exe' | 'site'
  value: string
  label: string
  is_default: boolean
}

export interface PrivacyView {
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

export type SettingsQuery = { q: 'privacy' } | { q: 'ai_sent' }
  | { q: 'has_previous' }
  | { q: 'previous'; search: string; offset: number }
  | { q: 'previous_item'; id: number }
  | { q: 'previous_edits'; start: number; end: number; apps: string[] }

export interface SettingsResults {
  has_previous: boolean
  previous: Omit<Previous, 'body'>[]
  previous_item: Previous | null
  previous_edits: Previous[]
  privacy: PrivacyView
  ai_sent: AiSend[]
}

export type SettingsAction =
  | { a: 'export_previous'; id: number }
  | { a: 'remove_previous'; id: number }
  | { a: 'browser_hosts_retry' }
  | { a: 'unexclude'; match: 'app_id' | 'exe' | 'site'; value: string }
  | { a: 'pick_app' }
  | { a: 'retention'; days: number | null }
  | { a: 'login_item'; on: boolean }
  | { a: 'open_login_items' }
  | { a: 'appearance'; mode: 'light' | 'dark' | 'system' }
  // Under Wayland on GNOME or KDE: installs and enables, or disables and removes, the add-on that shows Daylens the window in front.
  | { a: 'wayland_addon'; on: boolean }
