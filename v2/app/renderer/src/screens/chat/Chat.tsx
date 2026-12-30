// Chat: conversations with the person's own Claude Code or Codex about their record, and their coding agents' sessions. In
// a firm's Daylens the firm's server answers.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ChatDay } from '../../../../shared/chat.ts'
import { addDays, clock, dateKey, dayMonth } from '../../lib/format.ts'
import { bridge, query } from '../../lib/api.ts'
import { TopbarControls } from '../../shell/Topbar.tsx'
import { Button, IconButton } from '../../ui/controls.tsx'
import { Icon } from '../../ui/Icon.tsx'
import { useToast } from '../../ui/overlays.tsx'
import { errorText } from '../../ui/status.tsx'
import { sessionAt } from '../today/sessionAt.ts'
import { SessionCardAt } from '../today/SessionCard.tsx'
import { Agent, AgentList } from './Agents.tsx'
import { useSessions, waitingIn } from './badge.ts'
import { Composer } from './Composer.tsx'
import { ChooseAi } from './ChooseAi.tsx'
import { ChatIcon } from './icons.tsx'
import { Menu } from './Menu.tsx'
import { Thread } from './Thread.tsx'
import { get, loadDays, loadHarnesses, open, remove, rename, set, start, stop, unwait, useChat, warm } from './store.ts'
import './chat.css'

export function Chat({ draft, onMark }: { draft: { text: string; n: number } | null; onMark: (name: string) => void }) {
  const chat = useChat()
  const sessions = useSessions()
  // The session an answer's hour is in, opened over the conversation.
  const [session, setSession] = useState<number | null>(null)
  const [menu, setMenu] = useState<'chats' | 'agents' | null>(null)
  const show = useCallback((next: typeof menu) => {
    // Leaving a name being edited is what keeps it, and a list that closes over one would skip that.
    if (document.activeElement?.matches('.chat-row-field')) (document.activeElement as HTMLElement).blur()
    setMenu(next)
  }, [])
  const go = useCallback(
    (id: number | null) => {
      show(null)
      // Once it is the one open, so nothing typed lands in the conversation being left.
      void open(id).then(() => get().chat === id && document.querySelector<HTMLElement>('.chat-composer textarea')?.focus())
    },
    [show],
  )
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
        go(null)
      }
      const last = get().exchanges.at(-1)
      if (e.key === 'Escape' && !document.querySelector('.chat-menu') && get().tab === 'chats' && last?.state === 'answering') stop(last.id)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [go])

  const empty = chat.exchanges.length === 0
  const waitingHere = chat.chat === null ? undefined : chat.next.get(chat.chat)
  const none = empty && (chat.pick ? chat.harnesses?.every((h) => h.state === 'off') : chat.harnesses !== null)
  const firmOff = chat.harnesses?.some((h) => h.id === 'daylens' && h.state === 'off')
  const needsNewChat = !empty && ((chat.harnesses?.length === 1 && !chat.pick) || chat.exchanges.some((x) => !x.previous && (x.harness === 'daylens') !== (chat.pick?.harness === 'daylens')))
  const composer = useSlide(empty)
  return (
    <div className="chat">
      <TopbarControls
        left={chat.tab === 'agents' && <IconButton icon="chevron-left" label="Back to chat" onClick={() => set({ tab: 'chats' })} />}
        right={
          <>
            <Menu label="Agents" icon={<ChatIcon name="agents" />} count={waitingIn(sessions)} open={menu === 'agents'} onOpen={(on) => show(on ? 'agents' : null)}>
              <AgentList sessions={sessions} onPick={() => show(null)} />
            </Menu>
            <Menu label="Recent chats" icon={<Icon name="history" />} open={menu === 'chats'} onOpen={(on) => {
              if (on && chat.daysFailed) void loadDays()
              show(on ? 'chats' : null)
            }}>
              {chat.daysFailed && <p className="chat-menu-none">Your chats couldn’t be loaded.</p>}
              {chat.days && <Chats days={chat.days} open={chat.tab === 'chats' ? chat.chat : null} answering={new Set(chat.answering.values())} onPick={go} />}
            </Menu>
            <IconButton icon="compose" label="New chat" onClick={() => go(null)} />
          </>
        }
      />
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
                {firmOff ? <div className="chat-card" role="status">Your firm has turned off Chat.</div> : needsNewChat ? (
                  <div className="chat-card">
                    <span className="chat-card-text">This chat stays with the account you used to start it.</span>
                    <Button onClick={() => go(null)}>Start a new chat</Button>
                  </div>
                ) : <Composer up={!empty} />}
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

/**
 * Back to the row's own button after Keep, a rename or Escape, and to the row beside one deleted, or the list's icon when
 * that was the last, so the keyboard keeps its place.
 */
const refocus = (id: number | undefined, button: 'trash' | 'rename' | 'open') =>
  requestAnimationFrame(() => document.querySelector<HTMLElement>(id === undefined ? '.chat-menu-at > [aria-expanded="true"]' : `[data-chat="${id}"] .chat-row-${button}`)?.focus())

function Chats({ days, open: current, answering, onPick }: { days: ChatDay[]; open: number | null; answering: ReadonlySet<number>; onPick: (id: number) => void }) {
  const [asking, setAsking] = useState<number | null>(null)
  const [naming, setNaming] = useState<number | null>(null)
  const toast = useToast()
  // Enter, Escape and leaving the field all end a rename; only the first one counts. The keys keep the keyboard on the
  // row; a click elsewhere keeps the focus where it went.
  const named = useRef(false)
  // The title as Rename was pressed: an answer that lands since can change the row's, and that is no edit.
  const before = useRef('')
  const endRename = (c: { id: number; title: string }, title: string | null, key: boolean) => {
    if (named.current) return
    named.current = true
    setNaming(null)
    if (key) refocus(c.id, 'rename')
    if (title !== null && title.trim() !== before.current) rename(c.id, title).catch(() => toast({ text: 'Couldn’t rename that chat. Try again.', error: true }))
  }
  const beside = (id: number) => {
    const all = days.flatMap((d) => d.chats)
    const at = all.findIndex((c) => c.id === id)
    return (all[at + 1] ?? all[at - 1])?.id
  }
  if (!days.length) return <p className="chat-menu-none">No chats yet</p>
  return (
    <>
      {days.map(({ day, chats }) => (
        <section key={day} aria-label={heading(day)}>
          <h2 className="chat-day">{heading(day)}</h2>
          {chats.map((c) =>
            asking === c.id ? (
              <div key={c.id} className="chat-row chat-row-delete" role="group" aria-label={`Delete ${c.title}`} onKeyDown={(e) => {
                if (e.key !== 'Escape') return
                e.preventDefault()
                setAsking(null)
                refocus(c.id, 'trash')
              }}>
                <span className="chat-row-title">Delete this chat?</span>
                <button
                  type="button"
                  onClick={() => {
                    setAsking(null)
                    refocus(c.id, 'trash')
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
                    refocus(beside(c.id), 'open')
                    remove(c.id).catch(() => toast({ text: 'Couldn’t delete that chat. Try again.', error: true }))
                  }}
                >
                  Delete
                </button>
              </div>
            ) : naming === c.id ? (
              <div key={c.id} className="chat-row chat-row-naming" data-chat={c.id} data-current={current === c.id || undefined}>
                <input
                  className="chat-row-field"
                  aria-label="Chat name"
                  defaultValue={c.title}
                  maxLength={200}
                  autoFocus
                  onFocus={(e) => e.currentTarget.select()}
                  onKeyDown={(e) => {
                    if ((e.key !== 'Enter' && e.key !== 'Escape') || e.nativeEvent.isComposing) return
                    e.preventDefault()
                    endRename(c, e.key === 'Enter' ? e.currentTarget.value : null, true)
                  }}
                  onBlur={(e) => endRename(c, e.currentTarget.value, false)}
                />
              </div>
            ) : (
              <div key={c.id} className="chat-row" data-chat={c.id} data-current={current === c.id || undefined}>
                <button type="button" className="chat-row-open" title={c.title} aria-current={current === c.id || undefined} onClick={() => onPick(c.id)}>
                  <span className="chat-row-title">{c.title}</span>
                  <span className="chat-row-time" aria-hidden="true">{clock(c.updated_ms)}</span>
                </button>
                {answering.has(c.id) && <span className="chat-dot" role="img" aria-label="Being answered" />}
                <span className="chat-row-acts">
                  <button type="button" className="chat-icon-btn chat-row-rename" title="Rename" aria-label={`Rename ${c.title}`} onClick={() => {
                    named.current = false
                    before.current = c.title
                    setNaming(c.id)
                  }}>
                    <Icon name="pencil" />
                  </button>
                  <button type="button" className="chat-icon-btn chat-row-trash" title="Delete" aria-label={`Delete ${c.title}`} onClick={() => setAsking(c.id)}>
                    <Icon name="trash" />
                  </button>
                </span>
              </div>
            ),
          )}
        </section>
      ))}
    </>
  )
}
