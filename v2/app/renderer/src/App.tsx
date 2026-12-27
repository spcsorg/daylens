// The app shell: the sidebar, the screen beside it and Search over both. Each screen owns its folder under screens/.
import type { PageUnit } from '../../shared/page.ts'
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react'
import { act, bridge, query, useQuery, useShell } from './lib/api.ts'
import { addDays, dateKey } from './lib/format.ts'
import { Apps, type AppsNav } from './screens/apps/Apps.tsx'
import { AskPanel } from './screens/ask/AskPanel.tsx'
import { AssistantRequests } from './screens/assistants/AssistantRequests.tsx'
import { Chat } from './screens/chat/Chat.tsx'
import { FirmPage, Onboarding } from './screens/onboarding/Onboarding.tsx'
import { SearchOverlay } from './screens/search/Search.tsx'
import { opensSearch } from './screens/search/shortcut.ts'
import { EnterpriseSettings, type SettingsTab } from './screens/settings/EnterpriseSettings.tsx'
import { Settings } from './screens/settings/Settings.tsx'
import { ShareNotice } from './screens/settings/ShareUsage.tsx'
import { EnterpriseToday } from './screens/today/EnterpriseToday.tsx'
import { forgetDeleted } from './screens/today/corrections.ts'
import { Today, type TodayNav } from './screens/today/Today.tsx'
import { ASK, RAIL, RAIL_COLLAPSED } from './shell/panes.ts'
import { Rail } from './shell/Rail.tsx'
import { Titlebar } from './shell/Titlebar.tsx'
import { usePane } from './shell/usePane.ts'
import { Sidebar, type Screen } from './shell/Sidebar.tsx'
import { Topbar, TopbarSlot } from './shell/Topbar.tsx'
import { ToastHost, useToast } from './ui/overlays.tsx'
import './shell/titlebar.css'

// Daylens Enterprise is its own build (VITE_DAYLENS_ENTERPRISE=1): its rail, Today and Settings replace the personal ones.
const ENTERPRISE = import.meta.env.VITE_DAYLENS_ENTERPRISE === '1'
const sideBySide = ENTERPRISE ? window.matchMedia('(min-width: 1200px)') : null
// Read through the store so a resize between first render and subscribing (the window is sized as it opens) isn't missed.
const onWidth = (change: () => void) => {
  sideBySide?.addEventListener('change', change)
  return () => sideBySide?.removeEventListener('change', change)
}
const isWide = () => sideBySide?.matches ?? false
// A narrow window shows the rail as icons without forgetting the width the person chose.
const narrowQuery = ENTERPRISE ? window.matchMedia('(max-width: 999px)') : null
const onNarrow = (change: () => void) => {
  narrowQuery?.addEventListener('change', change)
  return () => narrowQuery?.removeEventListener('change', change)
}
const isNarrow = () => narrowQuery?.matches ?? false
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
  const wide = useSyncExternalStore(onWidth, isWide)
  const [ask, setAsk] = useState<boolean | null>(null)
  // A question put in Ask's composer from elsewhere, such as an hour's Ask about this; `n` tells one from the next.
  const [askDraft, setAskDraft] = useState<{ text: string; n: number } | null>(null)
  const askOpen = ask ?? wide
  const askShown = useLeaving(askOpen, 320)
  useEffect(() => {
    if (!askShown) setAskDraft(null)
  }, [askShown])
  const narrow = useSyncExternalStore(onNarrow, isNarrow)
  const [openWhileNarrow, setOpenWhileNarrow] = useState(false)
  useEffect(() => setOpenWhileNarrow(false), [narrow])
  const [railCollapsed, setRailCollapsed] = useState(() => localStorage.getItem('daylens.railCollapsed') === '1')
  const collapseRail = useCallback((collapsed: boolean) => {
    setRailCollapsed(collapsed)
    localStorage.setItem('daylens.railCollapsed', collapsed ? '1' : '0')
  }, [])
  const rail = usePane(RAIL, 'right', useCallback(() => collapseRail(true), [collapseRail]))
  const askPane = usePane(ASK, 'left')
  const [navSlot, setNavSlot] = useState<HTMLElement | null>(null)
  // Enterprise Settings is a window over the app, open on a tab, rather than a screen.
  const [settings, setSettings] = useState<SettingsTab | null>(null)
  const [finished, setFinished] = useState(false)
  const work = shell?.workAccount
  const loading = ENTERPRISE && !shell
  // Nothing can be asked for or opened until the person has read what the firm sees.
  const signedOut = !!work && (!work.member || !shell.saw_firm)
  const [todayNav, setTodayNav] = useState<TodayNav>({ date: dateKey(new Date()), scope: 'day', openHour: null })
  const [appsNav, setAppsNav] = useState<AppsNav>({ date: dateKey(new Date()), scope: 'day', app: null })
  const { data: rec } = useQuery(loading || signedOut ? null : { q: 'recording' }, { live: true })
  const toast = useToast()
  const benchRan = useRef(false)
  const closeSettings = useCallback(() => setSettings(null), [])
  // Settings stays on screen while it leaves, on the tab it was showing.
  const settingsShown = useLeaving(settings !== null, 200)
  const lastTab = useRef<SettingsTab>('general')
  if (settings) lastTab.current = settings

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

  useEffect(() => {
    // History can also be deleted before the window opens, or while the reader restarts. A failed read is tried again at the next deletion or start.
    const forget = () => void forgetDeleted().catch(() => {})
    forget()
    return bridge.onReader((e) => {
      if (e.e === 'changed' && e.kinds.some((k) => k === 'deletion' || k === 'retention' || k === 'reset' || k === 'connected')) forget()
    })
  }, [])

  useEffect(() => bridge.onDeletionFailed(() => toast({ text: 'A deletion didn’t finish. Daylens will try again when it next starts.', error: true })), [toast])

  useEffect(() => {
    if (loading || signedOut) return
    const onKey = (e: KeyboardEvent) => {
      if (opensSearch(e, bridge.platform)) {
        e.preventDefault()
        setSettings(null)
        setSearch((s) => !s)
      }
      if (ENTERPRISE && e.key.toLowerCase() === 'j' && (bridge.platform === 'darwin' ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey) && !e.altKey && !e.shiftKey) {
        e.preventDefault()
        setSearch(false)
        setSettings(null)
        setAsk((a) => !(a ?? sideBySide?.matches ?? false))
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
  if ((work && !work.member) || (!shell.onboarded && !shell.bench && !finished))
    return (
      <div className="window">
        <main className="main">
          <Onboarding shell={shell} onDone={() => setFinished(true)} />
        </main>
      </div>
    )

  if (work?.member && !shell.saw_firm)
    return (
      <div className="window">
        <main className="main">
          <FirmPage firm={work.member.orgName} />
        </main>
      </div>
    )

  const go = (s: Screen) => {
    if (s === 'today') setTodayNav({ date: dateKey(new Date()), scope: 'day', openHour: null })
    setAskDraft(null)
    setScreen(s)
  }

  const askInChat = (text: string) => {
    setAskDraft({ text, n: Date.now() })
    setScreen('chat')
  }

  const openHour = (start: number) => {
    if (ENTERPRISE && !wide && askOpen) setAsk(false)
    setScreen('today')
    setTodayNav({ date: dateKey(new Date(start)), scope: 'day', openHour: start, jump: Date.now() })
  }
  const openDate = (scope: PageUnit, date: string) => {
    setScreen('today')
    setTodayNav({ date, scope: ENTERPRISE && scope === 'month' ? 'week' : scope, openHour: null, jump: Date.now() })
  }
  if (ENTERPRISE) {
    const place = screen !== 'today' ? null : todayNav.scope === 'week' ? 'week' : 'today'
    const collapsed = narrow ? !openWhileNarrow : railCollapsed
    return (
      <div className="window ent-window" style={{ '--rail-w': `${collapsed ? RAIL_COLLAPSED : rail.width}px` } as CSSProperties} data-dragging={rail.dragging || askPane.dragging || undefined}>
        <Titlebar
          collapsed={collapsed}
          onToggleRail={() => (narrow ? setOpenWhileNarrow(!openWhileNarrow) : collapseRail(!railCollapsed))}
          askOpen={askOpen}
          onToggleAsk={() => setAsk(!askOpen)}
          onSearch={() => {
            setSettings(null)
            setSearch(true)
          }}
          navSlot={setNavSlot}
        />
        <div className="ent-body">
          <Rail
            member={work?.member}
            accessDenied={work?.sync?.state === 'denied'}
            place={place}
            onPlace={(p) => {
              setScreen('today')
              setTodayNav({ date: dateKey(new Date()), scope: p === 'week' ? 'week' : 'day', openHour: null, jump: Date.now() })
            }}
            paused={!!rec?.pause}
            onSettings={setSettings}
            collapsed={collapsed}
            edge={{ width: rail.width, dragging: rail.dragging, onResize: rail.start, onReset: rail.reset }}
          />
          <div className="ent-sheet">
            <main className="main">
              <EnterpriseToday
                nav={todayNav}
                setNav={setTodayNav}
                shell={shell}
                rec={rec}
                onMark={onMark}
                onAsk={(text) => {
                  setAsk(true)
                  setAskDraft({ text, n: Date.now() })
                }}
                navSlot={navSlot}
              />
            </main>
            {askShown && (
              <AskPanel
                date={screen === 'today' && todayNav.scope === 'day' ? todayNav.date : null}
                onOpenHour={openHour}
                draft={askDraft}
                onClose={() => setAsk(false)}
                closing={!askOpen}
                overlay={!wide}
                edge={{ width: askPane.width, dragging: askPane.dragging, onResize: askPane.start, onReset: askPane.reset }}
              />
            )}
          </div>
        </div>
        {settingsShown && <EnterpriseSettings tab={settings ?? lastTab.current} closing={!settings} onTab={setSettings} onClose={closeSettings} shell={shell} rec={rec} />}
        {search && <SearchOverlay onClose={() => setSearch(false)} onOpenHour={openHour} onOpenDate={openDate} />}
        <AssistantRequests />
      </div>
    )
  }
  return (
    <div className="window shell" data-collapsed={railCollapsed || undefined}>
      <Topbar collapsed={railCollapsed} onToggle={() => collapseRail(!railCollapsed)} onSearch={() => setSearch(true)} slot={setNavSlot} />
      <TopbarSlot value={navSlot}>
        <div className="shell-body">
          <Sidebar screen={screen} onScreen={go} paused={!!rec?.pause} collapsed={railCollapsed} />
          <div className="sheet">
            <main className="main">
              {screen === 'today' && <Today nav={todayNav} setNav={setTodayNav} shell={shell} rec={rec} onAsk={askInChat} onMark={onMark} />}
              {screen === 'apps' && <Apps nav={appsNav} setNav={setAppsNav} firstDay={rec?.first_day ?? null} onMark={onMark} />}
              {screen === 'chat' && <Chat draft={askDraft} onMark={onMark} />}
              {screen === 'settings' && <Settings shell={shell} rec={rec} />}
            </main>
          </div>
        </div>
      </TopbarSlot>
      {search && <SearchOverlay onClose={() => setSearch(false)} onOpenHour={openHour} onOpenDate={openDate} chat={{ show: () => setScreen('chat'), ask: askInChat }} />}
      <AssistantRequests />
      {!shell.bench && <ShareNotice shell={shell} />}
    </div>
  )
}

/** Keeps something on screen for its leaving animation after it is turned off. */
function useLeaving(on: boolean, ms: number): boolean {
  const [shown, setShown] = useState(on)
  useEffect(() => {
    if (on) {
      setShown(true)
      return
    }
    const timer = setTimeout(() => setShown(false), ms)
    return () => clearTimeout(timer)
  }, [on, ms])
  return on || shown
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
