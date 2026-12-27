// Personal Daylens and Daylens Enterprise on one Mac: what each package is called, and which recorder each app uses.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { tempDir } from '../support/tmp.ts'

const V2 = path.resolve(import.meta.dirname, '..', '..')
const ROOT = path.join(V2, '..')
const url = (...p: string[]) => JSON.stringify(pathToFileURL(path.join(V2, ...p)).href)
const ENTERPRISE = { VITE_DAYLENS_ENTERPRISE: '1', DAYLENS_WEB_URL: 'https://work.example.com', NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: 'pk_test_' + Buffer.from('accounts.example.com$').toString('base64url') }

function run<T>(script: string, env: NodeJS.ProcessEnv = {}): T {
  const clean = { VITE_DAYLENS_ENTERPRISE: '', DAYLENS_LOCAL_DASHBOARD: '', DAYLENS_MAC_SIGN: '', DAYLENS_MAC_LOCAL_SIGN: '' }
  const output = execFileSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', timeout: 10_000, env: { ...process.env, ...clean, ...env }, stdio: 'pipe' })
  const line = output.split('\n').find((l) => l.startsWith('RESULT '))
  assert.ok(line, output)
  return JSON.parse(line.slice('RESULT '.length)) as T
}

interface MacPackage {
  plist: string
  config: {
    appId: string
    productName: string
    publish: unknown
    extraMetadata: { name: string }
    extraResources: { from: string; to: string }[]
    extraFiles: { from: string; to: string }[]
    mac: { icon: string; extendInfo: object; extraResources: object[]; artifactName: string; x64ArchFiles: string }
    dmg: { icon: string; title: string }
  }
  targets: string[]
}

// Runs the build entry point as on a Mac, with every command and file it writes intercepted.
function macPackage(env: NodeJS.ProcessEnv = {}): MacPackage {
  const modules = {
    'node:child_process': `export const execFileSync = () => '/built'`,
    'node:fs': `
      const noop = () => {}
      export const chmodSync = noop, copyFileSync = noop, cpSync = noop, mkdirSync = noop, rmSync = noop, existsSync = () => true
      export const writeFileSync = (file, text) => { if (file.endsWith('Info.plist')) globalThis.plist = text }
      export const readFileSync = file => file.endsWith('package.json') ? '{"version":"2.0.0-beta.3"}' : Buffer.from('ENABLE_DBPAGE_VTAB')
    `,
    'electron-builder': `
      export const Arch = { x64: 1, arm64: 3, universal: 4, 1: 'x64', 3: 'arm64', 4: 'universal' }
      export const Platform = { MAC: { createTarget: (names) => names } }
      export async function build(options) { globalThis.options = options }
    `,
    './arm64.ts': 'export function assertArm64() {}',
    './installerPlugins.ts': 'export async function installerPlugins() {}',
    './localSigning.ts': 'export function localIdentity() {}',
  }
  return run<MacPackage>(`
    import { registerHooks } from 'node:module'
    const modules = ${JSON.stringify(modules)}
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    process.argv = [process.execPath]
    registerHooks({
      resolve(s, c, next) { return Object.hasOwn(modules, s) ? { url: 'test:' + s, shortCircuit: true } : next(s, c) },
      load(u, c, next) { return u.startsWith('test:') ? { format: 'module', source: modules[u.slice(5)], shortCircuit: true } : next(u, c) }
    })
    await import(${url('app', 'package', 'build.ts')})
    console.log('RESULT ' + JSON.stringify({ plist, ...options }))
  `, env)
}

const helperId = (p: MacPackage) => /<key>CFBundleIdentifier<\/key>\s*<string>(.*?)<\/string>/.exec(p.plist)?.[1]
const helperName = (p: MacPackage) => /<key>CFBundleDisplayName<\/key>\s*<string>(.*?)<\/string>/.exec(p.plist)?.[1]
const resource = (p: MacPackage, to: string) => p.config.extraResources.find((r) => r.to === to)?.from

// The compiled Icon Composer file, and the name macOS 26 looks it up by.
const LAYERED = [{ CFBundleIconName: 'Icon' }, [{ from: path.join(ROOT, 'build', 'Assets.car'), to: 'Assets.car' }]]

test('Enterprise on a Mac is its own app: name, IDs, tray icon, recorder and update source', () => {
  const { config, targets, ...p } = macPackage(ENTERPRISE)
  const built = { config, targets, ...p }
  assert.equal(config.productName, 'Daylens Enterprise')
  assert.equal(config.appId, 'com.daylens.enterprise')
  assert.equal(config.extraMetadata.name, 'daylens-enterprise')
  assert.deepEqual([helperName(built), helperId(built)], ['Daylens Enterprise', 'com.daylens.enterprise.capture'])
  assert.ok(config.extraFiles.some((f) => f.to === 'Helpers/Daylens Enterprise.app'))
  assert.match(config.mac.x64ArchFiles, /Helpers\/Daylens Enterprise\.app/)
  for (const icon of [config.mac.icon, config.dmg.icon]) assert.equal(icon, path.join(ROOT, 'build', 'icon.icns'))
  assert.deepEqual([config.mac.extendInfo, config.mac.extraResources], LAYERED)
  assert.equal(resource(built, 'icon.png'), path.join(ROOT, 'build', 'icon.png'))
  for (const drawn of ['trayTemplate.png', 'trayTemplate@2x.png']) assert.equal(resource(built, drawn), path.join(ROOT, 'build', 'enterprise', drawn))
  assert.equal(path.basename(resource(built, 'app-update.yml')!), 'enterprise-update.yml')
  assert.equal(config.publish, null)
  assert.equal(config.mac.artifactName, 'Daylens-Enterprise-pilot-${version}-mac.${ext}')
  assert.deepEqual(targets, ['dmg', 'zip'])
})

test('personal Daylens on a Mac keeps the name, IDs, icon and recorder people already gave access to', () => {
  const p = macPackage()
  assert.equal(p.config.productName, 'Daylens')
  assert.equal(p.config.appId, 'com.daylens.desktop')
  assert.deepEqual([helperName(p), helperId(p)], ['Daylens', 'com.daylens.desktop.capture'])
  assert.ok(p.config.extraFiles.some((f) => f.to === 'Helpers/Daylens.app'))
  assert.equal(p.config.mac.icon, path.join(ROOT, 'build', 'icon.icns'))
  assert.deepEqual([p.config.mac.extendInfo, p.config.mac.extraResources], LAYERED)
  assert.equal(resource(p, 'app-update.yml'), undefined)
  assert.equal(p.config.mac.artifactName, 'Daylens-${version}-mac.${ext}')
})

test('each app starts its own recorder and asks macOS about that one', () => {
  const contents = path.join(tempDir('daylens-two-apps-'), 'App.app', 'Contents')
  const found = () => run<{ helper: string; drag: string; id: string }>(`
    import { registerHooks } from 'node:module'
    registerHooks({ resolve: (s, c, next) => s === 'electron' ? { url: 'data:text/javascript,export const app = { isPackaged: true, getPath: () => "" }', shortCircuit: true } : next(s, c) })
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    Object.defineProperty(process, 'resourcesPath', { value: ${JSON.stringify(path.join(contents, 'Resources'))} })
    const { HELPER_ID, PACKAGED_HELPER, paths } = await import(${url('app', 'main', 'paths.ts')})
    if (paths.helper !== PACKAGED_HELPER) throw new Error('two recorders')
    console.log('RESULT ' + JSON.stringify({ helper: PACKAGED_HELPER, drag: paths.helperDrag, id: HELPER_ID }))
  `, { DAYLENS_HELPER: undefined })
  const helpers = path.join(contents, 'Helpers')
  const expected = (name: string, id: string) => ({ helper: path.join(helpers, name, 'Contents', 'MacOS', 'daylens-capture-macos'), drag: path.join(helpers, name), id })
  mkdirSync(path.join(helpers, 'Daylens.app'), { recursive: true })
  assert.deepEqual(found(), expected('Daylens.app', 'com.daylens.desktop.capture'))
  mkdirSync(path.join(helpers, 'Daylens Enterprise.app'))
  assert.deepEqual(found(), expected('Daylens Enterprise.app', 'com.daylens.enterprise.capture'))
})
