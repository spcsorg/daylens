// The window's frame on each platform (docs/experience.md, Platform differences). macOS draws its traffic lights inside
// the sidebar; Windows draws its caption buttons over the top right in Daylens colours, so Snap layouts still work;
// Linux keeps the desktop's own frame. Enterprise has one 38px titlebar in its chrome colour, centred on the controls.
import { nativeTheme, type BrowserWindow, type BrowserWindowConstructorOptions } from 'electron'

// tokens.css --bg-window and --text-2, light and dark; Enterprise's --ent-chrome and --ent-secondary.
const PAGE = { light: { bg: '#ffffff', symbols: '#4b5158' }, dark: { bg: '#141619', symbols: '#b4b9bf' } }
const CHROME = { light: { bg: '#f9fbfc', symbols: '#405a74' }, dark: { bg: '#0b1520', symbols: '#a9b8c8' } }
// Matches .header's top padding, so the caption buttons never sit over a screen's own controls.
const CONTROLS_HEIGHT = 36
const TITLEBAR_HEIGHT = 38

function frame(enterprise: boolean) {
  const set = enterprise ? CHROME : PAGE
  return { ...(nativeTheme.shouldUseDarkColors ? set.dark : set.light), height: enterprise ? TITLEBAR_HEIGHT : CONTROLS_HEIGHT }
}

export function chrome(enterprise = false): BrowserWindowConstructorOptions {
  const p = frame(enterprise)
  if (process.platform === 'darwin') return { titleBarStyle: 'hidden', trafficLightPosition: enterprise ? { x: 14, y: 12 } : { x: 16, y: 14 }, backgroundColor: p.bg }
  if (process.platform === 'win32') return { titleBarStyle: 'hidden', titleBarOverlay: { color: p.bg, symbolColor: p.symbols, height: p.height }, backgroundColor: p.bg }
  return { backgroundColor: p.bg }
}

/** Keeps the frame in step with the theme as it changes. */
export function followTheme(win: BrowserWindow, enterprise = false): () => void {
  const update = () => {
    const p = frame(enterprise)
    win.setBackgroundColor(p.bg)
    if (process.platform === 'win32') win.setTitleBarOverlay({ color: p.bg, symbolColor: p.symbols, height: p.height })
  }
  nativeTheme.on('updated', update)
  return () => nativeTheme.off('updated', update)
}
