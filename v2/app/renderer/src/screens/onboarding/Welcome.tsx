import { useLayoutEffect, useState, type ReactNode } from 'react'
import { act, bridge } from '../../lib/api.ts'
import { Button } from '../../ui/controls.tsx'
import { Icon } from '../../ui/Icon.tsx'
import { welcomeTitle, WELCOME_LEAD, WELCOME_ROWS } from './copy.ts'
import { SignIn } from './SignIn.tsx'
import '../../styles/enterprise.css'
import './welcome.css'
import { Daylight } from './Daylight.tsx'
import './first-run.css'

export interface WelcomeAuth {
  error?: string
  browser?(): Promise<void>
  cancelBrowser?(): Promise<void>
  send(email: string): Promise<void>
  verify(code: string): Promise<void>
}

/** A page of setup beside the lake. The lake stays from sign-in to the last page, with the sun where it was left. */
export function FirstRun({ children }: { children: ReactNode }) {
  // Setup keeps the dashboard's look, which goes when the app itself opens.
  useLayoutEffect(() => {
    document.documentElement.dataset.edition = 'enterprise'
    return () => void delete document.documentElement.dataset.edition
  }, [])
  return (
    <div className="welcome painted">
      <Daylight />
      <div className="paper-pane">{children}</div>
    </div>
  )
}

/** Sign-in, then Start Daylens. `started`: it was pressed before, and setup is only being finished. */
export function Welcome({ claude, onStart, starting, started, auth, name, firm }: { claude?: boolean; onStart: () => void; starting: boolean; started: boolean; auth?: WelcomeAuth; name?: string; firm?: string }) {
  const [connection, setConnection] = useState<'idle' | 'busy' | 'ready'>('idle')
  const [problem, setProblem] = useState('')
  const connect = async () => {
    setProblem('')
    setConnection('busy')
    const result = await act({ a: 'work_connect_claude' }).catch(() => ({ ok: false as const, error: 'Couldn’t connect to Claude Code. Try again.' }))
    setConnection(result.ok ? 'ready' : 'idle')
    if (!result.ok) setProblem(result.error)
  }
  const [verified, setVerified] = useState(false)
  if (auth && !verified) return <SignIn auth={auth} onVerified={() => setVerified(true)} />
  return (
    <div className="wl-content">
      <div className="wl-heading">
        <h1>{welcomeTitle(name)}</h1>
        <p>{WELCOME_LEAD}</p>
      </div>
      <section>
        {firm && <h2 className="fr-firm">{firm}</h2>}
        <ul className="fr-card">
          {WELCOME_ROWS.map(([icon, title, text]) => (
            <li key={title}>
              <Icon name={icon} size={20} />
              <div>
                <strong>{title}</strong>
                <p>{text}</p>
              </div>
            </li>
          ))}
          {claude && (
            <li className="fr-claude">
              <Icon name={connection === 'ready' ? 'check' : 'ask'} size={20} />
              <div>
                <strong aria-live="polite">{connection === 'ready' ? 'Claude Code is connected' : 'Use your Claude account'}</strong>
                {connection !== 'ready' && (
                  <>
                    <p>{connection === 'busy' ? 'Finish signing in if your browser opens.' : bridge.platform === 'win32' ? 'Daylens installs Claude Code if needed. You can also do this later in Chat.' : 'Already have Claude Code? Connect it now or later in Chat.'}</p>
                    <Button kind="secondary" loading={connection === 'busy'} onClick={connect}>Connect Claude Code</Button>
                    {problem && <p role="alert">{problem}</p>}
                  </>
                )}
              </div>
            </li>
          )}
        </ul>
      </section>
      <div className="wl-actions">
        <Button kind="primary" className="wl-continue" autoFocus loading={starting} onClick={onStart}>
          {started ? 'Continue' : 'Start Daylens'}
        </Button>
      </div>
    </div>
  )
}
