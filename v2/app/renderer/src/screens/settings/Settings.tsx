// Settings: a list of sections on the left, as System Settings has, and the chosen one's pane on the right.
import { useState } from 'react'
import type { RecordingView, ShellState } from '../../../../shared/types.ts'
import { Button } from '../../ui/controls.tsx'
import { Icon, type IconName } from '../../ui/Icon.tsx'
import { AccountTab } from './AccountTab.tsx'
import { AiTab, SentToAi } from './AiTab.tsx'
import { AssistantsTab } from './AssistantsTab.tsx'
import { GeneralTab } from './GeneralTab.tsx'
import { RecordingTab } from './RecordingTab.tsx'
import './settings.css'

export type SettingsTab = 'recording' | 'general' | 'assistants' | 'ai' | 'account'

const TABS: { value: SettingsTab; label: string; icon: IconName }[] = [
  { value: 'recording', label: 'Recording & privacy', icon: 'lock' },
  { value: 'general', label: 'General', icon: 'settings' },
  { value: 'assistants', label: 'Assistants', icon: 'apps' },
  { value: 'ai', label: 'AI', icon: 'ask' },
  { value: 'account', label: 'Account', icon: 'user' },
]

/** `first`: the tab to open on. A firm's Daylens has an Account, and no Assistants or AI of the person's own, which the main process refuses there. */
export function Settings({ shell, rec, onImported, first = 'recording' }: { shell: ShellState | null; rec: RecordingView | null; onImported: (date: string) => void; first?: SettingsTab }) {
  const [tab, setTab] = useState(first)
  const [done, setDone] = useState<string | null>(null)
  const work = shell?.workAccount
  const tabs = TABS.filter((t) => (work ? t.value !== 'assistants' && t.value !== 'ai' : t.value !== 'account'))
  const current = TABS.find((t) => t.value === tab)!
  return (
    <div className="settings">
      <div className="settings-nav" role="tablist" aria-label="Settings" aria-orientation="vertical">
        {tabs.map((t) => (
          <button
            type="button"
            key={t.value}
            role="tab"
            aria-selected={t.value === tab}
            onClick={() => {
              setDone(null)
              setTab(t.value)
            }}
          >
            <span className={`settings-tile ${t.value}`} aria-hidden="true">
              <Icon name={t.icon} size={14} />
            </span>
            {t.label}
          </button>
        ))}
      </div>
      <div className="scroll settings-pane">
        <div className="settings-stack" key={done === null ? tab : 'done'}>
          <h1 className="settings-title">{current.label}</h1>
          {done !== null ? (
            <div className="settings-group">
              <div className="settings-row">
                <span className="grow">{done}</span>
                <Button onClick={() => setDone(null)}>Done</Button>
              </div>
            </div>
          ) : (
            <>
              {tab === 'recording' && <RecordingTab onImported={onImported} shell={shell} rec={rec} onDeleted={setDone} />}
              {tab === 'general' && <GeneralTab shell={shell} />}
              {tab === 'assistants' && <AssistantsTab />}
              {tab === 'ai' && (
                <>
                  <AiTab />
                  <SentToAi />
                </>
              )}
              {tab === 'account' && work && (
                <>
                  <AccountTab work={work} />
                  <SentToAi />
                </>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  )
}
