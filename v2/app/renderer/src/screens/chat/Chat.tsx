import { useState } from 'react'
import { TopbarControls } from '../../shell/Topbar.tsx'
import { Segmented } from '../../ui/controls.tsx'
import { Agents } from '../agents/Agents.tsx'
import { Ask } from '../ask/Ask.tsx'

export function Chat({ onOpenHour, draft, onMark }: { onOpenHour: (start: number) => void; draft: { text: string; n: number } | null; onMark: (name: string) => void }) {
  const [view, setView] = useState<'chat' | 'agents'>('chat')
  return (
    <>
      <TopbarControls
        right={
          <Segmented
            label="Show"
            value={view}
            options={[
              { value: 'chat', label: 'Chat' },
              { value: 'agents', label: 'Agents' },
            ]}
            onChange={setView}
          />
        }
      />
      {view === 'chat' ? <Ask onOpenHour={onOpenHour} draft={draft} /> : <Agents onMark={onMark} />}
    </>
  )
}
