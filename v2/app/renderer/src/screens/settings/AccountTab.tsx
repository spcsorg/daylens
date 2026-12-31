// Settings › Account, in a firm's Daylens: who is signed in, and what the firm sees.
import { useState } from 'react'
import type { ShellState, WorkSyncStatus } from '../../../../shared/types.ts'
import { clock, dateKey, dayMonth } from '../../lib/format.ts'
import { act } from '../../lib/api.ts'
import { useFirmPages } from '../../lib/firm.ts'
import { useSignOut } from '../../shell/Account.tsx'
import { Button } from '../../ui/controls.tsx'
import { Icon } from '../../ui/Icon.tsx'
import { Dialog } from '../../ui/overlays.tsx'
import { Folders } from '../onboarding/Folders.tsx'
import { Fix } from '../chat/ChooseAi.tsx'
import { useChat } from '../chat/store.ts'
import { NAME } from '../chat/words.ts'
import { FIRM_TRANSFER, FIRM_CHAT, FIRM_FOLDERS, OFF_DASHBOARD, PRIVATE_ITEMS, FIRM_SEES, FIRM_WEEK, FIRM_WHEN, FIRM_WHO, firmSees } from '../onboarding/copy.ts'
import { Row, Section } from './Row.tsx'

const SYNC: Record<Exclude<WorkSyncStatus['state'], 'synced'>, string> = {
  syncing: 'Syncing…',
  offline: 'Offline. Daylens will retry automatically.',
  denied: 'Sync stopped. Ask your admin to check your access.',
}

function syncText({ state, lastSyncMs }: WorkSyncStatus): string {
  const last = lastSyncMs === null ? '' : `Last synced on ${dayMonth(dateKey(new Date(lastSyncMs)))} at ${clock(lastSyncMs)}.`
  return state === 'synced' ? last || 'Up to date.' : [SYNC[state], last].filter(Boolean).join(' ')
}

export function AccountTab({ work }: { work: NonNullable<ShellState['workAccount']> }) {
  const [editing, setEditing] = useState(false)
  const [busy, signOut] = useSignOut()
  const { member, sync } = work
  // The AI the firm picked, signed in to on this computer.
  const ai = useChat().harnesses?.find((h) => h.id !== 'daylens')
  const claude = useFirmPages(work.member?.memberId).firm?.claude
  if (!member) return null
  return (
    <>
      <Section>
        <Row label={member.name} detail={member.email || undefined}>
          <Button loading={busy} onClick={signOut}>Sign out</Button>
        </Row>
        <Row label="Firm" value={member.orgName} />
        <Row label="Your folders" detail={FIRM_FOLDERS}>
          <Button onClick={() => setEditing(true)}>Edit folders</Button>
        </Row>
        {editing && (
          <Dialog label="Your folders" onClose={() => setEditing(false)}>
            <Folders editing onDone={() => setEditing(false)} />
          </Dialog>
        )}
        {sync && <Row label="Sync" detail={syncText(sync)} />}
        {ai && (
          <Row label="Chat" value={ai.state === 'ready' ? NAME[ai.id] : undefined} detail={ai.state === 'ready' ? ai.account : NAME[ai.id]}>
            <Fix h={ai} />
          </Row>
        )}
        {claude && (
          <Row label="Claude" value={claude.connected ? 'Connected' : undefined} detail="Sees what you can see at your firm. It can’t change or approve hours.">
            {!claude.connected && <Button onClick={() => void act({ a: 'open_url', url: claude.url })}>Connect</Button>}
          </Row>
        )}
      </Section>
      <Section title={firmSees(member.orgName)}>
        <List items={FIRM_SEES} />
        <Row label="Daylens support" detail="Can open your firm’s dashboard to help, and sees what your firm sees. Your firm’s log shows each visit." />
      </Section>
      <Section title={OFF_DASHBOARD}>
        <List items={PRIVATE_ITEMS} />
      </Section>
      <p className="settings-note">{FIRM_WHO} {FIRM_WHEN}</p>
      <p className="settings-note">{FIRM_WEEK} {FIRM_TRANSFER}</p>
      <p className="settings-note">{FIRM_CHAT}</p>
    </>
  )
}

export function List({ items }: { items: typeof FIRM_SEES | typeof PRIVATE_ITEMS }) {
  return (
    <ul className="settings-list">
      {items.map(([icon, text]) => (
        <li key={text}>
          <Icon name={icon} />
          {text}
        </li>
      ))}
    </ul>
  )
}
