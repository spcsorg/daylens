// Org mode's actions: connecting to the firm, sending, the timesheet and the person's picks.
import type { OrgAction } from '../../shared/org.ts'
import type { ActionHandlers } from './context.ts'

export const org: ActionHandlers<OrgAction> = {
  org_connect: (ctx) => ctx.org().connect(),
  org_cancel_connect: async (ctx) => {
    ctx.org().cancelConnect()
    return { ok: true }
  },
  org_sign_out: (ctx) => ctx.org().signOut(),
  org_send_now: (ctx) => ctx.org().sendNow(),
  org_week: (ctx, a) => ctx.org().week(a.start),
  org_day: (ctx, a) => ctx.org().day(a.date),
  org_preview: (ctx, a) => ctx.org().preview(a.date),
  org_pick: (ctx, a) => ctx.org().pick(a.from_ms, a.to_ms, a.project_id),
  org_edit_week: async (ctx, a) => ctx.org().editWeek(a.start, a.edit),
  org_submit: (ctx, a) => ctx.org().submit(a.start, a.version),
  org_take_back: (ctx, a) => ctx.org().takeBack(a.start, a.version),
}
