import { useState } from 'react'
import { act } from '../../lib/api.ts'
import { Button } from '../../ui/controls.tsx'
import { useToast } from '../../ui/overlays.tsx'
import { errorText } from '../../ui/status.tsx'

type Draft = { title: string; summary: string; originalTitle: string; originalSummary: string }

/** Editing an hour's title and summary, with Undo: in an open session, whose words are one of its hours', and in
 *  Enterprise's hour card. `from` is where the saved toast rises from; `onClose` runs when the editor closes. */
export function useHourEdit(start: number, what: 'hour' | 'session', from: () => Element | null | undefined, onClose?: () => void) {
  const [edit, setEdit] = useState<Draft | null>(null)
  // The generated text can change while the editor is open. Only submit changes to the original draft.
  const changedTitle = edit && edit.title.trim() !== edit.originalTitle.trim() ? edit.title : undefined
  const changedSummary = edit && edit.summary.trim() !== edit.originalSummary.trim() ? edit.summary : undefined
  const unchanged = changedTitle === undefined && changedSummary === undefined
  const [busy, setBusy] = useState(false)
  const toast = useToast()
  const close = () => {
    setEdit(null)
    onClose?.()
  }
  const undo = async (editId: number) => {
    setBusy(true)
    try {
      const r = await act({ a: 'undo_hour_edit', start_ms: start, edit_id: editId })
      toast(r.ok ? { text: 'Edit undone' } : { text: errorText(r.error), error: true })
    } catch {
      toast({ text: 'Couldn’t undo the edit. Try again.', error: true })
    } finally {
      setBusy(false)
    }
  }
  const save = async () => {
    if (!edit || unchanged) return
    setBusy(true)
    try {
      const r = await act({ a: 'edit_hour', start_ms: start, title: changedTitle, summary: changedSummary })
      if (!r.ok) return toast({ text: errorText(r.error), error: true })
      const id = (r.result as { edit_id: number }).edit_id
      close()
      toast({ text: what === 'hour' ? 'Hour updated' : 'Session updated', action: { label: 'Undo', run: () => void undo(id) }, from: from() })
    } catch {
      toast({ text: `Couldn’t save the ${what}. Try again.`, error: true })
    } finally {
      setBusy(false)
    }
  }
  const open = (title: string, summary: string) => setEdit({ title, summary, originalTitle: title, originalSummary: summary })
  return { edit, setEdit, busy, unchanged, open, close, save, undo }
}

export function HourEditor({ e }: { e: ReturnType<typeof useHourEdit> }) {
  const { edit, setEdit, busy, unchanged } = e
  if (!edit) return null
  return (
    <form className="hour-editor" onSubmit={(ev) => { ev.preventDefault(); void e.save() }}>
      <label>What were you doing?<input autoFocus value={edit.title} maxLength={200} disabled={busy} onChange={(ev) => setEdit({ ...edit, title: ev.target.value })} /></label>
      <label>Anything to add?<textarea value={edit.summary} maxLength={512} rows={2} disabled={busy} onChange={(ev) => setEdit({ ...edit, summary: ev.target.value })} /></label>
      <div className="hour-edit-actions">
        <Button type="submit" kind="primary" loading={busy} disabled={unchanged || !edit.title.trim()}>Save</Button>
        <Button disabled={busy} onClick={e.close}>Cancel</Button>
      </div>
    </form>
  )
}
