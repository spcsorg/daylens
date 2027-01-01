// What an agent session committed: the commits made in its project folder's checkout during its turns, from the
// checkout's HEAD reflog, which records each commit made there and when, whatever the branch. A rebase, merge or reset
// records no commit, so work that came in from another branch is never the session's. Read when the Agents screen asks
// and never stored.
import { execFile } from 'node:child_process'
import { access } from 'node:fs/promises'
import { devNull } from 'node:os'

export interface SessionCommit {
  // Its subject, with links removed.
  subject: string
  at_ms: number
  // Made by a coding agent or a bot: its author is one, or names one as a co-author.
  agent: boolean
}

export type Shipped = { commits: SessionCommit[] } | { unavailable: 'git' | 'folder' | 'unreadable' }

const AGENT = /\[bot\]|^(claude|codex)\b|noreply@anthropic\.com/i
const LINK = /\b[a-z][\w+.-]*:\/\/\S+/gi
const COMMIT = /^(?:commit(?: \((initial|amend|cherry-pick)\))?|cherry-pick|revert): (.*)$/
// One entry to a line: the reflog's time, its subject, the author and any co-authors, split by NUL, which no commit holds.
const FORMAT = '%gd%x00%gs%x00%an <%ae>%x00%(trailers:key=Co-authored-by,valueonly,unfold,separator=%x00)'

// /usr/bin/git on a Mac without the developer tools asks to install them instead of running.
let tools = process.platform !== 'darwin'
const hasTools = () => new Promise<boolean>((resolve) => execFile('/usr/bin/xcode-select', ['-p'], (err) => resolve(!err)))

/**
 * A read that writes nothing and runs nothing the folder's own config names: no hooks, pager, signature check
 * (gpg.program), file monitor, optional locks, or fetch of missing objects over any transport (core.sshCommand). The
 * app's own GIT_ variables are dropped, so they can't point the read anywhere else.
 */
function log(dir: string): Promise<{ out: string } | { code?: string | number; killed?: boolean; stderr: string }> {
  const args = ['-C', dir, '-c', 'core.fsmonitor=false', '-c', `core.hooksPath=${devNull}`, '-c', 'protocol.allow=never', '--no-pager', 'log', '--no-show-signature', '-g', '--date=unix', '-n', '500', `--format=${FORMAT}`, 'HEAD', '--']
  const env: NodeJS.ProcessEnv = { ...process.env }
  for (const key of Object.keys(env)) if (key.startsWith('GIT_')) delete env[key]
  Object.assign(env, { GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' })
  return new Promise((resolve) =>
    execFile('git', args, { env, timeout: 5000, maxBuffer: 4 << 20, windowsHide: true }, (err, out, stderr) =>
      resolve(err ? { code: (err as NodeJS.ErrnoException).code, killed: err.killed, stderr } : { out }),
    ),
  )
}

export async function sessionCommits(dir: string | null, turns: readonly { start_wall_ms: number; end_wall_ms: number }[]): Promise<Shipped> {
  if (dir === null) return { commits: [] }
  if (!(await access(dir).then(() => true, () => false))) return { unavailable: 'folder' }
  if (!tools && !(tools = await hasTools())) return { unavailable: 'git' }
  const r = await log(dir)
  if (!('out' in r)) {
    if (r.code === 'ENOENT') return { unavailable: 'git' }
    // Not a repository, or one with no commits yet.
    if (!r.killed && /not a git repository|bad revision 'HEAD'/.test(r.stderr)) return { commits: [] }
    return { unavailable: 'unreadable' }
  }
  const commits: SessionCommit[] = []
  let kept = false
  for (const line of r.out.split('\n').reverse()) {
    const [selector = '', subject = '', ...authors] = line.split('\0')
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
