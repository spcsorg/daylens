import type { ChatSource } from '../../../../shared/chat.ts'
import { useQuery } from '../../lib/api.ts'
import { IconButton } from '../../ui/controls.tsx'
import { Dialog } from '../../ui/overlays.tsx'
import { AppIcon, SiteIcon } from '../../ui/records.tsx'
import { Blocks } from './Page.tsx'
import { dates } from './words.ts'

export type TimeSource = Extract<ChatSource, { kind: 'time' }>

/** What a total in an answer counts: the time on that app or site over the same days. */
export function TimeCard({ id, s, onClose }: { id: number; s: TimeSource; onClose: () => void }) {
  const { data, error, current } = useQuery({ q: 'chat_time', exchange_id: id, of: { app_id: s.app_id, site: s.site, from: s.from, to: s.to } })
  return (
    <Dialog onClose={onClose} label={s.title}>
      <div className="chat-time">
        <div className="chat-time-head">
          {s.site ? <SiteIcon site={s.site} size={28} /> : <AppIcon id={s.app_id} name={s.title} size={28} />}
          <h2>{s.title}</h2>
          <span className="grow">{dates(s.from, s.to)}</span>
          <IconButton icon="x" label="Close" autoFocus onClick={onClose} />
        </div>
        <div className="pg">{data ? <Blocks blocks={data.blocks} /> : error ? <p>This couldn’t be loaded.</p> : current && <p>Nothing recorded.</p>}</div>
      </div>
    </Dialog>
  )
}
