export interface WorkMember {
  memberId: string
  orgId: string
  name: string
  email: string
  role: 'owner' | 'admin' | 'approver' | 'employee'
  orgName: string
}

export type WorkAction = { a: 'work_send'; email: string } | { a: 'work_verify'; code: string } | { a: 'work_sign_out' }

export type OnboardingAction = { a: 'drag_helper' } | { a: 'onboarded' } | WorkAction
