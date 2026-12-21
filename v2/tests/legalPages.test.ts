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
const plain = (s: string) => s.replace(/&rsquo;|’/g, "'").replace(/&ldquo;|&rdquo;|“|”/g, '"').replace(/&amp;/g, '&').replace(/&#123;/g, '{').replace(/&#125;/g, '}')
const words = (s: string) => plain(s).replace(/https?:\/\/|mailto:/g, '').split(/\s+/).filter((w) => w && !/^[-|]+$/.test(w))
const markdownWords = (md: string) =>
  words(md.split('\n').slice(1).join('\n').replace(/^\*\*Draft for the owner.*$/m, '').replace(/^Last updated: .*$/m, '').replace(/\*\*|`/g, '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/^\s*- /gm, ' ').replace(/^#+ /gm, ' ').replace(/\|/g, ' '))
const pageWords = (page: string) => words(/<article className="lx-prose">([\s\S]*?)<\/article>/.exec(page)![1]!.replace(/<\/?(?:a|strong|code)\b[^>]*>/g, '').replace(/<[^>]+>/g, ' '))

test('the work privacy policy and the terms have no blanks left and the site page says what the draft says', () => {
  for (const { draft, route } of PAGES) {
    const md = read('docs', 'drafts', draft)
    assert.deepEqual(md.match(/\[[^\]\n]+\](?!\()/g) ?? [], [], `${draft} still has a blank to fill`)
    const page = read('apps', 'site', 'app', '(launch)', route, 'page.tsx')
    assert.deepEqual(pageWords(page), markdownWords(md), `${route} drifted from ${draft}`)
    assert.equal(page.match(/<li>/g)?.length ?? 0, md.match(/^\s*- /gm)?.length ?? 0, `${route} lists drifted from ${draft}`)
  }
})

test('the desktop app and the dashboard link the pages the site serves', () => {
  const screens = path.join('v2', 'app', 'renderer', 'src', 'screens')
  const constants = read(screens, 'settings', 'AiTab.tsx')
  const web = read('v2', 'web', 'app', 'sign-in', 'WorkEmail.tsx')
  for (const { route } of PAGES) {
    assert.ok(existsSync(path.join(ROOT, 'apps', 'site', 'app', '(launch)', route, 'page.tsx')), route)
    assert.ok(constants.includes(`'https://christian-tonny.dev/daylens/${route}'`), `AiTab has no ${route} address`)
    assert.ok(web.includes(`href="https://christian-tonny.dev/daylens/${route}"`), `the web sign-in has no link to ${route}`)
  }
  for (const file of [path.join(screens, 'onboarding', 'SignIn.tsx'), path.join(screens, 'settings', 'EnterpriseSettings.tsx')]) {
    const source = read(file)
    assert.ok(source.includes('WORK_PRIVACY_URL') && source.includes('TERMS_URL'), `${file} does not link both pages`)
  }
})
