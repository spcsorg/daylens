import type { SyncRequest } from '../reader/sync.ts'
import type { HeldReceipt, SyncBlock, SyncConfig, SyncPayload } from '../shared/desktopSync.ts'
import type { WorkSyncStatus } from '../shared/types.ts'
import { WorkEmailError } from './workEmail.ts'

type Reply = { type: 'sync-batch'; deviceId: string; blocks: SyncBlock[] } | { type: 'sync-error' }

interface Options {
  config(signal: AbortSignal): Promise<SyncConfig>
  upload(payload: SyncPayload, signal: AbortSignal): Promise<{ ok: true; held?: HeldReceipt[] } | { error: 'invalid_attribution' }>
  read(message: SyncRequest, signal: AbortSignal): Promise<Reply>
  status(value: WorkSyncStatus): void
  appVersion: string
  lastSyncMs?: number | null
}

export function startWorkSync({ config, upload, read, status, appVersion, lastSyncMs = null }: Options) {
  const platform = process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'windows' : 'linux'
  const controller = new AbortController()
  const { signal } = controller
  let timer: ReturnType<typeof setTimeout> | undefined
  let retry = 5_000
  let running = false
  let again = false

  function stop() {
    clearTimeout(timer)
    controller.abort()
  }

  async function drain(): Promise<boolean> {
    let catalog: SyncConfig
    try {
      catalog = await config(signal)
    } catch (err) {
      // While offline, let the reader queue edits using the last verified catalog.
      if (!signal.aborted && err instanceof WorkEmailError && err.code === 'network') await read({ type: 'sync', config: null }, signal)
      throw err
    }
    signal.throwIfAborted()
    let batch = await read({ type: 'sync', config: catalog }, signal)
    while (batch.type === 'sync-batch') {
      signal.throwIfAborted()
      const { deviceId, blocks } = batch
      const result = await upload({ deviceId, blocks, appVersion, platform }, signal)
      signal.throwIfAborted()
      if ('error' in result && result.error === 'invalid_attribution') {
        if ((await read({ type: 'sync-reject', blocks }, signal)).type !== 'sync-batch') throw new Error('sync_reader_failed')
        return false
      }
      if (!('ok' in result) || result.ok !== true) throw new Error('sync_failed')
      if (!blocks.length) return true
      batch = await read({ type: 'sync-ack', blocks, ...(result.held && { held: result.held }) }, signal)
      if (batch.type === 'sync-batch' && !batch.blocks.length) return true
    }
    throw new Error('sync_reader_failed')
  }

  async function run() {
    if (signal.aborted) return
    if (running) {
      again = true
      return
    }
    clearTimeout(timer)
    running = true
    const started = performance.now()
    status({ state: 'syncing', lastSyncMs })
    try {
      // Assignments can change between reading the catalog and posting a batch. Rescan once.
      if (!await drain() && !await drain()) throw new Error('sync_attribution_changed')
      if (signal.aborted) return
      lastSyncMs = Date.now()
      status({ state: 'synced', lastSyncMs })
      retry = 5_000
      timer = setTimeout(run, again ? 0 : Math.max(0, 15 * 60_000 - (performance.now() - started)))
    } catch (err) {
      if (signal.aborted) return
      if (err instanceof WorkEmailError && err.code === 'denied') {
        status({ state: 'denied', lastSyncMs })
        stop()
        return
      }
      status({ state: 'offline', lastSyncMs })
      timer = setTimeout(run, retry)
      retry = Math.min(retry * 3, 120_000)
    } finally {
      running = again = false
    }
  }

  void run()
  return { refresh: () => void run(), stop }
}
