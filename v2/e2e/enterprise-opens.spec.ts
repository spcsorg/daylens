// A firm's Daylens opens on the day already on this computer, and asks the server about the sign-in behind it.
import { expect, test } from '@playwright/test'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ShellState } from '../app/shared/types.ts'
import { close, launch, open, sized, takeErrors, type Daylens } from './daylens.ts'
import { member } from './member.ts'
import { openAccount, signedIn } from './work.ts'

test.skip(process.env.VITE_DAYLENS_ENTERPRISE !== '1' || !!process.env.DAYLENS_E2E_APP, 'Enterprise source build only')

const entry = fileURLToPath(new URL('./saved-sign-in.ts', import.meta.url))
const start = (server: string, ms: number, known = true) => launch({}, (w) => {
  signedIn(known)(w)
  Object.assign(w.env, { DAYLENS_TEST_SERVER: server, DAYLENS_TEST_SERVER_MS: String(ms) })
}, [entry])
const shell = (d: Daylens) => d.window.evaluate(() => (window as unknown as { daylens: { shell(): Promise<ShellState> } }).daylens.shell())
const day = (d: Daylens) => d.window.locator('.session').first()

test('the day opens before a slow server has answered, then the person’s details and sync follow', async () => {
  const took: Record<string, number> = {}
  for (const known of [false, true]) {
    const d = await start('member', 2000, known)
    try {
      await expect(day(d)).toBeVisible()
      took[known ? 'after' : 'before'] = Math.round(await d.window.evaluate(() => performance.now()))
      if (known) {
        const { workAccount, capture } = await shell(d)
        expect(workAccount).toEqual({ member: { ...member, email: '' } })
        expect(capture).not.toBe('stopped')
      }
      await expect.poll(async () => (await shell(d)).workAccount, { timeout: 45_000 }).toMatchObject({ member, sync: { state: 'synced' } })
      expect(takeErrors(d)).toEqual([])
    } finally {
      await close(d)
    }
  }
  console.log('DAYLENS_ENTERPRISE_OPENS ' + JSON.stringify(took))
  expect(took.after).toBeLessThan(took.before!)
})

for (const [server, when, reason, words] of [
  ['removed', 'someone the firm removed is signed out once the server says so', 'removed', 'Your access to Daylens was removed.'],
  ['leaves', 'someone the firm removes while Daylens is open is signed out at the next sync', 'removed', 'Your access to Daylens was removed.'],
  ['other', 'a sign-in that is now someone else’s is erased, and never opens as them', 'denied', 'Sign in again to continue.'],
] as const) test(when + ', and told why', async () => {
  const d = await start(server, 1500)
  const vault = path.join(d.world.shell, 'Enterprise', 'work-session')
  let again: Daylens | undefined
  try {
    await d.app.waitForEvent('close')
    expect(existsSync(vault)).toBe(false)
    again = await open(d.world, [entry, '--work-ended=' + reason])
    await expect(again.window.getByRole('alert')).toContainText(words)
    expect(await shell(again)).toMatchObject({ capture: 'stopped', workAccount: { member: null } })
    await expect(again.window.getByRole('navigation')).toHaveCount(0)
    expect(takeErrors(again)).toEqual([])
  } finally {
    await close(again ?? d)
  }
})

test('with no network the day still opens and records, and Account says it is offline', async () => {
  const d = await start('offline', 0)
  try {
    await sized(d)
    await expect(day(d)).toBeVisible()
    await expect.poll(async () => (await shell(d)).capture).toBe('running')
    await expect(await openAccount(d)).toContainText('Offline. Daylens will retry automatically.')
    expect(existsSync(path.join(d.world.shell, 'Enterprise', 'work-session'))).toBe(true)
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})
