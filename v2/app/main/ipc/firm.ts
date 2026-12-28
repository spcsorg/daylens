// The firm's pages, read and changed on its server. Nothing of them is kept on this computer.
import type { FirmAction, MyWeek } from '../../shared/firm.ts'
import type { ActionResult, Query } from '../../shared/types.ts'
import type { ActionHandlers, Ctx } from './context.ts'

let writing = 0
const unconfirmed = new Set<string>()
export const savingWeek = () => writing > 0 || unconfirmed.size > 0

/** Changes what this computer sends, and sends that now. */
async function here(ctx: Ctx, q: Query): Promise<ActionResult> {
  await ctx.query(q)
  ctx.sync()
  return { ok: true }
}

export const firm: ActionHandlers<FirmAction> = {
  firm_read: async (ctx, a) => {
    // A read started before a lost reply can't confirm it.
    const checking = a.page === 'my-week' && unconfirmed.size ? new Set(unconfirmed) : null
    const reply = await ctx.firm(a.page ? `/${encodeURIComponent(a.page)}?${new URLSearchParams(a.query)}` : '')
    if (checking && reply.ok) {
      const { weekStart } = (reply.result as { data: MyWeek }).data
      if (checking.has(weekStart)) unconfirmed.delete(weekStart)
    }
    return reply
  },
  firm_change: async (ctx, a) => {
    if (a.change !== 'my-week') return ctx.firm(`/${encodeURIComponent(a.change)}`, a.body)
    writing++
    try {
      const reply = await ctx.firm('/my-week', a.body)
      if (!reply.ok && reply.error === 'network') unconfirmed.add(a.body.weekStart)
      else if (reply.ok) unconfirmed.delete(a.body.weekStart)
      return reply
    } finally {
      writing--
    }
  },
  firm_keep: (ctx, a) => here(ctx, { q: 'firm_keep', start_ms: a.start_ms, end_ms: a.end_ms, on: a.on }),
  firm_release: (ctx, a) => here(ctx, { q: 'firm_release', date: a.date }),
}
