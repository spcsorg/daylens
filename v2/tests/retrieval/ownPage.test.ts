import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { OwnNode } from '../../app/shared/page.ts'
import type { Span } from '../../app/reader/queries.ts'
import { ownPage } from '../../retrieval/ownPage.ts'

process.env.TZ = 'Etc/GMT+5'
const MIN = 60_000
const at = (day: number, hour: number) => new Date(2026, 9, day, hour).getTime()
const span = (s: number, mins: number, app: string, site: string | null = null): Span => ({ s, e: s + mins * MIN, app_id: `com.example.${app.toLowerCase()}`, app_name: app, title: 'Plan', url: null, site })
// Wed 14 Oct: Notes 30 min from 11:45 PM, so half of it is Thursday's. Thu: YouTube 60, Notes 20.
const spans = [span(at(14, 23) + 45 * MIN, 30, 'Notes'), span(at(15, 9), 60, 'Kestrel', 'youtube.com'), span(at(15, 14), 20, 'Notes')]
const make = (html: string, css = '') => ownPage({ html, css }, spans, '2026-10-14', at(16, 0), () => [])
const say = (n: OwnNode): string => (typeof n === 'string' ? n : 'ms' in n ? `${n.ms / MIN}m` : 'icon' in n ? `(${n.icon.name})` : n.children.map(say).join(''))
const text = (html: string) => make(html).nodes.map(say).join('')

test('the AI writes the page and Daylens fills in every amount', () => {
  assert.equal(text('<p>All of it: <b data-show="time"></b></p>'), 'All of it: 110m')
  assert.equal(text('<div data-each="day"><b data-show="weekday"></b> <i data-show="number"></i> <b data-show="time"></b>. </div>'), 'Wed 14 15m. Thu 15 95m. ')
  assert.equal(text('<li data-each="app" data-top="1"><i data-show="icon"></i><b data-show="name"></b> <b data-show="time"></b> <b data-show="share"></b></li>'), '(YouTube)YouTube 60m 55%')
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

test('nothing but plain tags gets through, and what is refused says why', () => {
  for (const html of ['<script>1</script>', '<a href="https://example.com">x</a>', '<img src="x">', '<form></form>', '<meta http-equiv="refresh" content="0">', '<p onclick="x">a</p>', '<p style="color:red">a</p>', '<iframe></iframe>', '<svg></svg>', '<p>a', 'a</p>', '<p', '<!doctype html><p>a</p>', '<p id="x">a</p>'])
    assert.throws(() => make(html), /html/, html)
  for (const css of ['a{background:url(https://example.com)}', '@import "x";', 'a{}</style><script>', 'a{background:u\\72l(x)}', 'a::before{content:"3 hours"}', 'a::before{content:counter(x)}']) assert.throws(() => make('<p>a</p>', css), /css/, css)
  assert.throws(() => text('<p>You spent 3 hours writing</p>'), /amount/)
  assert.throws(() => text('<p>You spent <b>3</b>&nbsp;<i>hours</i></p>'), /amount/)
  assert.doesNotThrow(() => make('<p>a</p>', 'p{justify-content:center}p::before{content:""}'))
  assert.throws(() => text('<p data-show="time">12</p>'), /empty/)
  assert.throws(() => text('<p data-each="minute"></p>'), /data-each must be/)
  assert.throws(() => text('<p data-app="Quill"></p>'), /Quill/)
  assert.equal(text('<!-- a note --><p>Salt &amp; butter &lt;3</p>'), 'Salt & butter <3')
})
