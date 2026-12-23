// The Apps screen's reads: time by app over a day or a week, and one app's detail.
import type { AppTime, Source } from './types.ts'

export interface AppsView {
  from: string
  days: number
  apps: AppTime[]
  total_ms: number
  per_day: { date: string; total_ms: number }[]
  first_day: string | null
  today: string
}

export interface AppDetail {
  app: AppTime
  hours: { start_ms: number; ms: number }[]
  per_day: { date: string; ms: number }[]
  /** `label` is the title without its site's or app's own name. */
  sources: (Source & { label: string })[]
  browser: boolean
}

export type AppsQuery = { q: 'apps'; from: string; days: number } | { q: 'app'; id: string; from: string; days: number }

export interface AppsResults {
  apps: AppsView
  app: AppDetail | null
}
