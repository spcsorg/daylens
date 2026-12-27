import { useLayoutEffect, useState } from 'react'
import { act } from '../../lib/api.ts'
import { Button } from '../../ui/controls.tsx'
import { WELCOME_STEPS as STEPS } from './copy.ts'
import { FirmEntry, FirmSees } from './FirmSees.tsx'
import { Preview } from './Preview.tsx'
import { SignIn } from './SignIn.tsx'
import { Sky } from './Sky.tsx'
import logo from './welcome/logo.svg'
import '../../styles/enterprise.css'
import './welcome.css'

export interface WelcomeAuth {
  error?: string
  send(email: string): Promise<void>
  verify(code: string): Promise<void>
}

/** Sign-in, three steps, then what the firm sees and Start Daylens. `reread` shows only that last page, to someone already recording. */
export function Welcome({ onStart, starting, auth, firm, reread }: { onStart: () => void; starting: boolean; auth?: WelcomeAuth; firm?: string; reread?: boolean }) {
  // Setup keeps the dashboard's look, which goes when the app itself opens.
  useLayoutEffect(() => {
    document.documentElement.dataset.edition = 'enterprise'
    return () => void delete document.documentElement.dataset.edition
  }, [])
  const [verified, setVerified] = useState(false)
  const [step, setStep] = useState(reread ? STEPS.length : 0)
  const s = STEPS[step]
  const signIn = auth && !verified
  const phase = signIn ? 0 : step + 1
  const sky = Math.min(phase, STEPS.length)
  const next = () => {
    if (!s) return onStart()
    void act({ a: 'work_welcome', step: s.phase }).catch(() => {})
    setStep(step + 1)
  }
  return (
    <div className="welcome" data-phase={sky}>
      <div className="wl-left">
        <img src={logo} width={28} height={28} alt="Daylens" />
        <div className="wl-spacer" />
        {signIn ? (
          <SignIn auth={auth} onVerified={() => setVerified(true)} />
        ) : (
          <div className="wl-content">
            <div className="wl-heading" key={step}>
              {s ? (
                <>
                  <h1>{s.title}</h1>
                  <p>{s.lead}</p>
                </>
              ) : (
                <FirmSees firm={firm} />
              )}
            </div>
            <div className="wl-actions">
              {step > 0 && !reread && (
                <Button kind="quiet" onClick={() => setStep(step - 1)} disabled={starting}>
                  Back
                </Button>
              )}
              <Button kind="primary" className="wl-continue" autoFocus loading={starting} onClick={next}>
                {s || reread ? 'Continue' : 'Start Daylens'}
              </Button>
            </div>
          </div>
        )}
        <div className="wl-spacer" />
        {!signIn && !reread && (
          <div className="wl-steps" role="img" aria-label={`Step ${phase} of ${STEPS.length + 1}`}>
            {[...STEPS, null].map((_, i) => (
              <span key={i} className={i === step ? 'on' : undefined} />
            ))}
          </div>
        )}
      </div>
      <div className="wl-stage" aria-hidden="true">
        <Sky phase={sky} />
        {signIn || s ? <Preview phase={phase} /> : <FirmEntry />}
      </div>
    </div>
  )
}
