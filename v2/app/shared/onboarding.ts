export interface WorkMember {
  memberId: string
  orgId: string
  name: string
  email: string
  role: 'owner' | 'admin' | 'approver' | 'employee'
  orgName: string
}

export type WorkPage = 'directory' | 'timesheets' | 'reports' | 'my-week'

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

export type OnboardingAction = { a: 'drag_helper' } | { a: 'onboarded' } | WorkAction
