import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const read = (file: string) => readFileSync(file, 'utf8')
const RUNBOOKS = [...readdirSync(path.join(ROOT, 'docs', 'operations')).filter((f) => f.endsWith('.md')).map((f) => path.join(ROOT, 'docs', 'operations', f)), path.join(ROOT, 'docs', 'billing.md'), path.join(ROOT, 'v2', 'web', 'README.md')]

function markdown(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? markdown(path.join(dir, e.name)) : e.name.endsWith('.md') ? [path.join(dir, e.name)] : []))
}

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (['node_modules', '.next', 'build', 'dist'].includes(e.name) || e.name.startsWith('.git')) return []
    const file = path.join(dir, e.name)
    return e.isDirectory() ? sources(file) : /\.(ts|tsx|cjs|mjs|yml|json|xml)$/.test(e.name) ? [file] : []
  })
}

const slug = (heading: string) => heading.trim().toLowerCase().replace(/[`*]/g, '').replace(/[^\w\- ]/g, '').replaceAll(' ', '-')
const anchors = (file: string) => new Set(read(file).split('\n').flatMap((l) => /^#{1,6}\s+(.*)/.exec(l)?.[1] ?? []).map(slug))

test('every link in the docs points at a file and heading that exist', () => {
  const broken: string[] = []
  for (const file of markdown(path.join(ROOT, 'docs'))) {
    for (const [, link] of read(file).matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^[a-z]+:/.test(link!)) continue
      const [target, anchor] = link!.split('#')
      const resolved = target ? path.resolve(path.dirname(file), target) : file
      if (!existsSync(resolved)) broken.push(`${path.relative(ROOT, file)}: ${link}`)
      else if (anchor && resolved.endsWith('.md') && !anchors(resolved).has(anchor)) broken.push(`${path.relative(ROOT, file)}: ${link}`)
    }
  }
  assert.deepEqual(broken, [])
})

test('every npm script, workflow, artifact, file and variable a runbook names exists in the code', () => {
  const scripts = new Set(['', 'web/'].flatMap((d) => Object.keys(JSON.parse(read(path.join(ROOT, 'v2', d, 'package.json'))).scripts)))
  const workflows = sources(path.join(ROOT, '.github')).map(read)
  const workflowNames = new Set(workflows.map((w) => /^name: (.+)$/m.exec(w)?.[1]))
  const artifacts = new Set(workflows.flatMap((w) => [...w.matchAll(/^\s+name: ([\w-]+)$/gm)].map((m) => m[1])))
  const code = [...sources(path.join(ROOT, 'v2')).map(read), ...workflows].join('\n')
  const missing: string[] = []
  for (const file of RUNBOOKS) {
    const text = read(file)
    const name = path.relative(ROOT, file)
    for (const m of text.matchAll(/npm run ([\w:-]+)|`(db:[\w-]+)/g)) if (!scripts.has((m[1] ?? m[2])!)) missing.push(`${name}: ${m[1] ?? m[2]}`)
    for (const [, workflow] of text.matchAll(/\.github\/workflows\/([\w.-]+\.yml)/g)) if (!existsSync(path.join(ROOT, '.github', 'workflows', workflow!))) missing.push(`${name}: ${workflow}`)
    for (const m of text.matchAll(/[Rr]un \*\*([^*]+)\*\*|successful \*\*([^*]+)\*\* run|\*\*([^*]+)\*\* workflow/g)) {
      const title = (m[1] ?? m[2] ?? m[3])!
      if (!workflowNames.has(title)) missing.push(`${name}: workflow ${title}`)
    }
    for (const m of text.matchAll(/download `([\w-]+)`|`([\w-]+)` workflow artifact/g)) if (!artifacts.has((m[1] ?? m[2])!)) missing.push(`${name}: artifact ${m[1] ?? m[2]}`)
    for (const [, variable] of text.matchAll(/\b((?:DAYLENS|NEXT_PUBLIC|CLERK|ODOO|APPLE|MACOS|CSC|WIN|VITE|BACKUP)_[A-Z0-9_]+)\b/g)) if (!new RegExp(`(?<![A-Z0-9_])${variable}(?![A-Z0-9_])`).test(code)) missing.push(`${name}: ${variable}`)
    for (const [, ref] of text.matchAll(/`([\w.-]+(?:\/[\w.@-]+)+\.?\w*)`/g)) {
      if (!/\.\w+$/.test(ref!) && !/^(v2|docs)\//.test(ref!)) continue
      const bases = [ROOT, path.join(ROOT, 'v2'), path.join(ROOT, 'v2', 'web'), path.dirname(file)]
      if (!bases.some((b) => existsSync(path.join(b, ref!)))) missing.push(`${name}: ${ref}`)
    }
  }
  assert.deepEqual([...new Set(missing)], [])
})

test('session privacy and Chat tools are described consistently', () => {
  for (const file of ['experience', 'product', 'engine']) {
    const lines = read(path.join(ROOT, 'docs', file + '.md')).split('\n')
    assert.deepEqual(lines.filter(line => /nothing said in a session|never what was said|seven reads as their only tools/i.test(line)), [])
  }
})
