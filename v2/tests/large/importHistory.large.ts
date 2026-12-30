import assert from 'node:assert/strict'
import { test } from 'node:test'
import { rig, T0 } from '../storage/support.ts'

test('import and recheck 75,000 focus changes', t => {
  const old = rig()
  const r = rig()
  try {
    old.storage.db.exec(`WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n WHERE x<75000)
      INSERT INTO observations(run,seq,boot,platform,source,kind,event_wall_ms,event_mono_us,tz,tz_offset_min,recorded_wall_ms,last_seen_wall_ms,app_id,app_name,title,title_state)
      SELECT 'sample',x,'test','linux','seed','focus',${T0}+x*20000,x*20000000,'UTC',0,${T0}+19000+x*20000,${T0}+19000+x*20000,'example.editor','Editor','Bread order '||x,'ok' FROM n`)
    const start = performance.now()
    const p = r.storage.previewHistory(old.dir)
    const preview = performance.now()
    assert.equal(p.records, 75000)
    r.storage.importHistory(p.token)
    const imported = performance.now()
    assert.equal(r.q('SELECT count(*) AS n FROM intervals')[0]?.n, 75000)
    assert.equal(r.storage.previewHistory(old.dir).records, 0)
    t.diagnostic(`Preview ${Math.round(preview - start)} ms, import ${Math.round(imported - preview)} ms, repeat ${Math.round(performance.now() - imported)} ms`)
  } finally {
    old.close()
    r.close()
  }
})
