// Build reports from fixed categories. Exception objects, request data and stacks can contain work content.
const failures = [
  'MainException', 'RendererException', 'RendererExit', 'PreloadFailed', 'GpuExit', 'ReaderExit',
  'CaptureExit', 'HelperStopped', 'UtilityExit', 'BrowserException', 'BrowserRejection',
  'NextRender', 'NextRoute', 'NextAction', 'NextProxy', 'DirectoryWrite', 'ClientsWrite',
  'TimesheetReview', 'WeekWrite', 'AttendanceWrite', 'SettingsWrite', 'SetupWrite', 'ExportFailed', 'SyncFailed',
  'UpdateFailed', 'AiFailed',
] as const
export type Failure = typeof failures[number]
const exits = ['crashed', 'abnormal-exit', 'oom', 'launch-failed', 'integrity-failure', 'memory-eviction']
// An AI that is signed out or not installed is the person's own choice, so it isn't one of these.
const reasons = [...exits, 'check', 'download', 'install', 'not_isolated', 'unreachable', 'failed']

export function knownVersion(value?: string): string | undefined {
  if (value && /^\d+\.\d+\.\d+(?:-(?:alpha|beta|rc)\.\d+(?:\.\d+)?)?$/.test(value)) return value
}

export function publicDsn(value?: string): string | undefined {
  if (typeof value === 'string' && /^https:\/\/[a-f0-9]{32}@o\d+\.ingest(?:\.(?:us|de))?\.sentry\.io\/\d+$/.test(value)) return value
}

// `sending` runs just before a report leaves, so what counts crashes counts the ones reported. Each report resolves to
// whether it arrived.
export function crashReporter(value?: string, version?: string, os?: string, sending?: (failure: Failure) => void) {
  const dsn = publicDsn(value)
  if (!dsn) return
  const { origin, pathname } = new URL(dsn)
  const release = knownVersion(version) && 'desktop@' + version
  const last = new Map<Failure, number>()
  let pausedUntil = 0

  return async (failure: Failure, reason?: string): Promise<boolean> => {
    const now = Date.now()
    if (!failures.includes(failure) || now < pausedUntil || now - (last.get(failure) ?? -Infinity) < 60_000) return false
    if (reason !== undefined && !reasons.includes(reason)) return false
    last.set(failure, now)
    sending?.(failure)
    try {
      const event_id = crypto.randomUUID().replaceAll('-', '')
      const event = {
        event_id, timestamp: now / 1000, platform: 'javascript', level: reason && exits.includes(reason) ? 'fatal' : 'error',
        // Without an address here Sentry works out a city from the connection's before dropping it; its infer_ip setting doesn't stop that.
        user: { ip_address: '0.0.0.0' },
        release, tags: { reason, os }, fingerprint: [failure, reason ?? 'error'],
        exception: { values: [{ type: failure, value: reason ?? failure }] },
      }
      // Sentry accepts a public DSN in the envelope itself. No URL parameters or authorization header.
      const response = await fetch(origin + '/api' + pathname + '/envelope/', {
        method: 'POST', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
        body: [JSON.stringify({ event_id, dsn }), '{"type":"event"}', JSON.stringify(event)].join('\n'),
        // Next awaits onRequestError before responding. Background reports can wait for a cold connection.
        signal: AbortSignal.timeout(failure.startsWith('Next') ? 1_500 : 8_000), keepalive: true,
      })
      if (response.status === 429) pausedUntil = Date.now() + (Number(response.headers.get('Retry-After')) || 60) * 1000
      return response.ok
    } catch {
      // Reporting must never cause another exception.
      return false
    }
  }
}
