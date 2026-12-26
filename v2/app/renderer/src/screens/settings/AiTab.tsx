// Settings › AI: which AI writes hourly summaries and answers Ask Daylens, and the person's own Anthropic key.
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { AiProvider, AiProviders, Subscription } from '../../../../shared/ai.ts'
import type { AiSend } from '../../../../shared/settings.ts'
import { act, useQuery } from '../../lib/api.ts'
import { dateKey, dayMonth, hourLabel, seenAt } from '../../lib/format.ts'
import { Button } from '../../ui/controls.tsx'
import { Icon } from '../../ui/Icon.tsx'
import { FOLD, foldDelays } from '../../ui/keyFold.ts'
import { useToast } from '../../ui/overlays.tsx'
import { Disclosure, Row } from './Row.tsx'
import './ai.css'

const KEYS_URL = 'https://console.anthropic.com/settings/keys'

const PRIVACY_URL = 'https://christian-tonny.dev/daylens/privacy'

/** Opens the published privacy policy in the browser, and says so when it can't. Onboarding and Settings link to it. */
export function useOpenPrivacy(): () => void {
  const toast = useToast()
  return () =>
    void act({ a: 'open_url', url: PRIVACY_URL })
      .catch(() => null)
      .then((r) => r?.ok || toast({ text: 'Daylens couldn’t open the privacy policy. Try again.', error: true }))
}

const SENT_TO: Record<string, string> = { 'claude-cli': 'Claude', codex: 'ChatGPT', anthropic: 'Anthropic API' }

const SENT_STATE: Record<AiSend['state'], string> = { sending: ' · Sending', answered: '', failed: ' · Failed: no answer came back' }

function sentText(s: AiSend): string {
  if (s.kind === 'answer') return s.question ? `Ask Daylens: ${s.question}` : 'A question in Ask Daylens'
  if (s.kind === 'rewrite') return s.question ? `Ask Daylens, with the chat so far: ${s.question}` : 'A follow-up in Ask Daylens, with the chat so far'
  if (s.hour_start_wall_ms === null) return 'An hour, for its summary'
  const day = dateKey(new Date(s.hour_start_wall_ms))
  return `Summary of the ${hourLabel(s.hour_start_wall_ms)} hour${day === dateKey(new Date(s.at_wall_ms)) ? '' : ` on ${dayMonth(day)}`}`
}

/** What was sent to AI and when, newest first: each hour's summary, each answer in Ask Daylens and each follow-up's
 * rewrite, a send that got no answer included. Folded, it opens from one row. */
export function SentToAi({ fold = false }: { fold?: boolean }) {
  const { data, error } = useQuery({ q: 'ai_sent' }, { live: true })
  if (error) return <p className="settings-problem">Daylens couldn’t load what was sent to AI. Close Settings and open it again.</p>
  if (!data?.length) return null
  const rows = data.map((s) => <Row key={s.id} label={sentText(s)} detail={`${SENT_TO[s.provider] ?? s.provider} · ${seenAt(s.at_wall_ms)}${SENT_STATE[s.state]}`} />)
  if (fold)
    return (
      <div className="settings-group">
        <Disclosure label="Sent to AI" count={data.length}>
          {rows}
        </Disclosure>
      </div>
    )
  return (
    <div>
      <h2 className="settings-heading">Sent to AI</h2>
      <div className="settings-card">{rows}</div>
    </div>
  )
}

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
 * then onSaved with where the folded key sits. With reduced motion the four dots are there at once. Used here and in
 * Ask. */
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
        if (checking || folding !== null) return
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
        <Button kind="primary" size="regular" type="submit" disabled={!key.trim() || folding !== null} aria-busy={checking || undefined}>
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
          .
        </span>
      )}
    </form>
  )
}

type Note = { option: AiProvider; text: string; error: boolean }
type Action = Parameters<typeof act>[0]

const SUBSCRIPTIONS: Record<Subscription, { title: string; cli: string; install: string }> = {
  claude: { title: 'Claude', cli: 'Claude Code', install: 'https://code.claude.com/docs/en/setup' },
  codex: { title: 'ChatGPT', cli: 'Codex', install: 'https://learn.chatgpt.com/docs/codex/cli' },
}

// Coming back to the window checks again, but not more often than this.
const RECHECK_MS = 5_000
// Chat has its own pick beside the question, so in the personal app this one is only for summaries.
const ENTERPRISE = import.meta.env.VITE_DAYLENS_ENTERPRISE === '1'
const PURPOSE = ENTERPRISE ? 'AI for summaries and Ask' : 'AI for summaries'

// A choice is saved once the radios have been still this long, so arrowing through them saves only where they stop.
const SETTLE_MS = 400

const planName = (plan: string | null) => (plan ? ` · ${plan.charAt(0).toUpperCase()}${plan.slice(1)} plan` : '')

/**
 * Which AI writes hourly summaries and answers Ask: the person's Claude or ChatGPT subscription through its own
 * command, their Anthropic key, or no AI. Each option says what it needs and offers the fix; a chosen one that stopped
 * working turns red and says nothing is sent until it is fixed. A choice shows at once and is saved when the radios
 * settle; one that can't be saved goes back, and says why.
 */
export function AiTab() {
  const [p, setP] = useState<AiProviders | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [choice, setChoice] = useState<AiProvider | null>(null)
  const [busy, setBusy] = useState<Record<string, boolean>>({})
  const [note, setNote] = useState<Note | null>(null)
  const [adding, setAdding] = useState(false)
  const [refocus, setRefocus] = useState<AiProvider | null>(null)
  // Where the key folded, when it was just saved here: the saved key glides over from there.
  const [arrived, setArrived] = useState<DOMRect | null>(null)
  const mask = useRef<HTMLSpanElement>(null)
  const group = useRef<HTMLDivElement>(null)
  // Each check is numbered so one that answers after a newer check or action never replaces what that showed.
  const seq = useRef(0)
  const checking = useRef(false)
  const checked = useRef(0)
  const wanted = useRef<AiProvider | null>(null)
  const saving = useRef(false)
  const settle = useRef<ReturnType<typeof setTimeout>>(undefined)
  const flush = useRef(() => {})
  const cancelled = useRef(new Set<Subscription>())

  const load = useCallback(async () => {
    const n = ++seq.current
    checking.current = true
    const r = await act({ a: 'ai_providers' }).catch(() => ({ ok: false as const, error: 'Try again.' }))
    checking.current = false
    checked.current = Date.now()
    if (n !== seq.current) return
    if (r.ok) (setP(r.result as AiProviders), setLoadError(null))
    else setLoadError(r.error)
  }, [])
  // A sign-in or install finished in a browser or terminal shows up when the person comes back.
  useEffect(() => {
    void load()
    const again = () => {
      if (!checking.current && Date.now() - checked.current >= RECHECK_MS) void load()
    }
    window.addEventListener('focus', again)
    return () => {
      window.removeEventListener('focus', again)
      // A choice made just before leaving is saved, not dropped.
      if (settle.current !== undefined) (clearTimeout(settle.current), flush.current())
    }
  }, [load])
  // A button that went away with what it did hands focus to what replaced it, never to the page.
  useLayoutEffect(() => {
    if (!refocus) return
    setRefocus(null)
    if (document.activeElement && document.activeElement !== document.body) return
    const row = group.current?.querySelector(`[data-option="${refocus}"]`)
    ;(row?.querySelector<HTMLElement>('button') ?? row?.querySelector<HTMLElement>('input'))?.focus()
  })

  useLayoutEffect(() => {
    if (!arrived || !mask.current || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const to = mask.current.getBoundingClientRect()
    const glide = { duration: FOLD.glide, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
    mask.current.parentElement!.animate([{ transform: `translateY(${arrived.top - to.top}px)` }, { transform: 'none' }], glide)
    mask.current.animate([{ width: `${arrived.width}px` }, { width: `${to.width}px` }], glide)
  }, [arrived, p?.saved])

  const run = async (option: AiProvider, label: string, action: Action, done?: string) => {
    if (busy[label]) return false
    setBusy((b) => ({ ...b, [label]: true }))
    setNote(null)
    seq.current++
    const r = await act(action).catch(() => ({ ok: false as const, error: 'That didn’t work. Try again.' }))
    setBusy(({ [label]: _, ...b }) => b)
    if (!r.ok) setNote({ option, text: r.error, error: true })
    else if (done) setNote({ option, text: done, error: false })
    await load()
    setRefocus(option)
    return r.ok
  }
  const signIn = async (id: Subscription) => {
    cancelled.current.delete(id)
    const label = `login-${id}`
    if (busy[label]) return
    setBusy((b) => ({ ...b, [label]: true }))
    setNote(null)
    const r = await act({ a: 'ai_login', provider: id }).catch(() => ({ ok: false as const, error: 'Sign-in didn’t finish. Try again.' }))
    setP((was) => was && { ...was, signingIn: was.signingIn.filter((s) => s !== id) })
    setBusy(({ [label]: _, ...b }) => b)
    if (cancelled.current.delete(id)) setNote(null)
    else setNote({ option: id, text: r.ok ? `Signed in to ${SUBSCRIPTIONS[id].cli}.` : r.error, error: !r.ok })
    seq.current++
    await load()
    setRefocus(id)
  }
  const save = async () => {
    const want = wanted.current
    if (saving.current || want === null) return
    saving.current = true
    seq.current++
    const r = await act({ a: 'ai_select', provider: want }).catch(() => ({ ok: false as const, error: 'Couldn’t save this choice.' }))
    if (!r.ok) setNote({ option: want, text: r.error, error: true })
    // Saved, so it stays chosen even if the check after it fails.
    else setP((was) => was && { ...was, selected: want })
    await load()
    saving.current = false
    if (wanted.current !== want) return void save()
    wanted.current = null
    setChoice(null)
  }
  flush.current = () => void save()
  const choose = (id: AiProvider) => {
    setNote(null)
    setChoice(id)
    wanted.current = id
    clearTimeout(settle.current)
    settle.current = setTimeout(() => {
      settle.current = undefined
      void save()
    }, SETTLE_MS)
  }
  const cancelSignIn = (id: Subscription) => {
    if (busy[`login-${id}`]) return (cancelled.current.add(id), void act({ a: 'ai_login_cancel', provider: id }))
    // A sign-in started before Settings was last opened: nothing here waits for it, so check again once it stops.
    void act({ a: 'ai_login_cancel', provider: id }).then(async () => {
      seq.current++
      await load()
      setRefocus(id)
    })
  }

  if (!p)
    return loadError ? (
      <Row label={PURPOSE} detail={`Daylens couldn’t check your AI options. ${loadError}`}>
        <Button onClick={() => void load()}>Try again</Button>
      </Row>
    ) : (
      <span className="ai-wait" role="img" aria-label="Looking for your AI">
        <Icon name="spinner" className="spin" />
      </span>
    )

  const shown = choice ?? p.selected
  const option = (id: AiProvider, title: string, detail: string | null, props: { available: boolean; error?: boolean; arrived?: boolean; action?: ReactNode; children?: ReactNode }) => (
    <Option key={id} id={id} title={title} detail={detail} chosen={shown === id} note={note?.option === id ? note : null} onChoose={choose} {...props} />
  )
  const subscription = (id: Subscription) => {
    const s = p[id]
    const { title, cli, install } = SUBSCRIPTIONS[id]
    // The choice that was saved, but isn't what's being used: say why, whatever the check of the command says.
    const broken = p.selected === id && (p.active !== id || p.problem !== null)
    const why = broken ? (p.problem ?? (!s.installed ? 'not_installed' : 'signed_out')) : !s.installed ? 'not_installed' : !s.signedIn ? 'signed_out' : null
    if (busy[`login-${id}`] || p.signingIn.includes(id))
      return option(id, title, `Finish signing in to ${cli} in your browser.`, {
        available: false,
        action: (
          <Button
            autoFocus={!!busy[`login-${id}`]}
            aria-label={`Cancel signing in to ${cli}`}
            onClick={(e) => {
              // The second click of a double-click on Sign in lands here; only a click of its own cancels.
              if (e.detail < 2) cancelSignIn(id)
            }}
          >
            Cancel
          </Button>
        ),
      })
    if (why === 'not_isolated') return option(id, title, `Daylens couldn’t keep your ${cli} settings separate, so nothing is sent. Choose another option.`, { available: false, error: true })
    if (why === 'not_installed')
      return option(id, title, broken ? `${cli} isn’t installed anymore. Nothing is sent until you install it.` : null, {
        available: false,
        error: broken,
        action: (
          <Button kind={broken ? 'primary' : 'secondary'} aria-label={`Install ${cli}`} onClick={() => void act({ a: 'open_url', url: install })}>
            Install
          </Button>
        ),
      })
    if (why === 'signed_out')
      return option(id, title, broken ? `Signed out of ${cli}. Nothing is sent until you sign in.` : `Sign in to ${cli} to use your ${title} subscription.`, {
        available: false,
        error: broken,
        action: (
          <Button kind={broken ? 'primary' : 'secondary'} aria-label={`Sign in to ${cli}`} onClick={() => void signIn(id)}>
            Sign in
          </Button>
        ),
      })
    return option(id, title, `Your ${title} subscription${planName(s.plan)}`, { available: true })
  }
  const keyBroken = p.selected === 'api' && p.active !== 'api'
  const keyDetail =
    p.keyError ??
    (p.saved
      ? keyBroken ? 'Daylens couldn’t use the saved key, so nothing is sent. Test it, or remove it and add it again.' : 'Saved. Billed to your Anthropic account.'
      : keyBroken ? 'No key saved. Nothing is sent until you add one.' : null)
  const options = (
    <div className="settings-group ai-options" role="radiogroup" aria-label={PURPOSE} ref={group}>
      {ENTERPRISE && <Row label={PURPOSE} />}
      {loadError && (
        <div className="ai-recheck" role="alert">
          <span>Daylens couldn’t check your AI options. {loadError}</span>
          <Button kind="quiet" onClick={() => void load()}>
            Try again
          </Button>
        </div>
      )}
      {subscription('claude')}
      {subscription('codex')}
      {option('api', 'Anthropic API key', keyDetail, {
        available: p.saved,
        error: keyBroken || !!p.keyError,
        arrived: !!arrived,
        action: !p.saved && !adding && (
          <Button kind={keyBroken || p.keyError ? 'primary' : 'secondary'} onClick={() => setAdding(true)}>
            Add key
          </Button>
        ),
        children: p.saved ? (
          <div className="key-form-row ai-key">
            <span ref={mask} className="field grow key-mask">
              <span className="visually-hidden">Saved key</span>
              <span aria-hidden="true">••••</span>
            </span>
            <div className="settings-actions">
              <Button aria-busy={busy.test || undefined} onClick={() => void run('api', 'test', { a: 'ai_key_test' }, 'Anthropic accepted the key.')}>
                {busy.test ? 'Testing…' : 'Test'}
              </Button>
              <Button
                kind="quiet"
                aria-busy={busy.remove || undefined}
                onClick={() => {
                  setArrived(null)
                  void run('api', 'remove', { a: 'ai_key_clear' })
                }}
              >
                Remove
              </Button>
            </div>
          </div>
        ) : (
          adding && (
            <KeyForm
              autoFocus
              onSaved={async (folded) => {
                setArrived(folded)
                if (p.selected === 'none') await run('api', 'select-api', { a: 'ai_select', provider: 'api' })
                else (seq.current++, await load(), setRefocus('api'))
                setAdding(false)
              }}
            />
          )
        ),
      })}
      {option('none', 'No AI', null, { available: true })}
    </div>
  )
  return ENTERPRISE ? (
    options
  ) : (
    <section>
      <h2 className="settings-heading">{PURPOSE}</h2>
      {options}
    </section>
  )
}

/** One choice: its radio, a line on what it needs or which plan it uses, and the button that fixes what it needs. */
function Option({ id, title, detail, chosen, available, error = false, arrived = false, action, note, onChoose, children }: {
  id: AiProvider
  title: string
  detail: string | null
  chosen: boolean
  available: boolean
  error?: boolean
  arrived?: boolean
  action?: ReactNode
  note: Note | null
  onChoose: (id: AiProvider) => void
  children?: ReactNode
}) {
  const ids = useId()
  return (
    <div className={`settings-row ai-option${arrived ? ' key-arrived' : ''}`} data-option={id}>
      <div className="ai-option-line">
        <input
          type="radio"
          name="ai-provider"
          id={`${ids}radio`}
          checked={chosen}
          disabled={!available && !chosen}
          aria-describedby={[detail && `${ids}detail`, note && `${ids}note`].filter(Boolean).join(' ') || undefined}
          onChange={() => onChoose(id)}
        />
        <span className="settings-row-text">
          <label className="settings-row-label" htmlFor={`${ids}radio`}>
            {title}
          </label>
          {detail && (
            <span id={`${ids}detail`} className={error ? 'settings-row-detail error' : 'settings-row-detail'}>
              {detail}
            </span>
          )}
        </span>
        {action}
      </div>
      {note && (
        <span id={`${ids}note`} className={note.error ? 'ai-option-note error' : 'ai-option-note'} role={note.error ? 'alert' : 'status'}>
          {note.text}
        </span>
      )}
      {children}
    </div>
  )
}
