// Ask Daylens: questions about any day, answered from the record like a message thread. Your question sits on the
// right; the answer arrives on the left as one message, a sentence at a time as it streams. The same thread shows as a
// screen of its own or, in Daylens Enterprise, as a panel beside the screen you are on.
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { askFailure, type Citation, type Statement, type Visual } from '../../../../shared/ai.ts'
import { isWorkEdit, proposeWorkEdit, readAssignment } from '../../../../shared/workEdit.ts'
import { act, bridge, query } from '../../lib/api.ts'
import { dateKey, hourLabel, seenAt } from '../../lib/format.ts'
import { Button, IconButton } from '../../ui/controls.tsx'
import { Icon } from '../../ui/Icon.tsx'
import { pulse } from '../../ui/motion.ts'
import { useToast } from '../../ui/overlays.tsx'
import { errorText } from '../../ui/status.tsx'
import { KeyForm } from '../settings/AiTab.tsx'
import { beginTurn, corrected, type Turn } from './thread.ts'
import { AnswerVisual, dayWord, FoundCard, opened } from './Visual.tsx'
import './ask.css'

const TRY = ['What did I do this morning?', 'What did I work on yesterday afternoon?', 'What took most of my time yesterday?']
// A new statement waits this long after the one before, so a burst still arrives one by one.
const PACE_MS = 220

// The thread lives outside the screen, so an answer still lands while another screen is open.
let turns: Turn[] = []
let nextId = 1
const subs = new Set<() => void>()
const subscribe = (f: () => void) => (subs.add(f), () => void subs.delete(f))
function setTurns(next: Turn[]): void {
  turns = next
  for (const s of subs) s()
}
// An answer can show what was then deleted, so a deletion clears the thread, and an answer still on its way lands nowhere.
const ERASING = new Set(['deletion', 'retention', 'reset'])
bridge.onReader((e) => {
  if (e.e !== 'changed') return
  if (e.kinds.some((k) => ERASING.has(k))) setTurns([])
  else if (e.kinds.includes('correction')) setTurns(corrected(turns))
})
function update(id: number, f: (t: Turn) => Turn): void {
  const index = turns.findIndex((t) => t.id === id && !t.stale)
  if (index >= 0) setTurns(turns.with(index, f(turns[index]!)))
}

async function send(ask: string | Turn, editDate?: string | null): Promise<void> {
  const id = nextId++
  const started = beginTurn(turns, id, ask)
  if (!started) return
  const { question, asked_at, earlier } = started
  if (editDate !== undefined && isWorkEdit(question)) {
    started.next.at(-1)!.edit = { busy: true }
    setTurns(started.next)
    try {
      const preview = editDate ? proposeWorkEdit(question, await query({ q: 'day', date: editDate })) : 'Open a day in Today to edit a block.'
      update(id, t => ({ ...t, edit: typeof preview === 'string' ? { message: preview } : { preview } }))
    } catch {
      update(id, t => ({ ...t, edit: { message: 'I couldn’t read this day. Try again.' } }))
    }
    return
  }
  setTurns(started.next)
  const off = bridge.onReader((e) => {
    if (e.e === 'ask' && e.ask_id === id) update(id, (t) => ({ ...t, streamed: [...t.streamed, e.statement] }))
    if (e.e === 'ask_reading' && e.ask_id === id) update(id, (t) => ({ ...t, reading: true }))
  })
  try {
    const result = await query({ q: 'ask', ask_id: id, question, asked_at, earlier })
    update(id, (t) => ({ ...t, result }))
  } catch (err) {
    update(id, (t) => ({ ...t, error: askFailure((err as Error).message) }))
  } finally {
    off()
  }
}

/** How many of `total` items to show: one more every PACE_MS until all are out. */
function usePaced(total: number): number {
  const [shown, setShown] = useState(total)
  const first = useRef(true)
  useEffect(() => {
    // An answer already in the thread when the screen opens shows at once.
    if (first.current) {
      first.current = false
      return
    }
    if (shown >= total) return void (shown > total && setShown(total))
    const t = setTimeout(() => setShown((n) => n + 1), shown === 0 ? 0 : PACE_MS)
    return () => clearTimeout(t)
  }, [shown, total])
  return Math.min(shown, total)
}

export function Ask({ onOpenHour }: { onOpenHour: (start: number) => void }) {
  return (
    <div className="ask">
      <Conversation onOpenHour={onOpenHour} sendIcon={<Icon name="arrow-right" />} />
    </div>
  )
}

export function Conversation({ onOpenHour, suggestionCount, sendIcon, editDate }: { onOpenHour: (start: number) => void; suggestionCount?: number; sendIcon: ReactNode; editDate?: string | null }) {
  const thread = useSyncExternalStore(subscribe, () => turns)
  const [text, setText] = useState('')
  const scroller = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const newChat = () => {
    setTurns([])
    setText('')
    input.current?.focus()
  }
  const sendButton = useRef<HTMLButtonElement>(null)
  const ask = (q: string) => {
    const question = q.trim()
    if (!question) return
    pulse(sendButton.current)
    setText('')
    input.current?.focus()
    pinned.current = true
    void send(question, editDate)
  }

  // Follow the newest message as it grows, unless the person has scrolled up to read.
  const pinned = useRef(true)
  const lastTop = useRef(0)
  const started = thread.length > 0
  // One key form, after the thread and always at the same place, so what is typed in it survives another question.
  const lastNoKey = thread.findLast((t) => t.result?.kind === 'search_only')
  // Screen readers hear each step from a region that is always there; one inserted with its first words isn't read.
  const last = thread.at(-1)
  const step = !last || last.result || last.error || last.stale ? null : last.streamed.length > 0 ? 'writing' : last.reading ? 'reading' : 'thinking'
  useEffect(() => {
    const el = scroller.current
    const content = el?.firstElementChild
    if (!el || !content) return
    const follow = new ResizeObserver(() => pinned.current && el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' }))
    follow.observe(content)
    return () => follow.disconnect()
  }, [started])

  return (
    <>
      <p className="ask-status" role="status">
        {step && SAYS[step]}
      </p>
      <div
        className="scroll ask-scroll"
        ref={scroller}
        onScroll={(e) => {
          // Following only ever scrolls down, so a move up is the person reading back, by wheel, keys or scrollbar.
          const el = e.currentTarget
          if (el.scrollHeight - el.scrollTop - el.clientHeight < 48) pinned.current = true
          else if (el.scrollTop < lastTop.current) pinned.current = false
          lastTop.current = el.scrollTop
        }}
      >
        {!started ? (
          <div className="ask-start">
            <p className="ask-start-lede">Ask about any day.</p>
            <div className="ask-try">
              {TRY.slice(0, suggestionCount).map((t) => (
                <button type="button" key={t} className="ask-suggestion" onClick={() => ask(t)}>
                  {t}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="ask-thread">
            {thread.map((t) => (
              t.edit ? <EditExchange key={t.id} turn={t} date={editDate} /> : <Exchange key={t.id} turn={t} onOpenHour={onOpenHour} onRetry={() => void send(t)} />
            ))}
            {lastNoKey && <NoKey onSaved={() => void send(lastNoKey)} />}
          </div>
        )}
      </div>
      <div className="ask-bottom">
        {started && (
          <div className="ask-new">
            <Button kind="quiet" onClick={newChat}>New chat</Button>
          </div>
        )}
        <form
          className="ask-composer"
          onSubmit={(e) => {
            e.preventDefault()
            ask(text)
          }}
        >
          <input ref={input} className="ask-field" placeholder="Ask Daylens" aria-label="Ask Daylens" value={text} autoFocus onChange={(e) => setText(e.target.value)} />
          <button ref={sendButton} type="submit" className="ask-send" aria-label="Send" disabled={!text.trim()}>
            {sendIcon}
          </button>
        </form>
      </div>
    </>
  )
}

function EditExchange({ turn, date }: { turn: Turn; date: string | null | undefined }) {
  const edit = turn.edit!
  const { preview, busy, message, editId } = edit
  const current = preview && dateKey(new Date(preview.start_ms)) === date
  const set = (next: Turn['edit']) => update(turn.id, t => ({ ...t, edit: next }))
  const applied = useRef<HTMLDivElement>(null)
  const save = async () => {
    if (!preview || busy || !date || !current) return
    const { start_ms, title, summary } = preview
    set({ ...edit, busy: true })
    try {
      if (editId === undefined) {
        const latest = proposeWorkEdit(turn.question, await query({ q: 'day', date }))
        if (typeof latest === 'string' || latest.start_ms !== start_ms || latest.title !== title || latest.before !== preview.before || latest.summary !== summary) {
          return set({ message: 'This hour changed. Ask again to see a fresh preview.' })
        }
      } else if ((await query({ q: 'hour', start_ms })).edit_id !== editId) {
        return set({ message: 'This edit is no longer the latest. Check the hour in Today.' })
      }
      if (!turns.some(t => t.id === turn.id)) return
      const result = await act(editId === undefined ? { a: 'edit_hour', start_ms, summary } : { a: 'undo_hour_edit', start_ms, edit_id: editId })
      if (!result.ok) return set({ ...edit, message: errorText(result.error) })
      pulse(applied.current)
      if (editId !== undefined) return set({ message: 'Edit undone' })
      set({ preview, editId: (result.result as { edit_id: number }).edit_id, message: 'Hour updated' })
    } catch {
      set({ ...edit, message: 'I couldn’t change that hour. Try again.' })
    }
  }
  return (
    <div className="ask-exchange">
      <div className="bubble mine">{turn.question}</div>
      <div ref={applied} className="bubble theirs ask-edit" aria-live="polite">
        <strong>{message ?? (preview ? 'Preview' : 'Checking the day…')}</strong>
        {preview && <>
          <div>{seenAt(preview.start_ms)} · {preview.title}</div>
          <div className="ask-edit-summary">{preview.summary}</div>
          {readAssignment(preview.summary) && <small>Daylens matches exact names when you sync. Unclear matches stay unassigned.</small>}
          {current ? (
            <Button kind={editId === undefined ? 'primary' : 'secondary'} loading={busy} onClick={() => void save()}>
              {editId === undefined ? 'Apply' : 'Undo'}
            </Button>
          ) : <small>Return to this day to change the hour.</small>}
        </>}
      </div>
    </div>
  )
}

function Exchange({ turn, onOpenHour, onRetry }: { turn: Turn; onOpenHour: (start: number) => void; onRetry: () => void }) {
  const r = turn.result
  // The whole answer replaces what streamed: a statement can be withdrawn by a deletion made while Daylens answered.
  const statements = r ? (r.kind === 'answer' ? r.statements : []) : turn.streamed
  const error = r?.kind === 'failed' ? askFailure(r.message) : turn.error
  const shown = usePaced(statements.length)
  const done = r !== null || turn.error !== null || turn.stale
  const settled = done && shown === statements.length
  return (
    <div className="ask-exchange">
      <div className="bubble mine">{turn.question}</div>
      {shown > 0 && (
        <div className="bubble theirs">
          {statements.slice(0, shown).map((s, i) => (
            <span className="ask-sentence" key={i}>
              {s.text}{' '}
            </span>
          ))}
          {!settled && <Mark stage="writing" />}
        </div>
      )}
      {shown === 0 && !settled && (
        <div className="bubble theirs ask-waiting">
          <Mark stage={turn.reading ? 'reading' : 'thinking'} />
        </div>
      )}
      {settled && turn.stale && (
        <div className="bubble theirs">
          Your record changed. Ask again.{' '}
          <button type="button" className="link" onClick={onRetry}>Try again</button>
        </div>
      )}
      {settled && error && (
        <div className="bubble theirs problem" role="alert">
          {error}{' '}
          <button type="button" className="link" onClick={onRetry}>
            Try again
          </button>
        </div>
      )}
      {settled && r?.kind === 'no_answer' && <div className="bubble theirs">{r.missing ?? 'Your record doesn’t show that.'}</div>}
      {settled && r?.kind === 'withdrawn' && <div className="bubble theirs">What answered this was just deleted, so there’s nothing left to show.</div>}
      {settled && (r?.kind === 'search_only' || r?.kind === 'failed') && <FoundCard results={r.results} onOpenHour={onOpenHour} />}
      {settled && r?.kind === 'answer' && (
        <>
          {r.visual && <AnswerVisual visual={r.visual} onOpenHour={onOpenHour} />}
          <Sources statements={r.statements} visual={r.visual} onOpenHour={onOpenHour} />
          <Copy text={r.statements.map((s) => s.text).join(' ')} />
        </>
      )}
    </div>
  )
}

const SAYS = { thinking: 'Working out your question', reading: 'Reading your day', writing: 'Writing' }

/**
 * Daylens's window, moving with what Ask is doing: its dots gather while the question is worked out, a line scans it
 * while Ask Daylens reads the record, and lines write into it while the answer arrives.
 */
function Mark({ stage }: { stage: keyof typeof SAYS }) {
  return (
    <svg className={`ask-mark ${stage}`} viewBox="0 0 24 20" role="img" aria-label={SAYS[stage]}>
      <rect className="frame" x="1" y="1" width="22" height="18" rx="4" />
      <path className="frame" d="M1 6.5h22" />
      <g>
        <circle className="dot" cx="5" cy="3.75" r="1.3" />
        <circle className="dot" cx="8.5" cy="3.75" r="1.3" />
        <circle className="dot" cx="12" cy="3.75" r="1.3" />
      </g>
      <rect className="scan" x="4" y="9" width="16" height="1.6" rx="0.8" />
      <g>
        <rect className="line" x="4" y="9.5" width="16" height="1.6" rx="0.8" />
        <rect className="line" x="4" y="12.5" width="12" height="1.6" rx="0.8" />
        <rect className="line" x="4" y="15.5" width="8" height="1.6" rx="0.8" />
      </g>
    </svg>
  )
}

function NoKey({ onSaved }: { onSaved: () => void }) {
  return (
    <div className="bubble theirs ask-nokey">
      <span>Add your Anthropic API key to get answers from Ask Daylens. Anthropic receives your question, relevant activity and earlier questions and answers in this chat.</span>
      <KeyForm onSaved={onSaved} />
    </div>
  )
}

/** An hour as a chip names it: "9 AM" today, "Yesterday 4 PM", else its day. */
function when(ms: number): string {
  const day = dayWord(ms)
  return day === 'Today' ? hourLabel(ms) : day === 'Yesterday' ? `Yesterday ${hourLabel(ms)}` : seenAt(ms)
}

function Copy({ text }: { text: string }) {
  const toast = useToast()
  return (
    <div className="ask-actions">
      <IconButton
        icon="copy"
        label="Copy"
        onClick={(e) => {
          const button = e.currentTarget
          void navigator.clipboard.writeText(text).then(
            () => pulse(button),
            () => toast({ text: 'Couldn’t copy the answer.', error: true }),
          )
        }}
      />
    </div>
  )
}

/**
 * The hours and pages the answer cites, once each, in the order it cites them: an hour opens in Today, a page in the
 * browser. What the visual already opens is left out.
 */
function Sources({ statements, visual, onOpenHour }: { statements: Statement[]; visual: Visual | null; onOpenHour: (start: number) => void }) {
  const toast = useToast()
  const hours = new Map<number, Extract<Citation, { kind: 'hour' }>>()
  const pages = new Map<string, Exclude<Citation, { kind: 'hour' }>>()
  const shown = visual ? opened(visual) : new Set()
  for (const c of statements.flatMap((s) => s.cites)) {
    if (c.kind === 'hour' && !shown.has(c.start_wall_ms)) hours.set(c.start_wall_ms, c)
    else if (c.kind === 'page' && c.url && !shown.has(c.url)) pages.set(c.url, c)
  }
  if (hours.size === 0 && pages.size === 0) return null
  return (
    <div className="ask-sources">
      {[...hours.values()].map((c) => (
        <button type="button" key={c.start_wall_ms} className="ask-chip" title={c.title ?? undefined} onClick={() => onOpenHour(c.start_wall_ms)}>
          <Icon name="today" size={14} />
          <span>{when(c.start_wall_ms)}</span>
        </button>
      ))}
      {[...pages.values()].map((c) => (
        <button
          type="button"
          key={c.url}
          className="ask-chip"
          onClick={async () => {
            const r = await act({ a: 'open_url', url: c.url! })
            if (!r.ok) toast({ text: errorText(r.error), error: true })
          }}
        >
          <Icon name="globe" size={14} />
          <span>{c.title ?? c.url}</span>
        </button>
      ))}
    </div>
  )
}
