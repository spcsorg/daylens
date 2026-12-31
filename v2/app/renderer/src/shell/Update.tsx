// An update that has arrived: what is new in it, and when to restart into it. It also goes in by itself when Daylens quits.
import { useEffect, useState } from 'react'
import type { ShellState } from '../../../shared/types.ts'
import { versionName } from '../../../shared/update.ts'
import { act } from '../lib/api.ts'
import { sending } from '../screens/firm/week.ts'
import { Button } from '../ui/controls.tsx'
import { Dialog, useToast } from '../ui/overlays.tsx'

const SEEN = 'daylens.updateSeen'

export const appName = (shell: ShellState) => (shell.workAccount ? 'Daylens Enterprise' : 'Daylens')

export function UpdateDialog({ shell, onClose }: { shell: ShellState; onClose: () => void }) {
  const { version, notes = [] } = shell.update!
  const title = `${appName(shell)} ${versionName(version!)} is ready`
  const [restarting, setRestarting] = useState(false)
  const toast = useToast()
  // If the person keeps the app open to finish saving, the button comes back.
  useEffect(() => {
    if (!restarting) return
    const t = setTimeout(() => setRestarting(false), 12_000)
    return () => clearTimeout(t)
  }, [restarting])
  return (
    <Dialog label={title} onClose={onClose}>
      <h2>{title}</h2>
      {notes.length > 0 && (
        <ul className="whats-new">
          {notes.map((n) => <li key={n}>{n}</li>)}
        </ul>
      )}
      <div className="dialog-actions">
        <Button
          kind="primary"
          loading={restarting}
          onClick={() => {
            if (sending()) return toast({ text: 'Your timesheet is still being saved. Try again in a moment.', error: true })
            setRestarting(true)
            void act({ a: 'restart_to_update' })
          }}
        >
          Restart to update
        </Button>
        <Button autoFocus onClick={onClose}>Later</Button>
      </div>
    </Dialog>
  )
}

/** Opens by itself once for each version, when the person is looking and not in the middle of typing or another question. */
export function UpdateNotice({ shell }: { shell: ShellState }) {
  const [open, setOpen] = useState(false)
  const version = shell.update?.state === 'ready' ? shell.update.version : undefined
  useEffect(() => {
    if (!version || localStorage.getItem(SEEN) === version) return
    const look = () => {
      if (document.hidden || !document.hasFocus() || document.querySelector('[aria-modal="true"]') || document.activeElement?.matches('input, textarea, select')) return
      localStorage.setItem(SEEN, version)
      setOpen(true)
      clearInterval(timer)
    }
    const timer = setInterval(look, 1000)
    look()
    return () => clearInterval(timer)
  }, [version])
  return open && version ? <UpdateDialog shell={shell} onClose={() => setOpen(false)} /> : null
}
