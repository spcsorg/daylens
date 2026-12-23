// Reopens a coding agent's session in a terminal, in the folder it ran in. The folder and id come from the agent's own
// log, so neither is ever read as a command: the id must look like one, and the folder is quoted or passed as the
// terminal's working directory.
import { spawn } from 'node:child_process'
import { chmodSync, mkdtempSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const quoted = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`

export function resumeArgs(agent: string, id: string): string[] | null {
  if (!/^[\w-]{8,64}$/.test(id) || id.startsWith('-')) return null
  return agent === 'Codex' ? ['codex', 'resume', id] : agent === 'Claude Code' ? ['claude', '--resume', id] : null
}

/** What the terminal runs on macOS: a login shell, so the command is found as it is when the person types it. */
export const resumeScript = (dir: string, args: string[]) => `#!/bin/zsh -l\nrm -f -- "$0"\ncd -- ${quoted(dir)} && exec ${args.join(' ')}\n`

export async function resumeAgent(agent: string, id: string, dir: string | null): Promise<'opened' | 'no_folder' | 'failed'> {
  const args = resumeArgs(agent, id)
  if (!args) return 'failed'
  const cwd = dir ?? os.homedir()
  if (!path.isAbsolute(cwd) || !statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) return 'no_folder'
  let command: [string, string[]]
  if (process.platform === 'darwin') {
    const file = path.join(mkdtempSync(path.join(os.tmpdir(), 'daylens-resume-')), 'Resume.command')
    writeFileSync(file, resumeScript(cwd, args))
    chmodSync(file, 0o700)
    command = ['/usr/bin/open', [file]]
  } else if (process.platform === 'win32') command = [process.env.ComSpec ?? 'cmd.exe', ['/d', '/c', 'start', '""', 'cmd.exe', '/k', ...args]]
  else command = ['x-terminal-emulator', ['-e', ...args]]
  return new Promise((resolve) => {
    const child = spawn(command[0], command[1], { cwd, detached: true, stdio: 'ignore', windowsVerbatimArguments: process.platform === 'win32' })
    child.once('error', () => resolve('failed'))
    child.once('spawn', () => {
      child.unref()
      resolve('opened')
    })
  })
}
