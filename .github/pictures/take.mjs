import { execFileSync } from 'node:child_process'
import { readFileSync, rmSync } from 'node:fs'
import { chromium } from 'playwright-core'
const OUT = process.env.OUT + '/', TMP = '/tmp/raw/'
const V = {
  old: { url: 'http://127.0.0.1:3918', db: process.env.OLD_DB, dir: process.env.GITHUB_WORKSPACE + '/old/v2/web' },
  now: { url: 'http://127.0.0.1:3917', db: process.env.NEW_DB, dir: process.env.GITHUB_WORKSPACE + '/new/v2/web' },
}
const sql = (v, q) => execFileSync('psql', [V[v].db, '-X', '-At', '-v', 'ON_ERROR_STOP=1', '-c', q]).toString().trim()
const both = (q) => { sql('old', q); sql('now', q) }
const b = await chromium.launch({ channel: 'chrome' })
let failed = 0
async function part(name, fn) { try { await fn() } catch (e) { failed++; console.log('STOPPED', name, String(e).slice(0, 900)) } }
const HIDE = 'nextjs-portal{display:none!important}*,*::before,*::after{transition:none!important}'

const ctx = {}
async function as(v, name, fresh) {
  const k = v + name; if (ctx[k] && !fresh) return ctx[k]
  const c = await b.newContext({ viewport: { width: 1280, height: 800 }, locale: 'en-GB', timezoneId: 'Africa/Kigali' }), p = await c.newPage(); p.setDefaultTimeout(45000)
  p.on('pageerror', (e) => console.log(v, name, 'PAGE ERROR', e.message.slice(0, 300)))
  p.on('response', (r) => { if (r.status() >= 400) console.log(v, name, r.status(), new URL(r.url()).pathname) })
  await p.goto(V[v].url + '/sign-in'); await p.getByText(name, { exact: true }).first().click(); await p.waitForURL((u) => !/sign-in/.test(u.pathname))
  return (ctx[k] = p)
}

for (const width of [390,1280]) for(const scheme of ['light','dark']) {
const pics=[]
for(const v of ['old','now']){
const p=await as(v,'Paul Mwangi')
await p.setViewportSize({width,height:850})
await p.emulateMedia({colorScheme:scheme})
await p.goto(V[v].url+'/reports')
await p.addStyleTag({content:HIDE})
const ask=p.getByRole('link',{name:'Ask Intelligence'})
await ask.waitFor(); await p.evaluate(()=>document.fonts.ready)
const box=await ask.boundingBox(), header=p.locator('.report-body .header')
const peers=await header.locator('.btn.small').evaluateAll(a=>a.map(x=>x.getBoundingClientRect().height))
console.log(width,scheme,v,box,peers)
if(box.height!==(width===390&&v==='now'?40:30)||!peers.length||width===390&&!peers.includes(40)) throw Error('height')
pics.push(await header.screenshot({animations:'disabled'}))
}
const sheet=await b.newPage({viewport:{width,height:240}})
await sheet.setContent('<style>body{margin:0;background:#273444;color:white;font:14px system-ui}div{padding:8px 16px}img{display:block;width:100%}</style>'+pics.map((x,i)=>'<div>'+(i?'After':'Before')+' · '+width+'px · '+scheme+'</div><img src="data:image/png;base64,'+x.toString('base64')+'">').join(''))
await sheet.screenshot({path:OUT+width+'-'+scheme+'.png',fullPage:true})
}
await b.close()
