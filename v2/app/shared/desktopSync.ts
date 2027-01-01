export interface SyncConfig {
  cleanHours?: true
  appRules?: import('./managedApps.ts').AppRule[]
  clients: { id: string; name: string; code: string; aliases: string[]; domains: string[]; emailDomains: string[] }[]
  projects: { id: string; clientId: string; name: string; code: string; keywords: string[] }[]
  timeZone: string
}

export interface DayBlock {
  groupStartMs?: number
  id: string
  startMs: number
  endMs: number
  kind: 'work' | 'idle' | 'away'
  label: string | null
  summary: string | null
  app: string | null
  clientId: string | null
  projectId: string | null
  confidence: number | null
  /** 'corrected' when the person set the client or project in an hour edit, 'auto' when Daylens matched it, null when nothing did. */
  attribution: 'auto' | 'corrected' | null
}

export interface SyncBlock extends DayBlock {
  revision: number
  deleted: boolean
}

export type HeldReceipt = Pick<DayBlock, 'id' | 'startMs' | 'endMs'>

export interface SyncPayload {
  deviceId: string
  platform: 'windows' | 'macos' | 'linux'
  appVersion: string
  blocks: SyncBlock[]
}

/** The last week, when its timesheet isn't sent. */
export interface TimesheetUnsent {
  weekStart: string
}
