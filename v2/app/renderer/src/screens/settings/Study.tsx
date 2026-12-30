import { useState } from 'react'
import type { DaySessions, SessionView } from '../../../../shared/sessions.ts'
import { labels, studyBlock, type StudyPreview, type StudyStatus } from '../../../../shared/study.ts'
import { act } from '../../lib/api.ts'
import { span } from '../../lib/format.ts'
import { Button, Toggle } from '../../ui/controls.tsx'
import { Dialog, useToast } from '../../ui/overlays.tsx'
import { Row } from './Row.tsx'
import './study.css'

const title = 'Share labelled blocks'
const detail = 'App category, time spent and project code, with a day number and random IDs.'

function useChoice() {
  const toast = useToast()
  return async (on: boolean) => {
    const r = await act({ a: 'study_choice', on })
    if (!r.ok) toast({ text: 'Couldn’t save this change. Try again.', error: true })
    return r.ok
  }
}

export function StudyWelcome() {
  const [on, setOn] = useState(false)
  const choose = useChoice()
  return (
    <div className="onboarding">
      <div className="onboarding-col">
        <img src="./app-icon.png" width={56} height={56} alt="Daylens" />
        <h1>A capstone study with Daylens</h1>
        <p className="lead">This rehearsal uses invented days only. For each block you label, Daylens saves the app category, time spent, project code, day number and random IDs on this computer.</p>
        <div className="chat-card">
          <span className="chat-card-text">
            <span className="chat-card-title">{title}</span>
            <span className="chat-card-detail">Stop and delete in Recording &amp; privacy.</span>
          </span>
          <Toggle label={title} on={on} onChange={setOn} />
        </div>
        <Button kind="primary" size="large" onClick={() => void choose(on)}>Continue</Button>
      </div>
    </div>
  )
}

export function StudyRow({ study }: { study: StudyStatus }) {
  const choose = useChoice()
  const toast = useToast()
  const [confirm, setConfirm] = useState(false)
  const stop = async () => {
    if (await choose(false)) {
      setConfirm(false)
      toast({ text: 'Study data deleted.' })
    }
  }
  if (study.phase === 'deleting') return (
    <Row label="Sharing stopped" detail="Study data hasn’t been deleted yet.">
      <Button onClick={() => void stop()}>Retry deletion</Button>
    </Row>
  )
  return (
    <Row label="Capstone study" detail={detail}>
      <Toggle label={title} on={study.phase === 'on'} onChange={on => on ? void choose(true) : setConfirm(true)} />
      {confirm && <Dialog label="Stop sharing" onClose={() => setConfirm(false)}>
        <h2>Stop sharing and delete study data?</h2>
        <p>Daylens keeps your calendar. The study loses all your labels and shared blocks.</p>
        <div className="dialog-actions">
          <Button onClick={() => setConfirm(false)}>Cancel</Button>
          <Button kind="danger" onClick={() => void stop()}>Stop and delete</Button>
        </div>
      </Dialog>}
    </Row>
  )
}

export function StudyLabels({ day, since }: { day: DaySessions; since: number }) {
  const [preview, setPreview] = useState<StudyPreview | null>(null)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const toast = useToast()
  const blocks = day.sessions.filter(s => studyBlock(s, since))
  const show = async (s: SessionView) => {
    setBusy(true)
    const r = await act({ a: 'study_preview', date: day.date, start: s.start_ms })
    setBusy(false)
    if (r.ok) setPreview(r.result as StudyPreview)
    else toast({ text: 'Couldn’t open this block. Try again.', error: true })
  }
  const save = async () => {
    if (!preview?.label) return
    setBusy(true)
    const r = await act({ a: 'study_label', block: preview.block, label: preview.label })
    setBusy(false)
    if (!r.ok) return toast({ text: 'Couldn’t save this label. Try again.', error: true })
    setOpen(false)
    toast({ text: 'Label saved to the study preview.' })
  }
  return (
    <>
      <Button onClick={() => { setPreview(null); setOpen(true) }}>Label time</Button>
      {open && <Dialog label="Label time" onClose={() => setOpen(false)}>
        <h2>{preview ? 'What the study gets' : 'Choose a block'}</h2>
        {preview ? <>
          <p>Day {preview.day} · {preview.category} · {preview.seconds} seconds</p>
          <div className="study-ids">Study: {preview.study}<br />Block: {preview.block}</div>
          <p>Use the same code for the same project each day.</p>
          <div className="study-labels">
            {labels.map(label => <Button key={label} aria-pressed={preview.label === label} kind={preview.label === label ? 'primary' : 'secondary'} onClick={() => setPreview({ ...preview, label })}>
              {label.charAt(0).toUpperCase() + label.slice(1)}
            </Button>)}
          </div>
          <div className="dialog-actions">
            <Button onClick={() => setPreview(null)}>Back</Button>
            <Button kind="primary" loading={busy} disabled={!preview.label} onClick={() => void save()}>Save label</Button>
          </div>
        </> : <>
          <div className="study-blocks">
            {blocks.length === 0 && <p>Blocks recorded in one app after you join appear here 30 minutes after they end.</p>}
            {blocks.map(s => <button key={s.start_ms} type="button" className="menu-item" disabled={busy} onClick={() => void show(s)}>
              <span className="grow">{s.places[0]!.app.name}</span>{span(s.start_ms, s.end_ms)}
            </button>)}
          </div>
          <div className="dialog-actions"><Button onClick={() => setOpen(false)}>Skip</Button></div>
        </>}
      </Dialog>}
    </>
  )
}
