// The menu bar item. Its menu is built when clicked, from the current hour as the reader sees it, so nothing refreshes it
// in the background.
import { app, Menu, Tray, dialog, nativeImage, type MenuItemConstructorOptions, type NativeImage } from 'electron'
import { paths } from './paths.ts'

export interface TrayNow {
  title: string
  summary: string
  paused: { until_ms: number | null } | null
  // Changes assistants asked for that wait on the person's answer.
  asking: number
}

export interface TrayActions {
  now: () => Promise<TrayNow>
  pause: (until: 'hour' | 'tomorrow' | 'until_resumed') => Promise<boolean>
  resume: () => Promise<boolean>
  deleteLastTenMinutes: () => Promise<boolean>
  openToday: () => void
  openSearch: () => void
  // The version downloaded and waiting to install, if any.
  update: () => string | null
  restartToUpdate: () => void
  quit: () => void
}

const failed = (message: string) => void dialog.showMessageBox({ type: 'error', message, detail: 'Try again from Settings › Recording & privacy.' })

// macOS recolors the one-color template to suit the menu bar. Windows draws an icon as it is, and that black one can't be
// seen on a dark taskbar, so Windows gets the app's own.
function trayImage(): NativeImage {
  if (process.platform === 'win32') {
    const icon = nativeImage.createFromPath(paths.smallIcon)
    const image = nativeImage.createEmpty()
    for (const scaleFactor of [1, 1.25, 1.5, 2, 3]) image.addRepresentation({ scaleFactor, buffer: icon.resize({ width: 16 * scaleFactor, quality: 'best' }).toPNG() })
    return image
  }
  const icon = nativeImage.createFromPath(paths.trayIcon)
  icon.setTemplateImage(true)
  return icon
}

export function createTray(actions: TrayActions): Tray {
  const tray = new Tray(trayImage())
  tray.setToolTip(app.name)
  tray.setIgnoreDoubleClickEvents(true)
  const open = async () => {
    let now: TrayNow
    try {
      now = await actions.now()
    } catch {
      now = { title: 'Daylens', summary: '', paused: null, asking: 0 }
    }
    const items: MenuItemConstructorOptions[] = [{ label: now.title, enabled: false }]
    if (now.summary) items.push({ label: now.summary, enabled: false })
    if (now.asking > 0) items.push({ label: now.asking === 1 ? 'An assistant is asking you something…' : `Assistants are asking you ${now.asking} things…`, click: () => actions.openToday() })
    items.push({ type: 'separator' })
    if (now.paused) {
      items.push({ label: 'Resume', click: async () => (await actions.resume()) || failed('Daylens couldn’t resume recording.') })
    } else {
      items.push(
        { label: 'Pause for 1 hour', click: async () => (await actions.pause('hour')) || failed('Daylens couldn’t pause. It is still recording.') },
        { label: 'Pause until tomorrow', click: async () => (await actions.pause('tomorrow')) || failed('Daylens couldn’t pause. It is still recording.') },
        { label: 'Pause until I resume', click: async () => (await actions.pause('until_resumed')) || failed('Daylens couldn’t pause. It is still recording.') },
      )
    }
    items.push(
      { type: 'separator' },
      {
        label: 'Delete the last 10 minutes',
        click: async () => {
          const { response } = await dialog.showMessageBox({
            type: 'warning',
            message: 'Delete the last 10 minutes?',
            detail: 'Everything Daylens recorded in the last 10 minutes is deleted from this computer.',
            buttons: ['Delete', 'Cancel'],
            defaultId: 1,
            cancelId: 1,
          })
          if (response !== 0) return
          const ok = await actions.deleteLastTenMinutes()
          if (!ok) failed('Daylens couldn’t delete the last 10 minutes.')
        },
      },
      { type: 'separator' },
      { label: 'Open Today', click: () => actions.openToday() },
      { label: 'Search…', accelerator: process.platform === 'darwin' ? 'Command+K' : 'Ctrl+K', registerAccelerator: false, click: () => actions.openSearch() },
    )
    if (actions.update()) items.push({ label: 'Restart to Update', click: () => actions.restartToUpdate() })
    items.push({ label: 'Quit Daylens', ...(process.platform === 'darwin' && { accelerator: 'Command+Q' }), click: () => actions.quit() })
    tray.popUpContextMenu(Menu.buildFromTemplate(items))
  }
  tray.on('click', () => void open())
  tray.on('right-click', () => void open())
  return tray
}
