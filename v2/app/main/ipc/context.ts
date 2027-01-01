// What an action handler can reach in the shell. Each screen's actions live in their own file under ipc/.
import type { BrowserWindow } from 'electron'
import type { WorkAction } from '../../shared/onboarding.ts'
import type { Action, ActionResult, Place, Query } from '../../shared/types.ts'
import type { AssistantRequests } from '../assistantRequests.ts'
import type { Capture } from '../capture.ts'
import type { Prefs } from '../prefs.ts'

export interface Ctx {
  capture: Capture
  work(action: WorkAction): Promise<ActionResult>
  // A path under the firm's pages, and what to change there.
  weekDraft(weekStart: string, draft?: import('../../shared/firm.ts').WeekDraft | null): ActionResult
  firm(path: string, body?: object): Promise<ActionResult>
  win(): BrowserWindow | null
  query<T>(q: Query): Promise<T>
  // An app's or a site's icon, by its daylens-icon address.
  icon(url: URL): Promise<{ type: string; bytes: Uint8Array<ArrayBuffer> } | null>
  savePrefs(next: Partial<Prefs>): void
  // Absent in Enterprise.
  share?(on: boolean): void
  pushShell(): void
  // Sends the firm what changed, rather than at the next quarter of an hour. Says whether it arrived.
  sync(): Promise<boolean>
  quit(): void
  switchApp(place: Place, review?: boolean): Promise<ActionResult>
  transferHistory(action: Extract<Action, { a: 'transfer_history' }>): Promise<ActionResult>
  installEnterprise(place: Place): Promise<ActionResult>
  cancelEnterpriseInstall(): void
  dim(on: boolean): void
  checkUpdate(): void
  restartToUpdate(): void
  requests: AssistantRequests
  retryBrowserHosts(): Promise<ActionResult>
}

export type ActionHandlers<A extends Action> = { [K in A['a']]: (ctx: Ctx, a: Extract<A, { a: K }>) => Promise<ActionResult> }

/** Sends an operation to the capture service, which owns every write. */
export async function capture(ctx: Ctx, op: Record<string, unknown>, onDeletion?: (state: string) => void): Promise<ActionResult> {
  const r = await ctx.capture.request(op, onDeletion)
  return r.ok ? { ok: true, result: r.result } : { ok: false, error: r.error ?? 'failed' }
}
