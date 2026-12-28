// Onboarding's actions.
import { app } from 'electron'
import type { OnboardingAction } from '../../shared/onboarding.ts'
import { setOpensAtLogin } from '../loginItem.ts'
import { paths, STORE } from '../paths.ts'
import { allowRecorder } from '../personalTest.ts'
import { PERSONAL_TEST, TEST_BUILD } from '../testEnv.ts'
import type { ActionHandlers } from './context.ts'

export const onboarding: ActionHandlers<OnboardingAction> = {
  work_send: (ctx, a) => ctx.work(a),
  work_verify: (ctx, a) => ctx.work(a),
  work_sign_out: (ctx, a) => ctx.work(a),
  work_welcome: (ctx, a) => ctx.work(a),
  work_start: (ctx, a) => ctx.work(a),
  drag_helper: async (ctx) => {
    if (PERSONAL_TEST) {
      allowRecorder()
      ctx.capture.restart()
      return { ok: true }
    }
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
