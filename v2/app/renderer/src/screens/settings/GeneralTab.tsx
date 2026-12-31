// Settings › General.
import { useState } from 'react'
import { CONTACT_EMAIL } from '../../../../shared/contact.ts'
import type { ShellState } from '../../../../shared/types.ts'
import { versionName } from '../../../../shared/update.ts'
import { act } from '../../lib/api.ts'
import { appName, UpdateDialog } from '../../shell/Update.tsx'
import { Button, Toggle } from '../../ui/controls.tsx'
import { useToast } from '../../ui/overlays.tsx'
import { errorText } from '../../ui/status.tsx'
import { LOGIN_ITEM_OFF } from './copy.ts'
import { Row, Section } from './Row.tsx'

export function GeneralTab({ shell }: { shell: ShellState | null }) {
  const toast = useToast()
  if (!shell) return null
  return (
    <>
      <Section>
        {typeof shell.login_item !== 'boolean' ? (
          <Row label="Open at login" detail={shell.login_item === 'approval' ? LOGIN_ITEM_OFF : undefined}>
            <Button
              onClick={async () => {
                const r = await act({ a: 'open_login_items' })
                if (!r.ok) toast({ text: errorText(r.error), error: true })
              }}
            >
              {shell.login_item === null ? 'Open Windows Settings' : 'Open Login Items'}
            </Button>
          </Row>
        ) : (
          <Row label="Open at login">
            <Toggle
              label="Open at login"
              on={shell.login_item}
              onChange={async (on) => {
                const r = await act({ a: 'login_item', on })
                if (!r.ok) toast({ text: errorText(r.error), error: true })
              }}
            />
          </Row>
        )}
        <Row label="Appearance">
        <div className="appearance" role="group" aria-label="Appearance">
          {APPEARANCE.map((o) => (
            <button
              type="button"
              key={o.value}
              aria-pressed={shell.appearance === o.value}
              className="appearance-option"
              onClick={async () => {
                const r = await act({ a: 'appearance', mode: o.value })
                if (!r.ok) toast({ text: errorText(r.error), error: true })
              }}
            >
              <span className="appearance-thumb" aria-hidden="true">
                {o.value !== 'dark' && <MiniWindow look="light" />}
                {o.value !== 'light' && <MiniWindow look="dark" />}
              </span>
              {o.label}
            </button>
          ))}
        </div>
        </Row>
      </Section>
      <Section title="Updates">
        <UpdateRow shell={shell} />
      </Section>
      <Section title="Help">
        <Row label="Something wrong?" detail={`Write to ${CONTACT_EMAIL}`}>
          <Button
            onClick={async () => {
              const r = await act({ a: 'report_problem' })
              if (!r.ok) toast({ text: `Couldn’t open your email app. Write to ${CONTACT_EMAIL}`, error: true })
            }}
          >
            Report a problem
          </Button>
        </Row>
      </Section>
    </>
  )
}

const STOPPED = {
  check: 'Couldn’t check for updates. Daylens will try again.',
  download: 'The download stopped. Daylens will carry on with it.',
  install: 'The update didn’t go in. Daylens will try again.',
  space: 'There isn’t enough space on this computer for the update.',
}

function UpdateRow({ shell }: { shell: ShellState }) {
  const [open, setOpen] = useState(false)
  const { update } = shell
  const name = `${appName(shell)} ${versionName(shell.version)}`
  if (!update) return <Row label={name} />
  const { state, version, percent } = update
  const next = version && versionName(version)
  const detail = state === 'current' ? 'Up to date' : state === 'downloading' ? `Downloading ${next} · ${percent ?? 0}%` : state === 'ready' ? `${next} is ready` : state === 'failed' ? STOPPED[update.failed ?? 'check'] : undefined
  return (
    <Row label={name} detail={detail}>
      {state === 'ready' ? <Button onClick={() => setOpen(true)}>Update…</Button>
        : state !== 'downloading' && (
          <Button loading={state === 'checking'} onClick={() => void act({ a: 'check_update' })}>{state === 'failed' ? 'Try again' : 'Check for updates'}</Button>
        )}
      {open && state === 'ready' && <UpdateDialog shell={shell} onClose={() => setOpen(false)} />}
    </Row>
  )
}

// A small picture of the window in each look, so the choice is seen, not read. Match system shows both, split.
function MiniWindow({ look }: { look: 'light' | 'dark' }) {
  return (
    <span className={`mini ${look}`}>
      <span className="mini-sidebar" />
      <span className="mini-main">
        <span />
        <span />
        <span />
      </span>
    </span>
  )
}

const APPEARANCE: { value: ShellState['appearance']; label: string }[] = [
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
  { value: 'system', label: 'Match system' },
]
