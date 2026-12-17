import { publicDsn } from '../shared/crashReports.ts'
import { project, type Project } from '../shared/productEvents.ts'

export class DashboardConfigurationError extends Error {}
type Settings = { publishableKey: string; server: string; analytics?: Project; sentryDsn?: string }

export function dashboardSettings(bundle: string, readDesktop: () => string): Settings {
  const config = JSON.parse(bundle)
  if (!Object.hasOwn(config, 'localDashboard')) return config
  if (config.localDashboard !== true || Object.keys(config).length !== 1) throw new DashboardConfigurationError()

  let local
  try {
    local = JSON.parse(readDesktop())
  } catch {
    throw new DashboardConfigurationError()
  }
  const { server, publishableKey } = local ?? {}
  if (typeof server !== 'string' || typeof publishableKey !== 'string' ||
      Object.keys(local).some(key => !['server', 'publishableKey', 'analytics', 'sentryDsn'].includes(key))) {
    throw new DashboardConfigurationError()
  }
  const url = URL.parse(server)
  if (!Number(url?.port) || url?.hostname !== 'localhost' || url.protocol !== 'http:' || url.origin !== server) throw new DashboardConfigurationError()

  // Never let a writable settings file redirect the email and code to an arbitrary issuer.
  const key = /^pk_test_([\w-]+)={0,2}$/.exec(publishableKey)
  const host = Buffer.from(key?.[1] ?? '', 'base64url')
  if (host.toString('base64url') !== key?.[1] || !/^(?!-)[a-z0-9-]{1,63}(?<!-)(?:\.clerk)?\.accounts\.dev\$$/.test(host.toString())) {
    throw new DashboardConfigurationError()
  }
  const analytics = project(local.analytics?.key, local.analytics?.host)
  const sentryDsn = publicDsn(local.sentryDsn)
  return { server, publishableKey, ...(analytics && { analytics }), ...(sentryDsn && { sentryDsn }) }
}
