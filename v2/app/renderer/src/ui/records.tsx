// The V4 rows that show the record: an hour, a week block, an app, a search result, a window or page.
import { useRef, useState, type ReactNode } from 'react'
import type { AppTime, DeleteWhat, Source } from '../../../shared/types.ts'
import { act } from '../lib/api.ts'
import { Fade } from './Fade.tsx'
import { monogram } from './monogram.ts'
import { addDays, clock, dayMonth, duration, hourLabel, parseKey, span } from '../lib/format.ts'
import { Button, Checkbox, IconButton } from './controls.tsx'
import { Dialog, Popover, useToast } from './overlays.tsx'
import { errorText } from './status.tsx'

function Tile({ src, name, size }: { src: string | null; name: string | null; size: number }) {
  const [failed, setFailed] = useState<string | null>(null)
  if (!src || failed === src)
    return (
      <span className="app-icon blank" aria-hidden="true" style={{ width: size, height: size, fontSize: Math.round(size * 0.56) }}>
        {monogram(name)}
      </span>
    )
  return <img className="app-icon" width={size} height={size} src={src} alt="" onError={() => setFailed(src)} />
}

export function AppIcon({ id, name, size = 20 }: { id: string | null; name?: string; size?: number }) {
  return <Tile src={id && `daylens-icon://app/${encodeURIComponent(id)}`} name={name ?? id} size={size} />
}

export function SiteIcon({ site, size = 20 }: { site: string; size?: number }) {
  return <Tile src={`daylens-icon://site/${encodeURIComponent(site)}`} name={site} size={size} />
}

/** Text that writes itself in when it changes after it first appeared, as when an hour goes from facts to written. */
function Written({ text }: { text: string }) {
  const first = useRef(text)
  if (text === first.current) return text
  return (
    <span className="write" key={text}>
      <span className="write-text">{text}</span>
    </span>
  )
}

export type HourKind = 'written' | 'facts' | 'current' | 'gap' | 'filled'

/** One hour of the day: its time, a title, a line under it and the apps it was spent in. A gap is one quiet line, and
 * `time` names the range when it covers several hours. An hour from browser history shows its browser in its note. */
export function Hour({ start, time, kind, current, title, summary, apps = [], note, open, onToggle }: { start: number; time?: string; kind: HourKind; current?: boolean; title: string; summary?: string | null; apps?: AppTime[]; note?: string | null; open?: boolean; onToggle?: () => void }) {
  if (kind === 'gap')
    return (
      <div className="hour gap" data-hour={start}>
        <span className="hour-time">{time ?? hourLabel(start)}</span>
        <span className="hour-title">{title}</span>
      </div>
    )
  return (
    <button type="button" className={`hour ${kind}`} data-hour={start} data-current={current} aria-expanded={open} onClick={onToggle}>
      <span className="hour-time">{hourLabel(start)}</span>
      <span className="hour-body">
        <span className="hour-title">
          <Written text={title} />
        </span>
        {summary && <span className="hour-summary">{summary}</span>}
        {apps.length > 0 && kind !== 'filled' && (
          <span className="hour-apps">
            {apps.map((a) => (
              <span key={a.id} title={`${a.name} · ${duration(a.ms)}`}>
                <AppIcon id={a.id} name={a.name} size={16} />
              </span>
            ))}
          </span>
        )}
        {note && (
          <span className="hour-note">
            {kind === 'filled' && apps.map((a) => <AppIcon key={a.id} id={a.id} size={14} />)}
            {note}
          </span>
        )}
      </span>
    </button>
  )
}

/** An hour in the week grid. Enterprise also gives its length, under the title, and draws a call in its own tint. */
export function WeekBlock({ title, length, call, current, start, open, onClick }: { title: string; length?: string; call?: boolean; current?: boolean; start?: number; open?: boolean; onClick: () => void }) {
  return (
    <button type="button" className={`week-block${current ? ' current' : call ? ' call' : ''}`} title={title} data-hour={start} aria-expanded={open} onClick={onClick}>
      <Fade className="week-block-text">{title}</Fade>
      {length && <span className="week-block-length">{length}</span>}
    </button>
  )
}

/** An app and its time; `share` (0 to 1) draws its part of the whole as a bar under the name, labeled by `detail`. */
export function AppRow({ app, detail, share, selected, onClick }: { app: AppTime; detail?: string; share?: number; selected?: boolean; onClick: () => void }) {
  return (
    <button type="button" className="app-row" aria-current={selected} onClick={onClick}>
      <AppIcon id={app.id} name={app.name} size={24} />
      <span className="app-row-text">
        <span className="app-row-name">{app.name}</span>
        {share !== undefined && (
          <span className="app-row-share">
            <span style={{ width: `${Math.max(2, share * 100)}%` }} />
          </span>
        )}
        {detail && <span className="app-row-detail">{detail}</span>}
      </span>
      <span className="app-row-ms">{duration(app.ms)}</span>
    </button>
  )
}

export function SearchResult({ icon, title, meta, hour, selected, onHover, onClick }: { icon: ReactNode; title: string; meta: string; hour?: string; selected: boolean; onHover: () => void; onClick: () => void }) {
  return (
    <button type="button" className="search-result" aria-selected={selected} onMouseMove={onHover} onClick={onClick}>
      {icon}
      <span className="search-result-text">
        <span className="search-result-title">{title}</span>
        <span className="search-result-meta">{meta}</span>
        {hour && <span className="search-result-hour">{hour}</span>}
      </span>
    </button>
  )
}

export interface RemoveTarget {
  // What the question names: "Cursor", "docs.google.com".
  name: string
  // "5 March", "4–10 March".
  when: string
  what: DeleteWhat
  never: { match: 'app_id' | 'site'; value: string; label: string; text: string }
}

/** Removing an app or a site from a day or a week, optionally never recording it again. */
export function RemoveDialog({ target, onClose }: { target: RemoveTarget; onClose: () => void }) {
  const [never, setNever] = useState(false)
  const [busy, setBusy] = useState(false)
  const toast = useToast()
  const remove = async () => {
    setBusy(true)
    const r = await act({ a: 'delete', what: target.what, ...(never ? { never: { match: target.never.match, value: target.never.value, label: target.never.label } } : {}) })
    setBusy(false)
    if (!r.ok) return toast({ text: errorText(r.error), error: true })
    onClose()
    toast({ text: `Removed ${target.name} from ${target.when}.` })
  }
  return (
    <Dialog onClose={onClose} label="Remove">
      <p>
        Remove {target.name} from {target.when}? Everything Daylens recorded from {target.name} {target.when.includes('–') ? 'on those days' : 'that day'} is deleted from this computer.
      </p>
      <Checkbox checked={never} onChange={setNever}>
        {target.never.text}
      </Checkbox>
      <div className="dialog-actions">
        <Button kind="danger" onClick={() => void remove()} disabled={busy}>
          Remove
        </Button>
        <Button onClick={onClose} autoFocus>
          Cancel
        </Button>
      </div>
    </Dialog>
  )
}

/** Opens a page, or the file a window showed when Daylens knows it and it still exists; otherwise the app, saying why. */
export async function openThing(t: { url: string | null; app_id: string; app_name: string; title: string | null }): Promise<{ text: string; error?: boolean } | null> {
  const r = t.url ? await act({ a: 'open_url', url: t.url }) : await act({ a: 'open_app', id: t.app_id, title: t.title })
  if (!r.ok) return { text: errorText(r.error), error: true }
  const fell = (r.result as { fell_back?: 'no_document' | 'document_gone' } | undefined)?.fell_back
  if (fell === 'document_gone') return { text: `That file isn’t where it was anymore, so Daylens opened ${t.app_name}.` }
  if (fell === 'no_document') return { text: `${t.app_name} doesn’t tell Daylens which file this was, so Daylens opened the app.` }
  return null
}

/** A window or page: opens the thing itself; its menu keeps it out or removes it from the day. */
/** `line` puts it on one line under a title of its own, as in an open session. */
export function SourceRow({ s, date, sub, line, range }: { s: Source; date: string; sub?: string; line?: { title: string; where: string | null }; range?: { from: number; to: number; when: string } }) {
  const [menu, setMenu] = useState(false)
  const [remove, setRemove] = useState<RemoveTarget | null>(null)
  const toast = useToast()
  const open = async () => {
    const said = await openThing({ url: s.url, app_id: s.app.id, app_name: s.app.name, title: s.title })
    if (said) toast(said)
  }
  const isPage = s.kind !== 'window' && s.site !== null
  const never = isPage
    ? { match: 'site' as const, value: s.site!, label: s.site!, text: 'Never record this site again' }
    : { match: 'app_id' as const, value: s.app.id, label: s.app.name, text: `Never record ${s.app.name} again` }
  const from = range?.from ?? parseKey(date).getTime()
  const to = range?.to ?? parseKey(addDays(date, 1)).getTime()
  const when = range?.when ?? dayMonth(date)
  const target: RemoveTarget = isPage
    ? { name: s.site!, when, what: { kind: 'site', site: s.site!, from_wall_ms: from, to_wall_ms: to }, never }
    : { name: s.app.name, when, what: { kind: 'app', app_id: s.app.id, from_wall_ms: from, to_wall_ms: to }, never }
  const neverNow = async () => {
    setMenu(false)
    const r = await act({ a: 'exclude', rule: { match: never.match, value: never.value, label: never.label } })
    toast(r.ok ? { text: `Daylens won’t record ${isPage ? s.site : s.app.name} from now on.` } : { text: errorText(r.error), error: true })
  }
  const where = sub ?? (s.kind === 'visit' ? `Opened in ${s.app.name} · ${clock(s.first_ms)}` : `${isPage ? s.site : s.app.name} · ${span(s.first_ms, s.last_ms)}`)
  return (
    <div className={`source-row${menu ? ' menu-open' : ''}`}>
      <button type="button" className="source-main" onClick={() => void open()}>
        {line && isPage ? <SiteIcon site={s.site!} /> : <AppIcon id={s.app.id} name={s.app.name} size={line ? 20 : 18} />}
        <span className={line ? 'source-text line' : 'source-text'}>
          <span className="source-title">{line?.title ?? s.title}</span>
          {(!line || line.where) && <span className="source-where">{line?.where ?? where}</span>}
        </span>
        {s.ms > 0 && <span className="source-ms">{duration(s.ms)}</span>}
      </button>
      <div className="source-more">
        <IconButton icon="more" label="More" onClick={() => setMenu((m) => !m)} />
        <Popover open={menu} onClose={() => setMenu(false)}>
          <button
            type="button"
            className="menu-item"
            onClick={() => {
              setMenu(false)
              void open()
            }}
          >
            Open in {s.app.name}
          </button>
          <button type="button" className="menu-item" onClick={() => void neverNow()}>
            {isPage ? 'Never record this site' : `Never record ${s.app.name}`}
          </button>
          <div className="menu-sep" />
          <button
            type="button"
            className="menu-item danger"
            onClick={() => {
              setMenu(false)
              setRemove(target)
            }}
          >
            Remove from {when}
          </button>
        </Popover>
      </div>
      {remove && <RemoveDialog target={remove} onClose={() => setRemove(null)} />}
    </div>
  )
}
