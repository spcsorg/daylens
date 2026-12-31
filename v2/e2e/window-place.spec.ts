// The window opens again where it last was, and never bigger than the screen.
import { expect, test } from '@playwright/test'
import { close, launch, open, takeErrors, type Daylens } from './daylens.ts'

const bounds = (d: Daylens) => d.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.getNormalBounds())

test('the window comes back where it was and as big, after Daylens is quit and opened again', async () => {
  let d = await launch()
  try {
    const room = await d.app.evaluate(({ screen }) => screen.getPrimaryDisplay().workArea)
    const first = await bounds(d)
    expect(first.width).toBeLessThanOrEqual(room.width)
    expect(first.height).toBeLessThanOrEqual(room.height)
    await expect(d.window.getByRole('navigation')).toBeVisible()
    await d.app.evaluate(({ BrowserWindow }, at) => BrowserWindow.getAllWindows()[0]!.setBounds(at), { x: room.x + 24, y: room.y + 30, width: 930, height: 610 })
    const left = await bounds(d)
    expect(left).not.toEqual(first)
    expect(takeErrors(d)).toEqual([])
    await d.app.close()
    d = await open(d.world)
    expect(await bounds(d)).toEqual(left)
    expect(takeErrors(d)).toEqual([])
  } finally {
    await close(d)
  }
})
