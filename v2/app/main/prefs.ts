import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { paths } from './paths.ts'
import type { AiProvider } from '../shared/ai.ts'
import type { Cli } from '../shared/chat.ts'
import type { Bounds } from './handOver.ts'
import type { Place } from '../shared/types.ts'
import type { UsageLog } from './usage.ts'

export interface Prefs {
  aiProvider?: AiProvider
  appearance: 'light' | 'dark' | 'system'
  onboarded: boolean
  /** Enterprise: the person has pressed Start Daylens. */
  sawFirm?: boolean
  /** Where the person was when they switched to the other Daylens on this computer. */
  place?: Place
  /** Where the window was and how big, as it last closed. */
  window?: Bounds
  /** When Start Daylens was last pressed, or this person last signed in. Nothing earlier joins the record. */
  recordFrom?: number
  /** Enterprise: the AI the firm last said its people use in Chat. */
  firmAi?: Cli
  /** Enterprise: their first hour of work here has been counted. */
  firstHour?: true
  /** Unset until the person has seen the choice. */
  sharing?: boolean
  usage?: UsageLog
  /** The latest timesheet reminders shown, each named by the day its week starts. */
  timesheetReminders?: string[]
}

export function loadPrefs(): Prefs {
  try {
    return { appearance: 'system', onboarded: false, ...(JSON.parse(readFileSync(paths.prefs(), 'utf8')) as Partial<Prefs>) }
  } catch {
    return { appearance: 'system', onboarded: false }
  }
}

export function writePrefs(prefs: Prefs): void {
  mkdirSync(path.dirname(paths.prefs()), { recursive: true })
  writeFileSync(paths.prefs(), JSON.stringify(prefs))
}
