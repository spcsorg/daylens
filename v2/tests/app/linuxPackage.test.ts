import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'

const V2 = path.resolve(import.meta.dirname, '..', '..')
const ARCH = { x64: 1, arm64: 3 }

interface PackageRun {
  commands: { command: string; args: string[] }[]
  copies: [string, string][]
  targets: { names: string[]; arch: number }
  publish: string
  config: {
    extraResources: { from: string; to: string }[]
    extraFiles: unknown[]
    linux: { artifactName: string }
    deb: { depends: string[] }
  }
}

// Run the build entry point as Linux on the given architecture, intercepting every command and filesystem effect.
function linuxPackage(arch: keyof typeof ARCH, flags: string[] = []): PackageRun {
  const modules = {
    'node:child_process': `export function execFileSync(command, args) { globalThis.commands.push({ command, args }) }`,
    'node:fs': `
      const noop = () => {}
      export const chmodSync = noop, cpSync = noop, mkdirSync = noop, rmSync = noop, writeFileSync = noop
      export const copyFileSync = (from, to) => globalThis.copies.push([from, to])
      export const existsSync = () => true
      export const readFileSync = file => file.endsWith('package.json') ? '{"version":"2.0.0-beta.1"}' : Buffer.from('ENABLE_DBPAGE_VTAB')
    `,
    'electron-builder': `
      export const Arch = { ...${JSON.stringify(ARCH)}, 1: 'x64', 3: 'arm64' }
      export const Platform = { LINUX: { createTarget: (names, arch) => ({ names, arch }) } }
      export async function build(options) { globalThis.packageOptions = options }
    `,
    './arm64.ts': `export function assertArm64() { throw new Error('Linux must not inspect a Mac bundle') }`,
    './localSigning.ts': `export function localIdentity() { throw new Error('Linux must not sign a Mac bundle') }`,
  }
  const script = `
    import { registerHooks } from 'node:module'
    const modules = ${JSON.stringify(modules)}
    globalThis.commands = []
    globalThis.copies = []
    Object.defineProperty(process, 'platform', { value: 'linux' })
    Object.defineProperty(process, 'arch', { value: ${JSON.stringify(arch)} })
    process.argv = [process.execPath, ...${JSON.stringify(flags)}]
    registerHooks({
      resolve(s, c, next) { return Object.hasOwn(modules, s) ? { url: 'test:' + s, shortCircuit: true } : next(s, c) },
      load(u, c, next) { return u.startsWith('test:') ? { format: 'module', source: modules[u.slice(5)], shortCircuit: true } : next(u, c) }
    })
    await import(${JSON.stringify(pathToFileURL(path.join(V2, 'app', 'package', 'build.ts')).href)})
    console.log('PACKAGE_RUN ' + JSON.stringify({ commands, copies, ...packageOptions }))
  `
  const output = execFileSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', timeout: 10_000, env: { ...process.env, DAYLENS_MAC_SIGN: '', DAYLENS_MAC_LOCAL_SIGN: '', VITE_DAYLENS_ENTERPRISE: '' }, stdio: 'pipe' })
  const result = output.split('\n').find(line => line.startsWith('PACKAGE_RUN '))
  assert.ok(result, output)
  return JSON.parse(result.slice('PACKAGE_RUN '.length)) as PackageRun
}

for (const arch of ['x64', 'arm64'] as const) {
  test(`the Linux ${arch} package is a .deb with the ${arch} helper where the app starts it, and the desktop add-ons beside it`, () => {
    const run = linuxPackage(arch)
    assert.deepEqual(run.targets, { names: ['deb'], arch: ARCH[arch] })
    assert.equal(run.publish, 'never')
    assert.equal(run.config.linux.artifactName, 'Daylens-${version}-linux-' + arch + '.${ext}')
    assert.deepEqual(run.commands.filter(c => c.command === 'dotnet').map(c => c.args), [
      ['publish', 'native/linux/Daylens.Capture.Linux', '-c', 'Release', '-r', `linux-${arch}`, '-o', 'native/linux/publish'],
    ])
    assert.deepEqual(run.config.extraResources.filter(r => r.to.startsWith('daylens-capture')), [{
      from: path.join(V2, 'native', 'linux', 'publish', 'daylens-capture-linux'),
      to: 'daylens-capture-linux',
    }])
    assert.deepEqual(run.config.extraResources.filter(r => r.to === 'desktop'), [{ from: path.join(V2, 'native', 'linux', 'desktop'), to: 'desktop' }], 'the GNOME extension and KWin script Settings installs')
    assert.deepEqual(run.config.extraFiles, [])
    assert.deepEqual(run.commands.filter(c => ['swift', 'lipo', 'plutil', 'codesign'].includes(c.command)), [])
    const sqlite = path.join(V2, 'node_modules', 'better-sqlite3')
    assert.deepEqual(run.copies.filter(([, to]) => to.endsWith('better_sqlite3.node')), [
      [path.join(sqlite, 'prebuilds', `linux-${arch}.node`), path.join(sqlite, 'build', 'Release', 'better_sqlite3.node')],
    ])
  })
}

test('the .deb depends on every library Electron loads that a minimal Ubuntu lacks', () => {
  assert.deepEqual(linuxPackage('x64').config.deb.depends, ['libgtk-3-0', 'libnotify4', 'libnss3', 'libxss1', 'libxtst6', 'xdg-utils', 'libatspi2.0-0', 'libuuid1', 'libsecret-1-0', 'libgbm1', 'libasound2 (>= 1.0.17)'])
})

test('--dir stops the Linux package at the app folder', () => {
  assert.deepEqual(linuxPackage('x64', ['--dir']).targets, { names: ['dir'], arch: ARCH.x64 })
})
