import { useLayoutEffect, useRef, useState } from 'react'
import type { HistoryPreview } from '../../../../../storage/importHistory.ts'
import { act } from '../../lib/api.ts'
import { dateKey } from '../../lib/format.ts'
import { Button } from '../../ui/controls.tsx'
import { Dialog, useToast } from '../../ui/overlays.tsx'
import { Row } from './Row.tsx'

export const problems: Record<string, string> = {
  current_history: 'That’s the history you’re using. Choose a saved copy instead.',
  missing_history: 'Daylens couldn’t find daylens-v2.sqlite there. Choose the saved folder or the file inside it.',
  wrong_history: 'That file doesn’t contain Daylens V2 history. Choose daylens-v2.sqlite.',
  damaged_history: 'That file looks damaged or incomplete. Try another copy of your Daylens V2 folder.',
  newer_history: 'A newer version of Daylens saved this history. Update Daylens and try again.',
  busy_history: 'The saved file changed while Daylens checked it. Quit Daylens on the other computer and save the folder again.',
  copy_failed: 'Daylens couldn’t make a copy. Check that you can read the file and have enough free space.',
  pending_history: 'A deletion hasn’t finished. Let Daylens finish deleting, then save the folder again and retry.',
  expired_history: 'Your history changed. Choose the file again to check what it will add.',
}

export function dates({ first, last }: HistoryPreview): string {
  if (first === null || last === null) return 'No recorded days'
  const date = (ms: number) => new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
  return date(first) === date(last) ? date(first) : date(first) + ' – ' + date(last)
}

function count(n: number, what: string): string {
  return n.toLocaleString() + ' ' + what + (n === 1 ? '' : 's')
}

export function additions(p: HistoryPreview): string {
  const items = [
    p.records && count(p.records, 'activity record'),
    p.hours && count(p.hours, 'hour') + ' with saved text or edits',
    p.rules && count(p.rules, 'privacy rule'),
  ].filter((item): item is string => !!item)
  return new Intl.ListFormat('en').format(items)
}

export function ImportHistory({ onImported, setup = false }: { onImported?: (date: string) => void; setup?: boolean }) {
  const [done, setDone] = useState(false)
  const [open, setOpen] = useState(false)
  const [preview, setPreview] = useState<HistoryPreview>()
  const [busy, setBusy] = useState('')
  const [problem, setProblem] = useState('')
  const toast = useToast()
  const mounted = useRef(false)
  useLayoutEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      if (preview) void act({ a: 'history_cancel', token: preview.token })
    }
  }, [preview])
  const close = () => {
    if (busy) return
    setOpen(false)
    setPreview(undefined)
    setProblem('')
  }
  const run = async (folder?: boolean) => {
    setProblem('')
    setBusy(preview ? 'Importing history…' : 'Checking your saved history…')
    try {
      const r = await act(preview ? { a: 'history_import', token: preview.token } : { a: 'history_preview', folder: !!folder })
      if (!r.ok) throw new Error(r.error)
      if (!r.result) return
      const result = r.result as HistoryPreview
      if (!preview) {
        if (mounted.current) setPreview(result)
        else void act({ a: 'history_cancel', token: result.token })
        return
      }
      setOpen(false)
      setPreview(undefined)
      if (setup) setDone(true)
      else toast({ text: 'History imported.' })
      if (result.addedDay !== null) onImported?.(dateKey(new Date(result.addedDay)))
    } catch (error) {
      setPreview(undefined)
      setProblem(problems[(error as Error).message] ?? 'Daylens couldn’t finish the import. Reopen Daylens and try again.')
    } finally {
      setBusy('')
    }
  }
  const hasNew = preview && (preview.records + preview.hours + preview.rules > 0)
  const controls = (
    <>
      {setup ? (
        <div className="ob-import">
          {done ? <span role="status">History imported</span> : (
            <>
              <button type="button" onClick={() => setOpen(true)}>Import history</button>
              <span>Also in Settings</span>
            </>
          )}
        </div>
      ) : <Button onClick={() => setOpen(true)}>Import history</Button>}
      {open && (
        <Dialog label="Import history" onClose={close}>
          <h2>Import history</h2>
          {busy ? <p role="status">{busy}</p> : preview ? (
            <>
              <p>{dates(preview)}</p>
              {hasNew ? (
                <p>Daylens will add {additions(preview)}. Your existing edits stay in place.</p>
              ) : <p>There’s nothing new to import. Daylens skips duplicates and anything your privacy settings leave out.</p>}
              <div className="dialog-actions">
                <Button autoFocus onClick={close}>{hasNew ? 'Cancel' : 'Done'}</Button>
                {hasNew && <Button kind="primary" onClick={() => void run()}>Import</Button>}
              </div>
            </>
          ) : (
            <>
              {problem && <p role="alert" className="settings-problem">{problem}</p>}
              <p>Choose your saved Daylens V2 folder or the daylens-v2.sqlite file inside it. You’ll see what it adds before you import.</p>
              <div className="dialog-actions">
                <Button kind="quiet" onClick={close}>Cancel</Button>
                <Button onClick={() => void run(false)}>Choose file</Button>
                <Button kind="primary" autoFocus onClick={() => void run(true)}>Choose folder</Button>
              </div>
            </>
          )}
        </Dialog>
      )}
    </>
  )
  return setup ? controls : <Row label="From a saved copy">{controls}</Row>
}
