// Search's reads: results across every day, and a warm-up when the overlay opens.
import type { PageBlock } from './page.ts'
import type { SearchResults } from '../../retrieval/search.ts'

export type { FoundHour, FoundItem, SearchResults } from '../../retrieval/search.ts'

/** The time on the app or site typed, with what it went to. */
export interface SearchTime {
  name: string
  app_id: string | null
  // The address used most, for a site.
  site: string | null
  // What was typed with the name finished, or null when it isn't the start of it.
  full: string | null
  // Time was asked for, in so many words, rather than a name typed.
  asked: boolean
  // Local dates, both included; `dated` when the person typed them, else the last `days`, or all of them.
  from: string
  to: string
  dated: boolean
  days: 7 | 30 | null
  // The total and each day, or nothing when there is none in those days.
  blocks: PageBlock[]
  // A browser's sites, which have no address of their own to open here, or the pages, files and windows of anything else.
  rows: { name: string; app_id: string | null; app_name: string | null; site: string | null; url: string | null; ms: number; last_ms: number | null }[]
}

export type SearchQuery = { q: 'search'; text: string; per_group: number } | { q: 'search_time'; text: string; days?: 7 | 30 | null } | { q: 'search_warm' }

export interface SearchResultsByQuery {
  search: SearchResults
  search_time: SearchTime | null
  search_warm: number
}
