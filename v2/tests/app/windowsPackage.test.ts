import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'

const V2 = path.resolve(import.meta.dirname, '..', '..')

interface PackageRun {
  repaired: boolean
  commands: { command: string; args: string[] }[]
  targets: { names: string[]; arch: number }
  prepackaged?: string
  publish: string
  config: {
    extraResources: { from: string; to: string }[]
    extraFiles: { from: string; to: string }[]
    appx: Record<string, string> | null
    appId: string
    productName: string
    extraMetadata: { name: string; daylensTestBuild?: boolean }
    nsis: { artifactName: string; runAfterFinish?: boolean }
    win: { signExecutable?: boolean }
    publish: unknown
  }
}

const IDENTITY = { DAYLENS_STORE_IDENTITY_NAME: 'Example.Daylens', DAYLENS_STORE_PUBLISHER: 'CN=Example', DAYLENS_STORE_PUBLISHER_DISPLAY_NAME: 'Example' }

// Run the build entry point, but intercept every command and filesystem effect so no native binary is changed or run.
function windowsPackage(testBuild: boolean, env: NodeJS.ProcessEnv = IDENTITY, flags: string[] = [], settings: object = { publishableKey: '', server: '' }): PackageRun {
  const modules = {
    'node:child_process': `export function execFileSync(command, args) { globalThis.commands.push({ command, args }) }`,
    'node:fs': `
      const noop = () => {}
      export const chmodSync = noop, copyFileSync = noop, cpSync = noop, mkdirSync = noop, rmSync = noop, writeFileSync = noop
      export const existsSync = () => true
      export const readFileSync = file => file.endsWith('package.json') ? '{"version":"2.0.0-beta.1"}' : Buffer.from('ENABLE_DBPAGE_VTAB')
    `,
    'electron-builder': `
      export const Arch = { x64: 1, arm64: 3, universal: 4 }
      export const Platform = { WINDOWS: { createTarget: (names, arch) => ({ names, arch }) } }
      export async function build(options) { globalThis.packageOptions = options }
    `,
    '@electron/asar': `
      export const extractFile = (_, file) => file === 'package.json'
        ? '{"name":"daylens-enterprise","version":"2.0.0-beta.1"}'
        : ${JSON.stringify(JSON.stringify(settings))}
    `,
    './arm64.ts': `export function assertArm64() { throw new Error('Windows must not inspect a Mac bundle') }`,
    './installerPlugins.ts': `export async function installerPlugins() { if (globalThis.packageOptions) throw new Error('the installer was built first'); globalThis.repaired = true }`,
    './localSigning.ts': `export function localIdentity() { throw new Error('Windows must not sign a Mac bundle') }`,
  }
  const script = `
    import { registerHooks } from 'node:module'
    const modules = ${JSON.stringify(modules)}
    globalThis.commands = []
    Object.defineProperty(process, 'platform', { value: 'win32' })
    Object.defineProperty(process, 'arch', { value: 'x64' })
    process.argv = [process.execPath, ...${JSON.stringify(testBuild ? ['--test'] : flags)}]
    registerHooks({
      resolve(s, c, next) { return Object.hasOwn(modules, s) ? { url: 'test:' + s, shortCircuit: true } : next(s, c) },
      load(u, c, next) { return u.startsWith('test:') ? { format: 'module', source: modules[u.slice(5)], shortCircuit: true } : next(u, c) }
    })
    await import(${JSON.stringify(pathToFileURL(path.join(V2, 'app', 'package', 'build.ts')).href)})
    console.log('PACKAGE_RUN ' + JSON.stringify({ commands, repaired: globalThis.repaired ?? false, ...packageOptions }))
  `
  const output = execFileSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', timeout: 10_000, env: { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('DAYLENS_STORE_'))), VITE_DAYLENS_ENTERPRISE: '', DAYLENS_LOCAL_DASHBOARD: '', NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: '', DAYLENS_WEB_URL: '', ...env }, stdio: 'pipe' })
  const result = output.split('\n').find(line => line.startsWith('PACKAGE_RUN '))
  assert.ok(result, output)
  return JSON.parse(result.slice('PACKAGE_RUN '.length)) as PackageRun
}

const packages = [false, true].map((testBuild) => windowsPackage(testBuild))

test('Windows release and test packages run Vite through its JavaScript entry point, never a shell shim', () => {
  for (const run of packages) {
    const vite = run.commands.find(c => c.args.includes('--config'))
    assert.ok(vite)
    assert.equal(vite.command, process.execPath)
    assert.deepEqual(vite.args, [path.join(V2, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--config', path.join(V2, 'app', 'vite.config.ts')])
  }
})

test('Windows release and test packages bundle native runtime libraries into the helper they ship alone', () => {
  for (const run of packages) {
    const publish = run.commands.find(c => c.command === 'dotnet')
    assert.ok(publish)
    assert.deepEqual(publish.args, ['publish', 'native/windows/Daylens.Capture.Windows', '-c', 'Release', '-r', 'win-x64', '-o', 'native/windows/publish', '-p:IncludeNativeLibrariesForSelfExtract=true'])
    assert.deepEqual(run.config.extraResources.filter(r => r.from.includes(path.join('native', 'windows'))), [{
      from: path.join(V2, 'native', 'windows', 'publish', 'daylens-capture-windows.exe'),
      to: 'daylens-capture-windows.exe',
    }])
  }
})

test('the Windows release is the Store package, named by the identity from the environment', () => {
  assert.deepEqual(packages[0]!.targets.names, ['appx'])
  assert.equal(packages[0]!.config.appId, 'com.daylens.desktop')
  const appx = packages[0]!.config.appx!
  assert.equal(appx.identityName, 'Example.Daylens')
  assert.equal(appx.publisher, 'CN=Example')
  assert.equal(appx.publisherDisplayName, 'Example')
  assert.equal(packages[1]!.config.appx, null)
})

test('the personal installer needs no Store identity, opens Daylens when it finishes and updates from the releases', () => {
  const run = windowsPackage(false, {}, ['--installer'])
  assert.deepEqual(run.targets, { names: ['nsis'], arch: 1 })
  assert.equal(run.config.appId, 'com.daylens.desktop')
  assert.equal(run.config.productName, 'Daylens')
  assert.equal(run.config.appx, null)
  assert.equal(run.config.nsis.artifactName, 'Daylens-${version}-win-x64.exe')
  assert.ok(!run.config.extraResources.some(r => r.to === 'app-update.yml'))
  assert.notEqual(run.config.nsis.runAfterFinish, false)
  assert.deepEqual(run.config.publish, { provider: 'github', owner: 'spcsorg', repo: 'daylens', releaseType: 'prerelease' })
  assert.equal(run.publish, 'never')
  assert.throws(() => windowsPackage(false, {}, ['--installer', '--dir']), /on its own/)
  assert.throws(() => windowsPackage(false, ENTERPRISE, ['--installer']), /on its own/)
})

const ENTERPRISE = { VITE_DAYLENS_ENTERPRISE: '1' }
const PILOT = { ...ENTERPRISE, DAYLENS_WEB_URL: 'https://work.example.com', NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: 'pk_test_' + Buffer.from('accounts.example.com$').toString('base64url') }

test('every installer is built with the repaired plug-ins, and ships their licence', () => {
  const licence = (run: PackageRun) => run.config.extraFiles.some((f) => f.to === 'LICENSE.StdUtils.txt')
  for (const run of [windowsPackage(false, {}, ['--installer']), windowsPackage(false, PILOT)]) assert.deepEqual([run.repaired, licence(run)], [true, true])
  assert.deepEqual([packages[0]!.repaired, licence(packages[0]!)], [false, false])
})

test('the Enterprise installer uses a separate unsigned Windows identity, opens when it finishes and has no personal update feed', () => {
  const run = windowsPackage(false, PILOT)
  assert.deepEqual(run.targets, { names: ['nsis'], arch: 1 })
  assert.equal(run.config.appId, 'com.daylens.enterprise')
  assert.equal(run.config.productName, 'Daylens Enterprise')
  assert.equal(run.config.extraMetadata.name, 'daylens-enterprise')
  assert.equal(run.config.extraMetadata.daylensTestBuild, undefined)
  assert.equal(run.config.appx, null)
  assert.equal(run.config.win.signExecutable, false)
  assert.notEqual(run.config.nsis.runAfterFinish, false)
  assert.deepEqual(run.config.extraResources.filter(r => r.to === 'app-update.yml').map(r => path.basename(r.from)), ['enterprise-update.yml'])
  assert.match(run.config.nsis.artifactName, /-pilot-.*-win-x64\.exe$/)
  assert.equal(run.config.publish, null)
  assert.equal(run.publish, 'never')
})

test('private HTTP installers are labelled local and require a Clerk test key and a bare loopback origin', () => {
  for (const host of ['127.0.0.1', 'localhost', '[::1]']) {
    const run = windowsPackage(false, { ...PILOT, DAYLENS_WEB_URL: `http://${host}:3000` })
    assert.match(run.config.nsis.artifactName, /^Daylens-Enterprise-local-.*-win-x64\.exe$/)
    assert.equal(run.publish, 'never')
  }
  const live = PILOT.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY.replace('pk_test_', 'pk_live_')
  assert.throws(() => windowsPackage(false, { ...PILOT, DAYLENS_WEB_URL: 'http://127.0.0.1:3000', NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: live }), /HTTPS/)
  for (const url of [
    'http://work.example.com', 'http://localhost.example.com', 'http://127.1', 'http://[::1', 'https://work..example.com',
    'http://user@localhost', 'http://localhost/path', 'http://localhost?x=1', 'http://localhost#here',
  ]) {
    assert.throws(() => windowsPackage(false, { ...PILOT, DAYLENS_WEB_URL: url }), /HTTPS/, url)
  }
})

test('the local dashboard installer requires only its explicit marker, even with private pilot settings present', () => {
  const env = { ...PILOT, DAYLENS_LOCAL_DASHBOARD: '1' }
  const marker = { localDashboard: true }
  const setup = windowsPackage(false, env, ['--prepackaged'], marker)
  assert.match(setup.config.nsis.artifactName, /^Daylens-Enterprise-local-.*-win-x64\.exe$/)
  assert.equal(setup.publish, 'never')
  assert.throws(() => windowsPackage(false, env, ['--prepackaged'], { ...marker, server: PILOT.DAYLENS_WEB_URL }), /does not match this build/)
  assert.throws(() => windowsPackage(false, ENTERPRISE, ['--prepackaged'], marker), /does not match this build/)
})

test('an unconfigured Enterprise installer is labelled as a test and can reuse the checked folder', () => {
  const folder = windowsPackage(false, ENTERPRISE, ['--dir'])
  assert.deepEqual(folder.targets.names, ['dir'])
  const setup = windowsPackage(false, ENTERPRISE, ['--prepackaged'])
  assert.equal(setup.prepackaged, path.join(V2, 'build', 'enterprise', 'win-unpacked'))
  assert.deepEqual(setup.commands, [])
  assert.match(setup.config.nsis.artifactName, /-unconfigured-test-/)
  assert.equal(setup.config.extraMetadata.daylensTestBuild, undefined)
  assert.throws(() => windowsPackage(false, PILOT, ['--prepackaged']), /does not match this build/)
  assert.throws(() => windowsPackage(false, { ...PILOT, NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: 'sk_test_invalid' }), /publishable key/)
})

test('the Store package refuses to build without its identity, and names what is missing', () => {
  assert.throws(() => windowsPackage(false, { DAYLENS_STORE_PUBLISHER: 'CN=Example' }), /needs DAYLENS_STORE_IDENTITY_NAME, DAYLENS_STORE_PUBLISHER_DISPLAY_NAME/)
  assert.throws(() => windowsPackage(false, { ...IDENTITY, DAYLENS_STORE_PUBLISHER: 'Example' }), /whole CN=\.\.\. string/)
})
