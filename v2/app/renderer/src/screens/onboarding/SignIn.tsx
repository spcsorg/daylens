import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { Button } from '../../ui/controls.tsx'
import { resendIn, WRONG_CODE } from './copy.ts'
import type { WelcomeAuth } from './Welcome.tsx'
import './sign-in.css'

// How long a wrong code stays on screen, red, before it clears from the right (sign-in.css).
const WRONG_CODE_HOLD_MS = 700

function signInError(reason: unknown) {
  switch (reason) {
    case 'browser':
      return 'The browser didn’t finish signing in. Try again or use an email code.'
    case 'wrong':
    case 'invalid':
      return WRONG_CODE
    case 'denied':
      return 'This work email doesn’t have access to Daylens. Ask your admin for access.'
    case 'removed':
      return 'Your access to Daylens was removed. If that’s a mistake, ask your firm’s admin to restore it.'
    case 'storage':
      return 'Daylens couldn’t save or read your sign-in securely on this computer. Unlock or start the system keychain or keyring (GNOME Keyring or KWallet on Linux), then try again. If it keeps failing, contact your admin.'
    case 'local-dashboard':
      return 'Start Daylens Dashboard on this computer, then restart Daylens Enterprise. If you still can’t sign in, contact your admin.'
    case 'configuration':
      return 'Work sign-in isn’t set up on this computer. Contact your admin.'
    case 'expired':
      return 'That code expired. Request a new code and try again.'
    case 'network':
      return 'We couldn’t connect to Daylens. Check your connection and try again.'
    default:
      return 'We couldn’t sign you in. Try again.'
  }
}

export function SignIn({ auth, onVerified }: { auth: WelcomeAuth; onVerified: () => void }) {
  const [email, setEmail] = useState('')
  const [useCode, setUseCode] = useState(false)
  const [checking, setChecking] = useState(false)
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState<'send' | 'verify' | 'browser' | null>(null)
  const [actionError, setError] = useState<string>()
  // A saved session that lapses on startup also reports 'denied'; that person was approved, so don't say otherwise.
  const error = actionError ?? (auth.error && (auth.error === 'denied' ? 'Sign in again to continue.' : signInError(auth.error)))
  const missingConfig = auth.error === 'configuration' || auth.error === 'local-dashboard'
  const [seconds, setSeconds] = useState(0)
  const field = useRef<HTMLInputElement>(null)
  const [cursor, setCursor] = useState(0)
  const [clearing, setClearing] = useState(false)
  // Typing over a wrong code starts a new attempt, so each digit typed rises into its box, even one that was already there.
  const [attempt, setAttempt] = useState(0)
  const hold = useRef<ReturnType<typeof setTimeout>>(undefined)
  const waiting = seconds > 0

  const keepCode = () => {
    clearTimeout(hold.current)
    setClearing(false)
  }
  useEffect(() => () => clearTimeout(hold.current), [])

  useEffect(() => {
    if (!waiting) return
    const until = Date.now() + 60_000
    const timer = setInterval(() => setSeconds(Math.max(0, Math.ceil((until - Date.now()) / 1000))), 1000)
    return () => clearInterval(timer)
  }, [waiting])

  const edit = () => {
    if (busy) return
    keepCode()
    setChecking(false)
    setError('')
    setSeconds(0)
    setCode('')
    setCursor(0)
  }
  const send = async () => {
    if (busy || waiting || missingConfig) return
    keepCode()
    setError('')
    setBusy('send')
    try {
      await auth.send(email.trim())
      setEmail(email.trim())
      setChecking(true)
      setCode('')
      setCursor(0)
      setSeconds(60)
      field.current?.focus()
    } catch (e) {
      setError(signInError(e instanceof Error ? e.message : e))
    } finally {
      setBusy(null)
    }
  }
  const verify = async (digits: string) => {
    if (busy || digits.length !== 6) return
    keepCode()
    setError('')
    setBusy('verify')
    try {
      await auth.verify(digits)
      onVerified()
    } catch (e) {
      const reason = e instanceof Error ? e.message : e
      setError(signInError(reason))
      if (reason === 'expired') setSeconds(0)
      field.current?.select()
      if (signInError(reason) === WRONG_CODE) hold.current = setTimeout(() => setClearing(true), WRONG_CODE_HOLD_MS)
    } finally {
      setBusy(null)
    }
  }
  const browser = async () => {
    if (busy || !auth.browser || missingConfig) return
    setError('')
    setBusy('browser')
    try {
      await auth.browser()
      onVerified()
    } catch (e) {
      const reason = e instanceof Error ? e.message : e
      if (reason !== 'cancelled') setError(signInError(reason))
    } finally {
      setBusy(null)
    }
  }
  const invalid = error === WRONG_CODE
  const inputCode = (value: string) => {
    const digits = value.replace(/\D/g, '').slice(0, 6)
    keepCode()
    if (invalid) setAttempt((n) => n + 1)
    setCode(digits)
    setError('')
    setCursor(digits.length)
    if (digits.length === 6) void verify(digits)
  }
  // The wrong code has cleared, box by box from the right; the first box is the last to go.
  const cleared = () => {
    setClearing(false)
    setCode('')
    setCursor(0)
  }
  if (auth.browser && !useCode) {
    const opening = busy === 'browser'
    return (
      <div className="wl-content wl-sign-in" aria-busy={opening}>
        <div className="wl-heading" aria-live="polite">
          <h1>{opening ? 'Check your browser' : 'Sign in to Daylens'}</h1>
          <p>{opening ? 'Confirm your work account there. You’ll come back here automatically.' : 'Use the same work account you used to download Daylens.'}</p>
        </div>
        {error && <p role="alert">{error}</p>}
        <div className="wl-actions">
          <Button kind="primary" className="wl-continue" autoFocus disabled={missingConfig} loading={opening} onClick={() => void browser()}>
            Sign in with your browser
          </Button>
        </div>
        <div className="wl-code-links">
          {opening ? (
            <button type="button" onClick={() => void auth.cancelBrowser?.().catch(() => setError('Couldn’t cancel sign-in. Try again.'))}>Cancel</button>
          ) : (
            <button type="button" disabled={missingConfig} onClick={() => { setUseCode(true); setError('') }}>Use an email code instead</button>
          )}
        </div>
      </div>
    )
  }
  return (
    <form
      key={String(checking)}
      className="wl-content wl-sign-in"
      aria-busy={!!busy}
      onSubmit={(event) => {
        event.preventDefault()
        if (checking) void verify(code)
        else void send()
      }}
      onKeyDown={(event) => {
        if (checking && event.key === 'Escape') edit()
      }}
    >
      <div className="wl-heading">
        <h1>{checking ? 'Check your email' : 'Sign in'}</h1>
        <p>{checking ? `Enter the 6-digit code we sent to ${email}.` : 'Use your work email and we’ll send you a code.'}</p>
      </div>
      <div className="wl-field">
        {checking ? (
          <div className={busy === 'verify' ? 'wl-code checking' : clearing ? 'wl-code clearing' : 'wl-code'} aria-invalid={invalid}>
            <input
              ref={field}
              autoFocus
              aria-label="6-digit code"
              aria-invalid={invalid}
              aria-describedby={error ? 'wl-error' : undefined}
              autoComplete="one-time-code"
              inputMode="numeric"
              maxLength={6}
              readOnly={!!busy}
              value={code}
              onChange={(event) => inputCode(event.target.value)}
              onSelect={(event) => setCursor(event.currentTarget.selectionStart ?? 0)}
              onPaste={(event) => {
                const digits = event.clipboardData.getData('text').replace(/\D/g, '')
                if (!busy && digits.length === 6) {
                  event.preventDefault()
                  inputCode(digits)
                }
              }}
            />
            {Array.from({ length: 6 }, (_, i) => (
              <span
                key={i}
                aria-hidden="true"
                className={i === cursor ? 'current' : undefined}
                style={{ '--i': i } as CSSProperties}
                onAnimationEnd={(event) => {
                  if (i === 0 && event.animationName === 'wl-code-clear') cleared()
                }}
              >
                {code[i] && <i key={`${attempt}:${i}`}>{code[i]}</i>}
              </span>
            ))}
          </div>
        ) : (
          <label className="wl-email">
            Work email
            <input
              autoFocus
              type="email"
              autoComplete="email"
              disabled={missingConfig}
              required
              readOnly={!!busy}
              value={email}
              aria-describedby={error ? 'wl-error' : undefined}
              onChange={(event) => {
                setError('')
                setEmail(event.target.value)
              }}
            />
          </label>
        )}
        {error && <p id="wl-error" role="alert">{error}</p>}
      </div>
      <div className="wl-actions">
        <Button type="submit" kind="primary" className="wl-continue" loading={busy === (checking ? 'verify' : 'send')} disabled={missingConfig || !!busy || (checking && code.length !== 6)}>
          Continue
        </Button>
      </div>
      {!checking && auth.browser && (
        <div className="wl-code-links">
          <button type="button" disabled={!!busy} onClick={() => { setUseCode(false); setError('') }}>Sign in with your browser</button>
        </div>
      )}
      {checking && (
        <div className="wl-code-links">
          {waiting ? (
            <span>{resendIn(seconds)}</span>
          ) : (
            <button type="button" disabled={!!busy} onClick={() => void send()}>
              Resend code
            </button>
          )}
          <button type="button" disabled={!!busy} onClick={edit}>
            Use a different email
          </button>
        </div>
      )}
    </form>
  )
}
