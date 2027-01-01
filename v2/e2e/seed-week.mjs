// This week's working days up to yesterday, in Kigali, as Daylens would have recorded them. Invented work.
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { record } from './week-record.mjs'

const dir = process.argv[2]
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Kigali' }).format()
const monday = new Date(today + 'T00:00:00Z')
monday.setUTCDate(monday.getUTCDate() - (monday.getUTCDay() || 7) + 1)
const days = Array.from({ length: 5 }, (_, i) => new Date(+monday + i * 86_400_000).toISOString().slice(0, 10)).filter(day => day < today)
mkdirSync(dir, { recursive: true })
await record(dir, days, ['Lakeside Breweries monthly bookkeeping — Amber envelope.xlsx', 'Piano booking', 'Orchard Hotels payroll checks'])
writeFileSync(join(dir, 'days.json'), JSON.stringify({ monday: monday.toISOString().slice(0, 10), days }))
console.log(days.join(', '))
