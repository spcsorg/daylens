import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { SessionView } from '../shared/sessions.ts'
import { labels, studyBlock, type StudyPreview, type StudyStatus } from '../shared/study.ts'

type Enrollment = { study: string; receipt: string; since: number; deleting: boolean; blocks: Record<number, string> }
type Inbox = { receipt: string; rows: StudyPreview[] }

export function inventedStudyWorld(home: string, data?: string, shell?: string, socket?: string): boolean {
  const root = path.dirname(home)
  const expected = process.platform === 'win32' ? `\\\\.\\pipe\\daylens-${path.basename(root)}` : path.join(root, 'browser.sock')
  if (!path.basename(root).startsWith('daylens-world-') || socket !== expected) return false
  const canonical = realpathSync(root)
  return [home, data, shell].every((dir, i) => {
    const name = ['home', 'data', 'shell'][i]!
    return dir === path.join(root, name) && existsSync(dir) && realpathSync(dir) === path.join(canonical, name)
  })
}

function replace(file: string, data: Enrollment | Inbox | null) {
  writeFileSync(file + '.tmp', JSON.stringify(data), { mode: 0o600 })
  renameSync(file + '.tmp', file)
}

export function openStudy(dir: string) {
  const file = path.join(dir, 'study.json')
  const inbox = path.join(dir, 'study-inbox.json')
  let account: Enrollment | null | undefined = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : undefined
  let pending: { at: number; row: StudyPreview } | undefined

  function save(next: Enrollment | null) {
    replace(file, next)
    account = next
  }

  function receive(receipt: string): Inbox {
    if (!existsSync(inbox)) return { receipt, rows: [] }
    const data: Inbox = JSON.parse(readFileSync(inbox, 'utf8'))
    if (data.receipt !== receipt) throw new Error('study_receipt')
    return data
  }

  return {
    status(): StudyStatus {
      if (!account) return { phase: account === undefined ? 'new' : 'off' }
      return account.deleting ? { phase: 'deleting' } : { phase: 'on', since: account.since }
    },
    choose(on: boolean, since = Date.now()) {
      pending = undefined
      if (on) {
        if (account) throw new Error('study_active')
        save({ study: randomUUID(), receipt: randomUUID(), since, deleting: false, blocks: {} })
        return
      }
      if (account) {
        save({ ...account, deleting: true })
        receive(account.receipt)
        if (existsSync(inbox)) unlinkSync(inbox)
        if (existsSync(inbox + '.tmp')) unlinkSync(inbox + '.tmp')
      }
      save(null)
    },
    preview(session: SessionView): StudyPreview {
      pending = undefined
      if (!account || account.deleting) throw new Error('study_off')
      const fields = studyBlock(session, account.since)
      if (!fields) throw new Error('study_ineligible')
      const at = session.start_ms
      const block = account.blocks[at] ?? randomUUID()
      const label = receive(account.receipt).rows.find(r => r.block === block)?.label ?? null
      pending = { at, row: { study: account.study, block, ...fields, label } }
      return pending.row
    },
    label(value: string, block = pending?.row.block) {
      const label = labels.find(l => l === value)
      if (!account || account.deleting || !pending || pending.row.block !== block || !label) throw new Error('study_invalid')
      const { at, row } = pending
      if (!account.blocks[at]) save({ ...account, blocks: { ...account.blocks, [at]: row.block } })
      const data = receive(account.receipt)
      data.rows = data.rows.filter(row => row.block !== block)
      data.rows.push({ ...row, label })
      replace(inbox, data)
      pending = undefined
    },
  }
}
