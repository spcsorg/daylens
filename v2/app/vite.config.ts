import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { parseEnv } from 'node:util'
import { defineConfig } from 'vite'
import { buildTelemetry, localDashboardSettings } from './package/windowsEnterprise.ts'
import { workServer } from './shared/onboarding.ts'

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

let enterprise = false
export default defineConfig({
  root: path.join(import.meta.dirname, 'renderer'),
  base: './',
  esbuild: { jsx: 'automatic' },
  plugins: [{
    name: 'daylens-edition',
    configResolved(config) {
      enterprise = config.env.VITE_DAYLENS_ENTERPRISE === '1'
    },
    transformIndexHtml() {
      if (enterprise) return [{ tag: 'meta', attrs: { name: 'daylens-enterprise', content: '1' } }]
    },
    generateBundle() {
      if (enterprise) this.emitFile({ type: 'asset', fileName: 'enterprise.json', source: enterpriseConfig() })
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
