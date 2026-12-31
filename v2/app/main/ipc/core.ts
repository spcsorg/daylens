// Actions more than one screen, the menu bar or the shell sends.
import childProcess from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { app, shell } from 'electron'
import { CONTACT_EMAIL } from '../../shared/contact.ts'
import type { Action } from '../../shared/types.ts'
import { versionName } from '../../shared/update.ts'
import { readyAccess, showGuide } from '../macAccess.ts'
import { dataDir, paths } from '../paths.ts'
import { capture, type ActionHandlers } from './context.ts'
import { clearPages } from './pages.ts'

type CoreAction = Extract<Action, { a: 'pause' | 'resume' | 'delete' | 'exclude' | 'open_url' | 'open_app' | 'open_settings_privacy' | 'report_answer' | 'report_problem' | 'restart_capture' | 'switch_app' | 'transfer_history' | 'install_enterprise' | 'cancel_enterprise_install' | 'dim' | 'check_update' | 'restart_to_update' | 'bench' }>

export const core: ActionHandlers<CoreAction> = {
  pause: (ctx, a) => capture(ctx, { op: 'pause', until: a.until }),
  resume: (ctx) => capture(ctx, { op: 'resume' }),
  delete: async (ctx, a) => {
    clearPages()
    if (a.never) {
      const r = await capture(ctx, { op: 'exclude', rule: a.never })
      if (!r.ok) return r
    }
    return capture(ctx, { op: 'delete', what: a.what }, (state) => {
      if (state === 'failed') ctx.win()?.webContents.send('deletion_failed')
    })
  },
  exclude: (ctx, a) => capture(ctx, { op: 'exclude', rule: a.rule }),
  open_url: async (_ctx, a) => {
    const url = new URL(a.url)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return { ok: false, error: 'not_a_web_address' }
    await shell.openExternal(url.toString())
    return { ok: true }
  },
  // Nothing here can tell whether an email app opened, so what asked for it shows the address as well.
  report_answer: async () => {
    await shell.openExternal(`mailto:${CONTACT_EMAIL}?subject=${encodeURIComponent('An answer in Daylens')}`).catch(() => {})
    return { ok: true }
  },
  report_problem: async () => {
    const system = `${{ win32: 'Windows', darwin: 'macOS' }[process.platform as string] ?? 'Linux'} ${process.getSystemVersion()}`
    const about = `${app.name} ${versionName(app.getVersion())}, ${system}`
    await shell.openExternal(`mailto:${CONTACT_EMAIL}?subject=${encodeURIComponent('A problem in Daylens')}&body=${encodeURIComponent(`\n\n\n${about}`)}`).catch(() => {})
    return { ok: true }
  },
  open_app: async (ctx, a) => {
    const doc = a.title ? await ctx.query<{ path: string; app_path: string | null } | null>({ q: 'document', app_id: a.id, title: a.title }).catch(() => null) : null
    // Only an existing local file, handed to the app that showed it, so a recorded path can never launch something itself.
    if (doc?.app_path && process.platform === 'darwin' && path.isAbsolute(doc.path) && existsSync(doc.path)) {
      const opened = await promisify(childProcess.execFile)('/usr/bin/open', ['-a', doc.app_path, doc.path]).then(() => true, () => false)
      if (opened) return { ok: true }
    }
    const p = await ctx.query<string | null>({ q: 'app_path', id: a.id }).catch(() => null)
    if (!p) return { ok: false, error: 'app_not_found' }
    const err = await shell.openPath(p)
    if (err) return { ok: false, error: err }
    return a.title ? { ok: true, result: { fell_back: doc ? 'document_gone' : 'no_document' } } : { ok: true }
  },
  open_settings_privacy: async (ctx) => {
    const manage = process.platform === 'darwin' && Number.parseInt(process.getSystemVersion()) >= 27 && ctx.capture.helper.accessibility === 'granted'
    const step = manage ? null : await readyAccess(ctx.capture)
    if (step || manage) await shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility')
    if (step) showGuide(ctx.capture, step)
    return { ok: true, result: step }
  },
  restart_capture: async (ctx) => {
    ctx.capture.restart()
    return { ok: true }
  },
  switch_app: (ctx, a) => ctx.switchApp(a.place, a.review === true),
  transfer_history: (ctx, a) => ctx.transferHistory(a),
  install_enterprise: (ctx, a) => ctx.installEnterprise(a.place),
  cancel_enterprise_install: async (ctx) => {
    ctx.cancelEnterpriseInstall()
    return { ok: true }
  },
  dim: async (ctx, a) => {
    ctx.dim(a.on)
    return { ok: true }
  },
  check_update: async (ctx) => {
    ctx.checkUpdate()
    return { ok: true }
  },
  restart_to_update: async (ctx) => {
    ctx.restartToUpdate()
    return { ok: true }
  },
  bench: async (ctx, a) => {
    // What this run ran on, apart from the marks, so a check can see a release build ignore the test switches.
    process.stdout.write(`DAYLENS_BENCH_RUN ${JSON.stringify({ now_ms: Date.now(), data_dir: dataDir(), shell_dir: app.getPath('userData'), helper_args: paths.helperArgs })}\n`)
    process.stdout.write(`DAYLENS_BENCH ${JSON.stringify(a.marks)}\n`)
    setTimeout(() => ctx.quit(), 50)
    return { ok: true }
  },
}
