// The Apps screen's reads: time by site and app over a day or a week, and one of them in detail.
import type { AppTime, DeleteWhat, Source } from './types.ts'

/** A site or an app, or the pages nothing names, which have neither. */
export interface Place {
  id: string
  name: string
  app_id: string | null
  site: string | null
  ms: number
}

interface Days {
  from: string
  days: number
  total_ms: number
  per_day: { date: string; total_ms: number }[]
  first_day: string | null
  today: string
}
export interface AppsView extends Days {
  apps: AppTime[]
}
export interface PlacesView extends Days {
  places: Place[]
}

/** `label` is the title without its site's or app's own name. */
export type Labelled = Source & { label: string }

interface Use {
  hours: { start_ms: number; ms: number }[]
  per_day: { date: string; ms: number }[]
}
export interface AppDetail extends Use {
  app: AppTime
  sources: Labelled[]
}
export interface PlaceDetail extends Use {
  place: Place
  sources: Labelled[]
  /** What removing it deletes, and what else goes with it: sites are matched by address, so removing Google removes Gmail. Empty for pages nothing names. */
  removes: Extract<DeleteWhat, { kind: 'app' | 'site' }>[]
  also: string[]
}

export type AppsQuery = { q: 'apps'; from: string; days: number } | { q: 'app'; id: string; from: string; days: number }

export interface AppsResults {
  apps: PlacesView
  app: PlaceDetail | null
}
