// What the firm's server last said, kept in memory only. A page shows it at once and asks again behind it.
import { useCallback, useEffect, useSyncExternalStore } from 'react'
import type { Cli } from '../../../shared/chat.ts'
import { pickedAi, type Firm, type FirmAnswers, type FirmChange, type FirmPage, type FirmRead, type MyWeek } from '../../../shared/firm.ts'
import { act, keep } from './api.ts'

type Query = Record<string, string>
type Problem = 'network' | 'closed' | 'missing'

interface Answer {
  data: unknown
  error: Problem | null
  at: number
}

const answers = new Map<string, Answer>()
const invalidated = new WeakSet<Answer>()
const asking = new Map<string, Promise<void>>()
const watching = new Set<() => void>()
// A change can make a request already in flight out of date.
const outdated = new Set<string>()
let turnedAway = 0
const closings = new Map<string, number>()

const FIRM = ''
const PARENT: Partial<Record<FirmRead, FirmPage>> = { approval: 'approvals', person: 'people' }
const pageOf = (read: FirmRead) => PARENT[read] ?? (read as FirmPage)
const keyOf = (page: string, query: Query = {}) => `${page}?${new URLSearchParams(query)}`

const say = () => watching.forEach((fn) => fn())
const watch = (fn: () => void) => {
  watching.add(fn)
  return () => void watching.delete(fn)
}

const split = (key: string) => {
  const at = key.indexOf('?')
  return [key.slice(0, at) as FirmRead | '', Object.fromEntries(new URLSearchParams(key.slice(at + 1)))] as const
}

async function ask(page: FirmRead | '', query: Query = {}): Promise<void> {
  const key = keyOf(page, query)
  outdated.delete(key)
  const age = () => page && closings.get(pageOf(page))
  const started = age()
  const account = turnedAway
  const r = await act({ a: 'firm_read', ...(page && { page, query }) }).catch(() => ({ ok: false as const, error: 'network' }))
  if (account !== turnedAway) return
  if (outdated.has(key) || started !== age()) return ask(page, query)
  const was = answers.get(key)
  if (r.ok) {
    const data = page ? (r.result as { data: unknown } | null)?.data : r.result
    if (page === 'my-week' && !validWeek(data)) {
      answers.set(key, { data: was?.data ?? null, error: 'network', at: Date.now() })
      return say()
    }
    answers.set(key, { data: keep(was?.data, data), error: null, at: Date.now() })
    if (!was && page && !Object.keys(query).length && data) {
      performance.clearMarks(`firm-ready-${page}`)
      performance.mark(`firm-ready-${page}`)
    }
    return say()
  }
  // The account itself was turned away, or the server has no such pages: nothing of the firm stays.
  if (r.error === 'denied' || (!page && r.error === 'missing')) {
    turnedAway++
    asking.clear()
    outdated.clear()
    answers.set(keyOf(FIRM), { data: null, error: 'missing', at: Date.now() })
    for (const k of answers.keys()) if (k !== keyOf(FIRM)) answers.delete(k)
    return say()
  }
  // Their rights changed: everything of that page goes, and what is on screen is asked for again.
  if (r.error === 'closed' && page) {
    closings.set(pageOf(page), (closings.get(pageOf(page)) ?? 0) + 1)
    for (const k of [...answers.keys()]) {
      const [read, q] = split(k)
      if (!read || pageOf(read) !== pageOf(page)) continue
      answers.delete(k)
      if (read !== page && read === pageOf(page)) void load(read, q)
    }
    void load(FIRM)
  }
  const error = r.error === 'closed' || r.error === 'missing' ? r.error : 'network'
  answers.set(key, { data: error === 'network' && was && !invalidated.has(was) ? was.data : null, error, at: Date.now() })
  say()
}

function answerFor(key: string) {
  const answer = answers.get(key)
  if (answer || asking.has(key)) return answer
  // A refusal of the account cancels even the reads that haven't answered yet.
  const firm = answers.get(keyOf(FIRM))
  return firm?.error === 'missing' ? firm : undefined
}

function load(page: FirmRead | '', query?: Query): Promise<void> {
  const key = keyOf(page, query)
  const now = asking.get(key)
  if (now) return now
  const next = ask(page, query).finally(() => {
    if (asking.get(key) === next) asking.delete(key)
  })
  const retry = page && answerFor(key)?.data === null
  asking.set(key, next)
  if (retry) {
    answers.delete(key)
    say()
  }
  return next
}

/** What the server last said of a page, if anything. */
export const known = <P extends FirmRead>(page: P, query?: Query) => (answers.get(keyOf(page, query))?.data ?? null) as FirmAnswers[P] | null

/** A week as the firm has it now, or null when it can't be reached. */
export async function latestWeek(weekStart: string): Promise<MyWeek | null> {
  const query = { date: weekStart }
  // One already on its way may have been asked for too early.
  await asking.get(keyOf('my-week', query))
  await load('my-week', query)
  const answer = answers.get(keyOf('my-week', query))
  return answer && !answer.error && validWeek(answer.data) ? answer.data : null
}

/** Gets a page ready before it is opened, unless it already is. */
export function prepare(page: FirmRead, query?: Query): void {
  if (!answers.has(keyOf(page, query))) void load(page, query)
}

const FRESH = 60_000

/** Asks once it opens and again when the window comes back, after a minute away. */
function useAnswer(page: FirmRead | '' | null, query?: Query) {
  const key = page === null ? null : keyOf(page, query)
  const answer = useSyncExternalStore(watch, () => (key === null ? undefined : answerFor(key)))
  const refetch = useCallback(() => {
    if (key !== null) void load(...split(key))
  }, [key])
  useEffect(refetch, [refetch])
  useEffect(() => {
    const back = () => {
      if (!document.hidden && key !== null && Date.now() - (answers.get(key)?.at ?? 0) > FRESH) refetch()
    }
    window.addEventListener('focus', back)
    document.addEventListener('visibilitychange', back)
    return () => {
      window.removeEventListener('focus', back)
      document.removeEventListener('visibilitychange', back)
    }
  }, [key, refetch])
  return { answer, refetch }
}

/** A page's data: null until it has first arrived. */
export function useFirm<P extends FirmRead>(page: P | null, query?: Query): { data: FirmAnswers[P] | null; error: Problem | null; refetch: () => void } {
  const { answer, refetch } = useAnswer(page, query)
  return { data: (answer?.data ?? null) as FirmAnswers[P] | null, error: answer?.error ?? null, refetch }
}

/** The places the firm gives someone, remembered by name alone so the sidebar opens with them. */
type Places = Pick<Firm, 'pages' | 'chat' | 'ai'>
const NONE: Places = { pages: [], chat: false }

export function useFirmPages(memberId: string | undefined): Places & { ai: Cli | null; firm: Firm | null } {
  const { answer, refetch } = useAnswer(memberId ? FIRM : null)
  const firm = answer?.data as Firm | null | undefined
  const saved = `daylens.firmPlaces.${memberId}`
  const before = useSyncExternalStore(watch, () => remembered(saved))
  useEffect(() => {
    if (!memberId || !answer) return
    if (firm) localStorage.setItem(saved, JSON.stringify({ pages: firm.pages, chat: firm.chat, ai: firm.ai } satisfies Places))
    else if (answer.error === 'missing') localStorage.removeItem(saved)
    // Offline as the app opened: ask again until the firm has answered.
    else {
      const t = setTimeout(refetch, 30_000)
      return () => clearTimeout(t)
    }
  }, [answer, firm, memberId, refetch, saved])
  useEffect(() => {
    if (!firm) return
    for (const page of firm.pages) prepare(page)
  }, [firm])
  const places = firm ?? (answer?.error === 'missing' || !memberId ? NONE : before)
  return { pages: places.pages, chat: places.chat, ai: pickedAi(places), firm: firm ?? null }
}

const names = new Map<string, { text: string | null; places: Places }>()

function remembered(key: string): Places {
  const text = localStorage.getItem(key)
  const was = names.get(key)
  if (was && was.text === text) return was.places
  const places = text ? (JSON.parse(text) as Places) : NONE
  names.set(key, { text, places })
  return places
}

function validWeek(data: unknown): data is MyWeek {
  const week = data as Partial<MyWeek> | null
  return typeof week?.weekStart === 'string' && Number.isInteger(week.version) && Array.isArray(week.lines)
    && week.lines.every(line => line && typeof line.description === 'string' && typeof line.hours === 'number')
}

export const confirmed = (week: MyWeek, { version, lines }: Pick<MyWeek, 'version' | 'lines'>) =>
  week.version > version && week.lines.length === lines.length && week.lines.every((saved) =>
    lines.some((line) => line.date === saved.date && line.projectId === saved.projectId && line.taskId === saved.taskId && line.hours === saved.hours && line.description.trim() === saved.description))

// The connection can drop after the firm accepts the week. Check that Monday, even if this week has changed.
async function checkSend({ weekStart, version, lines, submit }: Extract<FirmChange, { change: 'my-week' }>['body']): Promise<string | null> {
  const query = { date: weekStart }
  await load('my-week', query)
  const answer = answers.get(keyOf('my-week', query))
  const week = known('my-week', query)
  for (const [key, old] of answers) {
    if (split(key)[0] !== 'my-week' || (old.data as MyWeek | null)?.weekStart !== weekStart) continue
    if (answer && !answer.error && week?.weekStart === weekStart) answers.set(key, answer)
    else answers.set(key, { ...old, error: 'network' })
  }
  say()
  if (!week || answer?.error || week.weekStart !== weekStart) return 'Couldn’t confirm whether your week was sent. Check its status when you’re back online.'
  if (submit && week.status !== 'submitted' && week.status !== 'approved') return 'Your firm hasn’t confirmed this week. Check it before sending again.'
  const matches = confirmed(week, { version, lines })
  return matches ? null : 'Your firm has a different version of this week.'
}

/** Makes one change and waits until what it touched is up to date. Says what went wrong, in the server's words when it has them. */
export async function change(what: FirmChange): Promise<string | null> {
  const r = await act({ a: 'firm_change', ...what }).catch(() => ({ ok: false as const, error: 'network', message: undefined }))
  const mine = what.change === 'my-week' || what.change === 'request-change' || what.change === 'request-project'
  const sheets = mine || what.change === 'review-project' ? [] : what.change === 'approve' ? what.body.sheets : [what.body.sheet]
  const affected = (read: string, query: Query) => read !== 'approval' || sheets.some(s => s.id === query.id)
  for (const key of asking.keys()) if (affected(...split(key))) outdated.add(key)
  if (!r.ok && r.error === 'network' && what.change === 'my-week') return checkSend(what.body)
  const page: FirmPage = mine ? 'my-week' : 'approvals'
  // A saved week comes back whole, so it is shown without asking for it again.
  const saved = r.ok && mine ? (r.result as { data: MyWeek } | null)?.data : null
  if (r.ok && what.change === 'request-project' && (!validWeek(saved) || saved.weekStart !== what.body.weekStart || !saved.projectRequest)) {
    return 'Couldn’t confirm your request. Check this week before trying again.'
  }
  if (r.ok && what.change === 'my-week' && (!validWeek(saved) || saved.weekStart !== what.body.weekStart ||
    !confirmed(saved, what.body) || (what.body.submit && saved.status !== 'submitted' && saved.status !== 'approved'))) {
    return checkSend(what.body)
  }
  if (r.ok && what.change === 'request-change' && (!validWeek(saved) || saved.weekStart !== what.body.weekStart || saved.changeRequest !== what.body.reason.trim())) {
    return 'Couldn’t confirm your request. Check this week before trying again.'
  }
  if (r.ok || r.error === 'refused') {
    const changed = r.ok ? sheets : []
    await Promise.all([...answers].map(([key, answer]) => {
      const [read, query] = split(key)
      if (!affected(read, query)) return
      if (saved && read === 'my-week') {
        if ((answer.data as MyWeek | null)?.weekStart === saved.weekStart) answers.set(key, { data: saved, error: null, at: Date.now() })
        return
      }
      // A failed refresh must not bring back the actions for a sheet we just changed.
      if (read === 'approval' && changed.some((s) => s.id === query.id)) invalidated.add(answer)
      if (read === 'approvals' && (answer.data as FirmAnswers['approvals'] | null)?.people?.some((p) => changed.some((s) => s.id === p.sheet?.id))) invalidated.add(answer)
      if (!read || pageOf(read) === page) return load(read, query)
    }))
    say()
  }
  if (r.ok) return null
  if (r.error === 'closed' || r.error === 'denied') void load(FIRM)
  if (r.error === 'denied' && what.change === 'my-week') return what.body.submit ? 'Week not sent. Check your sign-in and try again.' : 'Week not saved. Check your sign-in and try again.'
  return r.message ?? 'Daylens couldn’t reach your firm. Check your connection and try again.'
}
