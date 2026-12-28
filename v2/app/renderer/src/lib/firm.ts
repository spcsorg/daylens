// What the firm's server last said, kept in memory only. A page shows it at once and asks again behind it.
import { useCallback, useEffect, useSyncExternalStore } from 'react'
import type { Cli } from '../../../shared/chat.ts'
import { matchesWeek, pickedAi, type Firm, type FirmAnswers, type FirmChange, type FirmPage, type FirmRead, type MyWeek } from '../../../shared/firm.ts'
import { act, keep } from './api.ts'

type Query = Record<string, string>
type Problem = 'network' | 'closed' | 'missing'

interface Answer {
  data: unknown
  error: Problem | null
  at: number
}

const answers = new Map<string, Answer>()
const asking = new Map<string, Promise<void>>()
const watching = new Set<() => void>()
// Count what makes an answer asked for earlier out of date: a change made, a page closed, the account turned away.
let changes = 0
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
  const age = () => `${changes} ${page && (closings.get(pageOf(page)) ?? 0)}`
  const started = age()
  const account = turnedAway
  const r = await act({ a: 'firm_read', ...(page && { page, query }) }).catch(() => ({ ok: false as const, error: 'network' }))
  if (account !== turnedAway) return
  if (started !== age()) return ask(page, query)
  const was = answers.get(key)
  if (r.ok) {
    const { data } = page ? (r.result as { data: unknown }) : { data: r.result }
    answers.set(key, { data: keep(was?.data, data), error: null, at: Date.now() })
    return say()
  }
  // The account itself was turned away, or the server has no such pages: nothing of the firm stays.
  if (r.error === 'denied' || (!page && r.error === 'missing')) {
    turnedAway++
    asking.clear()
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
  answers.set(key, { data: error === 'network' ? (was?.data ?? null) : null, error, at: Date.now() })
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
    if (key === null) return
    const last = answers.get(key)
    const week = page === 'my-week' && last?.error === 'network' && (last.data as MyWeek | null)
    if (week) void checkWeek(week.weekStart)
    else void load(...split(key))
  }, [key, page])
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
    // Offline at startup: a retry due while hidden waits for the window to return.
    else {
      const retry = () => {
        if (document.hidden) document.addEventListener('visibilitychange', retry, { once: true })
        else refetch()
      }
      const t = setTimeout(retry, 30_000)
      return () => {
        clearTimeout(t)
        document.removeEventListener('visibilitychange', retry)
      }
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

// The connection can drop after the firm accepts the week. Check that Monday, even if this week has changed.
async function checkWeek(weekStart: string): Promise<MyWeek | null> {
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
  return !answer?.error && week?.weekStart === weekStart ? week : null
}

/** Makes one change and waits until what it touched is up to date. Says what went wrong, in the server's words when it has them. */
export async function change(what: FirmChange): Promise<string | null> {
  const r = await act({ a: 'firm_change', ...what }).catch(() => ({ ok: false as const, error: 'network', message: undefined }))
  changes++
  if (!r.ok && r.error === 'network' && what.change === 'my-week') {
    const week = await checkWeek(what.body.weekStart)
    if (!week) return 'Couldn’t confirm this week’s status. Check again when you’re online.'
    if (matchesWeek(what.body, week)) return null
    return week.version === what.body.version ? 'Your firm hasn’t confirmed your changes. Check them before trying again.' : 'Your firm has a different version of this week.'
  }
  const page: FirmPage = what.change === 'my-week' ? 'my-week' : 'approvals'
  // A saved week comes back whole, so it is shown without asking for it again.
  const saved = r.ok && what.change === 'my-week' ? (r.result as { data: MyWeek }).data : null
  if (r.ok || r.error === 'refused') {
    const sheets = what.change === 'my-week' ? [] : what.change === 'approve' ? what.body.sheets : [what.body.sheet]
    await Promise.all([...answers].map(([key, answer]) => {
      const [read, query] = split(key)
      if (read === 'approval' && !sheets.some(s => s.id === query.id)) return
      if (saved && read === 'my-week') {
        if ((answer.data as MyWeek | null)?.weekStart === saved.weekStart) answers.set(key, { data: saved, error: null, at: Date.now() })
        return
      }
      if (read && pageOf(read) !== page) return
      const touched = r.ok && (read === 'approval' || (read === 'approvals' && (answer.data as FirmAnswers['approvals'] | null)?.people.some((p) => sheets.some((s) => s.id === p.sheet?.id))))
      return load(read, query).then(() => {
        // A failed refresh must not leave the actions for a sheet we just changed.
        const now = answers.get(key)
        if (touched && now?.error) answers.set(key, { ...now, data: null })
      })
    }))
    say()
  }
  if (r.ok) return null
  if (r.error === 'closed' || r.error === 'denied') void load(FIRM)
  if (r.error === 'denied' && what.change === 'my-week') return what.body.submit ? 'Week not sent. Check your sign-in and try again.' : 'Week not saved. Check your sign-in and try again.'
  return r.message ?? 'Daylens couldn’t reach your firm. Check your connection and try again.'
}
