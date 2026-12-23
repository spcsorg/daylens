import type { PageUnit } from '../../../../shared/page.ts'
import type { SearchTime } from '../../../../shared/search.ts'
import { Segmented } from '../../ui/controls.tsx'
import { Icon } from '../../ui/Icon.tsx'
import { AppIcon, SiteIcon } from '../../ui/records.tsx'
import { Blocks } from '../chat/Page.tsx'
import { dates } from '../chat/words.ts'

export type Days = 7 | 30 | null

const DAYS = [
  { value: '7', label: '7 days' },
  { value: '30', label: '30 days' },
  { value: 'all', label: 'All time' },
]

/** The time on the app or site typed: its total and each day, drawn with a page's own blocks. */
export function TimeFound({ t, selected, onHover, onOpen, onDays, onOpenDate }: { t: SearchTime; selected: boolean; onHover: () => void; onOpen: () => void; onDays: (days: Days) => void; onOpenDate: (unit: PageUnit, date: string) => void }) {
  return (
    <div className="search-time" aria-selected={selected} onMouseMove={onHover}>
      <div className="search-time-head">
        <button type="button" className="search-time-open" onClick={onOpen}>
          {t.site ? <SiteIcon site={t.site} size={24} /> : <AppIcon id={t.app_id} name={t.name} size={24} />}
          <strong>{t.name}</strong>
          <span>{t.site ?? 'Open'}</span>
          <Icon name="open" size={12} />
        </button>
        {t.dated ? <span className="search-time-dates">{dates(t.from, t.to)}</span> : <Segmented label="Days" options={DAYS} value={String(t.days ?? 'all')} onChange={(v) => onDays(v === 'all' ? null : (Number(v) as Days))} />}
      </div>
      {t.blocks.length > 0 ? (
        <div className="pg search-time-blocks">
          <Blocks blocks={t.blocks} plot={64} onOpen={onOpenDate} />
        </div>
      ) : (
        <p className="search-time-none">No time {t.dated ? 'then' : `in the last ${t.days} days`}</p>
      )}
    </div>
  )
}
