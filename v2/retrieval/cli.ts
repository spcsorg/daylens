import { execFile, spawn } from 'node:child_process'
import { constants } from 'node:fs'
import { access, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { track } from './cliProcess.ts'

/** How long an AI's command gets to start: a busy computer can take most of a minute. */
export const START_MS = 60_000

const ENV = ['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TERM',
  'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'NODE_EXTRA_CA_CERTS', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME',
  'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'SystemRoot', 'ComSpec', 'PATHEXT', 'TEMP', 'TMP', 'DISPLAY', 'WAYLAND_DISPLAY', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS']

export function cliEnv(from = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const key of ENV) if (from[key] !== undefined) env[key] = from[key]
  return env
}

async function executable(file: string): Promise<boolean> {
  if (!path.isAbsolute(file)) return false
  try {
    await access(file, constants.X_OK)
    return (await stat(file)).isFile()
  } catch {
    return false
  }
}

export async function findCli(name: 'claude' | 'codex', env = cliEnv()): Promise<string | null> {
  const home = env.HOME ?? env.USERPROFILE ?? os.homedir()
  const windows = process.platform === 'win32'
  const dirs = [...(env.PATH ?? '').split(path.delimiter), path.join(home, '.local', 'bin')]
  if (windows) {
    const local = env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local')
    const winget = path.join(local, 'Microsoft', 'WinGet')
    // Each installer adds its folder to PATH, which a running app never sees.
    dirs.push(
      path.join(env.APPDATA ?? path.join(home, 'AppData', 'Roaming'), 'npm'),
      path.join(local, 'Programs', 'OpenAI', 'Codex', 'bin'),
      path.join(winget, 'Links'),
      path.join(winget, 'Packages', 'Anthropic.ClaudeCode_Microsoft.Winget.Source_8wekyb3d8bbwe'),
    )
  }
  for (const dir of dirs) {
    if (!path.isAbsolute(dir)) continue
    for (const suffix of windows ? ['.exe', '.cmd'] : ['']) {
      const file = path.join(dir, name + suffix)
      if (await executable(file)) return file
    }
  }
  // Daylens TEST: only the stand-ins in its own home, never a command installed on this Mac.
  if (process.env.DAYLENS_TEST_HOME_ONLY === '1') return null
  if (!windows && env.SHELL && path.isAbsolute(env.SHELL)) {
    try {
      const { stdout } = await promisify(execFile)(env.SHELL, ['-ilc', `command -v ${name}`], { env, cwd: home, timeout: 10_000 })
      const file = stdout.trim().split('\n').at(-1)!
      if (path.basename(file) === name && await executable(file)) return file
    } catch {}
  }
  if (!windows) for (const dir of ['/opt/homebrew/bin', '/usr/local/bin']) {
    const file = path.join(dir, name)
    if (await executable(file)) return file
  }
  return null
}

export function invocation(command: string, args: string[], platform = process.platform) {
  if (platform !== 'win32' || !/\.cmd$/i.test(command)) return { command, args, windowsVerbatimArguments: false }
  if (/["%\r\n]/.test(command) || args.some((arg) => /[&|<>^%!\r\n]/.test(arg))) throw new Error('Unsupported command argument')
  const quoted = args.map((a) => `"${a.replaceAll('"', '\\"')}"`).join(' ')
  return { command: process.env.ComSpec ?? 'cmd.exe', args: ['/d', '/v:off', '/s', '/c', `""${command}" ${quoted}"`], windowsVerbatimArguments: true }
}

export function launchCli(command: string, args: string[], opts: { cwd: string; env: NodeJS.ProcessEnv; windowsHide: boolean }) {
  const cmd = invocation(command, args)
  const env = commandEnv(command, opts.env)
  return track(spawn(cmd.command, cmd.args, { ...opts, env, detached: process.platform !== 'win32', windowsVerbatimArguments: cmd.windowsVerbatimArguments }))
}

export function commandEnv(command: string, env: NodeJS.ProcessEnv) {
  const dirs = [path.isAbsolute(command) && path.dirname(command), env.PATH]
  if (process.platform !== 'win32') dirs.push('/opt/homebrew/bin', '/usr/local/bin')
  return { ...env, PATH: dirs.filter(Boolean).join(path.delimiter) }
}
