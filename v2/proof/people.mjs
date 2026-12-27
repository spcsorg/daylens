import pg from 'pg'
import { writeFileSync } from 'node:fs'
import path from 'node:path'
const db = new pg.Client({ connectionString: process.env.DATABASE_URL }); await db.connect()
const { rows: [staff] } = await db.query("select id, email, name, org_id from members where role = 'employee' and status = 'active' order by email limit 1")
await db.query("update members set clerk_subject = 'user_staff' where id = $1", [staff.id])
await db.end()
writeFileSync(path.join(process.env.PROOF_DIR, 'people.json'), JSON.stringify({ staff: { sub: 'user_staff', ...staff }, outside: { sub: 'user_outside', email: 'someone@elsewhere.test' } }))
console.log('signing in as', staff.name)
