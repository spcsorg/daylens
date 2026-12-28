import { useLayoutEffect, useState, type ReactNode } from 'react'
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
export function Welcome({ onStart, starting, started, auth, name, firm }: { onStart: () => void; starting: boolean; started: boolean; auth?: WelcomeAuth; name?: string; firm?: string }) {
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
