// The window's frame on each platform (docs/experience.md, Platform differences). Daylens draws one 44px title bar in its
// chrome colour. macOS puts its traffic lights in the left end; Windows draws its
// caption buttons over the right end in Daylens colours, so Snap layouts still work; Linux keeps the desktop's own frame.
import { nativeTheme, type BrowserWindow, type BrowserWindowConstructorOptions } from 'electron'

// tokens.css --bg-sidebar and --text-2, light and dark; and the page setup shows with no title bar over it: --bg-window, or
// in Enterprise the paper's own surface and quiet text (screens/onboarding/daylight/paper.css).
const HEIGHT = 44
const PERSONAL = { light: { bg: '#f4f5f7', symbols: '#4b5158' }, dark: { bg: '#1c1f23', symbols: '#b4b9bf' } }
const WORK_WELCOME = { light: { bg: '#fafaf7', symbols: '#4b5c5c' }, dark: { bg: '#0b1617', symbols: '#b4c1bd' } }
const WELCOME = { light: { ...PERSONAL.light, bg: '#ffffff' }, dark: { ...PERSONAL.dark, bg: '#141619' } }

function frame(enterprise: boolean, onboarded: boolean) {
  const set = onboarded ? PERSONAL : enterprise ? WORK_WELCOME : WELCOME
  return nativeTheme.shouldUseDarkColors ? set.dark : set.light
}

export function chrome(enterprise: boolean, onboarded: boolean): BrowserWindowConstructorOptions {
  const p = frame(enterprise, onboarded)
  if (process.platform === 'darwin') return { titleBarStyle: 'hidden', trafficLightPosition: { x: 16, y: 15 }, backgroundColor: p.bg }
  if (process.platform === 'win32') return { titleBarStyle: 'hidden', titleBarOverlay: { color: p.bg, symbolColor: p.symbols, height: HEIGHT }, backgroundColor: p.bg }
  return { backgroundColor: p.bg }
}

/** Draws the frame in the colours of the theme and the screen behind it. */
export function paintChrome(win: BrowserWindow, enterprise: boolean, onboarded: boolean, dimmed = false): void {
  const p = frame(enterprise, onboarded)
  win.setBackgroundColor(p.bg)
  const under = dimmed ? underScrim : (c: string) => c
  if (process.platform === 'win32') win.setTitleBarOverlay({ color: under(p.bg), symbolColor: under(p.symbols), height: HEIGHT })
}

/** A colour as it looks behind tokens.css --scrim, light or dark. */
function underScrim(color: string): string {
  const [over, strength] = nativeTheme.shouldUseDarkColors ? [[0, 0, 0], 0.55] as const : [[20, 22, 25], 0.24] as const
  return '#' + over.map((o, i) => Math.round(o * strength + Number.parseInt(color.slice(1 + i * 2, 3 + i * 2), 16) * (1 - strength)).toString(16).padStart(2, '0')).join('')
}
