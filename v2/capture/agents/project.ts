import { existsSync, readFileSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// Folders agent apps make for work that belongs to no project, and the system's temporary ones.
const SCRATCH = /[\\/]scratch-workspaces[\\/]|[\\/]Documents[\\/]Codex[\\/]\d{4}-\d\d-\d\d[\\/]/i
const TEMPORARY = /^(\/private)?\/(tmp|var\/folders)(\/|$)|[\\/]AppData[\\/]Local[\\/]Temp[\\/]/i
// Folders apps keep for themselves; a repository or a worktree inside one is found first.
const PRIVATE = /[\\/]\.[^\\/]+[\\/]|[\\/]Library[\\/]|[\\/]AppData[\\/]/
// Where worktrees are kept, for a folder that has since been removed: <repo>/.claude/worktrees/<name>,
// ~/.codex/worktrees/<name>/<repo> and <repo>-worktrees/<name>.
const WORKTREES = [/([^\\/]+)[\\/]\.claude[\\/]worktrees[\\/]/, /[\\/]\.[^\\/]+[\\/]worktrees[\\/][^\\/]+[\\/]([^\\/]+)/, /([^\\/]+)-worktrees([\\/]|$)/]

const names = (p: string) => p.split(/[\\/]/).filter(Boolean)

function repository(dir: string): string | null {
  const home = os.homedir()
  for (let d = dir; d !== home && d !== path.dirname(d); d = path.dirname(d)) {
    const git = path.join(d, '.git')
    if (!existsSync(git)) continue
    if (statSync(git).isDirectory()) return SCRATCH.test(d) ? null : names(d).at(-1)!
    // A worktree's .git is a file naming its folder inside the repository's own: <repo>/.git/worktrees/<name>.
    const own = /^gitdir: (.+)[\\/]worktrees[\\/][^\\/]+\s*$/.exec(readFileSync(git, 'utf8'))?.[1]
    if (own === undefined) return names(d).at(-1)!
    const parts = names(path.resolve(d, own))
    return parts.at(-1)!.startsWith('.') ? (parts.at(-2) ?? null) : parts.at(-1)!.replace(/\.git$/, '')
  }
  return null
}

/** The project a session's folder belongs to, as a person would name it: its repository, else the folder; null for a scratch folder or an app's own. */
export function projectName(dir: string): string | null {
  try {
    const repo = repository(dir)
    if (repo) return repo
  } catch {
    // The folder can't be read: its path still says enough.
  }
  if (SCRATCH.test(dir) || TEMPORARY.test(dir)) return null
  for (const w of WORKTREES) {
    const m = w.exec(dir)
    if (m) return m[1]!
  }
  if (PRIVATE.test(dir)) return null
  return names(dir).at(-1) ?? null
}
