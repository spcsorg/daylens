// The window's frame on each platform (docs/experience.md, Platform differences). Daylens draws one title bar in its
// chrome colour, 44px tall and 38px in Enterprise. macOS puts its traffic lights in the left end; Windows draws its
// caption buttons over the right end in Daylens colours, so Snap layouts still work; Linux keeps the desktop's own frame.
import { nativeTheme, type BrowserWindow, type BrowserWindowConstructorOptions } from 'electron'

// tokens.css --bg-sidebar and --text-2, light and dark; Enterprise's --ent-chrome and --ent-secondary; and --bg-window,
// the page onboarding shows with no title bar over it.
const PERSONAL = { light: { bg: '#f4f5f7', symbols: '#4b5158' }, dark: { bg: '#1c1f23', symbols: '#b4b9bf' } }
const ENTERPRISE = { light: { bg: '#f9fbfc', symbols: '#405a74' }, dark: { bg: '#0b1520', symbols: '#a9b8c8' } }
const WELCOME = { light: { ...PERSONAL.light, bg: '#ffffff' }, dark: { ...PERSONAL.dark, bg: '#141619' } }

function frame(enterprise: boolean, onboarded: boolean) {
  const set = enterprise ? ENTERPRISE : onboarded ? PERSONAL : WELCOME
  return { ...(nativeTheme.shouldUseDarkColors ? set.dark : set.light), height: enterprise ? 38 : 44 }
}

export function chrome(enterprise: boolean, onboarded: boolean): BrowserWindowConstructorOptions {
  const p = frame(enterprise, onboarded)
  if (process.platform === 'darwin') return { titleBarStyle: 'hidden', trafficLightPosition: enterprise ? { x: 14, y: 12 } : { x: 16, y: 15 }, backgroundColor: p.bg }
  if (process.platform === 'win32') return { titleBarStyle: 'hidden', titleBarOverlay: { color: p.bg, symbolColor: p.symbols, height: p.height }, backgroundColor: p.bg }
  return { backgroundColor: p.bg }
}

/** Draws the frame in the colours of the theme and the screen behind it. */
export function paintChrome(win: BrowserWindow, enterprise: boolean, onboarded: boolean): void {
  const p = frame(enterprise, onboarded)
  win.setBackgroundColor(p.bg)
  if (process.platform === 'win32') win.setTitleBarOverlay({ color: p.bg, symbolColor: p.symbols, height: p.height })
}
