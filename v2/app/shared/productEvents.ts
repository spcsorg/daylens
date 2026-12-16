// Only product milestones cross this boundary. Never accept arbitrary event names or properties.
const names = [
  'code_requested', 'code_sent', 'code_verified', 'sign_in_failed',
  'welcome_calendar', 'welcome_capture', 'welcome_ask', 'welcome_completed',
  'sync_succeeded', 'sync_failed', 'ask_requested', 'ask_usage',
  'reports_opened', 'reports_asked', 'report_exported',
  'member_provisioned', 'directory_updated',
  'week_submitted', 'week_approved', 'week_returned', 'week_reopened',
] as const

export type ProductEvent = typeof names[number]
type Usage = { input_tokens: number; output_tokens: number; cost_micro_usd: number }
export type Project = { key: string; host: string }

export function project(key?: string, host?: string): Project | undefined {
  if (typeof key !== 'string' || !/^phc_[A-Za-z0-9_-]{20,100}$/.test(key)) return
  if (host !== 'https://eu.i.posthog.com' && host !== 'https://us.i.posthog.com') return
  return { key, host }
}

export function productEvents(source: 'desktop' | 'web' | 'server', config?: Project) {
  const destination = project(config?.key, config?.host)
  let visit: string | undefined
  return async (event: ProductEvent, usage?: Usage): Promise<void> => {
    if (!destination || !names.includes(event) || !['desktop', 'web', 'server'].includes(source)) return
    try {
      const properties: Record<string, string | number | boolean> = {
        source, $process_person_profile: false, $geoip_disable: true, $ip: '0.0.0.0',
      }
      if (event === 'ask_usage') {
        if (!usage) return
        const { input_tokens, output_tokens, cost_micro_usd } = usage
        if (![input_tokens, output_tokens, cost_micro_usd].every(n => Number.isSafeInteger(n) && n >= 0)) return
        Object.assign(properties, { input_tokens, output_tokens, cost_micro_usd })
      }
      visit ??= crypto.randomUUID()
      await fetch(destination.host + '/i/v0/e/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ api_key: destination.key, distinct_id: visit, event, properties, timestamp: new Date().toISOString() }),
        credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error',
        signal: AbortSignal.timeout(3000), keepalive: true,
      })
    } catch {
      // A missing metric must never interrupt work or put a failed request in logs.
    }
  }
}
