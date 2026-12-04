// Org mode's shared pieces: a project tag with its client's colour, and the words for each way the firm can't be reached.
import type { OrgProblem, OrgProject } from '../../../shared/org.ts'

/** A project's name as people say it: the client, then the work; internal projects stand alone. */
export function projectName(p: OrgProject): string {
  return p.client.code === p.client.name || !p.billable ? p.name : `${p.client.name} · ${p.name}`
}

// The three billable clients with the most time in view take the three work colours; the rest are grey.
export function workColors(items: readonly { projectId: string | null; ms: number }[], projects: readonly OrgProject[]): Map<string, string> {
  const byId = new Map(projects.map((p) => [p.id, p]))
  const time = new Map<string, number>()
  for (const x of items) {
    const p = x.projectId ? byId.get(x.projectId) : undefined
    if (!p || !p.billable) continue
    time.set(p.client.id, (time.get(p.client.id) ?? 0) + x.ms)
  }
  const top = [...time].sort((a, b) => b[1] - a[1]).slice(0, 3)
  return new Map(top.map(([id], i) => [id, `var(--work-${i + 1})`]))
}

export function clientColor(p: OrgProject, colors: ReadonlyMap<string, string>): string {
  return colors.get(p.client.id) ?? 'var(--work-other)'
}

/** A project on a block, an hour or a line: the client's swatch and its name. Without one, an outlined "Needs a project". */
export function ProjectTag({ project, colors, onClick }: { project: OrgProject | null; colors: ReadonlyMap<string, string>; onClick?: () => void }) {
  if (!project)
    return onClick ? (
      <button type="button" className="tag unattributed" onClick={onClick}>
        Pick a project
      </button>
    ) : (
      <span className="tag unattributed">Needs a project</span>
    )
  return (
    <span className="tag">
      <span className="swatch" style={{ background: clientColor(project, colors) }} />
      {projectName(project)}
    </span>
  )
}

/** A timesheet's state as a dot and a word. */
export function StatusDot({ status }: { status: 'draft' | 'submitted' | 'approved' | 'rejected' | 'missing' }) {
  const word = { draft: 'Draft', submitted: 'Sent', approved: 'Approved', rejected: 'Sent back', missing: 'Not started' }[status]
  return (
    <span className={`status ${status}`}>
      <span className="status-dot" />
      {word}
    </span>
  )
}

export function orgProblemText(problem: OrgProblem, orgName: string | null): string {
  const org = orgName ?? 'your firm'
  switch (problem) {
    case 'signed_out':
      return `${org} signed this computer out. Sign in again to keep sharing your time.`
    case 'deactivated':
      return `Your account at ${org} was deactivated, so this computer was signed out.`
    case 'not_in_org':
      return 'This account isn’t part of a firm that uses Daylens yet. Ask your IT team, or try another account.'
    case 'offline':
      return `Daylens can’t reach ${org}. What’s recorded stays on this computer and sends when it can.`
    case 'unavailable':
      return `${org}’s server is having trouble. Daylens keeps trying.`
    case 'cancelled':
      return 'Signing in was cancelled before it finished.'
    case 'timed_out':
      return 'Signing in took too long. Try again.'
    default:
      return 'That didn’t work. Try again.'
  }
}
