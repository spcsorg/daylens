import type { AgentsAction, AgentsResults } from '../../shared/agents.ts'
import { resumeAgent } from '../resumeAgent.ts'
import { PERSONAL_TEST } from '../testEnv.ts'
import type { ActionHandlers } from './context.ts'

export const agents: ActionHandlers<AgentsAction> = {
  agent_open: async (ctx, a) => {
    if (PERSONAL_TEST) return { ok: false, error: 'test_only' }
    const s = await ctx.query<AgentsResults['agent_resume']>({ q: 'agent_resume', agent: a.agent, session_id: a.session_id }).catch(() => null)
    if (!s) return { ok: false, error: 'agent_gone' }
    const opened = await resumeAgent(a.agent, s.session_id, s.dir)
    return opened === 'opened' ? { ok: true } : { ok: false, error: opened === 'no_folder' ? 'agent_no_folder' : 'agent_not_opened' }
  },
}
