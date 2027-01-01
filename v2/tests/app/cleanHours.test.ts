import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cleanHours } from '../../app/main/cleanHours.ts'
import { answerQuestion, type AskFacts } from '../../web/lib/domain/clean-ask.ts'

const clients = [
  { id: 'brook', name: 'Copper Brook', aliases: [], projects: [
    { id: 'tax', name: 'Tax compliance', signals: ['vat'], assigned: true },
    { id: 'accounts', name: 'Annual accounts', signals: ['accounts'], assigned: true },
  ] },
  { id: 'field', name: 'Cedar Field', aliases: [], projects: [
    { id: 'audit', name: 'Annual audit', signals: ['audit'], assigned: true },
  ] },
]

const date = '2030-12-17'
const at = (time: string) => Date.parse(`${date}T${time}+02:00`)
function window(from: string, to: string, app: string, title: string, hidden = false) {
  return { startMs: at(from), endMs: at(to), app_id: app + '.exe', app_name: app,
    title, site: null, url: null, private: hidden }
}

const raw = [
  window('08:00', '08:02', 'outlook', 'Copper Brook • VAT return • November'),
  window('08:02', '08:34', 'excel', 'Copper Brook • November VAT return.xlsx'),
  window('08:34', '08:44', 'msedge', 'Copper Brook • VAT return portal'),
  window('08:44', '08:55', 'excel', 'Copper Brook • VAT return • invoices'),
  window('08:55', '09:04', 'outlook', 'WhatsApp • Copper Brook VAT return'),
  window('09:04', '09:34', 'ms-teams', 'Cedar Field • audit planning'),
  window('09:34', '09:44', 'winword', 'Cedar Field • audit plan.docx'),
  window('09:44', '09:46', 'outlook', 'Cedar Field • audit planning'),
  window('12:15', '12:15:08', 'msedge', 'New tab'),
  window('13:00', '13:22', 'excel', 'Copper Brook • annual accounts'),
  window('13:22', '13:30', 'outlook', 'Copper Brook • annual accounts'),
  window('13:30', '13:50', 'msedge', 'Copper Brook • annual accounts • online banking'),
  window('14:00', '14:27', 'winword', 'Cedar Field • audit plan'),
  window('14:27', '14:36', 'ms-teams', 'Cedar Field • audit planning'),
  window('14:36', '14:38', 'msedge', 'Gmail • Cedar Field audit plan'),
  window('14:38', '15:00', 'excel', 'Copper Brook • client work'),
  window('15:00', '15:25', 'ms-teams', 'Copper Brook • annual accounts', true),
]
const blocks = cleanHours(raw, clients, [], 'Africa/Kigali')

test('a director’s day: no guesses counted as projects, private time or titles', () => {
  assert.deepEqual(blocks.map(b => [b.project?.id, b.durationSeconds / 60]), [
    ['tax', 55], ['audit', 42], ['accounts', 30], ['audit', 36], [undefined, 22],
  ])
  assert.equal(blocks.at(-1)?.suggestions.length, 2)
  assert.doesNotMatch(JSON.stringify(blocks), /whatsapp|gmail|banking|xlsx|docx|•|portal/i)
  assert.deepEqual(blocks[0]?.apps.map(a => [a.name, a.seconds / 60]), [['Excel', 43], ['Edge', 10], ['Outlook', 2]])
  const revised = cleanHours([...raw, window('08:05', '08:06', 'excel', 'Hidden', true)], clients, [], 'Africa/Kigali')
  assert.ok(revised.every(b => b.endMs <= at('08:05') || b.startMs >= at('08:06')))
  if (process.env.CLEAN_EXAMPLE) console.log(JSON.stringify({ raw, blocks }))
})

test('ten questions use the actual blocks or the scoped directory, not the raw windows', () => {
  const facts: AskFacts = {
    today: date, viewerId: 'd', scope: 'team',
    people: [
      { id: 'd', name: 'Dara', team: 'Advisory', installed: true, weekStatus: 'submitted' },
      { id: 't', name: 'Teo', team: 'Advisory', installed: false, weekStatus: 'missing' },
    ],
    pending: [{ label: 'Review a week', href: '/timesheets' }],
    work: blocks.map(b => ({ personId: 'd', client: b.client.name, project: b.project?.name ?? null,
      task: b.title, date, seconds: b.durationSeconds, href: '/reports?date=' + date })),
  }
  facts.work.push({ ...facts.work[0]!, date: '2030-11-17', seconds: 1800, href: '/reports?date=2030-11-17' })
  const cases: [string, RegExp][] = [
    ['Who has Daylens installed?', /Dara \(installed\)/],
    ['Who hasn’t installed Daylens?', /Teo \(not installed\)/],
    ['Whose week is still missing?', /Teo \(missing\)/],
    ['What is waiting for me?', /1 pending item/],
    ['How many hours in December?', /^3h 5m /],
    ['How much time did Advisory spend on Copper Brook in December?', /^1h 47m /],
    ['What did Advisory do for Cedar Field in December?', /Audit planning: 1h 18m/],
    ['Who worked on Annual accounts in December?', /^Dara \(30m/],
    ['How many hours did I log on Tax compliance in December?', /^55m /],
    ['Which clients take more time than last month, and why?', /Copper Brook \+1h 17m/],
  ]
  for (const [question, expected] of cases) {
    const result = answerQuestion(question, facts)
    assert.match(result.answer, expected, question)
    assert.ok(result.sources[0]?.href.startsWith('/'))
    if (process.env.CLEAN_EXAMPLE) console.log(JSON.stringify({ question, result }))
  }
})
