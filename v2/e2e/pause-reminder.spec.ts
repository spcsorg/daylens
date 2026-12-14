import { expect, test } from '@playwright/test'
import { close, launch } from './daylens.ts'
import fixtures from './fixtures.json' with { type: 'json' }

interface Bridge {
  daylens: { query(q: { q: 'recording' }): Promise<{ pause: { since_ms: number } | null }> }
}

test('a saved pause reminds after two hours, opens Daylens and offers to resume', async () => {
  const start = Date.parse(fixtures.now)
  const due = start + 2 * 3_600_000
  const d = await launch({ paused: true }, (world) => {
    world.env.DAYLENS_TEST_NOW = new Date(due - 20_000).toISOString()
  })
  try {
    const pause = () => d.window.evaluate(async () => (await (window as unknown as Bridge).daylens.query({ q: 'recording' })).pause)
    // Catch the real notification at the OS boundary, even on runners without a notification service.
    const reminder = await d.app.evaluateHandle(({ Notification }) => new Promise<{ note: Electron.Notification; at: number }>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('No pause reminder')), 35_000)
      Notification.isSupported = () => true
      Notification.prototype.show = function () {
        clearTimeout(timeout)
        resolve({ note: this, at: Date.now() })
      }
    }))
    const { at, title, body, buttons } = await reminder.evaluate(({ note, at }) => ({ at, title: note.title, body: note.body, buttons: note.actions.map(a => a.text) }))
    expect(at).toBeGreaterThanOrEqual(due)
    expect(title).toBe('Daylens is still paused')
    expect(body).toBe('Paused for 2 hours. Nothing is being recorded.')
    expect(buttons).toEqual(process.platform === 'linux' ? [] : ['Resume', 'Keep paused'])

    await d.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.hide())
    await reminder.evaluate(({ note }) => note.emit('click', {}))
    await expect.poll(() => d.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.isVisible())).toBe(true)
    if (process.platform !== 'linux') {
      await reminder.evaluate(({ note }) => note.emit('action', { actionIndex: 1 }, 1))
      expect((await pause())?.since_ms).toBe(start)
      await reminder.evaluate(({ note }) => note.emit('action', { actionIndex: 0 }, 0))
      await expect.poll(pause).toBeNull()
    }
  } finally {
    await close(d)
  }
})
