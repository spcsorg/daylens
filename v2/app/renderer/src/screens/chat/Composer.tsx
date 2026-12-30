// Where a question is written, with the AI and model that will answer it.
import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import type { Harness } from '../../../../shared/chat.ts'
import { errorText } from '../../ui/status.tsx'
import { Icon } from '../../ui/Icon.tsx'
import { useToast } from '../../ui/overlays.tsx'
import { Fix } from './ChooseAi.tsx'
import { ChatIcon, Logo } from './icons.tsx'
import { ask, choose, giveBack, pickOf, stop, type, useChat, wait, warm } from './store.ts'
import { defaultFirst, modelName, NAME } from './words.ts'

const EFFORT: Record<string, string> = { xhigh: 'Extra high' }
export const effortName = (e: string) => EFFORT[e] ?? e[0]!.toUpperCase() + e.slice(1)

export function Composer({ up }: { up: boolean }) {
  const { chat, exchanges, answering, pick, drafts, placed, next: waiting } = useChat()
  const text = drafts.get(chat) ?? ''
  const input = useRef<HTMLTextAreaElement>(null)
  const toast = useToast()
  const next = waiting.get(chat ?? -1)
  const busy = exchanges.at(-1)?.state === 'answering' ? exchanges.at(-1)!.id : null
  useEffect(() => {
    // Deleting the open chat starts a new one, with the list still open to go on in.
    if (!document.querySelector('.chat-menu')) input.current?.focus()
  }, [chat, placed])
  const send = () => {
    const question = text.trim()
    if (!question || !pick) return
    type('')
    // One already waiting is joined, not lost.
    if (busy !== null) return wait([next, question].filter(Boolean).join('\n'))
    ask(question).catch((err: Error) => {
      giveBack(question, chat)
      toast({ text: errorText(err.message), error: true })
    })
  }
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault()
      send()
    }
  }
  return (
    <form
      className="chat-composer"
      aria-busy={answering.size > 0 || undefined}
      onSubmit={(e) => {
        e.preventDefault()
        send()
      }}
      onMouseDown={(e) => {
        // Anywhere on the card puts the caret in it, as a text field would.
        if (e.target === e.currentTarget) {
          e.preventDefault()
          input.current?.focus()
        }
      }}
    >
      <textarea ref={input} rows={1} placeholder="Ask anything" aria-label="Ask anything" value={text} autoFocus onChange={(e) => {
        // It may have been let go while Chat sat unused.
        if (!text) warm()
        type(e.target.value)
      }} onKeyDown={onKey} />
      <div className="chat-composer-row">
        {pick?.harness === 'daylens' ? <span className="chat-sharing">Anthropic receives this chat and relevant activity through your firm’s server.</span> : <Picker up={up} onClosed={() => input.current?.focus()} />}
        <button
          type={busy === null ? 'submit' : 'button'}
          className="chat-send"
          data-stop={busy !== null || undefined}
          aria-label={busy === null ? 'Send' : 'Stop'}
          disabled={busy === null && (!text.trim() || !pick)}
          onClick={busy === null ? undefined : () => stop(busy)}
        >
          <ChatIcon name="arrow-up" />
          <span className="chat-stop" />
        </button>
      </div>
    </form>
  )
}

/** The AI, its models and their effort, side by side, as each reports them. */
function Picker({ up, onClosed }: { up: boolean; onClosed: () => void }) {
  const { harnesses, pick } = useChat()
  const [shown, setShown] = useState(false)
  const offered: Harness[] = harnesses?.length === 1 ? harnesses.map((h) => h.id) : ['claude', 'codex']
  const [at, setAt] = useState(pick?.harness ?? offered[0]!)
  const root = useRef<HTMLDivElement>(null)
  const close = () => {
    setShown(false)
    onClosed()
  }
  useEffect(() => {
    if (!shown) return
    root.current?.querySelector<HTMLElement>('.chat-models [aria-checked="true"]')?.focus()
    const down = (e: MouseEvent) => !root.current?.contains(e.target as Node) && setShown(false)
    window.addEventListener('mousedown', down, true)
    return () => window.removeEventListener('mousedown', down, true)
  }, [shown])
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation()
      return close()
    }
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key]
    const across = { ArrowRight: 1, ArrowLeft: -1 }[e.key]
    if (!step && !across) return
    e.preventDefault()
    const column = (e.target as Element).closest('[data-column]')
    const columns = [...root.current!.querySelectorAll('[data-column]')]
    const list = across ? columns[columns.indexOf(column!) + across] : column
    const items = [...(list?.querySelectorAll<HTMLElement>('button') ?? [])]
    const next = across ? (items.find((b) => b.getAttribute('aria-checked') === 'true') ?? items[0]) : items[items.indexOf(e.target as HTMLElement) + step!]
    next?.focus()
  }
  const here = harnesses?.find((h) => h.id === at)
  const chosen = pick?.harness === at ? pick : null
  const model = here?.models.find((m) => m.id === chosen?.model)
  return (
    <div className="chat-picker" ref={root} onKeyDown={shown ? onKey : undefined}>
      <button
        type="button"
        className="chat-pick"
        aria-haspopup="dialog"
        aria-expanded={shown}
        onClick={() => {
          setAt(pick?.harness ?? offered[0]!)
          setShown(!shown)
        }}
      >
        {pick ? (
          <>
            <Logo of={pick.harness} size={16} />
            <span className="chat-pick-model">{pick.name}</span>
            {pick.effort && <span className="chat-pick-effort">{effortName(pick.effort)}</span>}
          </>
        ) : (
          <span className="chat-pick-effort">Choose a model</span>
        )}
        <Icon name="chevron-down" size={12} />
      </button>
      {shown && (
        <div className={`chat-models${up ? ' up' : ''}`} role="dialog" aria-label="Model">
          {offered.length > 1 && (
            <div className="chat-rail" data-column role="radiogroup" aria-label="AI">
              {offered.map((id) => (
                <button key={id} type="button" role="radio" aria-checked={at === id} title={NAME[id]} aria-label={NAME[id]} onClick={() => setAt(id)}>
                  <Logo of={id} size={20} />
                </button>
              ))}
            </div>
          )}
          <div className="chat-column" data-column role="radiogroup" aria-label={NAME[at]}>
            <span className="chat-column-head">{NAME[at]}</span>
            {!here && <Icon name="spinner" className="spin chat-column-wait" />}
            {here && here.state !== 'ready' && <Fix h={here} />}
            {here && defaultFirst(here.models).map((m) => (
              <button key={m.id} type="button" role="radio" aria-checked={chosen?.model === m.id} onClick={() => choose(pickOf(here, m.id, pick?.effort ?? null))}>
                {modelName(m.name)}
                <Icon name="check" size={14} />
              </button>
            ))}
          </div>
          {model && model.efforts.length > 0 && (
            <div className="chat-column chat-efforts" data-column role="radiogroup" aria-label="Effort">
              <span className="chat-column-head">Effort</span>
              {model.efforts.map((e) => (
                <button
                  key={e}
                  type="button"
                  role="radio"
                  aria-checked={chosen?.effort === e}
                  onClick={() => {
                    choose({ ...chosen!, effort: e })
                    close()
                  }}
                >
                  {effortName(e)}
                  <Icon name="check" size={14} />
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
