import { useState } from 'react'
import { SHARE_BY_DEFAULT } from '../../../../shared/settings.ts'
import type { ShellState } from '../../../../shared/types.ts'
import { act } from '../../lib/api.ts'
import { Button, Toggle } from '../../ui/controls.tsx'
import { Dialog, useToast } from '../../ui/overlays.tsx'
import { errorText } from '../../ui/status.tsx'
import { Row } from './Row.tsx'

const LABEL = 'Share crash reports and usage'
const DETAIL = 'Never what’s in your history.'

/** What the switch says, kept by the screen that outlives each step of setup. */
export const useShareChoice = () => useState(SHARE_BY_DEFAULT)

/**
 * The choice as setup shows it: `line` to draw, and `keep` for the button that goes on, which saves what it says.
 * Nothing to draw in Enterprise, or once it was chosen on an earlier step.
 */
export function useShareLine(shell: ShellState | null, [on, setOn]: ReturnType<typeof useShareChoice>) {
  const [shown] = useState(shell?.sharing === null)
  const toast = useToast()
  const save = async (value: boolean) => {
    const r = await act({ a: 'share_usage', on: value })
    if (!r.ok) toast({ text: errorText(r.error), error: true })
    return r.ok
  }
  const line = shown && (
    <div className="chat-card">
      <span className="chat-card-text">
        <span className="chat-card-title">{LABEL}</span>
        <span className="chat-card-detail">{DETAIL}</span>
      </span>
      <Toggle
        label={LABEL}
        on={on}
        onChange={(value) => {
          setOn(value)
          // Already saved by a button that left this step on screen.
          if (shell?.sharing !== null) void save(value)
        }}
      />
    </div>
  )
  return { line, keep: async () => !shown || save(on) }
}

/** For someone who already had Daylens: shown over the first screen they open, and again until they answer. */
export function ShareNotice({ shell }: { shell: ShellState }) {
  const { line, keep } = useShareLine(shell, useShareChoice())
  const [closed, setClosed] = useState(false)
  if (closed || shell.sharing !== null) return null
  return (
    <Dialog onClose={() => setClosed(true)} label={LABEL}>
      {line}
      <div className="dialog-actions">
        <Button kind="primary" autoFocus onClick={() => void keep()}>
          Continue
        </Button>
      </div>
    </Dialog>
  )
}

export function ShareRow({ shell }: { shell: ShellState }) {
  const toast = useToast()
  return (
    <Row label={LABEL} detail={DETAIL}>
      <Toggle
        label={LABEL}
        on={shell.sharing === true}
        onChange={async (on) => {
          const r = await act({ a: 'share_usage', on })
          if (!r.ok) toast({ text: errorText(r.error), error: true })
        }}
      />
    </Row>
  )
}
