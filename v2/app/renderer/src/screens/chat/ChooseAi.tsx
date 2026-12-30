import { useState } from 'react'
import type { ChatHarness, Harness } from '../../../../shared/chat.ts'
import { act, bridge } from '../../lib/api.ts'
import { Button } from '../../ui/controls.tsx'
import { Icon } from '../../ui/Icon.tsx'
import { useToast } from '../../ui/overlays.tsx'
import { Logo } from './icons.tsx'
import { choose, firstOf, get, loadHarnesses, useChat, acceptFirmClaude } from './store.ts'
import { INSTALL, NAME, needs, problem } from './words.ts'

/** The one button that gets an AI ready: its own sign-in, or where to install it. */
export function Fix({ h, kind = 'secondary', onReady }: { h: Pick<ChatHarness, 'id' | 'state'>; kind?: 'primary' | 'secondary'; onReady?: () => void }) {
  const [busy, setBusy] = useState(false)
  const toast = useToast()
  const id = h.id
  if (id === 'daylens') return null
  const install = id === 'claude' && h.state === 'not_installed' && bridge.platform === 'win32' && import.meta.env.VITE_DAYLENS_ENTERPRISE === '1'
  if (!install && h.state === 'not_installed') return <Button kind={kind} aria-label={`Install ${NAME[h.id]}`} onClick={() => void act({ a: 'open_url', url: INSTALL[id] })}>Install</Button>
  if (!install && h.state !== 'signed_out') return null
  const signIn = async () => {
    setBusy(true)
    const r = await act(install ? { a: 'work_connect_claude' } : { a: 'ai_login', provider: id })
      .catch(() => ({ ok: false as const, error: 'Couldn’t finish setup. Try again.' }))
    setBusy(false)
    if (!r.ok) {
      if (r.error === 'claude_unavailable') return toast({ text: 'Your firm hasn’t chosen Claude Code.', error: true })
      return toast({ text: r.error, error: true })
    }
    await loadHarnesses()
    const account = get().harnesses?.find((x) => x.id === id)?.account
    if (account) toast({ text: `Signed in as ${account}` })
    onReady?.()
  }
  if (install) return <Button kind={kind} loading={busy} onClick={signIn}>Install Claude Code and sign in</Button>
  return <Button kind={kind} loading={busy} aria-label={`Sign in to ${NAME[h.id]}`} onClick={() => void signIn()}>Sign in</Button>
}

/** An AI and what can be done with it; until `h` is known, that it is being looked for. */
export function AiRow({ id, h, chosen = false, onUse }: { id: Harness; h?: ChatHarness; chosen?: boolean; onUse: (h: ChatHarness) => void }) {
  return (
    <div className="chat-card chat-choice" data-chosen={chosen || undefined}>
      <Logo of={id} size={24} />
      <span className="chat-card-text">
        <span className="chat-card-title">{NAME[id]}</span>
        {(h?.state === 'not_isolated' || h?.state === 'failed') && <span className="chat-card-detail">{h.state === 'failed' ? 'It couldn’t start' : problem({ harness: id, state: h.state } as never)}</span>}
      </span>
      {!h ? (
        <span className="chat-choice-mark" role="img" aria-label={`Looking for ${NAME[id]}`}>
          <Icon name="spinner" className="spin" />
        </span>
      ) : chosen ? (
        <span className="chat-choice-mark" role="img" aria-label={`${NAME[id]} is chosen`}>
          <Icon name="check" />
        </span>
      ) : h.state === 'ready' ? (
        <Button aria-label={`Use ${NAME[id]}`} onClick={() => onUse(h)}>Use</Button>
      ) : (
        <Fix h={h} />
      )}
    </div>
  )
}

export function ChooseAi() {
  const { harnesses } = useChat()
  if (harnesses?.every((h) => h.state === 'off')) return <h1 className="chat-hello">{harnesses[0]?.id === 'daylens' ? 'Your firm has turned off Chat.' : 'AI is off in Settings'}</h1>
  if (harnesses?.length === 1) {
    const [only] = harnesses as [ChatHarness]
    if (only.firmOffer) return (
      <div className="chat-choose chat-needs">
        <h1 className="chat-hello">Which Claude account do you want to use?</h1>
        <div className="chat-card chat-account-choice">
          <Logo of="daylens" size={24} />
          <span className="chat-card-text">
            <span className="chat-card-title">Your firm pays</span>
            <span className="chat-card-detail">Your firm’s server passes this chat and relevant activity to Anthropic. Monthly limits apply.</span>
          </span>
          <Button kind="primary" onClick={acceptFirmClaude}>Use firm Claude</Button>
        </div>
        <div className="chat-card chat-account-choice">
          <Logo of="claude" size={24} />
          <span className="chat-card-text">
            <span className="chat-card-title">Your Claude Code account</span>
            <span className="chat-card-detail">Use your own Claude subscription on this computer.</span>
          </span>
          <Fix h={only} />
        </div>
      </div>
    )
    return (
      <div className="chat-choose chat-needs">
        <h1 className="chat-hello">{needs(only)}</h1>
        {only.state === 'signed_out' || only.state === 'not_installed' ? <Fix h={only} kind="primary" /> : <Button onClick={() => void loadHarnesses()}>Try again</Button>}
      </div>
    )
  }
  return (
    <div className="chat-choose">
      <h1 className="chat-hello">Choose an AI</h1>
      {harnesses?.map((h) => <AiRow key={h.id} id={h.id} h={h} onUse={(h) => choose(firstOf(h))} />)}
    </div>
  )
}
