// Reopens a coding agent's session in a terminal, in the folder it ran in. The folder and id come from the agent's own
// log, so neither is ever read as a command: the id must look like one, and the folder is quoted or passed as the
// terminal's working directory.
import { spawn } from 'node:child_process'
import { chmodSync, mkdtempSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { findCli } from '../../retrieval/cli.ts'

const quoted = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`

export function resumeArgs(agent: string, id: string): string[] | null {
  if (!/^[\w-]{8,64}$/.test(id) || id.startsWith('-')) return null
  return agent === 'Codex' ? ['codex', 'resume', id] : agent === 'Claude Code' ? ['claude', '--resume', id] : null
}

/** What the terminal runs on macOS: it clears itself away, then becomes the command. */
export const resumeScript = (dir: string, args: string[]) => `#!/bin/zsh -l\nrm -f -- "$0"; rmdir -- "\${0:h}" 2>/dev/null\ncd -- ${quoted(dir)} && exec ${args.map(quoted).join(' ')}\n`

export async function resumeAgent(agent: string, id: string, dir: string | null): Promise<'opened' | 'no_folder' | 'failed'> {
  const args = resumeArgs(agent, id)
  if (!args) return 'failed'
  // Claude Code keeps sessions by folder, so without its folder one can't be found.
  if (dir === null && agent === 'Claude Code') return 'no_folder'
  const cwd = dir ?? os.homedir()
  if (!path.isAbsolute(cwd) || !statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) return 'no_folder'
  // A Windows command window can't start in a network or WSL folder.
  if (process.platform === 'win32' && cwd.startsWith('\\\\')) return 'failed'
  if (process.platform !== 'win32') {
    // The terminal's shell may not look everywhere Daylens found it.
    const command = await findCli(args[0] as 'claude' | 'codex')
    if (!command) return 'failed'
    args[0] = command
  }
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
