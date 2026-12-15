import { useState } from 'react'
import { Button } from '../../ui/controls.tsx'
import arc from './welcome/arc.svg'
import daylight from './welcome/daylight.svg'
import doc from './welcome/doc.svg'
import logo from './welcome/logo.svg'
import video from './welcome/video.svg'
import './welcome.css'

const STEPS = [
  { title: 'Your calendar fills itself in', lead: 'Meetings, documents and email turn into your day, grouped by client.' },
  { title: 'Teams calls are picked up for you', lead: 'Teams calls show up with who joined and which client it was for.' },
  { title: 'Change anything by asking', lead: 'If something is off, type a sentence to update the entry.' },
]

/** Enterprise first run: three steps while the daylight crosses the arc, then `onDone` on the last Continue. */
export function Welcome({ onDone }: { onDone: () => Promise<void> | void }) {
  const [step, setStep] = useState(0)
  const [busy, setBusy] = useState(false)
  const s = STEPS[step]!
  const next = async () => {
    if (step < STEPS.length - 1) return setStep(step + 1)
    setBusy(true)
    await onDone()
    setBusy(false)
  }
  return (
    <div className="welcome" data-step={step}>
      <div className="wl-left">
        <img src={logo} width={28} height={28} alt="Daylens" />
        <div className="wl-spacer" />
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
            <Button kind="primary" className="wl-continue" loading={busy} onClick={() => void next()}>
              Continue
            </Button>
          </div>
        </div>
        <div className="wl-spacer" />
        <div className="wl-steps" role="img" aria-label={`Step ${step + 1} of ${STEPS.length}`}>
          {STEPS.map((_, i) => (
            <span key={i} className={i === step ? 'on' : undefined} />
          ))}
        </div>
      </div>
      <Stage step={step} />
    </div>
  )
}

// A picture of what Daylens makes of a day, not anyone's record: hidden from assistive tech and never interactive.
function Stage({ step }: { step: number }) {
  return (
    <div className="wl-stage" aria-hidden="true">
      <img className="wl-arc" src={arc} alt="" />
      <img className="wl-daylight" src={daylight} alt="" />
      <div className="wl-card wl-day">
        <div className="wl-day-head">
          <span>Tuesday</span>
          <span>3h 15m</span>
        </div>
        <Block client="lakeview" icon={doc} title="Reviewed sales forecasts" time="1h 30m" meta="Lakeview Breweries · Business plan" />
        <div className="wl-block wl-call nyungwe">
          <Row icon={video} title="Tax planning call" time="1h" />
          <span className="wl-meta">Nyungwe Logistics · VAT review · Teams</span>
          <div className="wl-people">
            <span className="wl-faces">
              <span>J</span>
              <span>M</span>
              {step === 2 && <span>A</span>}
            </span>
            <span className="wl-meta">{step === 2 ? 'Jules, Mia, Aline' : 'Jules, Mia'}</span>
          </div>
        </div>
        <Block client="akagera" icon={doc} title="Updated the board pack" time="45m" meta="Akagera Telecom · Board pack" />
      </div>
      <div className="wl-card wl-ask">
        <span className="wl-you">Add Aline from Nyungwe to the 10:00 call</span>
        <p>Done. Aline Uwase is on the call with Jules and Mia. Still under Nyungwe, VAT review.</p>
      </div>
    </div>
  )
}

function Block({ client, icon, title, time, meta }: { client: string; icon: string; title: string; time: string; meta: string }) {
  return (
    <div className={`wl-block ${client}`}>
      <Row icon={icon} title={title} time={time} />
      <span className="wl-meta">{meta}</span>
    </div>
  )
}

function Row({ icon, title, time }: { icon: string; title: string; time: string }) {
  return (
    <div className="wl-row">
      <img src={icon} width={14} height={14} alt="" />
      <span className="wl-title">{title}</span>
      <span className="wl-meta">{time}</span>
    </div>
  )
}
