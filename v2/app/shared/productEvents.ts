import { knownVersion } from './crashReports.ts'

// Only product milestones cross this boundary. Never accept arbitrary event names or properties.
const names = [
  'code_requested', 'code_sent', 'code_verified', 'sign_in_failed',
  'welcome_calendar', 'welcome_capture', 'welcome_ask', 'welcome_completed',
  'sync_succeeded', 'sync_failed', 'ask_requested', 'ask_usage',
  'reports_opened', 'reports_asked', 'report_exported',
  'member_provisioned', 'directory_updated',
  'week_submitted', 'week_approved', 'week_returned', 'week_reopened',
  'signed_in', 'first_hour_recorded',
  'installed', 'setup_finished', 'first_day_recorded', 'first_chat_answered', 'active_day', 'updated', 'crashed', 'update_failed',
] as const

export type ProductEvent = typeof names[number]
type Usage = { input_tokens: number; output_tokens: number; cost_micro_usd: number }
type Build = { version: string; os: string; from?: string; at?: number }
export type Project = { key: string; host: string }

export function project(key?: string, host?: string): Project | undefined {
  if (typeof key !== 'string' || !/^phc_[A-Za-z0-9_-]{20,100}$/.test(key)) return
  if (host !== 'https://eu.i.posthog.com' && host !== 'https://us.i.posthog.com') return
  return { key, host }
}

/** Each event resolves to whether it arrived. */
export function productEvents(source: 'desktop' | 'web' | 'server' | 'personal', config?: Project, build?: Build) {
  const destination = project(config?.key, config?.host)
  let visit: string | undefined
  return async (event: ProductEvent, usage?: Usage): Promise<boolean> => {
    if (!destination || !names.includes(event) || !['desktop', 'web', 'server', 'personal'].includes(source)) return false
    try {
      const properties: Record<string, string | number | boolean> = {
        source, $process_person_profile: false, $geoip_disable: true, $ip: '0.0.0.0',
      }
      if (build) {
        const known = { version: knownVersion(build.version), os: ['darwin', 'win32', 'linux'].find((os) => os === build.os), from_version: knownVersion(build.from) }
        for (const [name, value] of Object.entries(known)) if (value) properties[name] = value
      }
      if (event === 'ask_usage') {
        if (!usage) return false
        const { input_tokens, output_tokens, cost_micro_usd } = usage
        if (![input_tokens, output_tokens, cost_micro_usd].every(n => Number.isSafeInteger(n) && n >= 0)) return false
        Object.assign(properties, { input_tokens, output_tokens, cost_micro_usd })
      }
      visit ??= crypto.randomUUID()
      const response = await fetch(destination.host + '/i/v0/e/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ api_key: destination.key, distinct_id: visit, event, properties, timestamp: new Date(build?.at ?? Date.now()).toISOString() }),
        credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error',
        // Personal Daylens sends again what got no answer, so giving up early could count it twice.
        signal: AbortSignal.timeout(source === 'personal' ? 8000 : 3000), keepalive: true,
      })
      return response.ok
    } catch {
      // A missing metric must never interrupt work or put a failed request in logs.
      return false
    }
  }
}
