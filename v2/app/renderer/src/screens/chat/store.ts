// Chat's state, kept outside the screen so an answer goes on arriving while another screen is open.
import { useSyncExternalStore } from 'react'
import type { ChatDay, ChatHarness, ChatSource, Exchange, Lookup, Pick } from '../../../../shared/chat.ts'
import { CLAUDE_FIRST } from '../../../../shared/firm.ts'
import { bridge, query } from '../../lib/api.ts'
import { modelName } from './words.ts'

/** What has arrived of an answer still being written. */
export interface Live {
  lookups: Lookup[]
  text: string
  sources: ChatSource[]
  since: number
}

export interface NamedPick extends Pick {
  name: string
}

interface State {
  tab: 'chats' | 'agents'
  // The open conversation; null is a new one.
  chat: number | null
  exchanges: Exchange[]
  // The conversation being had in Search, which Chat isn't moved to.
  aside: Exchange[]
  live: ReadonlyMap<number, Live>
  // Conversations being answered now, by the exchange.
  answering: ReadonlyMap<number, number>
  // Null until first read.
  days: ChatDay[] | null
  daysFailed: boolean
  harnesses: ChatHarness[] | null
  pick: NamedPick | null
  // The agent session open in Agents.
  agent: string | null
  // A question sent while its conversation was still being answered, by conversation; it goes out when that ends.
  next: ReadonlyMap<number, string>
  // What is typed and not sent, by conversation; null is a new one. Never saved.
  drafts: ReadonlyMap<number | null, string>
  // When a question was last put in the box from elsewhere, so coming back to Chat doesn't put it there again.
  placed: number
  // An answer has landed since the person last left Chat.
  ready: boolean
  // Why a waiting question couldn't go out, until the person is told.
  failed: Error | null
}

const PICK = 'daylens.chatPick'

function savedPick(): NamedPick | null {
  try {
    const saved = JSON.parse(localStorage.getItem(PICK) ?? 'null') as NamedPick | null
    return saved?.harness === 'daylens' ? null : saved
  } catch {
    return null
  }
}

let state: State = { tab: 'chats', chat: null, exchanges: [], aside: [], live: new Map(), answering: new Map(), days: null, daysFailed: false, harnesses: null, pick: savedPick(), agent: null, next: new Map(), drafts: new Map(), placed: 0, ready: false, failed: null }
const subs = new Set<() => void>()
export function set(next: Partial<State>): void {
  state = { ...state, ...next }
  for (const s of subs) s()
}
export const get = () => state
const listen = (f: () => void) => (subs.add(f), () => void subs.delete(f))
export const useChat = () => useSyncExternalStore(listen, get)
export const useAnswerReady = () => useSyncExternalStore(listen, () => state.ready)

const without = <K, V>(map: ReadonlyMap<K, V>, key: K) => new Map([...map].filter(([k]) => k !== key))

bridge.onReader((e) => {
  if (e.e === 'chat_lookup' || e.e === 'chat_text') {
    const was = state.live.get(e.exchange_id)
    if (!was) return
    // A lookup after some words means those weren't the answer.
    const next = e.e === 'chat_lookup' ? { ...was, lookups: [...was.lookups, e.lookup], text: '', sources: [] } : { ...was, text: was.text + e.text, sources: e.sources }
    set({ live: new Map(state.live).set(e.exchange_id, next) })
  } else if (e.e === 'chat_done') {
    if (e.exchange.state === 'answered' || e.exchange.state === 'stopped') warm()
    set({
      live: without(state.live, e.exchange.id),
      answering: without(state.answering, e.exchange.id),
      ready: state.ready || (e.exchange.state === 'answered' && !state.aside.some((x) => x.id === e.exchange.id)),
      exchanges: state.exchanges.map((x) => (x.id === e.exchange.id ? e.exchange : x)),
      aside: state.aside.map((x) => (x.id === e.exchange.id ? e.exchange : x)),
    })
    // An answer can name its chat.
    void loadDays()
    follow(e.exchange)
    // Its list has changed since it was read: Retry then asks one still offered.
    if (e.exchange.state === 'no_model' || (e.exchange.state === 'signed_out' && e.exchange.harness === 'claude')) void loadHarnesses().catch(() => {})
  } else if (e.e === 'chat_ai') {
    void loadHarnesses().catch(() => {})
  } else if (e.e === 'changed' && e.kinds.some((k) => ['correction', 'deletion', 'retention', 'reset', 'connected'].includes(k))) {
    void loadDays()
    if (state.chat !== null) void read(state.chat)
    const aside = state.aside[0]?.chat_id
    if (aside !== undefined) void query({ q: 'chat', chat_id: aside }).then((now) => state.aside[0]?.chat_id === aside && set({ aside: now }))
  }
})

export async function loadDays(): Promise<void> {
  if (state.daysFailed) set({ daysFailed: false })
  try {
    set({ days: await query({ q: 'chats' }) })
  } catch {
    // Nothing older stays up: it could name what a deletion has since taken.
    set({ days: null, daysFailed: true })
  }
}

// Which looks for the AIs were started and shown last: one that comes back after a newer one is dropped.
let looks = 0
let lookShown = 0

export async function loadHarnesses(): Promise<void> {
  const n = ++looks
  const harnesses = await query({ q: 'chat_harnesses' })
  if (n < lookShown) return
  lookShown = n
  set({ harnesses, pick: settle(state.pick, harnesses) })
}

/**
 * The pick kept while it is still offered, else its AI's own first choice of model. Null until the person has chosen an
 * AI here: nothing goes to one they didn't pick. In a firm's Daylens the firm picked, so there is only one.
 */
function settle(pick: NamedPick | null, all: ChatHarness[]): NamedPick | null {
  if (all.length === 1) {
    const [only] = all as [ChatHarness]
    if (only.firmOffer && pick?.harness === 'daylens' && pick.model === CLAUDE_FIRST) return pick
    if (only.state !== 'ready' || !only.models.length) return null
    return pick?.harness === only.id && only.models.some((m) => m.id === pick.model) ? pick : firstOf(only)
  }
  if (!pick) return null
  const ready = all.filter((h) => h.state === 'ready' && h.models.length)
  if (ready.some((h) => h.id === pick.harness && h.models.some((m) => m.id === pick.model))) return pick
  // An AI signed out for a moment keeps its place, so asking it says what is wrong.
  const h = ready.find((r) => r.id === pick.harness)
  return h ? firstOf(h) : pick
}

export const firstOf = (h: ChatHarness) => pickOf(h, (h.models.find((m) => m.is_default) ?? h.models[0]!).id, null)

export function pickOf(h: ChatHarness, model: string, effort: string | null): NamedPick {
  const m = h.models.find((x) => x.id === model)!
  // Lookups do the work here, so the lightest effort answers as well and much sooner.
  return { harness: h.id, model, name: modelName(m.name), effort: effort && m.efforts.includes(effort) ? effort : (m.efforts[0] ?? null) }
}

/** Gets the picked AI started, so the next answer comes sooner. Its failures show when a question meets them. */
export function warm(): void {
  if (state.pick) void query({ q: 'chat_warm', pick: wire(state.pick) }).catch(() => {})
}

// Accepting the firm's offer lasts only while this app is open and Claude Code stays signed out.
export function acceptFirmClaude(): void {
  if (state.harnesses?.[0]?.firmOffer) set({ pick: { harness: 'daylens', model: CLAUDE_FIRST, name: 'Firm Claude', effort: null } })
}

export function choose(pick: NamedPick): void {
  localStorage.setItem(PICK, JSON.stringify(pick))
  set({ pick })
  warm()
}

// Which reading of a conversation is the latest: one that comes back after another was opened, or asked in, is dropped.
let reading = 0

export async function open(chat: number | null): Promise<void> {
  set({ tab: 'chats' })
  if (chat !== null) return read(chat)
  reading++
  set({ chat: null, exchanges: [] })
}

async function read(chat: number): Promise<void> {
  const n = ++reading
  const exchanges = await query({ q: 'chat', chat_id: chat })
  if (n !== reading) return
  if (exchanges.length) return set({ chat, exchanges })
  // Gone, with the history it drew on or by hand. What was still to be sent in it stays in the box.
  unwait(chat)
  const draft = state.drafts.get(chat)
  set({ chat: null, exchanges: [], drafts: without(state.drafts, chat) })
  giveBack(draft, null)
}

const wire = ({ harness, model, effort }: Pick): Pick => ({ harness, model, effort })

/** `from`: the conversation it was sent in, null for a new one. If the person has left that, they stay where they are. */
function begun(x: Exchange, from: number | null): void {
  const here = state.chat === from
  // What was typed since the question went out belongs to the conversation it started.
  if (from === null) set({ drafts: without(new Map(state.drafts).set(x.chat_id, state.drafts.get(null) ?? ''), null) })
  if (here) {
    reading++
    set({ chat: x.chat_id, exchanges: put(state.exchanges, x) })
  }
  if (state.aside[0]?.chat_id === x.chat_id) set({ aside: put(state.aside, x) })
  follows(x)
}

const put = (all: Exchange[], x: Exchange) => [...all.filter((e) => e.id !== x.id), x]

/** Its answer is on its way, wherever it is shown. */
function follows(x: Exchange): void {
  set({
    live: new Map(state.live).set(x.id, { lookups: [], text: '', sources: [], since: Date.now() }),
    answering: new Map(state.answering).set(x.id, x.chat_id),
  })
  void loadDays()
}

export async function ask(question: string, chat: number | null = state.chat): Promise<void> {
  if (!state.pick) return
  begun(await query({ q: 'chat_ask', chat_id: chat, question, pick: wire(state.pick) }), chat)
}

// Counts the conversations had in Search, so an answer to one that was left can't come back into the next.
let talk = 0

/** Ends the conversation in Search. It stays in Chat. */
export function leaveAside(): void {
  talk++
  set({ aside: [] })
}

/** Asks from Search: a new conversation, or the one being had there. */
export async function askAside(question: string, chat: number | null): Promise<void> {
  const mine = talk
  const x = await query({ q: 'chat_ask', chat_id: chat, question, pick: wire(state.pick!) })
  if (mine === talk) set({ aside: chat === null ? [x] : put(state.aside, x) })
  follows(x)
}

export const type = (text: string, chat: number | null = state.chat): void => set({ drafts: new Map(state.drafts).set(chat, text) })

/** Opens a new chat with this in the box, to change or send. */
export function start(text: string, placed = Date.now()): void {
  void open(null)
  type(text)
  set({ placed })
}

/** Holds a question until the answer being written is done. */
export const wait = (question: string): void => {
  if (state.chat !== null) set({ next: new Map(state.next).set(state.chat, question) })
}

/** Puts text back in a conversation's box, before anything typed there since. */
export function giveBack(text: string | undefined, chat: number | null): void {
  if (text) type([text, state.drafts.get(chat)].filter(Boolean).join('\n'), chat)
}

export function unwait(chat: number): void {
  const question = state.next.get(chat)
  set({ next: without(state.next, chat) })
  giveBack(question, chat)
}

/** An answer ended: the question waiting on it goes out, or back in the box when it was stopped or failed. */
function follow({ chat_id: chat, state: ended }: Exchange): void {
  const question = state.next.get(chat)
  if (question === undefined) return
  if (ended !== 'answered' || !state.pick) return unwait(chat)
  set({ next: without(state.next, chat) })
  ask(question, chat).catch((failed: Error) => {
    giveBack(question, chat)
    set({ failed })
  })
}

export async function retry(x: Exchange, pick: NamedPick | null = state.pick): Promise<void> {
  if (!pick) return
  if (pick !== state.pick) choose(pick)
  begun(await query({ q: 'chat_retry', exchange_id: x.id, pick: wire(pick) }), x.chat_id)
}

export const stop = (id: number) => void query({ q: 'chat_stop', exchange_id: id })

export async function rename(chat: number, title: string): Promise<void> {
  const named = title.trim()
  if (named && state.days) set({ days: state.days.map((d) => ({ ...d, chats: d.chats.map((c) => (c.id === chat ? { ...c, title: named } : c)) })) })
  try {
    await query({ q: 'chat_rename', chat_id: chat, title })
  } finally {
    await loadDays()
  }
}

export async function remove(chat: number): Promise<void> {
  set({ next: without(state.next, chat), drafts: without(state.drafts, chat) })
  await query({ q: 'chat_delete', chat_id: chat })
  if (state.chat === chat) set({ chat: null, exchanges: [] })
  await loadDays()
}
