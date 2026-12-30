// Onboarding's actions.
import { app } from 'electron'
import type { ActionResult } from '../../shared/types.ts'
import type { OnboardingAction } from '../../shared/onboarding.ts'
import { connectWorkClaude } from '../connectClaude.ts'
import { setOpensAtLogin } from '../loginItem.ts'
import { paths, STORE } from '../paths.ts'
import { TEST_BUILD } from '../testEnv.ts'
import type { ActionHandlers } from './context.ts'

let connecting: AbortController | undefined

export function cancelWorkClaude() {
  connecting?.abort()
  connecting = undefined
}

export const onboarding: ActionHandlers<OnboardingAction> = {
  work_browser: (ctx, a) => ctx.work(a),
  work_cancel_browser: (ctx, a) => ctx.work(a),
  work_send: (ctx, a) => ctx.work(a),
  work_verify: (ctx, a) => ctx.work(a),
  work_sign_out: (ctx, a) => ctx.work(a),
  work_folders: (ctx, a) => ctx.firm('/folders', a.selection),
  work_connect_claude: async (ctx) => {
    if (connecting) return { ok: false, error: 'Claude Code is already connecting.' }
    const attempt = connecting = new AbortController()
    const check = async (): Promise<ActionResult> => {
      const policy = await ctx.firm('/folders')
      if (attempt.signal.aborted) return { ok: false, error: 'cancelled' }
      if (!policy.ok && policy.error === 'network') return { ok: false, error: 'Couldn’t check your firm’s settings. Connect to the internet and try again.' }
      if (!policy.ok || (policy.result as { data?: { ai?: unknown } } | null)?.data?.ai !== 'claude') {
        return { ok: false, error: 'claude_unavailable', message: 'Your firm hasn’t chosen Claude Code.' }
      }
      return { ok: true }
    }
    try {
      const allowed = await check()
      if (!allowed.ok) return allowed
      const result = await connectWorkClaude(attempt.signal, check)
      const win = ctx.win()
      if (win && !attempt.signal.aborted) {
        if (win.isMinimized()) win.restore()
        win.focus()
      }
      return result
    } finally {
      if (attempt === connecting) connecting = undefined
    }
  },
  work_cancel_claude: async () => {
    cancelWorkClaude()
    return { ok: true }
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
