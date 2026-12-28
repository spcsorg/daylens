import { publicDsn } from '../shared/crashReports.ts'
import { workServer } from '../shared/onboarding.ts'
import { project } from '../shared/productEvents.ts'

export function buildTelemetry() {
  return {
    analytics: project(process.env.NEXT_PUBLIC_POSTHOG_KEY, process.env.NEXT_PUBLIC_POSTHOG_HOST),
    sentryDsn: publicDsn(process.env.NEXT_PUBLIC_SENTRY_DSN),
  }
}

export const enterprise = {
  appId: 'com.daylens.enterprise.test',
  // The macOS recorder's own ID, so its Accessibility access is apart from personal Daylens's.
  helperId: 'com.daylens.enterprise.test.capture',
  productName: 'Daylens Enterprise TEST',
  name: 'daylens-enterprise-test',
}

export function localDashboardSettings() {
  if (process.env.DAYLENS_LOCAL_DASHBOARD === '1') return { localDashboard: true }
}

// Missing settings produce an explicitly unconfigured installer. Never fall back to a developer's local web configuration.
export function pilotSettings() {
  const local = localDashboardSettings()
  if (local) return local
  const publishableKey = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY
  const url = process.env.DAYLENS_WEB_URL
  if (!publishableKey || !url) return { publishableKey: '', server: '' }
  const key = /^pk_(?:test|live)_([\w-]+={0,2})$/.exec(publishableKey)
  if (!key || !/^(?:[a-zA-Z0-9-]+\.)+[a-zA-Z0-9-]+\$$/.test(Buffer.from(key[1]!, 'base64url').toString())) {
    throw new Error('Enterprise needs a Clerk publishable key')
  }
  const server = workServer(url, publishableKey)
  if (!server || server.origin !== url.replace(/\/$/, '')) {
    throw new Error('DAYLENS_WEB_URL needs a bare HTTPS origin or a loopback HTTP origin with a Clerk test key')
  }
  return { publishableKey, server: server.origin, ...buildTelemetry() }
}
