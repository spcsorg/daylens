export interface SyncConfig {
  clients: { id: string; name: string; code: string; aliases: string[]; domains: string[]; emailDomains: string[] }[]
  projects: { id: string; clientId: string; name: string; code: string; keywords: string[] }[]
  timeZone: string
}

export interface DayBlock {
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
}

export interface SyncBlock extends DayBlock {
  revision: number
  deleted: boolean
}

export interface SyncPayload {
  deviceId: string
  platform: 'windows' | 'macos' | 'linux'
  appVersion: string
  blocks: SyncBlock[]
}
