// The ways back to personal Daylens on the same computer: from the sign-in page, and from the person's menu.
import { expect, test } from '@playwright/test'
import { once } from 'node:events'
import { rmSync } from 'node:fs'
import { launch, sized, takeErrors, type Daylens } from './daylens.ts'
import { handed, installOther, recordedLast } from './otherDaylens.ts'
import { attach, fakeServices, returning, signIn } from './work.ts'

test.skip(process.env.VITE_DAYLENS_ENTERPRISE !== '1' || !!process.env.DAYLENS_E2E_APP, 'Enterprise source build only')
test.skip(process.platform === 'win32', 'The stand-in for the other app is a shell script')

const start = async () => {
  const d = await launch({}, (w) => {
    returning({ sawFirm: true })(w)
    installOther(w, 'personal')
  })
  await fakeServices(d)
  await sized(d, { width: 1280, height: 680 })
  return d
}

async function leaves(d: Daylens, press: () => Promise<void>, recorded: string | undefined) {
  try {
    expect(takeErrors(d)).toEqual([])
    const exited = once(d.app.process(), 'exit')
    await press().catch(() => {})
    await exited
    expect(handed(d.world).open).toBe('personal')
    expect(recordedLast(d.world)).toBe(recorded)
  } finally {
    await d.app.close().catch(() => {})
    rmSync(d.world.root, { recursive: true, force: true, maxRetries: 10 })
  }
}

test('someone who hasn’t signed in can go back, and nothing was recorded', async () => {
  const d = await start()
  const back = d.window.getByRole('button', { name: 'Open personal Daylens' })
  await expect(back).toBeVisible()
  await attach(d, 'back-from-sign-in')
  await leaves(d, () => back.click(), undefined)
})

test('the person’s menu goes back too', async () => {
  const d = await start()
  await signIn(d)
  await d.window.getByRole('navigation').getByRole('button', { name: /, account$/ }).click()
  const back = d.window.getByRole('menuitem', { name: 'Open personal Daylens' })
  await expect(back).toBeVisible()
  await attach(d, 'back-from-menu')
  await leaves(d, () => back.click(), 'enterprise')
})
