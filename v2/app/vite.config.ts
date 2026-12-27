import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { parseEnv } from 'node:util'
import { defineConfig } from 'vite'
import { buildTelemetry, localDashboardSettings } from './package/windowsEnterprise.ts'
import { publicDsn } from './shared/crashReports.ts'
import { workServer } from './shared/onboarding.ts'
import { project } from './shared/productEvents.ts'

function enterpriseConfig() {
  const localDashboard = localDashboardSettings()
  if (localDashboard) return JSON.stringify(localDashboard)
  const file = path.resolve(import.meta.dirname, '../web/.env.local')
  const local: NodeJS.ProcessEnv = existsSync(file) ? parseEnv(readFileSync(file, 'utf8')) : {}
  const key = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY ?? local.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY ?? ''
  const url = process.env.DAYLENS_WEB_URL ?? local.DAYLENS_WEB_URL ?? ''
  // Only validated public settings may enter the packaged app.
  return JSON.stringify({
    publishableKey: /^pk_(test|live)_[\w=-]+$/.test(key) ? key : '',
    server: workServer(url, key)?.origin ?? '',
    ...(key && url ? buildTelemetry() : {}),
  })
}

// Where personal Daylens sends crash reports and usage. Its names differ from Enterprise's, so neither build can report to
// the other's projects. Each one works without the other, and a build made with neither sends nothing.
function usageConfig(): string | undefined {
  const analytics = project(process.env.DAYLENS_POSTHOG_KEY, process.env.DAYLENS_POSTHOG_HOST)
  const sentryDsn = publicDsn(process.env.DAYLENS_SENTRY_DSN)
  if (analytics || sentryDsn) return JSON.stringify({ analytics, sentryDsn })
}

let enterprise = false
let volunteer = false
export default defineConfig({
  root: path.join(import.meta.dirname, 'renderer'),
  base: './',
  esbuild: { jsx: 'automatic' },
  plugins: [{
    name: 'daylens-edition',
    configResolved(config) {
      enterprise = config.env.VITE_DAYLENS_ENTERPRISE === '1'
      volunteer = config.mode === 'volunteer'
      if (volunteer && enterprise) throw new Error('The volunteer preview is only for personal Daylens')
    },
    transformIndexHtml() {
      if (enterprise) return [{ tag: 'meta', attrs: { name: 'daylens-enterprise', content: '1' } }]
      if (volunteer) return [{ tag: 'meta', attrs: { name: 'daylens-volunteer', content: '1' } }]
    },
    generateBundle() {
      if (enterprise) return void this.emitFile({ type: 'asset', fileName: 'enterprise.json', source: enterpriseConfig() })
      if (volunteer) return
      const usage = usageConfig()
      if (usage) this.emitFile({ type: 'asset', fileName: 'usage.json', source: usage })
    },
  }],
  build: {
    outDir: path.join(import.meta.dirname, 'renderer', 'dist'),
    emptyOutDir: true,
    target: 'chrome140',
    modulePreload: false,
    reportCompressedSize: false,
  },
})
