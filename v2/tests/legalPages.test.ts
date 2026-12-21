import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const read = (...p: string[]) => readFileSync(path.join(ROOT, ...p), 'utf8')
const PAGES = [
  { draft: 'enterprise-privacy-policy.md', route: 'work-privacy' },
  { draft: 'terms.md', route: 'terms' },
]
const plain = (s: string) => s.replace(/&rsquo;|’/g, "'").replace(/&ldquo;|&rdquo;/g, '"').replace(/&amp;/g, '&')

test('the work privacy policy and the terms have no blanks left and the site page says what the draft says', () => {
  for (const { draft, route } of PAGES) {
    const md = read('docs', 'drafts', draft)
    assert.deepEqual(md.match(/\[[^\]\n]+\](?!\()/g) ?? [], [], `${draft} still has a blank to fill`)
    const page = read('apps', 'site', 'app', '(launch)', route, 'page.tsx')
    const headings = [...md.matchAll(/^## (.+)$/gm)].map((m) => plain(m[1]!))
    assert.deepEqual([...page.matchAll(/<h2 id="[^"]+">(.+?)<\/h2>/g)].map((m) => plain(m[1]!)), headings, `${route} drifted from ${draft}`)
  }
})

test('the desktop app and the dashboard link the pages the site serves', () => {
  const links = [read('v2', 'app', 'renderer', 'src', 'screens', 'settings', 'AiTab.tsx'), read('v2', 'web', 'app', 'sign-in', 'WorkEmail.tsx')].join('\n')
  for (const { route } of PAGES) {
    assert.ok(existsSync(path.join(ROOT, 'apps', 'site', 'app', '(launch)', route, 'page.tsx')), route)
    assert.ok(links.includes(`https://christian-tonny.dev/daylens/${route}`), `no link to ${route}`)
  }
})
