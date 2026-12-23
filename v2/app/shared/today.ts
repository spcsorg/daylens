// Today's reads: an open hour, what Search calls Recent, the week and the month.
import type { AppTime, Source } from './types.ts'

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

// One piece of a day's work in the month: an hour title and the time recorded under it that day, opening at its first hour.
export interface DayPiece {
  title: string
  ms: number
  start_ms: number
}

export interface MonthView {
  month: string
  // Each day's longest pieces of work, longest first, at most three: the cards in its folder.
  days: { date: string; total_ms: number; pieces: DayPiece[]; apps: AppTime[] }[]
  apps: AppTime[]
  total_ms: number
  first_day: string | null
  today: string
}

// Where one app's month went: a browser's sites, any other app's windows by title, longest first.
export interface MonthApp {
  month: string
  id: string
  places: { name: string; site: boolean; ms: number }[]
}

export type TodayQuery = { q: 'hour'; start_ms: number } | { q: 'left_off' } | { q: 'week'; start: string } | { q: 'month'; month: string } | { q: 'month_app'; month: string; id: string }

export interface TodayResults {
  hour: HourDetail
  left_off: Source[]
  week: WeekView
  month: MonthView
  month_app: MonthApp
}
