import { useState } from 'react'
import { act } from '../../lib/api.ts'
import { Button } from '../../ui/controls.tsx'
import { Preview } from './Preview.tsx'
import { SignIn } from './SignIn.tsx'
import { Sky } from './Sky.tsx'
import logo from './welcome/logo.svg'
import './welcome.css'

export interface WelcomeAuth {
  error?: string
  send(email: string): Promise<void>
  verify(code: string): Promise<void>
}

const STEPS = [
  { phase: 1, title: 'Your calendar fills itself in', lead: 'Meetings, documents and email turn into your day, grouped by client.' },
  { phase: 2, title: 'Teams calls are picked up for you', lead: 'Teams calls show up with who joined and which client it was for.' },
  { phase: 3, title: 'Change anything by asking', lead: 'If something is off, type a sentence to update the entry.' },
] as const

export function Welcome({ onDone, auth }: { onDone: () => Promise<void> | void; auth?: WelcomeAuth }) {
  const [verified, setVerified] = useState(false)
  const [step, setStep] = useState(0)
  const [busy, setBusy] = useState(false)
  const s = STEPS[step]!
  const phase = auth && !verified ? 0 : s.phase
  const next = async () => {
    void act({ a: 'work_welcome', step: s.phase }).catch(() => {})
    if (step < STEPS.length - 1) return setStep(step + 1)
    setBusy(true)
    try {
      await onDone()
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="welcome" data-phase={phase}>
      <div className="wl-left">
        <img src={logo} width={28} height={28} alt="Daylens" />
        <div className="wl-spacer" />
        {auth && !verified ? (
          <SignIn auth={auth} onVerified={() => setVerified(true)} />
        ) : (
          <div className="wl-content">
            <div className="wl-heading" key={step}>
              <h1>{s.title}</h1>
              <p>{s.lead}</p>
            </div>
            <div className="wl-actions">
              {step > 0 && (
                <Button kind="quiet" onClick={() => setStep(step - 1)} disabled={busy}>
                  Back
                </Button>
              )}
              <Button kind="primary" className="wl-continue" autoFocus loading={busy} onClick={() => void next()}>
                Continue
              </Button>
            </div>
          </div>
        )}
        <div className="wl-spacer" />
        {phase !== 0 && (
          <div className="wl-steps" role="img" aria-label={`Step ${phase} of ${STEPS.length}`}>
            {STEPS.map((s) => (
              <span key={s.phase} className={s.phase === phase ? 'on' : undefined} />
            ))}
          </div>
        )}
      </div>
      <div className="wl-stage" aria-hidden="true">
        <Sky phase={phase} />
        <Preview phase={phase} />
      </div>
    </div>
  )
}
