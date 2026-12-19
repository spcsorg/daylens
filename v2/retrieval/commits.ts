// What an agent session committed: the commits made on its branch in its project folder during its turns, from the
// branch's reflog, which records each commit made in that checkout and when. A rebase or a merge records no commit, so
// work that came in from another branch is never the session's. Read when the Agents screen asks and never stored.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { devNull } from 'node:os'

export interface SessionCommit {
  // Its subject, with links removed.
  subject: string
  at_ms: number
  // Made by a coding agent or a bot: its author is one, or names one as a co-author.
  agent: boolean
}

export type Shipped = { commits: SessionCommit[] } | { unavailable: 'git' | 'folder' | 'branch' | 'unreadable' }

const AGENT = /\[bot\]|^(claude|codex)\b|noreply@anthropic\.com/i
const LINK = /\b[a-z][\w+.-]*:\/\/\S+/gi
const COMMIT = /^commit(?: \((initial|amend)\))?: (.*)$/s
// The reflog's time, its subject, the author and any co-authors, one entry to a record.
const FORMAT = '%gd%x1f%gs%x1f%an <%ae>%x1f%(trailers:key=Co-authored-by,valueonly,separator=%x1f)%x1e'

// /usr/bin/git on a Mac without the developer tools asks to install them instead of running.
let tools = process.platform !== 'darwin'
const hasTools = () => new Promise<boolean>((resolve) => execFile('/usr/bin/xcode-select', ['-p'], (err) => resolve(!err)))

/**
 * A read that writes nothing and runs nothing the folder's own config names: no hooks, pager, signature check
 * (gpg.program), file monitor, optional locks or fetch of missing objects.
 */
function log(dir: string, ref: string): Promise<{ out: string } | { code?: string | number; killed?: boolean; stderr: string }> {
  const args = ['-C', dir, '-c', 'core.fsmonitor=false', '-c', `core.hooksPath=${devNull}`, '--no-pager', 'log', '--no-show-signature', '-g', '--date=unix', '-n', '500', `--format=${FORMAT}`, ref, '--']
  const env = { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' }
  return new Promise((resolve) =>
    execFile('git', args, { env, timeout: 5000, maxBuffer: 4 << 20, windowsHide: true }, (err, out, stderr) =>
      resolve(err ? { code: (err as NodeJS.ErrnoException).code, killed: err.killed, stderr } : { out }),
    ),
  )
}

export async function sessionCommits(dir: string | null, branch: string | null, turns: readonly { start_wall_ms: number; end_wall_ms: number }[]): Promise<Shipped> {
  if (dir === null) return { commits: [] }
  if (!existsSync(dir)) return { unavailable: 'folder' }
  if (!tools && !(tools = await hasTools())) return { unavailable: 'git' }
  const r = await log(dir, branch === null ? 'HEAD' : `refs/heads/${branch}`)
  if (!('out' in r)) {
    if (r.code === 'ENOENT') return { unavailable: 'git' }
    if (!r.killed && /not a git repository/.test(r.stderr)) return { commits: [] }
    if (!r.killed && /unknown revision|bad revision/.test(r.stderr)) return { unavailable: 'branch' }
    return { unavailable: 'unreadable' }
  }
  const commits: SessionCommit[] = []
  let kept = false
  for (const record of r.out.split('\x1e').reverse()) {
    const [selector = '', subject = '', ...authors] = record.trim().split('\x1f')
    const m = COMMIT.exec(subject)
    if (!m) {
      kept = false
      continue
    }
    const at = Number(/@\{(\d+)\}$/.exec(selector)?.[1]) * 1000
    // An amend replaces the commit just made.
    if (m[1] === 'amend' && kept) commits.pop()
    // Reflog times are whole seconds.
    kept = turns.some((t) => at + 999 >= t.start_wall_ms && at <= t.end_wall_ms)
    if (kept) commits.push({ subject: m[2]!.replace(LINK, '').replace(/\s+/g, ' ').trim(), at_ms: at, agent: authors.some((a) => AGENT.test(a.trim())) })
  }
  return { commits: commits.reverse() }
}
