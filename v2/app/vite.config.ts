import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { parseEnv } from 'node:util'
import { defineConfig } from 'vite'
import { buildAnalytics } from './package/windowsEnterprise.ts'

function enterpriseConfig() {
  const file = path.resolve(import.meta.dirname, '../web/.env.local')
  const local: NodeJS.ProcessEnv = existsSync(file) ? parseEnv(readFileSync(file, 'utf8')) : {}
  const key = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY ?? local.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY ?? ''
  const url = process.env.DAYLENS_WEB_URL ?? local.DAYLENS_WEB_URL ?? ''
  const server = URL.parse(url)
  const localTest = server && key.startsWith('pk_test_') && ['localhost', '127.0.0.1', '[::1]'].includes(server.hostname)
  // Only validated public settings may enter the packaged app.
  return JSON.stringify({
    publishableKey: /^pk_(test|live)_[\w=-]+$/.test(key) ? key : '',
    server: server && !server.username && !server.password && (server.protocol === 'https:' || (server.protocol === 'http:' && localTest)) ? server.origin : '',
    analytics: key && url ? buildAnalytics() : undefined,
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
