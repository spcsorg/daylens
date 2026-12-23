import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { OwnNode } from '../../app/shared/page.ts'
import type { Span } from '../../app/reader/queries.ts'
import { ToolInputError } from '../../retrieval/assistantTools.ts'
import { ownPage } from '../../retrieval/ownPage.ts'

process.env.TZ = 'Etc/GMT+5'
const MIN = 60_000
const at = (day: number, hour: number) => new Date(2026, 9, day, hour).getTime()
const span = (s: number, mins: number, app: string, site: string | null = null): Span => ({ s, e: s + mins * MIN, app_id: `com.example.${app.toLowerCase()}`, app_name: app, title: 'Plan', url: null, site })
// Wed 14 Oct: Notes 30 min from 11:45 PM, so half of it is Thursday's. Thu: YouTube 60, Notes 20.
const spans = [span(at(14, 23) + 45 * MIN, 30, 'Notes'), span(at(15, 9), 60, 'Kestrel', 'youtube.com'), span(at(15, 14), 20, 'Notes')]
const make = (html: string, css = '') => ownPage({ html, css }, spans, '2026-10-14', { end: at(16, 0), last: at(16, 0) }, () => [], new Set())
const say = (n: OwnNode): string => (typeof n === 'string' ? n : 'ms' in n ? `${n.ms / MIN}m` : 'icon' in n ? `(${n.icon.name})` : n.children.map(say).join(''))
const text = (html: string) => make(html).nodes.map(say).join('')

test('the AI writes the page and Daylens fills in every amount', () => {
  assert.equal(text('<p>All of it: <b data-show="time"></b></p>'), 'All of it: 110m')
  assert.equal(text('<div data-each="day"><b data-show="weekday"></b> <i data-show="number"></i> <b data-show="time"></b>. </div>'), 'Wed 14 15m. Thu 15 95m. ')
  assert.equal(text('<ul><li data-each="app" data-top="1"><i data-show="icon"></i><b data-show="name"></b> <b data-show="time"></b> <b data-show="share"></b></li></ul>'), '(YouTube)YouTube 60m 55%')
  assert.equal(text('<div data-each="day"><b data-each="site"><i data-show="name"></i> <i data-show="time"></i></b>;</div>'), ';YouTube 60m;', 'one inside another')
  assert.equal(text('<p data-app="Notes"><b data-show="time"></b> on <b data-show="days"></b></p>'), '50m on 2')
  assert.equal(text('<p data-app="notes" data-site="youtube"><b data-show="time"></b></p>'), '110m')
  assert.equal(text('<i data-each="weekday"><b data-show="name"></b> <b data-show="time"></b>,</i>').startsWith('Monday 0m,Tuesday 0m,Wednesday 15m,Thursday 95m,'), true)
  assert.equal(text('<i data-each="hour"><b data-show="time"></b>,</i>').split(',')[23], '15m')
})

test('each copy carries how it compares with the longest, for its size or shade', () => {
  const [wed, thu] = make('<div class="bar" data-each="day"></div>').nodes as Extract<OwnNode, { tag: string }>[]
  assert.deepEqual(wed!.vars, { '--part': 15 / 95, '--weekday': 3 })
  assert.deepEqual([thu!.class, thu!.vars], ['bar', { '--part': 1, '--weekday': 4 }])
})

test('days in a week are that week’s, and weeks in a month that month’s', () => {
  const s = [span(at(9, 9), 10, 'Notes'), span(at(13, 9), 20, 'Notes')]
  const of = (html: string) => ownPage({ html }, s, '2026-10-08', { end: at(15, 0), last: at(15, 0) }, () => [], new Set()).nodes.map(say).join('')
  assert.equal(of('<div data-each="week">[<i data-each="day"><b data-show="number"></b> <b data-show="time"></b>,</i>]</div>'), '[8 0m,9 10m,10 0m,11 0m,][12 0m,13 20m,14 0m,]')
  assert.equal(of('<div data-each="app"><i data-each="week"><b data-show="time"></b>,</i></div>'), '10m,20m,')
})

test('nothing but plain tags gets through, and what is refused says why', () => {
  for (const html of ['<script>1</script>', '<a href="https://example.com">x</a>', '<img src="x">', '<form></form>', '<meta http-equiv="refresh" content="0">', '<p onclick="x">a</p>', '<p style="color:red">a</p>', '<iframe></iframe>', '<svg></svg>', '<p>a', 'a</p>', '<p', '<!doctype html><p>a</p>', '<p id="x">a</p>', '<br data-show="time">', '<p><span><div>a</div></span></p>', '<table><tr><td>a</td></tr></table>', '<td>a</td>', '<ul>a</ul>', '<li>a</li>', '<i data-each="hour"></i>'.repeat(21)])
    assert.throws(() => make(html), ToolInputError, html)
  for (const css of ['a{background:url(https://example.com)}', '@import "x";', 'a{}</style><script>', 'a{background:u\\72l(x)}', 'a::before{content:"3 hours"}', 'a::before{content:counter(x)}', 'a::before{content:"" "3 hours"}', 'a::before{content/**/:"3 hours"}', 'li{list-style-type:"3 hours "}', '@property --text{syntax:""}', '@keyframes a{}', '@font-face{}']) assert.throws(() => make('<p>a</p>', css), ToolInputError, css)
  assert.throws(() => text('<p>You spent 3 hours writing</p>'), /amount/)
  assert.throws(() => text('<p>You spent <b>3</b>&nbsp;<i>hours</i></p>'), /amount/)
  assert.doesNotThrow(() => make('<p>a</p>', 'p{justify-content:center}p::before{content:""}@media (max-width:1px){}'))
  assert.throws(() => text('<p data-show="time">12</p>'), /empty/)
  assert.throws(() => text('<p data-each="minute"></p>'), /data-each must be/)
  assert.equal(text('<!-- a note --><p>Salt &amp; butter &lt;3</p>'), 'Salt & butter <3')
})

test('the days still to come are in a calendar, with nothing said of their time', () => {
  const { nodes } = ownPage({ html: '<div data-each="day"><b data-show="weekday"></b> <i data-show="number"></i> <b data-show="time"></b><i data-show="share"></i>.</div>' }, spans, '2026-10-14', { end: at(15, 20), last: at(18, 0) }, () => [], new Set())
  assert.equal(nodes.map(say).join(''), 'Wed 14 15m14%.Thu 15 95m86%.Fri 16 .Sat 17 .')
})

test('a design has only Daylens’s colours, which are right in light and dark', () => {
  for (const colour of ['#fff', '#1e3a5f80', 'rgb(0 0 0 / 50%)', 'hsla(210, 50%, 20%, 1)', 'white', 'Black', 'color(srgb 1 1 1)']) assert.throws(() => make('<p>x</p>', `p{background:${colour}}`), /colours of its own/, colour)
  for (const css of ['p{white-space:nowrap;background:color-mix(in srgb,var(--project-1) calc(var(--part)*60%),var(--bg-raised))}', '.black{border:1px solid transparent;color:inherit}']) assert.equal(make('<p>x</p>', css).css, css)
})

test('a site’s addresses are one row under its name', () => {
  const s = [span(at(15, 9), 20, 'Kestrel', 'app.slack.com'), span(at(15, 10), 10, 'Kestrel', 'acme.slack.com'), span(at(15, 11), 5, 'Kestrel', 'youtube.com')]
  const { nodes } = ownPage({ html: '<p data-each="site"><b data-show="name"></b> <b data-show="time"></b>;</p>' }, s, '2026-10-15', { end: at(16, 0), last: at(16, 0) }, () => [], new Set())
  assert.equal(nodes.map(say).join(''), 'Slack 30m;YouTube 5m;')
})

test('the hour the clocks go back counts in full, by hour and by weekday', () => {
  const zone = process.env.TZ
  process.env.TZ = 'America/New_York'
  try {
    const [from, end] = [new Date(2026, 10, 1).getTime(), new Date(2026, 10, 2).getTime()]
    const s = [span(from + 30 * MIN, 240, 'Notes')]
    const of = (each: string) => ownPage({ html: `<p data-each="${each}"><b data-show="time"></b></p>` }, s, '2026-11-01', { end, last: end }, () => [], new Set()).nodes.map(say)
    assert.deepEqual(of('hour').slice(0, 5), ['30m', '120m', '60m', '30m', '0m'])
    assert.equal(of('weekday')[6], '240m')
  } finally {
    process.env.TZ = zone
  }
})

test('a site named in a design is the site its own row is', () => {
  const s = [span(at(15, 9), 10, 'Kestrel', 'google.com'), span(at(15, 10), 50, 'Kestrel', 'mail.google.com'), span(at(15, 11), 20, 'Kestrel', 'app.slack.com'), span(at(15, 12), 5, 'Kestrel', 'acme.slack.com')]
  const of = (site: string) => ownPage({ html: `<p data-site="${site}"><b data-show="time"></b></p>` }, s, '2026-10-15', { end: at(16, 0), last: at(16, 0) }, () => [], new Set()).nodes.map(say).join('')
  assert.deepEqual(['google.com', 'Gmail', 'app.slack.com', 'Slack'].map(of), ['10m', '50m', '25m', '25m'])
})

test('a number at the end of one piece of text is no amount with the next', () => {
  for (const html of ['<h2>December 2026</h2><span>M</span><span>T</span>', '<span>December</span> <b>2026</b><span>M</span>', '<span>Week 49</span><span>Hours by day</span>', '<h2>2026</h2><h3>Hours by day</h3>', '<b>2026</b>']) assert.doesNotThrow(() => make(html), html)
  for (const html of ['<div>3</div><div>hours</div>', '<b>1.5</b><small>h</small>', '<b>40</b>%', '<b>1240</b><small>hours</small>', '<b>1240</b> hours this month', '<b>2026</b><small>hours</small>']) assert.throws(() => make(html), /amount/, html)
})

test('an app or site with no time in the range is nothing, and the AI is told', () => {
  const missing = new Set<string>()
  const { nodes } = ownPage({ html: '<p data-app="Quill"><b data-show="name"></b> <b data-show="time"></b></p><p data-site="example.org"><b data-show="time"></b></p>' }, spans, '2026-10-14', { end: at(16, 0), last: at(16, 0) }, () => [], missing)
  assert.equal(nodes.map(say).join(';'), 'Quill 0m;0m')
  assert.deepEqual([...missing], ['Quill', 'example.org'])
})

test('a name is looked up once, however many times what it is in repeats', () => {
  const reads = (each: string) => {
    let n = 0
    const counted = Array.from({ length: 14 }, (_, d) => Object.defineProperty(span(at(1 + d, 9), 30, 'Kestrel'), 'site', { enumerable: true, get: () => (n++, 'example.org') }))
    ownPage({ html: `<div data-each="${each}"><b data-app="Quill" data-site="nowhere.example" data-show="time"></b></div>` }, counted, '2026-10-01', { end: at(15, 0), last: at(15, 0) }, () => [], new Set())
    return n
  }
  assert.equal(reads('day'), reads('month'))
})
