import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, appendFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { connect } from '../lib/db/client.ts'
import { getMyWeek, saveMyWeek } from '../lib/data/my-week.ts'
import { myFolders } from '../lib/data/folders.ts'
import { desktopSync } from '../lib/desktop-sync.ts'
import { ORG } from '../lib/domain/firm.ts'

assert.equal(process.env.DATABASE_URL, 'postgres://fixture@127.0.0.1:55437/daylens_role_fixture')
assert.equal(process.env.DAYLENS_DEV_SIGN_IN, '1')
assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted')
assert(!process.env.CLERK_SECRET_KEY && !process.env.INSTALLER_BUCKET)
const { pool } = connect(process.env.DATABASE_URL)
assert.deepEqual((await pool.query('select domains from orgs')).rows, [{ domains: [ORG.domain] }])
const { rows: [person] } = await pool.query(`select m.id as "memberId", m.org_id as "orgId", m.name, m.email, m.role, o.name as "orgName"
  from members m join orgs o on m.org_id = o.id where m.name = 'Grace Mukamana' and not m.support`)
assert.equal(person.role, 'employee')
assert(person.email.endsWith('@' + ORG.domain))
mkdirSync('proof', { recursive: true })
const note = line => appendFileSync(join('proof', 'checks.txt'), line + '\n')
for (const [start, count] of [['2027-01-11', 5], ['2027-01-04', 4]]) {
  const initial = await getMyWeek(person, start)
  assert(!initial.id && !initial.lines.length)
  let rawTitle = false
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1:3258')
    const route = url.pathname
    const reply = data => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(data))
    try {
      const parts = []
      for await (const piece of req) parts.push(piece)
      const text = Buffer.concat(parts).toString()
      const body = text ? JSON.parse(text) : undefined
      if (route === '/api/desktop/sync') {
        if (body) {
          rawTitle ||= /amber envelope|\.xlsx|piano booking/i.test(text)
          note(`${start} ${body.platform}: ${body.blocks.length} blocks, ${body.blocks.filter(x => x.deleted).length} deletions`)
        }
        return reply(await desktopSync(person, body))
      }
      if (route === '/api/desktop/firm') return reply({ pages: ['my-week'], waiting: 0, chat: false, ai: null, me: null, timeZone: null })
      if (route === '/api/desktop/firm/folders') return reply({ data: await myFolders(person, body) })
      if (route === '/api/desktop/firm/my-week') {
        if (body) assert.equal(body.weekStart, start)
        const data = body ? await saveMyWeek(person, body) : await getMyWeek(person, url.searchParams.get('date') || start)
        return reply({ data })
      }
      res.writeHead(404).end()
    } catch (error) {
      note(`Fixture request failed: ${route} ${error.name}`)
      res.writeHead(503).end()
    }
  })
  server.listen(3258, '127.0.0.1')
  await once(server, 'listening')
  const child = spawn(process.execPath, ['../e2e/week-walk.mjs', start], {
    env: { ...process.env, PRACTICE_MEMBER: JSON.stringify(person) }, stdio: 'inherit',
  })
  const [code] = await once(child, 'exit')
  server.close()
  await once(server, 'close')
  const week = await getMyWeek(person, start)
  const totals = week.tracked.map(d => d.seconds)
  const checks = (await pool.query('select action from audit_log where target = $1 order by at', ['timesheet:' + week.id])).rows
  note(`${start}: ${week.status}; recorded seconds ${totals.join(', ')}; final hours ${week.lines.map(l => l.hours).join(', ')}; raw title in upload: ${rawTitle}; ${checks.map(x => x.action).join(', ')}`)
  if (code !== 0 || rawTitle || week.status !== 'approved' || totals.filter(Boolean).length !== count ||
      (count === 4 && totals[0]) || !checks.some(a => a.action === 'timesheet.rejected')) process.exitCode = 1
}
await pool.end()
