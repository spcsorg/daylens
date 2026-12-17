// Build reports from fixed categories. Exception objects, request data and stacks can contain work content.
const failures = [
  'MainException', 'RendererException', 'RendererExit', 'PreloadFailed', 'GpuExit', 'ReaderExit',
  'CaptureExit', 'HelperStopped', 'UtilityExit', 'BrowserException', 'BrowserRejection',
  'NextRender', 'NextRoute', 'NextAction', 'NextProxy', 'DirectoryWrite', 'ClientsWrite',
  'TimesheetReview', 'WeekWrite', 'AttendanceWrite', 'SettingsWrite', 'ExportFailed', 'SyncFailed',
] as const
export type Failure = typeof failures[number]

export function publicDsn(value?: string): string | undefined {
  if (typeof value === 'string' && /^https:\/\/[a-f0-9]{32}@o\d+\.ingest(?:\.(?:us|de))?\.sentry\.io\/\d+$/.test(value)) return value
}

export function crashReporter(value?: string, version?: string) {
  const dsn = publicDsn(value)
  if (!dsn) return
  const { origin, pathname } = new URL(dsn)
  const release = version && /^\d+\.\d+\.\d+(?:-(?:alpha|beta|rc)\.\d+)?$/.test(version) ? 'desktop@' + version : undefined
  const last = new Map<Failure, number>()
  let pausedUntil = 0

  return async (failure: Failure, reason?: string): Promise<void> => {
    const now = Date.now()
    if (!failures.includes(failure) || now < pausedUntil || now - (last.get(failure) ?? -Infinity) < 60_000) return
    if (reason !== undefined && !['crashed', 'abnormal-exit', 'oom', 'launch-failed', 'integrity-failure', 'memory-eviction'].includes(reason)) return
    last.set(failure, now)
    try {
      const event_id = crypto.randomUUID().replaceAll('-', '')
      const event = {
        event_id, timestamp: now / 1000, platform: 'javascript', level: reason ? 'fatal' : 'error',
        release, tags: { reason }, fingerprint: [failure, reason ?? 'error'],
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
    } catch {
      // Reporting must never cause another exception.
    }
  }
}
