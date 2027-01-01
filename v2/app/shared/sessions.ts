// A day as sessions: unbroken stretches of work on one thing, from the minute they started to the minute they ended.
import type { Source } from './types.ts'

/** What a session, or part of one, was for: a project the record names, else the kind of work it was. */
export interface Work {
  key: string
  name: string
  // 1 to 6 picks a project colour; 0 is grey.
  color: number
  ms: number
}

/** An app or a site a session was spent in; the site when it was a page. */
export interface Place {
  app: { id: string; name: string }
  site: string | null
}

export interface Interval {
  start_ms: number
  end_ms: number
}

export interface TimeCorrection extends Interval {
  recorded: Interval
}

export interface SessionView extends Interval {
  recorded?: Interval
  // Time recorded in it, so a break inside leaves it shorter than its two ends; null when only browser history knows it.
  ms: number | null
  current: boolean
  title: string
  summary: string | null
  // The hour whose words these are, which editing the session edits; null while none of its hours has any.
  hour_ms: number | null
  edited: boolean
  // Longest first: the first gives the session its colour.
  work: Work[]
  // Longest first; none when all that is known is that a browser was in front.
  places: Place[]
}

export interface SessionDay {
  date: string
  total_ms: number
  sessions: SessionView[]
}

export interface Downtime extends Interval {
  token: string
  uncertain: boolean
}

export interface DaySessions extends SessionDay {
  today: string
  // Today shows the latest absence of at least 24 hours. An older day only shows one that covered the whole day.
  downtime: Downtime | null
}

export interface WeekSessions {
  start: string
  today: string
  days: SessionDay[]
  work: Work[]
}

/** One window or page of an open session, under the project or kind of work it belongs to. */
export interface SessionItem extends Source {
  // The title without the app's or site's own name on the end.
  label: string
  // The site of a page whose title and icon alone wouldn't say where it was.
  where: string | null
  // What it is that day, however often it was in front: its app or site, and its name.
  keys: string[]
  // The site's pages, when this stands for more than one.
  pages: SessionItem[]
}

export interface ProjectName {
  name: string
  folders: string[]
}

export interface WorkDetail extends Work {
  items: SessionItem[]
  // For a project: the ones it can be merged into, the ones the person merged into it, and the folders Daylens joined.
  project: { folders: string[]; others: ProjectName[]; merged: ProjectName[]; joined: ProjectName[] } | null
}

export interface SessionDetail {
  previous?: { id: number; title: string; body: string }[]
  start_ms: number
  groups: WorkDetail[]
  edit_id: number | null
}

export type SessionsQuery = { q: 'sessions'; date: string; times?: TimeCorrection[] } | { q: 'sessions_week'; start: string; times?: TimeCorrection[] } | { q: 'session'; start_ms: number; end_ms: number; apps?: string[] }

export interface SessionsResults {
  sessions: DaySessions
  sessions_week: WeekSessions
  session: SessionDetail
}
