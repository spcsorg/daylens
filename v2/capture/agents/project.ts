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

/** The repository a folder is in: its name, and the folder git keeps it in where that is known. */
function repository(dir: string): { name: string | null; git: string | null } | null {
  const home = os.homedir()
  for (let d = dir; d !== home && d !== path.dirname(d); d = path.dirname(d)) {
    const git = path.join(d, '.git')
    if (!existsSync(git)) continue
    if (statSync(git).isDirectory()) return SCRATCH.test(d) ? null : { name: names(d).at(-1)!, git }
    // A worktree's .git is a file naming its folder inside the repository's own: <repo>/.git/worktrees/<name>.
    const target = /^gitdir: (.+)$/m.exec(readFileSync(git, 'utf8'))?.[1]?.trim()
    const own = target && path.resolve(d, target)
    if (!own || path.basename(path.dirname(own)) !== 'worktrees') return { name: names(d).at(-1)!, git: own || null }
    const shared = path.dirname(path.dirname(own))
    const parts = names(shared)
    return { name: parts.at(-1)!.startsWith('.') ? (parts.at(-2) ?? null) : parts.at(-1)!.replace(/\.git$/, ''), git: shared }
  }
  return null
}

/** The project a session's folder belongs to, as a person would name it: its repository, else the folder; null for a scratch folder or an app's own. */
export const projectName = (dir: string): string | null => projectOf(dir).name

/** With its name, whether a repository there gave it, and where that is shared, "host/owner/name": two folders with the same one are one project. */
export function projectOf(dir: string): { name: string | null; found: boolean; remote: string | null } {
  try {
    const repo = repository(dir)
    if (repo?.name) return { name: repo.name, found: true, remote: repo.git && remoteOf(repo.git) }
  } catch {
    // The folder can't be read: its path still says enough.
  }
  return { name: nameFromPath(dir), found: false, remote: null }
}

function nameFromPath(dir: string): string | null {
  if (SCRATCH.test(dir) || TEMPORARY.test(dir)) return null
  for (const w of WORKTREES) {
    const m = w.exec(dir)
    if (m) return m[1]!
  }
  if (PRIVATE.test(dir)) return null
  return names(dir).at(-1) ?? null
}

function remoteOf(git: string): string | null {
  let config: string
  try {
    config = readFileSync(path.join(git, 'config'), 'utf8')
  } catch {
    return null
  }
  const url = /^\[remote "origin"\]\s*\n(?:(?!\[).*\n)*?\s*url\s*=\s*(.+)$/m.exec(config.replace(/\r/g, ''))?.[1]
  if (!url) return null
  const at = url.trim()
  const [, scheme, rest] = /^([a-z+]+):\/\/(.+)$/i.exec(at) ?? [, null, at]
  // A file share or relative path may look like a host. Keep it local even after normalization.
  const network = scheme ? /^(https?|ssh|git)$/i.test(scheme) : /^(?:[^@/]+@)?[^/:\\]{2,}:/.test(at)
  const plain = rest!.replace(/^[^@/]*@/, '')
  // In scp syntax the colon starts the path, even when its first part is a number.
  const address = scheme === null ? plain.replace(/^([^/:]+):\/?/, '$1/') : scheme.toLowerCase() === 'ssh' ? plain.replace(/^([^/:]+):22\//, '$1/') : plain
  const key = address.replace(/\/+$/, '').replace(/\.git$/, '').replace(/^[^/]+/, (host) => host.toLowerCase())
  if (!network) return 'file:' + key
  return key.startsWith('github.com/') ? key.toLowerCase() : key
}
