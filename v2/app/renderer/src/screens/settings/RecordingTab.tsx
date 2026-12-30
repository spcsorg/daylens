// Settings › Recording & privacy.
import { useRef, useState } from 'react'
import { REVIEW_EXCLUSIONS, type Exclusion, type PrivacyView } from '../../../../shared/settings.ts'
import type { DeleteWhat, RecordingView, ShellState } from '../../../../shared/types.ts'
import { act, useQuery } from '../../lib/api.ts'
import { addDays, dateKey, dayMonth, parseKey, plainDay, rangeTitle, span } from '../../lib/format.ts'
import { CalendarPicker } from '../../ui/CalendarPicker.tsx'
import { Button, Toggle } from '../../ui/controls.tsx'
import { Icon } from '../../ui/Icon.tsx'
import { Dialog, Popover, useToast } from '../../ui/overlays.tsx'
import { ADDON, ADDON_LABEL, errorText, noWindowsText, pauseText, recordingState, seesNoWindows, useAllowStep } from '../../ui/status.tsx'
import { useOpenPrivacy } from './AiTab.tsx'
import { WHAT_GOES_TO_AI } from './copy.ts'
import { retentionCuts } from './retention.ts'
import { Disclosure, Row, Section } from './Row.tsx'
import { ImportHistory } from './ImportHistory.tsx'
import { PreviousRecords } from './PreviousRecords.tsx'
import { ShareRow } from './ShareUsage.tsx'

function names(list: string[]): string {
  return list.length < 2 ? list.join('') : `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`
}

function browsersText(rec: RecordingView | null): string {
  const browsers = rec?.browsers ?? []
  if (browsers.length === 0) return 'None found'
  const read = browsers.filter((b) => b.state === 'ok').map((b) => b.name)
  const failed = browsers.filter((b) => b.state !== 'ok').map((b) => b.name)
  return [names(read), failed.length > 0 ? `${names(failed)} couldn’t be read` : ''].filter(Boolean).join(' · ')
}

function AddonRow({ addon, seen }: { addon: NonNullable<ShellState['wayland_addon']>; seen: boolean }) {
  const toast = useToast()
  const name = ADDON[addon.desktop]
  const detail = !addon.on
    ? `Installs a ${name}.`
    : seen ? 'On'
    : addon.desktop === 'gnome' ? 'On. Waiting for GNOME to load the extension. If you turned this on since you signed in, sign out and back in.'
    : 'On. Waiting for KWin to show Daylens which app is in front.'
  return (
    <Row label={ADDON_LABEL} detail={detail}>
      <Toggle
        label={ADDON_LABEL}
        on={addon.on}
        onChange={async (on) => {
          const r = await act({ a: 'wayland_addon', on })
          if (!r.ok) toast({ text: errorText(r.error), error: true })
        }}
      />
    </Row>
  )
}

const PAUSE: { until: 'hour' | 'tomorrow' | 'until_resumed'; label: string; done: string }[] = [
  { until: 'hour', label: 'For 1 hour', done: 'Paused for 1 hour.' },
  { until: 'tomorrow', label: 'Until tomorrow', done: 'Paused until tomorrow.' },
  { until: 'until_resumed', label: 'Until I resume', done: 'Paused until you resume.' },
]

const KEEP: { days: number | null; label: string }[] = [
  { days: 30, label: '1 month' },
  { days: 90, label: '3 months' },
  { days: 180, label: '6 months' },
  { days: 365, label: '1 year' },
  { days: null, label: 'Keep everything' },
]

export function RecordingTab({ shell, rec, onImported, onDeleted }: { shell: ShellState | null; rec: RecordingView | null; onImported: (date: string) => void; onDeleted: (text: string) => void }) {
  const { data: privacy, error: privacyError } = useQuery({ q: 'privacy' })
  const [pauseOpen, setPauseOpen] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [linking, setLinking] = useState(false)
  const toast = useToast()
  const openPrivacy = useOpenPrivacy()
  const state = recordingState(shell, rec)
  const allow = useAllowStep(shell)
  const limited = shell?.appProtection && shell.helper.accessibility === 'granted'
  const titles = useQuery(limited ? { q: 'title_apps' } : null, { live: true })
  const coverage = titles.error ? 'Couldn’t check window titles.' : !titles.data ? 'Checking titles…'
    : titles.data.length ? 'Titles seen today in ' + names(titles.data) + '.' : 'No window titles seen today.'
  const [allowing, setAllowing] = useState(false)
  const quiet = useQuery({ q: 'quiet_browsers' }, { live: true }).data ?? []
  const run = async (p: Promise<{ ok: boolean; error?: string }>, success?: string) => {
    const r = await p
    if (!r.ok) toast({ text: errorText(r.error ?? 'failed'), error: true })
    else if (success) toast({ text: success })
  }
  const retryBrowser = async () => {
    setLinking(true)
    try {
      await run(act({ a: 'browser_hosts_retry' }), 'Browser extension setup repaired.')
    } catch {
      toast({ text: 'Couldn’t set up the extension. Try again.', error: true })
    } finally {
      setLinking(false)
    }
  }
  const today = dateKey(new Date())
  return (
    <>
      <Section title="Recording">
        <Row
          label="Window titles"
          detail={allow.text ?? (limited ? coverage : undefined)}
          value={
            seesNoWindows(shell)
              ? noWindowsText(shell, true)
              : shell?.helper.running === false && state === 'stopped'
                ? 'Not recording'
                : shell?.helper.accessibility === 'denied'
                  ? 'Not allowed'
                  : limited ? undefined : 'Allowed'
          }
        >
          {state === 'stopped' ? (
            <Button onClick={() => void act({ a: 'restart_capture' })}>
              Restart recording
            </Button>
          ) : (
            (limited || shell?.helper.accessibility === 'denied') && (
              <Button loading={allowing} onClick={async () => {
                setAllowing(true)
                const r = await act({ a: 'open_settings_privacy' }).finally(() => setAllowing(false))
                if (r.ok) allow.opened(r.result)
                else toast({ text: errorText(r.error), error: true })
              }}>
                {limited ? 'Manage' : allow.text ? 'Open list' : 'Allow'}
              </Button>
            )
          )}
        </Row>
        {shell?.wayland_addon && <AddonRow addon={shell.wayland_addon} seen={shell.helper.windows === true} />}
        <Row label="Browser history" value={browsersText(rec)} />
        {(shell?.browser_host_error || quiet.length > 0) && (
          <Row label="Browser extension" detail={shell?.browser_host_error || `${names(quiet)} couldn’t be read`}>
            {shell?.browser_host_error && <Button loading={linking} onClick={() => void retryBrowser()}>Retry</Button>}
          </Row>
        )}
        {rec?.pause ? (
          <Row label="Pause" detail={privacy?.review_exclusions ? REVIEW_EXCLUSIONS : pauseText(rec.pause)}>
            <Button onClick={() => void run(act({ a: 'resume' }), 'Recording again.')}>
              Resume
            </Button>
          </Row>
        ) : (
          <Row label="Pause">
            <div className="settings-anchor">
              <Button onClick={() => setPauseOpen((o) => !o)}>Pause…</Button>
              <Popover open={pauseOpen} onClose={() => setPauseOpen(false)}>
                {PAUSE.map((p) => (
                  <button
                    key={p.until}
                    className="menu-item"
                    onClick={() => {
                      setPauseOpen(false)
                      void run(act({ a: 'pause', until: p.until }), p.done)
                    }}
                  >
                    {p.label}
                  </button>
                ))}
              </Popover>
            </div>
          </Row>
        )}
      </Section>
      {privacyError && <p className="settings-problem">Daylens couldn’t read what it keeps out. Close Settings and open it again.</p>}
      {privacy && <NeverRecord managed={privacy.firm_apps} exclusions={privacy.exclusions} defaults={privacy.defaults} seen={privacy.seen_apps} platform={shell?.platform ?? ''} review={privacy.review_exclusions} />}
      <Section title="Privacy">
        <Row label="Private and incognito windows" value="Never recorded" />
        <Disclosure label="What goes to AI">
          <p className="settings-disclosure-text">{WHAT_GOES_TO_AI}</p>
        </Disclosure>
        {shell && shell.sharing !== undefined && <ShareRow shell={shell} />}
        {/* The published policy is personal Daylens's. */}
        {!shell?.workAccount && (
          <Row label="Privacy policy">
            <Button onClick={openPrivacy}>Read</Button>
          </Row>
        )}
      </Section>
      <Section title="History">
        {shell && !shell.workAccount && <ImportHistory onImported={onImported} />}
        <PreviousRecords />
        <Row label="Keep history for">
          <KeepHistory rec={rec} privacy={privacy} firm={!!shell?.workAccount} />
        </Row>
        <Row label="Delete history">
          <Button onClick={() => setDeleting(true)}>Delete…</Button>
        </Row>
      </Section>
      {deleting && (
        <DeleteHistory
          firstDay={rec?.first_day ?? today}
          onClose={() => setDeleting(false)}
          onDone={(text) => {
            setDeleting(false)
            onDeleted(text)
          }}
        />
      )}
    </>
  )
}

/** How long history is kept: a menu of lengths, and a warning before a shorter one deletes days now. */
function KeepHistory({ rec, privacy, firm }: { rec: RecordingView | null; privacy: PrivacyView | null; firm: boolean }) {
  const [open, setOpen] = useState(false)
  const [shorten, setShorten] = useState<{ days: number; label: string; deletes: string } | null>(null)
  const toast = useToast()
  const keep = KEEP.find((k) => k.days === (privacy?.retention_days ?? null))
  const label = keep?.label ?? `${privacy?.retention_days} days`
  const deletesNow = (days: number | null) => retentionCuts(rec?.first_day ?? null, days, Date.now())
  const save = async (days: number | null) => {
    const r = await act({ a: 'retention', days })
    if (!r.ok) toast({ text: errorText(r.error), error: true })
  }
  return (
    <div className="settings-anchor">
      <Button className="settings-popup" disabled={!rec || !privacy} onClick={() => setOpen((o) => !o)}>
        {label}
        <Icon name="chevron-down" size={12} />
      </Button>
      <Popover open={open} onClose={() => setOpen(false)}>
        {KEEP.map((k) => (
          <button
            key={k.label}
            className="menu-item"
            aria-current={k.days === (privacy?.retention_days ?? null)}
            onClick={() => {
              setOpen(false)
              const deletes = deletesNow(k.days)
              if (deletes && k.days !== null) setShorten({ days: k.days, label: k.label, deletes })
              else void save(k.days)
            }}
          >
            {k.label}
            {deletesNow(k.days) && ` · deletes ${deletesNow(k.days)}`}
          </button>
        ))}
      </Popover>
      {shorten && (
        <Dialog onClose={() => setShorten(null)} label="Keep history for less">
          <p>
            Keep history for {shorten.label.toLowerCase()}? Daylens deletes {shorten.deletes} from this computer now{firm && ' and from your firm'}, and it can’t be brought back.
          </p>
          <div className="dialog-actions">
            <Button
              kind="danger"
              onClick={() => {
                const days = shorten.days
                setShorten(null)
                void save(days)
              }}
            >
              Delete
            </Button>
            <Button onClick={() => setShorten(null)} autoFocus>
              Cancel
            </Button>
          </div>
        </Dialog>
      )}
    </div>
  )
}

function siteOf(text: string): string | null {
  let t = text.trim().toLowerCase()
  t = t.replace(/^[a-z]+:\/\//, '').replace(/[/?#].*$/, '').replace(/^www\./, '').replace(/\.+$/, '')
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(t) ? t : null
}

function NeverRecord({ managed, exclusions, defaults: all, seen, platform, review = false }: { managed?: string[]; exclusions: Exclusion[]; defaults: Omit<Exclusion, 'is_default'>[]; seen: { id: string; name: string }[]; platform: string; review?: boolean }) {
  const [adding, setAdding] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const managers = useRef<HTMLElement | null>(null)
  const [text, setText] = useState('')
  const [problem, setProblem] = useState<string | null>(null)
  const toast = useToast()
  const here = (e: { match: string }) => platform === 'win32' || e.match !== 'exe'
  const defaults = exclusions.filter((e) => e.is_default && here(e))
  const own = exclusions.filter((e) => !e.is_default)
  const defaultNames = [...new Set(all.filter(here).map((e) => e.label))]
  const missing = all.filter((d) => here(d) && !exclusions.some((e) => e.match === d.match && e.value.toLowerCase() === d.value.toLowerCase()))
  const matches = text.trim() ? seen.filter((a) => a.name.toLowerCase().includes(text.trim().toLowerCase()) && !own.some((e) => e.match === 'app_id' && e.value === a.id)).slice(0, 5) : []
  const addAll = async (rules: Omit<Exclusion, 'is_default'>[]) => {
    for (const e of rules) {
      const r = await act({ a: 'exclude', rule: { match: e.match, value: e.value, label: e.label } })
      if (!r.ok) return toast({ text: errorText(r.error), error: true })
    }
  }
  const recordManagers = async () => {
    setConfirming(false)
    const taken = defaults
    for (const e of taken) {
      const r = await act({ a: 'unexclude', match: e.match, value: e.value })
      if (!r.ok) return toast({ text: errorText(r.error), error: true })
    }
    toast({ text: 'Password managers are recorded again.', action: { label: 'Undo', run: () => void addAll(taken) }, from: managers.current })
  }
  const choose = async () => {
    const r = await act({ a: 'pick_app' })
    if (!r.ok) return toast({ text: errorText(r.error), error: true })
    if (r.result) await add(r.result as { id: string; name: string })
  }
  const typed = text.trim()
  const add = async (pick?: { id: string; name: string }) => {
    const app = pick ?? (review ? undefined : seen.find((a) => a.name.toLowerCase() === typed.toLowerCase()))
    const site = app ? null : siteOf(text)
    if (!app && !site) return setProblem('Pick an app from the list, or type a site like example.com.')
    const rule = app ? { match: 'app_id' as const, value: app.id, label: app.name } : { match: 'site' as const, value: site!, label: site! }
    const r = await act({ a: 'exclude', rule })
    if (!r.ok) return toast({ text: errorText(r.error), error: true })
    setAdding(false)
    setText('')
    setProblem(null)
  }
  const removeAll = async (rules: Exclusion[]) => {
    for (const e of rules) {
      const r = await act({ a: 'unexclude', match: e.match, value: e.value })
      if (!r.ok) return toast({ text: errorText(r.error), error: true })
    }
  }
  return (
    <div>
      <h2 className="settings-heading">Never record</h2>
      <div className="settings-card">
        {managed?.map((name) => (
          <Row key={name} label={name} detail="Excluded by your firm">
            <Icon name="lock" size={16} />
          </Row>
        ))}
        {missing.length === 0 ? (
          <Row label="Password managers" detail={defaultNames.join(', ')}>
            <Button onClick={(e) => ((managers.current = e.currentTarget.closest('.settings-row')), setConfirming(true))}>
              Remove
            </Button>
          </Row>
        ) : (
          <Row label="Password managers" detail={defaults.length > 0 ? `Some are recorded: ${[...new Set(missing.map((e) => e.label))].join(', ')}.` : 'Recorded'}>
            <Button onClick={() => void addAll(missing)}>
              Add back
            </Button>
          </Row>
        )}
        {own.map((e) => (
          <Row key={`${e.match}:${e.value}`} label={e.label} detail={e.match === 'site' ? 'Site' : 'App'}>
            <Button onClick={() => void removeAll([e])}>
              Remove
            </Button>
          </Row>
        ))}
        {adding ? (
          <div className="settings-adding">
            <div className="settings-add-field">
              <input
                className="field grow"
                autoFocus
                placeholder="An app or a site"
                value={text}
                onChange={(e) => {
                  setText(e.target.value)
                  setProblem(null)
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && typed) {
                    if (!review) void add()
                    else if (!siteOf(typed)) void add({ id: typed, name: typed })
                  }
                  if (e.key === 'Escape') {
                    e.stopPropagation()
                    setAdding(false)
                  }
                }}
              />
              {review && (
                <Button kind="primary" onClick={() => void add({ id: typed, name: typed })} disabled={!typed}>
                  Add app
                </Button>
              )}
              <Button kind={review ? 'secondary' : 'primary'} onClick={() => void add()} disabled={review ? !siteOf(typed) : !typed}>
                {review ? 'Add site' : 'Add'}
              </Button>
              <Button kind="quiet" onClick={() => setAdding(false)}>
                Cancel
              </Button>
            </div>
            {platform === 'darwin' && (
              <button className="menu-item" onClick={() => void choose()}>
                Choose from Applications…
              </button>
            )}
            {matches.map((a) => (
              <button key={a.id} className="menu-item" onClick={() => void add(a)}>
                {a.name}
              </button>
            ))}
            {problem && <span className="settings-problem">{problem}</span>}
          </div>
        ) : (
          <button type="button" className="settings-row settings-add" onClick={() => setAdding(true)}>
            <Icon name="plus" />
            Add an app or site
          </button>
        )}
      </div>
      {confirming && (
        <Dialog onClose={() => setConfirming(false)} label="Record password managers">
          <p>Record password managers again? Daylens will note {defaultNames.join(', ')} and their sites like any other app.</p>
          <div className="dialog-actions">
            <Button kind="danger" onClick={() => void recordManagers()}>
              Record them
            </Button>
            <Button onClick={() => setConfirming(false)} autoFocus>
              Cancel
            </Button>
          </div>
        </Dialog>
      )}
    </div>
  )
}

/** A day written the way the app writes days, "30 October", picked from the app's own calendar. */
function DateField({ value, firstDay, onPick }: { value: string; firstDay: string; onPick: (d: string) => void }) {
  const [open, setOpen] = useState(false)
  return (
    <span className="settings-anchor">
      <Button onClick={() => setOpen((o) => !o)}>{dayMonth(value)}</Button>
      <Popover open={open} onClose={() => setOpen(false)} align="left">
        <CalendarPicker
          selected={value}
          today={dateKey(new Date())}
          firstDay={firstDay}
          onPick={(d) => {
            setOpen(false)
            onPick(d)
          }}
        />
      </Popover>
    </span>
  )
}

type Choice = 'ten' | 'hour' | 'day' | 'range' | 'everything'

function DeleteHistory({ firstDay, onClose, onDone }: { firstDay: string; onClose: () => void; onDone: (text: string) => void }) {
  const today = dateKey(new Date())
  const [choice, setChoice] = useState<Choice>('hour')
  const [day, setDay] = useState(today)
  const [from, setFrom] = useState(addDays(today, -1) < firstDay ? today : addDays(today, -1))
  const [to, setTo] = useState(today)
  const [busy, setBusy] = useState(false)
  const toast = useToast()
  const now = Date.now()
  const lines: Record<Choice, string> = {
    ten: `Deletes ${span(now - 10 * 60_000, now)} and everything Daylens made from it.`,
    hour: `Deletes ${span(now - 3_600_000, now)} and everything Daylens made from it.`,
    day: `Deletes ${plainDay(day)} and everything Daylens made from it.`,
    range: from <= to ? `Deletes ${rangeTitle(from, to)} and everything Daylens made from those days.` : 'Choose a start before the end.',
    everything: 'Deletes all your history on this computer.',
  }
  const done: Record<Choice, string> = {
    ten: 'Deleted the last 10 minutes.',
    hour: 'Deleted the last hour.',
    day: `Deleted ${dayMonth(day)}.`,
    range: `Deleted ${rangeTitle(from, to)}.`,
    everything: 'Deleted everything.',
  }
  const what = (): DeleteWhat => {
    switch (choice) {
      case 'ten':
        return { kind: 'last', ms: 10 * 60_000 }
      case 'hour':
        return { kind: 'last', ms: 3_600_000 }
      case 'day':
        return { kind: 'range', from_wall_ms: parseKey(day).getTime(), to_wall_ms: parseKey(addDays(day, 1)).getTime() }
      case 'range':
        return { kind: 'range', from_wall_ms: parseKey(from).getTime(), to_wall_ms: parseKey(addDays(to, 1)).getTime() }
      case 'everything':
        return { kind: 'everything' }
    }
  }
  const remove = async () => {
    setBusy(true)
    const r = await act({ a: 'delete', what: what() })
    setBusy(false)
    if (!r.ok) return toast({ text: errorText(r.error), error: true })
    onDone(done[choice])
  }
  const option = (c: Choice, label: string, extra?: React.ReactNode) => (
    <label className="settings-option">
      <input type="radio" name="delete" checked={choice === c} onChange={() => setChoice(c)} />
      <span className="grow">{label}</span>
      {choice === c && extra}
    </label>
  )
  return (
    <Dialog onClose={onClose} label="Delete history">
      <h2>Delete history</h2>
      <div className="settings-options">
        {option('ten', 'The last 10 minutes')}
        {option('hour', 'The last hour')}
        {option('day', 'A day', <DateField value={day} firstDay={firstDay} onPick={setDay} />)}
        {option(
          'range',
          'A range',
          <span className="settings-range">
            <DateField value={from} firstDay={firstDay} onPick={setFrom} />
            <span className="faint">to</span>
            <DateField value={to} firstDay={firstDay} onPick={setTo} />
          </span>,
        )}
        {option('everything', 'Everything')}
      </div>
      <div className="settings-delete-line">
        {lines[choice]}
      </div>
      <div className="dialog-actions">
        <Button kind="danger" disabled={busy || (choice === 'range' && from > to)} onClick={() => void remove()}>
          Delete
        </Button>
        <Button onClick={onClose} autoFocus>
          Cancel
        </Button>
      </div>
    </Dialog>
  )
}
