// The app shell: the sidebar, the screen beside it and Search over both. Each screen owns its folder under screens/.
import type { PageUnit } from '../../shared/page.ts'
import type { FirmPage as FirmPlace } from '../../shared/firm.ts'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { act, bridge, query, useQuery, useShell } from './lib/api.ts'
import { useFirmPages } from './lib/firm.ts'
import { addDays, dateKey } from './lib/format.ts'
import { Apps, type AppsNav } from './screens/apps/Apps.tsx'
import { SwitchEdition, ReviewHistory } from './screens/search/SwitchEdition.tsx'
import { AssistantRequests } from './screens/assistants/AssistantRequests.tsx'
import { Chat } from './screens/chat/Chat.tsx'
import { loadHarnesses } from './screens/chat/store.ts'
import { Approvals } from './screens/firm/Approvals.tsx'
import { Clients } from './screens/firm/Clients.tsx'
import { MyTimesheet } from './screens/firm/MyTimesheet.tsx'
import type { FirmNav } from './screens/firm/parts.tsx'
import { People } from './screens/firm/People.tsx'
import { Reports } from './screens/firm/Reports.tsx'
import { sending } from './screens/firm/week.ts'
import { Onboarding } from './screens/onboarding/Onboarding.tsx'
import { PersonalStart } from './screens/onboarding/PersonalStart.tsx'
import { InstallEnterprise } from './screens/search/InstallEnterprise.tsx'
import { SearchOverlay } from './screens/search/Search.tsx'
import { opensSearch } from './screens/search/shortcut.ts'
import { Settings, type SettingsTab } from './screens/settings/Settings.tsx'
import { ShareNotice } from './screens/settings/ShareUsage.tsx'
import { forgetDeleted } from './screens/today/corrections.ts'
import { Today, type TodayNav } from './screens/today/Today.tsx'
import { Account } from './shell/Account.tsx'
import { isFirmScreen, isScreen, Sidebar, type Screen } from './shell/Sidebar.tsx'
import { Topbar, TopbarSlot } from './shell/Topbar.tsx'
import { UpdateNotice } from './shell/Update.tsx'
import { Button } from './ui/controls.tsx'
import { ToastHost, useToast } from './ui/overlays.tsx'

// Daylens Enterprise is its own build, whose first shell state says who is signed in: nothing is asked for before it.
const ENTERPRISE = import.meta.env.VITE_DAYLENS_ENTERPRISE === '1'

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
  // A question put in Chat from elsewhere, such as a session's Ask about this; `n` tells one from the next.
  const [askDraft, setAskDraft] = useState<{ text: string; n: number } | null>(null)
  const [railCollapsed, setRailCollapsed] = useState(() => localStorage.getItem('daylens.railCollapsed') === '1')
  const collapseRail = useCallback((collapsed: boolean) => {
    setRailCollapsed(collapsed)
    localStorage.setItem('daylens.railCollapsed', collapsed ? '1' : '0')
  }, [])
  const [navSlot, setNavSlot] = useState<HTMLElement | null>(null)
  // The account menu's Settings, on a tab of its own choosing; `n` opens it afresh when it is already on screen.
  const [settingsAt, setSettingsAt] = useState<{ tab?: SettingsTab; n: number } | null>(null)
  useEffect(() => {
    if (screen !== 'settings') setSettingsAt(null)
  }, [screen])
  const [finished, setFinished] = useState(false)
  const work = shell?.workAccount
  const loading = (ENTERPRISE && !shell) || !!shell?.connecting
  // Nothing can be asked for or opened until the person has pressed Start Daylens and finished setup.
  const signedOut = !!work && (!work.member || !shell.onboarded)
  const [todayNav, setTodayNav] = useState<TodayNav>({ date: dateKey(new Date()), scope: 'day', openHour: null })
  const [firmNav, setFirmNav] = useState<Partial<Record<Screen, FirmNav>>>({})
  const { pages, chat: firmChat, ai: firmAi, firm } = useFirmPages(loading || signedOut ? undefined : work?.member?.memberId)
  // A firm's Daylens has Chat once the firm has picked an AI or its server can answer.
  const chats = !work || !!firmAi || firmChat
  // Search asks without opening Chat first.
  useEffect(() => {
    if (firmAi || firmChat) void loadHarnesses().catch(() => {})
  }, [firmAi, firmChat])
  // A page the firm has taken away, or never gave, closes.
  const gone = (firm !== null && isFirmScreen(screen) && !pages.includes(screen)) || (screen === 'chat' && !chats)
  useEffect(() => {
    if (gone) setScreen('today')
  }, [gone])
  const [appsNav, setAppsNav] = useState<AppsNav>({ date: dateKey(new Date()), scope: 'day', app: null })
  const place = signedOut ? undefined : shell?.place
  const back = useRef(false)
  // Coming back from the other Daylens on this computer, to where they were.
  useLayoutEffect(() => {
    if (!place || back.current) return
    back.current = true
    if (isScreen(place.screen)) setScreen(place.screen)
    setTodayNav({ date: place.date, scope: place.scope as TodayNav['scope'], openHour: null })
  }, [place])
  const { data: rec } = useQuery(loading || signedOut ? null : { q: 'recording' }, { live: true })
  const toast = useToast()
  const benchRan = useRef(false)

  useEffect(
    () => {
      if (loading) return
      return bridge.onNavigate((to) => {
        if (signedOut) return
        if (to === 'today') {
          setSearch(false)
          setScreen('today')
          setTodayNav({ date: dateKey(new Date()), scope: 'day', openHour: null, jump: Date.now() })
        }
        if (to === 'settings') {
          setSearch(false)
          setScreen('settings')
        }
        if (to.startsWith('my-week:')) {
          const week = to.slice('my-week:'.length)
          setSearch(false)
          setFirmNav((was) => ({ ...was, 'my-week': { week, open: null } }))
          setScreen('my-week')
        }
        if (to === 'search' || to === 'search-toggle') setSearch((s) => to === 'search' || !s)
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
        setSearch((s) => !s)
      }
      // On macOS ⌘, is the Settings… menu item's, which arrives through onNavigate.
      if (work && e.key === ',' && e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
        e.preventDefault()
        setSearch(false)
        setScreen('settings')
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [loading, signedOut, work])

  const onMark = useCallback((name: string) => {
    marks[name] ??= performance.now()
    window.dispatchEvent(new CustomEvent('daylens-mark', { detail: name }))
  }, [])

  useEffect(() => {
    if (!shell?.bench || benchRan.current) return
    benchRan.current = true
    void runBench({ setScreen, setTodayNav })
  }, [shell?.bench])

  const [choosing, choose] = useState(false)
  const switchApp = async (review = false) => {
    choose(false)
    if (sending()) return toast({ text: 'Your timesheet is still being saved. Try again in a moment.', error: true })
    const r = await act({ a: 'switch_app', review, place: { screen, date: todayNav.date, scope: todayNav.scope } }).catch(() => null)
    if (!r?.ok) toast({ text: 'The other Daylens couldn’t be opened.', error: true })
  }
  const [installing, setInstalling] = useState(false)
  const install = shell?.enterprise_install
  const installEnterprise = () => void act({ a: 'install_enterprise', place: { screen, date: todayNav.date, scope: todayNav.scope } }).then((r) => {
    if (r.ok || r.error === 'missing') setInstalling(false)
  }).catch(() => toast({ text: 'Daylens Enterprise didn’t open.', error: true }))
  const toOther = shell?.other_app ? () => { setSearch(false); void switchApp() } : install?.offered ? () => (setSearch(false), setInstalling(true)) : undefined
  // The way back from the firm's sign-in, for someone who hasn't signed in.
  const leave = work && toOther && (
    <Button kind="quiet" className="back-to-personal" onClick={toOther}>
      Open personal Daylens
    </Button>
  )

  if (!shell || loading) return <div className="window" />
  const review = shell.review_history && <ReviewHistory key="history" firm={work?.member?.orgName} needsAccess={shell.helper.accessibility === 'denied'} />
  if ((work && !work.member) || (!shell.onboarded && !shell.bench && !finished)) {
    const steps = <Onboarding shell={shell} onDone={() => setFinished(true)} />
    return (
      <div className="window">
        <main className="main">
          {ENTERPRISE || work ? steps : <PersonalStart>{steps}</PersonalStart>}
        </main>
        {!work?.member && leave}
        {review}
      </div>
    )
  }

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
    setScreen('today')
    setTodayNav({ date: dateKey(new Date(start)), scope: 'day', openHour: start, jump: Date.now() })
  }
  const openDate = (scope: PageUnit, date: string) => {
    setScreen('today')
    setTodayNav({ date, scope, openHour: null, jump: Date.now() })
  }
  const firmAt = (s: Screen): FirmNav => firmNav[s] ?? { week: null, open: null }
  const setFirmAt = (s: Screen) => (nav: FirmNav) => setFirmNav((was) => ({ ...was, [s]: nav }))
  // From one firm page to another, on the same week.
  const openIn = (s: 'clients' | 'people', from: Screen) => (open: string) => {
    if (!pages.includes(s)) return
    setFirmAt(s)({ week: firmAt(from).week, open })
    setScreen(s)
  }
  const has = (s: FirmPlace) => screen === s && pages.includes(s)
  const timeZone = firm?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone
  const openSettings = (tab?: SettingsTab) => {
    setSettingsAt({ tab, n: Date.now() })
    setScreen('settings')
  }
  return (
    <div className="window shell" data-collapsed={railCollapsed || undefined}>
      <Topbar collapsed={railCollapsed} onToggle={() => collapseRail(!railCollapsed)} onSearch={() => setSearch(true)} slot={setNavSlot} />
      <TopbarSlot value={navSlot}>
        <div className="shell-body">
          <Sidebar screen={screen} onScreen={go} paused={!!rec?.pause} collapsed={railCollapsed} chat={chats} firm={pages} approvals={firm?.waiting ?? 0} account={work?.member && <Account member={work.member} current={screen === 'settings'} onSettings={openSettings} onSwitch={toOther} />} />
          <div className="sheet">
            <main className="main">
              {screen === 'today' && <Today nav={todayNav} setNav={setTodayNav} shell={shell} rec={rec} onAsk={chats ? askInChat : undefined} onMark={onMark} />}
              {screen === 'apps' && <Apps nav={appsNav} setNav={setAppsNav} firstDay={rec?.first_day ?? null} onMark={onMark} />}
              {screen === 'chat' && chats && <Chat draft={askDraft} onMark={onMark} />}
              {screen === 'my-week' && <MyTimesheet week={firmAt('my-week').week} onWeek={(week) => setFirmAt('my-week')({ week, open: null })} />}
              {has('approvals') && <Approvals nav={firmAt('approvals')} setNav={setFirmAt('approvals')} admin={!!firm?.me} timeZone={timeZone} />}
              {has('clients') && <Clients timeZone={timeZone} nav={firmAt('clients')} setNav={setFirmAt('clients')} reports={pages.includes('reports')} onPerson={openIn('people', 'clients')} />}
              {has('people') && <People nav={firmAt('people')} setNav={setFirmAt('people')} directory={pages.includes('directory')} timeZone={timeZone} />}
              {has('reports') && <Reports timeZone={timeZone} week={firmAt('reports').week} onWeek={(week) => setFirmAt('reports')({ week, open: null })} onClient={openIn('clients', 'reports')} onPerson={openIn('people', 'reports')} />}
              {screen === 'settings' && <Settings onImported={date => openDate('day', date)} key={settingsAt?.n} first={settingsAt?.tab} shell={shell} rec={rec} />}
            </main>
          </div>
        </div>
      </TopbarSlot>
      {search && <SearchOverlay onClose={() => setSearch(false)} onOpenHour={openHour} onOpenDate={openDate} chat={chats ? { show: () => setScreen('chat'), ask: askInChat } : undefined} other={{ word: work ? 'individual' : 'enterprise', open: toOther && (() => {
        if (!shell.other_app) return toOther()
        setSearch(false)
        choose(true)
      }) }} />}
      {choosing && <SwitchEdition work={!!work} onClose={() => choose(false)} onSwitch={switchApp} />}
      {review}
      {install && (installing || install.step) && (
        <InstallEnterprise install={install} onInstall={installEnterprise} onClose={() => (setInstalling(false), void act({ a: 'cancel_enterprise_install' }))} />
      )}
      <AssistantRequests />
      {!shell.bench && <ShareNotice shell={shell} />}
      <UpdateNotice shell={shell} />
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
  await time('month_view_ms', 'month_painted', () => setTodayNav({ date: today, scope: 'month', openHour: null }))
  await time('apps_view_ms', 'apps_painted', () => setScreen('apps'))
  for (const text of ['order', 'order form', 'invoice october']) {
    const start = performance.now()
    await query({ q: 'search', text, per_group: 5 })
    out[`search_${text.replace(/ /g, '_')}_ms`] = performance.now() - start
  }
  await act({ a: 'bench', marks: out })
}
