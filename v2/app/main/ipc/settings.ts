// Settings' actions.
import { dialog, nativeTheme, shell } from 'electron'
import { execFile } from 'node:child_process'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { previousDate, type Previous, type SettingsAction } from '../../shared/settings.ts'
import type { DaySessions } from '../../shared/sessions.ts'
import { opensAtLogin, setOpensAtLogin } from '../loginItem.ts'
import { paths, STORE } from '../paths.ts'
import { TEST_BUILD } from '../testEnv.ts'
import { setAddon, waylandDesktop } from '../waylandWindows.ts'
import { capture, type ActionHandlers } from './context.ts'

export const settings: ActionHandlers<SettingsAction> = {
  history_preview: async (ctx, a) => {
    if (!ctx.share) return { ok: false, error: 'denied' }
    const win = ctx.win()
    if (!win) return { ok: false, error: 'failed' }
    const picked = await dialog.showOpenDialog(win, {
      title: a.folder ? 'Choose your saved Daylens V2 folder' : 'Choose daylens-v2.sqlite',
      properties: [a.folder ? 'openDirectory' : 'openFile'],
      filters: a.folder ? [] : [{ name: 'Daylens history', extensions: ['sqlite'] }],
      buttonLabel: 'Check history',
    })
    if (picked.canceled || !picked.filePaths[0]) return { ok: true }
    return capture(ctx, { op: 'history_preview', selected: picked.filePaths[0] })
  },
  history_cancel: async (ctx, a) => ctx.share ? capture(ctx, { op: 'history_cancel', token: a.token }) : { ok: false, error: 'denied' },
  history_import: async (ctx, a) => ctx.share ? capture(ctx, { op: 'history_import', token: a.token }) : { ok: false, error: 'denied' },
  study_choice: async (ctx, a) => {
    if (!ctx.study || typeof a.on !== 'boolean') return { ok: false, error: 'denied' }
    try {
      ctx.study.choose(a.on)
      return { ok: true }
    } finally {
      ctx.pushShell()
    }
  },
  study_preview: async (ctx, a) => {
    if (ctx.study?.status().phase !== 'on' || !Number.isSafeInteger(a.start) || !/^\d{4}-\d\d-\d\d$/.test(a.date)) return { ok: false, error: 'denied' }
    const day = await ctx.query<DaySessions>({ q: 'sessions', date: a.date, study: true })
    const session = day.sessions.find(s => s.start_ms === a.start)
    if (!session) return { ok: false, error: 'missing_record' }
    return { ok: true, result: ctx.study.preview(session) }
  },
  study_label: async (ctx, a) => {
    if (!ctx.study || typeof a.block !== 'string') return { ok: false, error: 'denied' }
    ctx.study.label(a.label, a.block)
    return { ok: true }
  },
  remove_previous: (ctx, a) => capture(ctx, { op: 'remove_previous', record: a.id }),
  export_previous: async (ctx, a) => {
    const win = ctx.win()
    const options = { defaultPath: 'Daylens 1.txt', filters: [{ name: 'Text', extensions: ['txt'] }] }
    const { filePath } = await (win ? dialog.showSaveDialog(win, options) : dialog.showSaveDialog(options))
    if (!filePath) return { ok: true }
    const item = await ctx.query<Previous | null>({ q: 'previous_item', id: a.id })
    if (!item) return { ok: false, error: 'missing_record' }
    await writeFile(filePath, [item.title, item.kind + (item.generated ? ' · AI' : ''), previousDate(item), '', item.body].join('\n'), { mode: 0o600 })
    return { ok: true }
  },
  browser_hosts_retry: ctx => ctx.retryBrowserHosts(),
  unexclude: (ctx, a) => capture(ctx, { op: 'unexclude', match: a.match, value: a.value }),
  // An app chosen from Applications, so one never recorded can be kept out before it is.
  pick_app: async () => {
    const r = await dialog.showOpenDialog({ defaultPath: '/Applications', properties: ['openFile'], filters: [{ name: 'Applications', extensions: ['app'] }], buttonLabel: 'Never record' })
    const file = r.filePaths[0]
    if (r.canceled || !file) return { ok: true, result: null }
    const id = await plist(file, 'CFBundleIdentifier')
    if (!id) return { ok: false, error: 'not_an_app' }
    return { ok: true, result: { id, name: (await plist(file, 'CFBundleDisplayName')) ?? (await plist(file, 'CFBundleName')) ?? path.basename(file, '.app') } }
  },
  retention: (ctx, a) => capture(ctx, { op: 'retention', days: a.days }),
  login_item: async (ctx, a) => {
    if (TEST_BUILD || STORE) return { ok: false, error: 'login_item_refused' }
    setOpensAtLogin(a.on)
    ctx.pushShell()
    const now = opensAtLogin()
    // Waiting for approval, Settings offers System Settings' Login Items instead of the switch.
    return now === a.on || (a.on && now === 'approval') ? { ok: true } : { ok: false, error: 'login_item_refused' }
  },
  open_login_items: async () => {
    const url = process.platform === 'darwin' ? 'x-apple.systempreferences:com.apple.LoginItems-Settings.extension' : 'ms-settings:startupapps'
    return shell.openExternal(url).then(() => ({ ok: true }), () => ({ ok: false, error: 'login_items_unopened' }))
  },
  wayland_addon: async (ctx, a) => {
    const desktop = process.platform === 'linux' ? waylandDesktop() : null
    if (!desktop) return { ok: false, error: 'wayland_addon_failed' }
    const done = await setAddon(desktop, a.on, paths.linuxDesktop).then(() => true, () => false)
    // The helper keeps the last window it was told of; started again, it waits for the compositor to report.
    if (done && !a.on) ctx.capture.restart()
    ctx.pushShell()
    return done ? { ok: true } : { ok: false, error: 'wayland_addon_failed' }
  },
  share_usage: async (ctx, a) => {
    if (!ctx.share || typeof a.on !== 'boolean') return { ok: false, error: 'denied' }
    ctx.share(a.on)
    ctx.pushShell()
    return { ok: true }
  },
  appearance: async (ctx, a) => {
    nativeTheme.themeSource = a.mode
    ctx.savePrefs({ appearance: a.mode })
    ctx.pushShell()
    return { ok: true }
  },
}

function plist(app: string, key: string): Promise<string | null> {
  return new Promise((resolve) => execFile('plutil', ['-extract', key, 'raw', '-o', '-', path.join(app, 'Contents', 'Info.plist')], { timeout: 5000 }, (err, out) => resolve(err || !out.trim() ? null : out.trim())))
}
