// Today's reads: an open hour, what Search calls Recent, the week and the month.
import type { Work } from './sessions.ts'
import type { Source } from './types.ts'

export interface HourDetail {
  start_ms: number
  detail: string | null
  sources: Source[]
  edit_id: number | null
}

export type TodayAction =
  | { a: 'edit_hour'; start_ms: number; title?: string; summary?: string }
  | { a: 'undo_hour_edit'; start_ms: number; edit_id: number }
  // Null makes a merged project its own again.
  | { a: 'merge_project'; from: string[]; into: string[] | null }
  // Takes a folder out of the project Daylens joined it to, or lets Daylens join it again.
  | { a: 'split_project'; folder: string; apart: boolean }

export interface WeekBlock {
  start_ms: number
  title: string
  // Time recorded in the hour, so the week can say how long each piece of work took.
  ms: number
  // AI or the person wrote the hour's title; hours titled from their facts stay in the grid but are not pieces of work.
  written: boolean
  // Mostly spent in a calling app, or titled as a call; Enterprise draws calls in their own tint.
  call: boolean
}

const CALL_APP = /^(zoom(\.us)?|(microsoft )?teams|google meet|facetime|webex)$/i
const CALL_TITLE = /\b(call|meeting|standup)\b/i

/** An hour mostly spent in a calling app, or titled as a call. */
export function isCall(app: string | undefined, title: string): boolean {
  return CALL_APP.test(app ?? '') || CALL_TITLE.test(title)
}

export interface WeekView {
  start: string
  days: { date: string; total_ms: number; blocks: WeekBlock[] }[]
  total_ms: number
  first_day: string | null
  today: string
}

// One piece of a day's work in the month: the sessions with one title and their time that day, opening at the first of them.
// A colour is a project's number, 0 when what it was for has none.
export interface DayPiece {
  title: string
  ms: number
  start_ms: number
  color: number
}

export interface MonthDay {
  date: string
  total_ms: number
  // The colour of what most of the day went to.
  color: number
  // The day's longest pieces of work, longest first, at most three: the cards in its folder.
  pieces: DayPiece[]
  // The day's time by colour, in the same order every day.
  work: { color: number; ms: number }[]
  // Its sites and apps, longest first.
  apps: { id: string; ms: number }[]
}

/** A site or an app, or the pages nothing names, which have neither. */
export interface MonthPlace {
  id: string
  name: string
  app_id: string | null
  site: string | null
  ms: number
  color: number
}

export interface MonthView {
  month: string
  days: MonthDay[]
  apps: MonthPlace[]
  work: Work[]
  total_ms: number
  first_day: string | null
  today: string
}

// Where one site's or app's month went: its pages or windows by title, longest first.
export interface MonthApp {
  month: string
  id: string
  places: { name: string; ms: number }[]
}

export type TodayQuery = { q: 'hour'; start_ms: number } | { q: 'left_off' } | { q: 'week'; start: string } | { q: 'month'; month: string } | { q: 'month_app'; month: string; id: string }

export interface TodayResults {
  hour: HourDetail
  left_off: Source[]
  week: WeekView
  month: MonthView
  month_app: MonthApp
}
