// The firm's pages, read and changed on its server. Only the person’s own unsaved edits are kept locally.
import type { FirmAction } from '../../shared/firm.ts'
import type { ActionResult, Query } from '../../shared/types.ts'
import type { ActionHandlers, Ctx } from './context.ts'

let writing = 0
export const savingWeek = () => writing > 0

/** Changes what this computer sends, and sends that now. */
async function here(ctx: Ctx, q: Query): Promise<ActionResult> {
  await ctx.query(q)
  ctx.sync()
  return { ok: true }
}

export const firm: ActionHandlers<FirmAction> = {
  firm_draft: async (ctx, a) => ctx.weekDraft(a.weekStart, a.draft),
  firm_read: (ctx, a) => ctx.firm(a.page ? `/${encodeURIComponent(a.page)}?${new URLSearchParams(a.query)}` : ''),
  firm_change: async (ctx, a) => {
    if (a.change !== 'my-week') return ctx.firm(`/${encodeURIComponent(a.change)}`, a.body)
    writing++
    try {
      return await ctx.firm('/my-week', a.body)
    } finally {
      writing--
    }
  },
  firm_keep: (ctx, a) => here(ctx, { q: 'firm_keep', start_ms: a.start_ms, end_ms: a.end_ms, on: a.on }),
  firm_release: (ctx, a) => here(ctx, { q: 'firm_release', date: a.date }),
}
