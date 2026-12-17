// Settings › AI: the person's own Anthropic key for hourly summaries and Ask Daylens.
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { AiStatus } from '../../../../shared/ai.ts'
import { act } from '../../lib/api.ts'
import { Button } from '../../ui/controls.tsx'
import { Icon } from '../../ui/Icon.tsx'
import { FOLD, foldDelays } from '../../ui/keyFold.ts'
import './ai.css'

// Settings › Recording & privacy shows this.
export const WHAT_GOES_TO_AI =
  'Ask Daylens sends Anthropic your question and relevant activity. For follow-ups it also sends the earlier questions and answers in this chat. Hourly summaries use that hour’s apps, window and page titles, and times.'

const KEYS_URL = 'https://console.anthropic.com/settings/keys'

const still = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches

// As many dots as the field shows: a long key scrolls, so its field is full of them.
function dotsShown(input: HTMLInputElement, length: number): number {
  const ctx = document.createElement('canvas').getContext('2d')!
  const style = getComputedStyle(input)
  ctx.font = style.font
  const room = input.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
  return Math.max(4, Math.min(length, Math.floor(room / ctx.measureText('•').width)))
}

/** Paste a key, check it with Anthropic, save it. Once saved the key folds into four dots and the line under it closes,
 * then onSaved with where the folded key sits. With reduced motion the four dots are there at once. Used here, in Ask and
 * in onboarding. */
export function KeyForm({ onSaved, autoFocus }: { onSaved: (folded: DOMRect) => void; autoFocus?: boolean }) {
  const [key, setKey] = useState('')
  const [checking, setChecking] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [folding, setFolding] = useState<number | null>(null)
  const [said, setSaid] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const form = useRef<HTMLFormElement>(null)
  const saved = useRef(onSaved)
  saved.current = onSaved

  useLayoutEffect(() => {
    if (folding === null || !form.current) return
    const f = form.current
    const dots = [...f.querySelectorAll<HTMLElement>('.key-dot')]
    const delays = foldDelays(folding)
    const leaving = dots.filter((_, i) => delays[i] !== null)
    const shift = leaving.reduce((w, d) => w + d.getBoundingClientRect().width, 0)
    const out = [{ opacity: 1, filter: 'blur(0)' }, { opacity: 0, filter: 'blur(3px)' }]
    // The status region is already on the page; setting its text now is what a screen reader announces.
    setSaid('Key saved')
    const fold = still()
      ? []
      : [
          ...leaving.map((d) => d.animate(out, { duration: FOLD.fade, delay: delays[dots.indexOf(d)]!, easing: 'ease-out', fill: 'forwards' })),
          f.querySelector('.key-tail')!.animate([{ transform: 'none' }, { transform: `translateX(${-shift}px)` }], { duration: FOLD.slide, delay: FOLD.slideAt, easing: 'cubic-bezier(0.4, 0, 0.2, 1)', fill: 'forwards' }),
        ]
    const note = f.querySelector<HTMLElement>('.key-form-note')!
    const close = [
      note.animate(
        still() ? out : [{ ...out[0], height: `${note.offsetHeight}px` }, { ...out[1], height: '0px', marginTop: `-${getComputedStyle(f).rowGap}` }],
        { duration: FOLD.close, delay: still() ? 0 : FOLD.closeAt, easing: 'ease-in', fill: 'forwards' },
      ),
      f.querySelector('.key-form-row .btn')!.animate(out, { duration: FOLD.close, delay: still() ? 0 : FOLD.closeAt, easing: 'ease-in', fill: 'forwards' }),
    ]
    void Promise.all([...fold, ...close].map((a) => a.finished)).then(() => saved.current(f.querySelector('.key-mask')!.getBoundingClientRect()), () => {})
  }, [folding])

  return (
    <form
      ref={form}
      className="key-form"
      onSubmit={async (e) => {
        e.preventDefault()
        setChecking(true)
        setError(null)
        const r = await act({ a: 'ai_key_save', key })
        setChecking(false)
        if (!r.ok) return setError(r.error)
        setFolding(input.current && !still() ? dotsShown(input.current, key.trim().length) : 4)
        setKey('')
      }}
    >
      <div className="key-form-row">
        {folding === null ? (
          <input
            ref={input}
            className="field grow"
            type="password"
            placeholder="sk-ant-…"
            aria-label="Anthropic API key"
            autoComplete="off"
            spellCheck={false}
            autoFocus={autoFocus}
            value={key}
            onChange={(e) => (setKey(e.target.value), setError(null))}
          />
        ) : (
          <span className="field grow key-mask">
            {Array.from({ length: folding - 2 }, (_, i) => (
              <span key={i} className="key-dot" aria-hidden="true">
                •
              </span>
            ))}
            <span className="key-tail" aria-hidden="true">
              ••
            </span>
          </span>
        )}
        <Button kind="primary" size="regular" type="submit" disabled={!key.trim() || checking || folding !== null}>
          {checking ? <Icon name="spinner" className="spin" /> : 'Save'}
        </Button>
      </div>
      <span className="visually-hidden" role="status">
        {said}
      </span>
      {error ? (
        <span className="key-form-note error" role="alert">
          {error}
        </span>
      ) : (
        <span className="key-form-note">
          Get one in the{' '}
          <button type="button" className="link" onClick={() => void act({ a: 'open_url', url: KEYS_URL })}>
            Anthropic Console
          </button>
          . It’s kept encrypted on this computer.
        </span>
      )}
    </form>
  )
}

export function AiTab() {
  const [status, setStatus] = useState<AiStatus | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [testing, setTesting] = useState(false)
  // Where the key folded, when it was just saved here: the saved row glides over from there.
  const [arrived, setArrived] = useState<DOMRect | null>(null)
  const mask = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    if (!arrived || !mask.current || still()) return
    const to = mask.current.getBoundingClientRect()
    const glide = { duration: FOLD.glide, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
    mask.current.parentElement!.animate([{ transform: `translateY(${arrived.top - to.top}px)` }, { transform: 'none' }], glide)
    mask.current.animate([{ width: `${arrived.width}px` }, { width: `${to.width}px` }], glide)
  }, [arrived, status])
  const load = () =>
    void act({ a: 'ai_status' }).then((r) => {
      if (r.ok) setStatus(r.result as AiStatus)
      else setProblem(r.error)
    })
  useEffect(load, [])

  // A saved key that can't be read is entered again here.
  if (problem)
    return (
      <div className="settings-row settings-key">
        <p className="settings-problem">{problem}</p>
        <KeyForm onSaved={() => (setProblem(null), load())} />
      </div>
    )
  if (!status) return null
  return (
    <div className="settings-group">
      {status.saved ? (
        <div className={`settings-row settings-key${arrived ? ' key-arrived' : ''}`}>
          <div className="settings-row-text">
            <span className="settings-row-label">Anthropic API key</span>
            <span className="settings-row-detail">{note ?? 'Saved. Hourly summaries and Ask Daylens use this key.'}</span>
          </div>
          <div className="key-form-row">
            <span ref={mask} className="field grow key-mask">
              <span className="visually-hidden">Saved key</span>
              <span aria-hidden="true">••••</span>
            </span>
            <div className="settings-actions">
              <Button
                disabled={testing}
                onClick={async () => {
                  setTesting(true)
                  const r = await act({ a: 'ai_key_test' })
                  setTesting(false)
                  setNote(r.ok ? 'Anthropic accepted the key.' : r.error)
                }}
              >
                {testing ? 'Testing…' : 'Test'}
              </Button>
              <Button
                kind="quiet"
                onClick={async () => {
                  await act({ a: 'ai_key_clear' })
                  setNote(null)
                  setArrived(null)
                  load()
                }}
              >
                Remove
              </Button>
            </div>
          </div>
        </div>
      ) : (
        <div className="settings-row settings-key">
          <div className="settings-row-text">
            <span className="settings-row-label">Anthropic API key</span>
            <span className="settings-row-detail">Your key enables hourly summaries and answers from Ask Daylens. Without one, hours show what Daylens recorded and nothing is sent.</span>
          </div>
          <KeyForm onSaved={(folded) => (setArrived(folded), load())} />
        </div>
      )}
    </div>
  )
}
