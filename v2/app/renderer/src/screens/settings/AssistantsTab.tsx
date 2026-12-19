// Settings › Assistants: the MCP apps on this computer, each connected in one click; setup for any other app; and
// what assistants read and asked to change.
import { memo, useEffect, useState, type MouseEvent } from 'react'
import { describeRequest, quoted, type RequestState } from '../../../../../storage/assistantRequests.ts'
import type { AssistantApp, AssistantAppState, ReadEntry } from '../../../../shared/assistants.ts'
import { act, useQuery } from '../../lib/api.ts'
import { dateKey, plainDay, rangeTitle, seenAt, span } from '../../lib/format.ts'
import { Button } from '../../ui/controls.tsx'
import { Icon } from '../../ui/Icon.tsx'
import { pulse } from '../../ui/motion.ts'
import { useToast } from '../../ui/overlays.tsx'
import { AppIcon } from '../../ui/records.tsx'
import { Row } from './Row.tsx'

// The app's own icon; command-line assistants show the terminal they run in.
const ICONS: Record<string, string> = {
  'claude': 'com.anthropic.claudefordesktop',
  'claude-code': 'com.apple.Terminal',
  'codex': 'com.openai.codex',
  'cursor': 'com.todesktop.230313mzl4w4u92',
  'vscode': 'com.microsoft.VSCode',
  'windsurf': 'com.exafunction.windsurf',
  'gemini': 'com.apple.Terminal',
}

const STATE: Record<AssistantAppState, string> = {
  connected: 'Connected',
  not_connected: 'Not connected',
  other_server: 'Starts another Daylens server',
  unreadable: 'Its settings file can’t be read, so Daylens leaves it alone',
}

const OUTCOME: Record<RequestState, string> = {
  pending: 'waiting for you',
  running: 'running',
  done: 'done',
  declined: 'you said no',
  failed: 'failed',
  expired: 'lapsed',
}

function days(r: ReadEntry): string {
  const from = dateKey(new Date(r.from_wall_ms))
  const to = dateKey(new Date(r.to_wall_ms - 1))
  return from === to ? plainDay(from) : rangeTitle(from, to)
}

function readText(r: ReadEntry): string {
  switch (r.tool) {
    case 'search':
      return `Searched for ${quoted(r.query ?? '')}`
    case 'ask_followup_questions':
      return `Sent your earlier questions to make sense of ${quoted(r.query ?? '')}`
    case 'ask_followup':
      return `Sent your earlier questions and answers to make sense of ${quoted(r.query ?? '')}`
    case 'get_hour':
      return `Read ${plainDay(dateKey(new Date(r.from_wall_ms)))}, ${span(r.from_wall_ms, r.to_wall_ms)}`
    case 'get_agent_work':
      return `Read agent work, ${days(r)}`
    case 'get_apps':
      return `Read time per app, ${days(r)}`
    case 'get_status':
      return 'Read recording status'
    default:
      return `Read ${days(r)}`
  }
}

// Rendered again only when `copied` changes: an icon rendered again redraws its paths, which would restart the check.
const CopyIcon = memo(function CopyIcon({ copied }: { copied: boolean }) {
  return (
    <span className="icon-swap" aria-hidden="true">
      <Icon name="copy" data-on={!copied} />
      <Icon name="check" className="icon-check" data-on={copied} />
    </span>
  )
})

export function AssistantsTab() {
  const [apps, setApps] = useState<AssistantApp[] | null>(null)
  const [listError, setListError] = useState<string | null>(null)
  const [test, setTest] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // Reads don't announce a change, so the log refreshes with new activity while the tab is open.
  const { data: log, error: logError } = useQuery({ q: 'assistant_log' }, { live: true })
  const toast = useToast()

  useEffect(() => {
    void act({ a: 'assistant_apps' }).then((r) => (r.ok ? setApps(r.result as AssistantApp[]) : setListError(r.error)))
  }, [])

  const toggle = async (app: AssistantApp) => {
    const on = app.state !== 'connected'
    const r = await act({ a: 'assistant_connect', id: app.id, on })
    if (!r.ok) return toast({ text: `Couldn’t ${on ? 'connect' : 'disconnect'} ${app.name}: ${r.error}`, error: true })
    setApps(r.result as AssistantApp[])
    toast({ text: on ? `Connected. Restart ${app.name} to use Daylens.` : `Disconnected from ${app.name}.` })
  }
  const runTest = async () => {
    setBusy(true)
    const r = await act({ a: 'assistant_test' })
    setBusy(false)
    setTest(r.ok ? `Works. Assistants can use ${(r.result as string[]).length} tools.` : `Didn’t start: ${r.error}`)
  }
  // Copied: the button pulses and its icon turns into a check for a moment; screen readers hear "Copied".
  const [copies, setCopies] = useState(0)
  const [copied, setCopied] = useState(false)
  const [said, setSaid] = useState('')
  useEffect(() => {
    if (!copies) return
    // The status was just cleared, so setting it again is heard again on every copy.
    const say = setTimeout(() => setSaid('Copied'), 100)
    const done = setTimeout(() => {
      setCopied(false)
      setSaid('')
    }, 1600)
    return () => {
      clearTimeout(say)
      clearTimeout(done)
    }
  }, [copies])
  const copy = async (e: MouseEvent<HTMLButtonElement>) => {
    const button = e.currentTarget
    const r = await act({ a: 'assistant_copy_setup' })
    if (!r.ok) return toast({ text: r.error, error: true })
    pulse(button)
    setCopied(true)
    setSaid('')
    setCopies((n) => n + 1)
  }

  const entries = [
    // Older Ask entries named the model. Keep third-party assistants' own names.
    ...(log?.reads ?? []).map((r) => ({ key: `r${r.id}`, at: r.at_wall_ms, who: r.tool === 'ask' || r.tool.startsWith('ask_followup') ? 'Ask Daylens' : r.assistant, text: readText(r) })),
    ...(log?.requests ?? []).map((r) => ({ key: `q${r.id}`, at: r.at_wall_ms, who: r.assistant, text: `Asked to ${describeRequest(r.change).replace(/^./, (c) => c.toLowerCase())} · ${OUTCOME[r.state]}` })),
  ].sort((a, b) => b.at - a.at)

  return (
    <>
      <div className="settings-group">
        <Row label="What assistants keep" detail="An assistant reads your days through a server on this computer. What it reads can go to its own AI service, under its own terms, and Daylens can’t take it back." />
        {listError && <Row label="Assistant apps couldn’t be listed" detail={listError} />}
        {apps?.length === 0 && <Row label="No assistant apps found" detail="Claude, Claude Code, Codex, Cursor, VS Code, Windsurf and Gemini CLI connect here once installed." />}
        {apps?.map((app) => (
          <div className="settings-row" key={app.id}>
            <AppIcon id={ICONS[app.id] ?? null} name={app.name} size={28} />
            <div className="settings-row-text">
              <span className="settings-row-label">{app.name}</span>
              <span className="settings-row-detail">{STATE[app.state]}</span>
            </div>
            {app.state !== 'unreadable' && (
              <Button kind={app.state === 'connected' ? 'quiet' : 'secondary'} onClick={() => void toggle(app)}>
                {app.state === 'connected' ? 'Disconnect' : 'Connect'}
              </Button>
            )}
          </div>
        ))}
        <Row label="Another app" detail="Copy the setup and paste it into the app’s MCP settings.">
          <Button onClick={(e) => void copy(e)}>
            <CopyIcon copied={copied} />
            Copy setup
          </Button>
          <span className="visually-hidden" role="status">
            {said}
          </span>
        </Row>
        <Row label="Daylens’s server" detail={busy ? 'Testing…' : (test ?? 'Test starts it the way an assistant does.')}>
          <Button onClick={() => void runTest()} loading={busy}>
            Test
          </Button>
        </Row>
      </div>
      {logError && <Row label="What assistants read couldn’t be loaded" detail={logError} />}
      {entries.length > 0 && (
        <div>
          <h2 className="settings-heading">Recent</h2>
          <div className="settings-card">
            {entries.slice(0, 50).map((e) => (
              <Row key={e.key} label={e.text} detail={`${e.who} · ${seenAt(e.at)}`} />
            ))}
          </div>
        </div>
      )}
    </>
  )
}
