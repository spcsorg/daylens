// Chat: conversations with the person's own Claude Code or Codex about their record, and their coding agents' sessions.
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ChatDay } from '../../../../shared/chat.ts'
import { addDays, clock, dateKey, dayMonth } from '../../lib/format.ts'
import { bridge, query } from '../../lib/api.ts'
import { Icon } from '../../ui/Icon.tsx'
import { useToast } from '../../ui/overlays.tsx'
import { errorText } from '../../ui/status.tsx'
import { sessionAt } from '../today/sessionAt.ts'
import { SessionCardAt } from '../today/SessionCard.tsx'
import { Agent, AgentList } from './Agents.tsx'
import { useChatBadge } from './badge.ts'
import { Composer } from './Composer.tsx'
import { ChooseAi } from './ChooseAi.tsx'
import { Thread } from './Thread.tsx'
import { get, loadDays, loadHarnesses, open, remove, set, start, stop, unwait, useChat, warm } from './store.ts'
import { repeated } from './words.ts'
import './chat.css'

export function Chat({ draft, onMark }: { draft: { text: string; n: number } | null; onMark: (name: string) => void }) {
  const chat = useChat()
  const waiting = useChatBadge()
  // The session an answer's hour is in, opened over the conversation.
  const [session, setSession] = useState<number | null>(null)
  const toast = useToast()
  const openSession = async (at: number) => {
    const day = await query({ q: 'sessions', date: dateKey(new Date(at)) }).catch(() => null)
    if (day && sessionAt(day.sessions, at)) setSession(at)
    else toast({ text: day ? 'Nothing is left of that hour in your record.' : 'Couldn’t open that hour. Try again.', error: true })
  }
  useEffect(() => {
    if (draft && draft.n > get().placed) start(draft.text, draft.n)
  }, [draft])
  useEffect(() => {
    if (!chat.failed) return
    toast({ text: errorText(chat.failed.message), error: true })
    set({ failed: null })
  }, [chat.failed, toast])
  // Before the next screen paints, so the dot never flashes on the way out.
  useLayoutEffect(() => () => set({ ready: false }), [])
  useEffect(() => {
    void loadDays()
    void loadHarnesses()
    warm()
  }, [])
  // Someone who left to sign in or install one comes back to it ready.
  const settled = chat.harnesses?.every((h) => h.state === 'ready')
  useEffect(() => {
    if (settled) return
    const again = () => void loadHarnesses()
    window.addEventListener('focus', again)
    return () => window.removeEventListener('focus', again)
  }, [settled])
  useLayoutEffect(() => {
    onMark('chat_painted')
    if (chat.tab === 'agents') onMark('agents_painted')
  }, [chat.tab, onMark])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Search, a session and the model list each take their own keys while they are open.
      if (e.defaultPrevented || e.isComposing || document.querySelector('[role="dialog"]')) return
      const command = bridge.platform === 'darwin' ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey
      if (command && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'n') {
        e.preventDefault()
        void open(null)
      }
      const last = get().exchanges.at(-1)
      if (e.key === 'Escape' && get().tab === 'chats' && last?.state === 'answering') stop(last.id)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const empty = chat.exchanges.length === 0
  const waitingHere = chat.chat === null ? undefined : chat.next.get(chat.chat)
  const none = empty && (chat.pick ? chat.harnesses?.every((h) => h.state === 'off') : chat.harnesses !== null)
  const composer = useSlide(empty)
  return (
    <div className="chat">
      <aside className="chat-side" aria-label="Chat">
        <div className="chat-tabs-row">
          <div className="chat-tabs" role="tablist" data-on={chat.tab}>
            <button type="button" role="tab" aria-selected={chat.tab === 'chats'} onClick={() => set({ tab: 'chats' })}>
              Chats
            </button>
            <button type="button" role="tab" aria-selected={chat.tab === 'agents'} onClick={() => set({ tab: 'agents' })}>
              Agents{waiting > 0 && <span className="chat-count">{waiting}</span>}
            </button>
          </div>
          {chat.tab === 'chats' && (
            <button type="button" className="chat-icon-btn" title="New chat" aria-label="New chat" onClick={() => void open(null)}>
              <Icon name="plus" />
            </button>
          )}
        </div>
        {chat.tab === 'chats' ? <Chats days={chat.days} open={chat.chat} answering={new Set(chat.answering.values())} /> : <AgentList />}
      </aside>
      {chat.tab === 'agents' ? (
        <Agent onAsk={start} />
      ) : (
        <section className="chat-main" data-empty={empty || undefined}>
          {none ? (
            <ChooseAi />
          ) : (
            <>
              {empty ? <h1 className="chat-hello">What do you want to know?</h1> : <Thread key={chat.chat} exchanges={chat.exchanges} waiting={waitingHere === undefined ? undefined : { question: waitingHere, onEdit: () => unwait(chat.chat!) }} onOpenHour={(at) => void openSession(at)} />}
              <div className="chat-composer-slot" ref={composer}>
                <Composer up={!empty} />
              </div>
            </>
          )}
        </section>
      )}
      {session !== null && <SessionCardAt key={session} at={session} onClose={() => setSession(null)} onAsk={start} onMark={onMark} />}
    </div>
  )
}

/** The composer slides from the middle to its place at the foot as the first question goes out, and back for a new chat. */
function useSlide(empty: boolean) {
  const ref = useRef<HTMLDivElement>(null)
  const top = useRef<number | null>(null)
  const was = useRef(empty)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const now = el.getBoundingClientRect().top
    if (was.current && !empty && top.current !== null && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      el.animate([{ transform: `translateY(${top.current - now}px)` }, { transform: 'none' }], { duration: 320, easing: 'cubic-bezier(0.32, 0.72, 0, 1)' })
    }
    was.current = empty
    top.current = now
  })
  return ref
}

function heading(day: string): string {
  const today = dateKey(new Date())
  if (day === today) return 'Today'
  if (day === addDays(today, -1)) return 'Yesterday'
  return dayMonth(day)
}

/** Back to the row's own button after Keep or Escape, so the keyboard keeps its place. */
const refocus = (id: number) => requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-chat="${id}"] .chat-row-trash`)?.focus())

function Chats({ days, open: current, answering }: { days: ChatDay[]; open: number | null; answering: ReadonlySet<number> }) {
  const [asking, setAsking] = useState<number | null>(null)
  return (
    <div className="chat-list">
      {days.map(({ day, chats }) => {
        const alike = repeated(chats)
        return (
        <section key={day} aria-label={heading(day)}>
          <h2 className="chat-day">{heading(day)}</h2>
          {chats.map((c) =>
            asking === c.id ? (
              <div key={c.id} className="chat-row chat-row-delete" role="group" aria-label={`Delete ${c.title}`} onKeyDown={(e) => {
                if (e.key !== 'Escape') return
                e.preventDefault()
                setAsking(null)
                refocus(c.id)
              }}>
                <span className="chat-row-title">Delete this chat?</span>
                <button
                  type="button"
                  onClick={() => {
                    setAsking(null)
                    refocus(c.id)
                  }}
                >
                  Keep
                </button>
                <button
                  type="button"
                  className="danger"
                  autoFocus
                  onClick={() => {
                    setAsking(null)
                    void remove(c.id)
                  }}
                >
                  Delete
                </button>
              </div>
            ) : (
              <div key={c.id} className="chat-row" data-chat={c.id} data-current={current === c.id || undefined}>
                <button type="button" className="chat-row-open" title={c.title} aria-current={current === c.id || undefined} onClick={() => void open(c.id)}>
                  <span className="chat-row-title">{c.title}</span>
                  {alike.has(c.id) && <span className="chat-row-time">{clock(c.updated_ms)}</span>}
                </button>
                {answering.has(c.id) && <span className="chat-dot" role="img" aria-label="Being answered" />}
                <button type="button" className="chat-icon-btn chat-row-trash" title="Delete" aria-label={`Delete ${c.title}`} onClick={() => setAsking(c.id)}>
                  <Icon name="trash" />
                </button>
              </div>
            ),
          )}
        </section>
        )
      })}
    </div>
  )
}
