// The one step between Search's four Enters and Daylens Enterprise arriving on this computer.
import { useEffect, useRef, useState } from 'react'
import type { InstallFailure, ShellState } from '../../../../shared/types.ts'
import { Button } from '../../ui/controls.tsx'
import { Dialog } from '../../ui/overlays.tsx'
import { FIRM_CHAT, FIRM_NEVER_SEES, FIRM_SEES, FIRM_WHO, firmSees } from '../onboarding/copy.ts'
import { List } from '../settings/AccountTab.tsx'

const FAILED: Record<InstallFailure, string> = {
  offline: 'You’re offline. Connect, then try again.',
  unavailable: 'Daylens Enterprise can’t be downloaded right now. Try again later, or ask your firm for it.',
  refused: 'This isn’t the Daylens Enterprise we released, so it wasn’t opened.',
  incomplete: 'The download stopped before it finished. Try again.',
  space: 'There isn’t enough free space. Free some up, then try again.',
  outdated: 'An older Daylens Enterprise is in Applications. Move it to the Trash, then try again.',
  failed: 'Daylens Enterprise didn’t install. Try again, or ask your firm for it.',
}

export function InstallEnterprise({ install, onInstall, onClose }: { install: NonNullable<ShellState['enterprise_install']>; onInstall: () => void; onClose: () => void }) {
  const [sees, setSees] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  // No button has the focus, so another quick Enter after the four does nothing.
  useEffect(() => box.current?.focus(), [])
  const { step, failed } = install
  const installing = step?.step === 'install'
  return (
    <Dialog label="Install Daylens Enterprise" onClose={installing ? () => {} : onClose}>
      <div ref={box} tabIndex={-1} className="install-enterprise">
        <h2>Install Daylens Enterprise?</h2>
        <p>Daylens downloads it and moves you there. Your personal history stays on this computer.</p>
        <p>Personal Daylens keeps recording until you start Enterprise.</p>
        <button type="button" className="install-sees" aria-expanded={sees} onClick={() => setSees(!sees)}>
          {firmSees('your firm')}
        </button>
        {sees && (
          <div className="install-list">
            <List items={FIRM_SEES} />
            <h3>What your firm never sees</h3>
            <List items={FIRM_NEVER_SEES} />
            <p>{FIRM_WHO}</p>
            <p>{FIRM_CHAT}</p>
          </div>
        )}
        {failed && !step && <p role="alert">{FAILED[failed]}</p>}
        {step && (
          <p role="status">
            {step.step === 'download' ? `Downloading… ${step.percent}%` : step.step === 'check' ? 'Checking the download…' : 'Installing…'}
          </p>
        )}
      </div>
      <div className="dialog-actions">
        {!installing && <Button onClick={onClose}>Cancel</Button>}
        <Button kind="primary" loading={!!step} disabled={!!step} onClick={onInstall}>
          {failed ? 'Try again' : 'Install'}
        </Button>
      </div>
    </Dialog>
  )
}
