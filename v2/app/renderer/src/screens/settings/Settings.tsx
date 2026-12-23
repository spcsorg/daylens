// Settings: a list of sections on the left, as System Settings has, and the chosen one's pane on the right.
import { useState } from 'react'
import type { RecordingView, ShellState } from '../../../../shared/types.ts'
import { Button } from '../../ui/controls.tsx'
import { Icon, type IconName } from '../../ui/Icon.tsx'
import { AiTab, SentToAi } from './AiTab.tsx'
import { AssistantsTab } from './AssistantsTab.tsx'
import { GeneralTab } from './GeneralTab.tsx'
import { RecordingTab } from './RecordingTab.tsx'
import './settings.css'

type Tab = 'recording' | 'general' | 'assistants' | 'ai'

const TABS: { value: Tab; label: string; icon: IconName }[] = [
  { value: 'recording', label: 'Recording & privacy', icon: 'lock' },
  { value: 'general', label: 'General', icon: 'settings' },
  { value: 'assistants', label: 'Assistants', icon: 'apps' },
  { value: 'ai', label: 'AI', icon: 'ask' },
]

export function Settings({ shell, rec }: { shell: ShellState | null; rec: RecordingView | null }) {
  const [tab, setTab] = useState<Tab>('recording')
  const [done, setDone] = useState<string | null>(null)
  const current = TABS.find((t) => t.value === tab)!
  return (
    <div className="settings">
      <div className="settings-nav" role="tablist" aria-label="Settings" aria-orientation="vertical">
        {TABS.map((t) => (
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
              {tab === 'recording' && <RecordingTab shell={shell} rec={rec} onDeleted={setDone} />}
              {tab === 'general' && <GeneralTab shell={shell} />}
              {tab === 'assistants' && <AssistantsTab />}
              {tab === 'ai' && (
                <>
                  <AiTab />
                  <SentToAi fold />
                </>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  )
}
