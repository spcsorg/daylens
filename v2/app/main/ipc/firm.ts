// The firm's pages, read and changed on its server. Only the person’s own unsaved edits are kept locally.
import type { FirmAction } from '../../shared/firm.ts'
import type { ActionHandlers } from './context.ts'

let writing = 0
export const savingWeek = () => writing > 0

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
  async firm_review(ctx, a) {
    const ok = await ctx.query<boolean>({ q: 'firm_review', key: a.key, startMs: a.startMs, projectId: a.projectId })
    if (!ok) return { ok: false, error: 'changed' }
    void ctx.sync()
    return { ok: true }
  },
  async firm_keep(ctx, a) {
    await ctx.query({ q: 'firm_keep', start_ms: a.start_ms, end_ms: a.end_ms, on: a.on })
    void ctx.sync()
    return { ok: true }
  },
  async firm_keep_item(ctx, a) {
    await ctx.query({ q: 'firm_keep_item', start_ms: a.start_ms, end_ms: a.end_ms, keys: a.keys, on: a.on })
    void ctx.sync()
    return { ok: true }
  },
  async firm_release(ctx, a) {
    const before = await ctx.query<number>({ q: 'firm_release', date: a.date })
    if (await ctx.sync()) return { ok: true }
    // It waits again, so it can still be kept private and sent once the firm can be reached.
    await ctx.query({ q: 'firm_release', date: a.date, until: before })
    return { ok: false, error: 'network' }
  },
}
