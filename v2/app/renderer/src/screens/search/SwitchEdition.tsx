import { useState } from 'react'
import type { HistoryPreview } from '../../../../../storage/importHistory.ts'
import { act } from '../../lib/api.ts'
import { Button } from '../../ui/controls.tsx'
import { Dialog, useToast } from '../../ui/overlays.tsx'
import { additions, dates, problems } from '../settings/ImportHistory.tsx'

export function SwitchEdition({ work, onClose, onSwitch }: { work: boolean; onClose: () => void; onSwitch: (review: boolean) => void }) {
  const title = work ? 'Switch to Individual' : 'Switch to Enterprise'
  return <Dialog label={title} onClose={onClose}>
    <h2>{title}?</h2>
    <p>Your original history stays here. Switch without it, or check what can be added in the other app and decide there.</p>
    <p>{work ? 'Your firm keeps weeks you already sent.' : 'Your privacy exclusions follow you either way.'}</p>
    <div className="dialog-actions">
      <Button kind="quiet" autoFocus onClick={onClose}>Cancel</Button>
      <Button onClick={() => onSwitch(false)}>Switch only</Button>
      <Button kind="primary" onClick={() => onSwitch(true)}>Review history</Button>
    </div>
  </Dialog>
}

export function ReviewHistory({ firm, needsAccess }: { firm?: string; needsAccess: boolean }) {
  const [preview, show] = useState<HistoryPreview>()
  const [busy, status] = useState('')
  const [error, fail] = useState('')
  const [opening, setOpening] = useState(false)
  const toast = useToast()
  const allow = async () => {
    setOpening(true)
    const r = await act({ a: 'open_settings_privacy' }).catch(() => null)
    setOpening(false)
    if (!r?.ok) toast({ text: 'Couldn’t open System Settings. Try again in Recording & privacy.', error: true })
  }
  const run = async (step: 'preview' | 'cancel' | 'import') => {
    if (busy) return
    status(step === 'import' ? 'Adding history…' : step === 'preview' ? 'Checking history…' : 'Closing…')
    fail('')
    try {
      const r = await act({ a: 'transfer_history', step, token: preview?.token })
      if (!r.ok) throw new Error(r.error)
      if (step === 'preview') show(r.result as HistoryPreview)
      if (step === 'import') toast({ text: 'History added.' })
    } catch (e) {
      show(undefined)
      fail(problems[(e as Error).message] ?? 'Couldn’t finish. Your original history is still there. Try again.')
    } finally {
      status('')
    }
  }
  const close = () => void run('cancel')
  const anything = preview && preview.records + preview.hours + preview.rules > 0
  return <Dialog label="Review history" onClose={close}>
    {busy ? <>
      <h2><span role="status">{busy}</span></h2>
      {needsAccess && busy === 'Adding history…' && <>
        <p>Daylens can use window titles to tell tasks apart. You can set this up while your history imports, or later in Recording & privacy.</p>
        <div className="dialog-actions">
          <Button loading={opening} onClick={() => void allow()}>Open System Settings</Button>
        </div>
      </>}
    </> : <>
      <h2>{firm ? 'Bring in personal history?' : 'Bring in work history?'}</h2>
      {error && <p role="alert">{error}</p>}
      {preview && <p>{dates(preview)}</p>}
      <p>{preview ? anything ? 'Daylens will add ' + additions(preview) + '.' : 'Nothing new to add. Duplicates and excluded activity stay out.' : 'Check for activity, summaries, edits and privacy rules. Your original history stays in place.'}</p>
      <p>{firm ? 'Work that matches a client will sync to ' + firm + ' after you add it.' : 'This copy stays in Individual. It won’t change submitted weeks.'} Chats and account details stay separate.</p>
      <div className="dialog-actions">
        <Button autoFocus onClick={close}>{preview && !anything ? 'Done' : 'Skip'}</Button>
        {(!preview || anything) && <Button kind="primary" onClick={() => void run(preview ? 'import' : 'preview')}>{preview ? 'Add history' : 'Check history'}</Button>}
      </div>
    </>}
  </Dialog>
}
