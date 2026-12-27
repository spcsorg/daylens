export interface WorkMember {
  memberId: string
  orgId: string
  name: string
  email: string
  role: 'owner' | 'admin' | 'approver' | 'employee'
  orgName: string
}

export type WorkPage = 'directory' | 'timesheets' | 'reports' | 'my-week'

export function workServer(url: string, publishableKey: string): URL | null {
  const server = URL.parse(url)
  if (!server || server.username || server.password) return null
  const host = server.hostname
  if (server.protocol === 'https:') {
    // URL.parse validates IPv6 but accepts empty or malformed DNS labels.
    if (host.startsWith('[')) return server
    return host.length <= 253 && host.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) ? server : null
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(host)
  return server.protocol === 'http:' && local && publishableKey.startsWith('pk_test_') ? server : null
}

export function workPages(role?: WorkMember['role']): WorkPage[] {
  if (role === 'admin' || role === 'owner') return ['directory', 'timesheets', 'reports', 'my-week']
  if (role === 'approver') return ['timesheets', 'my-week']
  return role === 'employee' ? ['my-week'] : []
}

export type WorkAction =
  | { a: 'work_send'; email: string }
  | { a: 'work_verify'; code: string }
  | { a: 'work_sign_out' }
  | { a: 'work_open'; page: WorkPage }
  | { a: 'work_welcome'; step: 1 | 2 | 3 }
  | { a: 'work_start' }

// What is left to do in macOS's Accessibility list: turn Daylens on, add it, or remove an old entry first.
export type AllowStep = 'switch' | 'add' | 'replace'

export type OnboardingAction = { a: 'drag_helper' } | { a: 'onboarded' } | WorkAction
