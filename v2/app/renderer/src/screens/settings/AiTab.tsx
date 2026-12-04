// Settings › AI: the person's own Anthropic key, which writes their hours and answers Ask.
import { useEffect, useState } from 'react'
import type { AiStatus } from '../../../../shared/ai.ts'
import { act } from '../../lib/api.ts'
import { Button } from '../../ui/controls.tsx'
import { Icon } from '../../ui/Icon.tsx'
import { Row } from './Row.tsx'
import './ai.css'

// Settings › Recording & privacy shows this.
export const WHAT_GOES_TO_AI =
  'When you ask a question, only the parts of your record it needs. When an hour is written, that hour’s apps, window and page titles, and times. Your record stays on this computer.'

const KEYS_URL = 'https://console.anthropic.com/settings/keys'

/** Paste a key, check it with Anthropic, save it. Used here, in Ask and in onboarding. */
export function KeyForm({ onSaved, autoFocus, onCancel }: { onSaved: () => void; autoFocus?: boolean; onCancel?: () => void }) {
  const [key, setKey] = useState('')
  const [checking, setChecking] = useState(false)
  const [error, setError] = useState<string | null>(null)
  return (
    <form
      className="key-form"
      onSubmit={async (e) => {
        e.preventDefault()
        setChecking(true)
        setError(null)
        try {
          const r = await act({ a: 'ai_key_save', key })
          if (!r.ok) return setError(r.error)
          setKey('')
          onSaved()
        } catch {
          setError('The key couldn’t be saved. Try again.')
        } finally {
          setChecking(false)
        }
      }}
    >
      <div className="key-form-row">
        <input
          className="field grow"
          type="password"
          placeholder="sk-ant-…"
          aria-label="Anthropic API key"
          autoComplete="off"
          spellCheck={false}
          autoFocus={autoFocus}
          disabled={checking}
          value={key}
          onChange={(e) => (setKey(e.target.value), setError(null))}
        />
        <Button kind="primary" size="regular" type="submit" disabled={!key.trim() || checking}>
          {checking ? <Icon name="spinner" className="spin" /> : 'Save'}
        </Button>
        {onCancel && <Button type="button" disabled={checking} onClick={onCancel}>Cancel</Button>}
      </div>
      <span className="key-form-note">Saving or testing sends a tiny paid request to Anthropic. No activity is sent.</span>
      {onCancel && <span className="key-form-note">Your saved key stays in place until the replacement works.</span>}
      {error && (
        <span className="key-form-note error" role="alert">
          {error}
        </span>
      )}
      <span className="key-form-note">
          Get one in the{' '}
          <button type="button" className="link" onClick={() => void act({ a: 'open_url', url: KEYS_URL })}>
            Anthropic Console
          </button>
          . It’s kept encrypted on this computer.
      </span>
    </form>
  )
}

export function AiTab() {
  const [status, setStatus] = useState<AiStatus | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [busy, setBusy] = useState<'test' | 'remove' | null>(null)
  const [replacing, setReplacing] = useState(false)
  const load = () => {
    void act({ a: 'ai_status' }).then((r) => {
      if (r.ok) {
        setStatus(r.result as AiStatus)
        setProblem(null)
      } else setProblem(r.error)
    }, () => setProblem('The saved key couldn’t be checked. Try again.'))
  }
  useEffect(load, [])

  if (problem)
    return (
      <div className="settings-row settings-key">
        <p className="settings-problem" role="alert">{problem}</p>
        <Button onClick={load}>Retry</Button>
        <KeyForm onSaved={load} />
      </div>
    )
  if (!status) return null
  return (
    <div className="settings-group">
      {status.saved ? (
        <>
          <Row label="Anthropic API key" detail="Saved. Claude Opus 5.5 writes your hours and answers Ask. Testing sends a tiny paid request.">
            {!replacing && <div className="settings-actions">
              <Button disabled={busy !== null} onClick={() => { setReplacing(true); setNote(null) }}>Replace</Button>
              <Button
                disabled={busy !== null}
                onClick={async () => {
                  setBusy('test')
                  setNote(null)
                  try {
                    const r = await act({ a: 'ai_key_test' })
                    setNote(r.ok ? 'The key works with Claude.' : r.error)
                  } catch {
                    setNote('The key couldn’t be tested. Try again.')
                  } finally {
                    setBusy(null)
                  }
                }}
              >
                {busy === 'test' ? 'Testing…' : 'Test'}
              </Button>
              <Button
                kind="quiet"
                disabled={busy !== null}
                onClick={async () => {
                  setBusy('remove')
                  setNote(null)
                  try {
                    const r = await act({ a: 'ai_key_clear' })
                    if (!r.ok) return setNote(r.error)
                    setStatus({ saved: false })
                  } catch {
                    setNote('The key couldn’t be removed. Try again.')
                  } finally {
                    setBusy(null)
                  }
                }}
              >
                {busy === 'remove' ? 'Removing…' : 'Remove'}
              </Button>
            </div>}
          </Row>
          {note && <div className="settings-row" role="status">{note}</div>}
          {replacing && <div className="settings-row settings-key"><KeyForm autoFocus onCancel={() => setReplacing(false)} onSaved={() => { setReplacing(false); setNote('Replacement saved.'); load() }} /></div>}
        </>
      ) : (
        <div className="settings-row settings-key">
          <div className="settings-row-text">
            <span className="settings-row-label">Anthropic API key</span>
            <span className="settings-row-detail">With your key, Claude writes each hour and answers Ask. Without one, hours show what Daylens recorded and nothing is sent.</span>
          </div>
          <KeyForm onSaved={load} />
        </div>
      )}
    </div>
  )
}
