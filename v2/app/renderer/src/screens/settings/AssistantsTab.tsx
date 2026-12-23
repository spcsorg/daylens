// Settings › Assistants: the MCP apps on this computer, each connected in one click; setup for any other app; and
// what assistants read and asked to change.
import { useEffect, useState } from 'react'
import { describeRequest, type RequestState } from '../../../../../storage/assistantRequests.ts'
import type { AssistantApp, AssistantAppState } from '../../../../shared/assistants.ts'
import { act, useQuery } from '../../lib/api.ts'
import { seenAt } from '../../lib/format.ts'
import { Button, CopyButton } from '../../ui/controls.tsx'
import { useToast } from '../../ui/overlays.tsx'
import { AppIcon } from '../../ui/records.tsx'
import { readText } from './copy.ts'
import claudeCode from './brands/claude-code.svg'
import geminiCli from './brands/gemini-cli.svg'
import { Row } from './Row.tsx'

// The app's own icon. Command-line assistants have no app, so they show their maker's published mark on an icon tile.
const ICONS: Record<string, string> = {
  'claude': 'com.anthropic.claudefordesktop',
  'codex': 'com.openai.codex',
  'cursor': 'com.todesktop.230313mzl4w4u92',
  'vscode': 'com.microsoft.VSCode',
  'windsurf': 'com.exafunction.windsurf',
}
const MARKS: Record<string, string> = {
  'claude-code': claudeCode,
  'gemini': geminiCli,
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
  const copy = async () => {
    const r = await act({ a: 'assistant_copy_setup' })
    if (!r.ok) toast({ text: r.error, error: true })
    return r.ok
  }

  const entries = [
    // Older Ask entries named the model. Keep third-party assistants' own names.
    ...(log?.reads ?? []).map((r) => ({ key: `r${r.id}`, at: r.at_wall_ms, who: r.tool === 'ask' || r.tool.startsWith('ask_followup') ? 'Ask Daylens' : r.assistant, text: readText(r) })),
    ...(log?.requests ?? []).map((r) => ({ key: `q${r.id}`, at: r.at_wall_ms, who: r.assistant, text: `Asked to ${describeRequest(r.change).replace(/^./, (c) => c.toLowerCase())} · ${OUTCOME[r.state]}` })),
  ].sort((a, b) => b.at - a.at)

  return (
    <>
      <div className="settings-group">
        <Row label="What assistants read" detail="Can go to the assistant’s own AI service. Daylens can’t take it back." />
        {listError && <Row label="Assistant apps couldn’t be listed" detail={listError} />}
        {apps?.length === 0 && <Row label="No assistant apps found" />}
        {apps?.map((app) => (
          <div className="settings-row" key={app.id}>
            {MARKS[app.id] ? <img className="app-icon" width={28} height={28} src={MARKS[app.id]} alt="" /> : <AppIcon id={ICONS[app.id] ?? null} name={app.name} size={28} />}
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
        <Row label="Another app">
          <CopyButton copy={copy}>Copy setup</CopyButton>
        </Row>
        <Row label="Daylens’s server" detail={busy ? 'Testing…' : (test ?? undefined)}>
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
