// The app shell: the sidebar, the screen beside it and Search over both. Each screen owns its folder under screens/.
import { useCallback, useEffect, useRef, useState } from 'react'
import { act, bridge, query, useQuery, useShell } from './lib/api.ts'
import { addDays, dateKey } from './lib/format.ts'
import { Apps, type AppsNav } from './screens/apps/Apps.tsx'
import { Ask } from './screens/ask/Ask.tsx'
import { AskPanel } from './screens/ask/AskPanel.tsx'
import { AssistantRequests } from './screens/assistants/AssistantRequests.tsx'
import { Onboarding } from './screens/onboarding/Onboarding.tsx'
import { SearchOverlay } from './screens/search/Search.tsx'
import { opensSearch } from './screens/search/shortcut.ts'
import { EnterpriseSettings, type SettingsTab } from './screens/settings/EnterpriseSettings.tsx'
import { Settings } from './screens/settings/Settings.tsx'
import { EnterpriseToday } from './screens/today/EnterpriseToday.tsx'
import { Today, type TodayNav } from './screens/today/Today.tsx'
import { Rail } from './shell/Rail.tsx'
import { Sidebar, type Screen } from './shell/Sidebar.tsx'
import { ToastHost, useToast } from './ui/overlays.tsx'

// Daylens Enterprise is its own build (VITE_DAYLENS_ENTERPRISE=1): its rail, Today and Settings replace the personal ones.
const ENTERPRISE = import.meta.env.VITE_DAYLENS_ENTERPRISE === '1'
const sideBySide = ENTERPRISE ? window.matchMedia('(min-width: 1200px)') : null
if (ENTERPRISE) document.documentElement.dataset.edition = 'enterprise'

const marks: Record<string, number> = {}

export function App() {
  return (
    <ToastHost>
      <Shell />
    </ToastHost>
  )
}

function Shell() {
  const shell = useShell()
  const [screen, setScreen] = useState<Screen>('today')
  const [search, setSearch] = useState(false)
  const [wide, setWide] = useState(sideBySide?.matches ?? false)
  const [ask, setAsk] = useState<boolean | null>(null)
  const askOpen = ask ?? wide
  // Enterprise Settings is a window over the app, open on a tab, rather than a screen.
  const [settings, setSettings] = useState<SettingsTab | null>(null)
  const [finished, setFinished] = useState(false)
  const work = shell?.workAccount
  const loading = ENTERPRISE && !shell
  const signedOut = !!work && !work.member
  const [todayNav, setTodayNav] = useState<TodayNav>({ date: dateKey(new Date()), scope: 'day', openHour: null })
  const [appsNav, setAppsNav] = useState<AppsNav>({ date: dateKey(new Date()), scope: 'day', app: null })
  const { data: rec } = useQuery(loading || signedOut ? null : { q: 'recording' }, { live: true })
  const toast = useToast()
  const benchRan = useRef(false)
  const closeSettings = useCallback(() => setSettings(null), [])

  useEffect(() => {
    if (!sideBySide) return
    const resize = () => setWide(sideBySide.matches)
    sideBySide.addEventListener('change', resize)
    return () => sideBySide.removeEventListener('change', resize)
  }, [])

  useEffect(
    () => {
      if (loading) return
      return bridge.onNavigate((to) => {
        if (signedOut) return
        if (to === 'today') {
          setSettings(null)
          setSearch(false)
          setScreen('today')
          setTodayNav({ date: dateKey(new Date()), scope: 'day', openHour: null, jump: Date.now() })
        }
        if (to === 'settings') {
          setSearch(false)
          if (ENTERPRISE) setSettings('general')
          else setScreen('settings')
        }
        // Search replaces Settings rather than stacking on it, whose focus trap would otherwise keep the keys.
        if (to === 'search' || to === 'search-toggle') {
          setSettings(null)
          setSearch((s) => to === 'search' || !s)
        }
      })
    },
    [loading, signedOut],
  )

  useEffect(() => bridge.onDeletionFailed(() => toast({ text: 'A deletion didn’t finish. Daylens will try again when it next starts.', error: true })), [toast])

  useEffect(() => {
    if (loading || signedOut) return
    const onKey = (e: KeyboardEvent) => {
      if (opensSearch(e, bridge.platform)) {
        e.preventDefault()
        setSettings(null)
        setSearch((s) => !s)
      }
      // On macOS ⌘, is the Settings… menu item's, which arrives through onNavigate.
      if (ENTERPRISE && e.key === ',' && e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
        e.preventDefault()
        setSearch(false)
        setSettings('general')
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [loading, signedOut])

  const onMark = useCallback((name: string) => {
    marks[name] ??= performance.now()
    window.dispatchEvent(new CustomEvent('daylens-mark', { detail: name }))
  }, [])

  useEffect(() => {
    if (!shell?.bench || benchRan.current) return
    benchRan.current = true
    void runBench({ setScreen, setTodayNav })
  }, [shell?.bench])

  if (!shell) return <div className="window" />
  if (signedOut || (!shell.onboarded && !shell.bench && !finished))
    return (
      <div className="window">
        <main className="main">
          <Onboarding shell={shell} onDone={() => setFinished(true)} />
        </main>
      </div>
    )

  const go = (s: Screen) => {
    if (s === 'today') setTodayNav({ date: dateKey(new Date()), scope: 'day', openHour: null })
    setScreen(s)
  }

  const openHour = (start: number) => {
    if (ENTERPRISE && !wide && askOpen) setAsk(false)
    setScreen('today')
    setTodayNav({ date: dateKey(new Date(start)), scope: 'day', openHour: start, jump: Date.now() })
  }
  return (
    <div className={ENTERPRISE && !wide ? 'window ask-overlay' : 'window'}>
      {ENTERPRISE ? (
        <Rail
          member={work?.member}
          accessDenied={work?.sync?.state === 'denied'}
          place={screen !== 'today' ? null : todayNav.scope === 'week' ? 'week' : 'today'}
          onPlace={(p) => {
            setScreen('today')
            setTodayNav({ date: dateKey(new Date()), scope: p === 'week' ? 'week' : 'day', openHour: null, jump: Date.now() })
          }}
          paused={!!rec?.pause}
          onSettings={setSettings}
        />
      ) : (
        <Sidebar screen={screen} onScreen={go} paused={!!rec?.pause} />
      )}
      <main className="main">
        {screen === 'today' &&
          (ENTERPRISE ? (
            <EnterpriseToday nav={todayNav} setNav={setTodayNav} shell={shell} rec={rec} onMark={onMark} onAsk={() => setAsk(!askOpen)} />
          ) : (
            <Today nav={todayNav} setNav={setTodayNav} shell={shell} rec={rec} onMark={onMark} />
          ))}
        {screen === 'apps' && <Apps nav={appsNav} setNav={setAppsNav} firstDay={rec?.first_day ?? null} onMark={onMark} />}
        {screen === 'ask' && <Ask onOpenHour={openHour} />}
        {screen === 'settings' && <Settings shell={shell} rec={rec} />}
      </main>
      {ENTERPRISE && askOpen && <AskPanel date={screen === 'today' && todayNav.scope === 'day' ? todayNav.date : null} onOpenHour={openHour} onClose={() => setAsk(false)} />}
      {ENTERPRISE && settings && <EnterpriseSettings tab={settings} onTab={setSettings} onClose={closeSettings} shell={shell} rec={rec} />}
      {search && <SearchOverlay onClose={() => setSearch(false)} onOpenHour={openHour} />}
      <AssistantRequests />
    </div>
  )
}

// DAYLENS_BENCH=1: times the first paint of Today, then each action from click to the frame that shows its result.
function nextMark(name: string): Promise<number> {
  return new Promise((resolve) => {
    const on = (e: Event) => {
      if ((e as CustomEvent).detail !== name) return
      window.removeEventListener('daylens-mark', on)
      requestAnimationFrame(() => resolve(performance.now()))
    }
    window.addEventListener('daylens-mark', on)
  })
}

async function runBench({ setScreen, setTodayNav }: { setScreen: (s: Screen) => void; setTodayNav: (n: TodayNav) => void }) {
  const out: Record<string, number> = {}
  const t0 = performance.timeOrigin
  if (marks.day_painted === undefined) await nextMark('day_painted')
  await new Promise((r) => requestAnimationFrame(() => r(null)))
  out.today_painted_epoch_ms = t0 + (marks.day_painted ?? performance.now())
  out.renderer_nav_to_today_ms = marks.day_painted ?? -1
  const time = async (name: string, mark: string, run: () => void) => {
    const start = performance.now()
    const done = nextMark(mark)
    run()
    out[name] = (await done) - start
  }
  const today = dateKey(new Date())
  const yesterday = addDays(today, -1)
  await time('switch_day_ms', 'day_painted', () => setTodayNav({ date: yesterday, scope: 'day', openHour: null }))
  await time('back_to_today_ms', 'day_painted', () => setTodayNav({ date: today, scope: 'day', openHour: null }))
  const hour = document.querySelector<HTMLElement>('[data-current="true"]')?.dataset.hour
  if (hour) await time('open_hour_ms', 'hour_painted', () => setTodayNav({ date: today, scope: 'day', openHour: Number(hour) }))
  await time('week_view_ms', 'week_painted', () => setTodayNav({ date: today, scope: 'week', openHour: null }))
  if (!ENTERPRISE) {
    await time('month_view_ms', 'month_painted', () => setTodayNav({ date: today, scope: 'month', openHour: null }))
    await time('apps_view_ms', 'apps_painted', () => setScreen('apps'))
  }
  for (const text of ['order', 'order form', 'invoice october']) {
    const start = performance.now()
    await query({ q: 'search', text, per_group: 5 })
    out[`search_${text.replace(/ /g, '_')}_ms`] = performance.now() - start
  }
  await act({ a: 'bench', marks: out })
}
