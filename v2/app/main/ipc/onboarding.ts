// Onboarding's actions.
import { app } from 'electron'
import type { OnboardingAction } from '../../shared/onboarding.ts'
import { connectWorkClaude } from '../connectClaude.ts'
import { setOpensAtLogin } from '../loginItem.ts'
import { paths, STORE } from '../paths.ts'
import { TEST_BUILD } from '../testEnv.ts'
import type { ActionHandlers } from './context.ts'

export const onboarding: ActionHandlers<OnboardingAction> = {
  work_browser: (ctx, a) => ctx.work(a),
  work_cancel_browser: (ctx, a) => ctx.work(a),
  work_send: (ctx, a) => ctx.work(a),
  work_verify: (ctx, a) => ctx.work(a),
  work_sign_out: (ctx, a) => ctx.work(a),
  work_folders: (ctx, a) => ctx.firm('/folders', a.selection),
  work_connect_claude: async (ctx) => {
    const policy = await ctx.firm('/folders')
    if (!policy.ok) return { ok: false, error: 'Couldn’t check your firm’s settings. Connect to the internet and try again.' }
    if ((policy.result as { data?: { ai?: unknown } } | null)?.data?.ai !== 'claude') return { ok: false, error: 'Your firm hasn’t chosen Claude Code.' }
    return connectWorkClaude()
  },
  work_start: (ctx, a) => ctx.work(a),
  drag_helper: async (ctx) => {
    ctx.win()?.webContents.startDrag({ file: paths.helperDrag, icon: paths.appIcon })
    return { ok: true }
  },
  onboarded: async (ctx) => {
    ctx.savePrefs({ onboarded: true })
    if (app.isPackaged && !TEST_BUILD && !STORE) setOpensAtLogin(true)
    ctx.pushShell()
    return { ok: true }
  },
}
