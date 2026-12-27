// The firm's pages, read and changed on its server. Nothing of them is kept on this computer.
import type { FirmAction } from '../../shared/firm.ts'
import type { ActionHandlers } from './context.ts'

export const firm: ActionHandlers<FirmAction> = {
  firm_read: (ctx, a) => ctx.firm(a.page ? `/${encodeURIComponent(a.page)}?${new URLSearchParams(a.query)}` : ''),
  firm_change: (ctx, a) => ctx.firm(`/${encodeURIComponent(a.change)}`, a.body),
}
