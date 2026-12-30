// System Settings stays in front. The native helper sends only the guide's position and which sheet is open.
import * as electron from 'electron'
import type { AllowStep } from '../shared/onboarding.ts'

export interface GuideFrame extends Electron.Rectangle {
  step: 'add' | 'file' | 'choose' | 'review'
}

function instruction(mode: AllowStep, step: GuideFrame['step'], name: string) {
  if (step === 'file') return [`Choose ${name}`, 'Press Shift–Command–G and paste with Command–V. Press Return, then click Open.']
  // Before macOS 27 the small sheet is a confirmation, not the new per-app access picker.
  if (mode !== 'add' && step !== 'add') return ['Confirm the change', 'If prompted, use Touch ID or enter your Mac password in System Settings.']
  if (mode === 'switch') return [`Turn on ${name}`, 'Find it in Accessibility. If your Mac asks, use Touch ID or enter your password.']
  if (mode === 'replace') return ['Replace the old entry', `Select ${name} and click −. Click +, press ⇧⌘G and paste the copied path.`]
  if (step === 'choose') return ['Choose your apps', 'Click Choose Apps and select the apps whose window titles you want to share.']
  if (step === 'review') return ['Review access', 'A full override gives broad access. Click Cancel to go back and choose individual apps.']
  return ['Click + below the list', 'Press Shift–Command–G and paste the path Daylens copied. Press Return, then click Open.']
}

function page(mode: AllowStep, step: GuideFrame['step'], enterprise: boolean, importing: boolean) {
  const [title, detail] = instruction(mode, step, enterprise ? 'Daylens Enterprise' : 'Daylens')
  return `<!doctype html><html lang="en"><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>Window titles</title>
<style>
:root{color-scheme:light dark;--paper:#fdfdfb;--ink:#182627;--dim:#536264;--line:#1728231a;--accent:#126354;--wash:#e7f4ef}
@media(prefers-color-scheme:dark){:root{--paper:#232827;--ink:#f0f6f4;--dim:#bdccca;--line:#ffffff25;--accent:#8fdcc5;--wash:#28413a}}
body{margin:0;padding:15px 17px 12px;height:100vh;box-sizing:border-box;border:1px solid var(--line);border-radius:18px;background:var(--paper);color:var(--ink);font:13px/18px -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;display:flex;flex-direction:column}
header,footer{display:flex;align-items:center;gap:8px}
header{font-weight:600;color:var(--accent)}
svg{border-radius:8px}
button{background:none;border:0;padding:0;cursor:pointer;margin-left:auto;color:var(--dim);font-size:19px;text-align:center;text-decoration:none;width:24px;line-height:24px;border-radius:50%}
button:hover{background:var(--line)}
h1{font-size:17px;font-weight:600;line-height:21px;letter-spacing:-.45px;margin:11px 0 4px}
p{color:var(--dim);margin:0}
footer{margin-top:auto;padding-top:9px;border-top:1px solid var(--line);font-size:12px;color:var(--accent)}
i{width:7px;height:7px;display:block;background:var(--accent);box-shadow:0 0 0 3px var(--wash);border-radius:50%;margin-left:3px}
@media(prefers-reduced-motion:no-preference){.busy{animation:pulse 1.6s ease-in-out infinite alternate}@keyframes pulse{to{opacity:.35}}}
</style>
<body>
<header><svg width="26" height="26" viewBox="0 0 26 26" aria-hidden="true">
<rect width="26" height="26" fill="#c5e4e2"/><circle cx="17" cy="9" r="4.5" fill="#fff2bf"/>
<path d="M0 14Q8 9 15 15L26 11V26H0" fill="#79b7ab"/><path d="M0 13Q12 18 26 16V26H0" fill="#297c70"/>
<path d="M0 21L18 19 26 21" fill="#addbc7"/></svg>Window titles<button aria-label="Close guide">×</button></header>
<h1>${title}</h1><p>${detail}</p>
<footer role="status"><i class="${importing ? 'busy' : ''}"></i>${importing ? 'Adding history in the background…' : 'Daylens will check automatically'}</footer>
</body></html>`
}

export class PermissionGuide {
  private window?: Electron.BrowserWindow
  private last = ''
  private mode: AllowStep
  private enterprise: boolean
  private onClose: () => void

  constructor(mode: AllowStep, enterprise: boolean, onClose: () => void) {
    this.mode = mode
    this.enterprise = enterprise
    this.onClose = onClose
  }

  update(frame: GuideFrame, importing: boolean) {
    const { x, y, width, height, step } = frame
    const win = this.window ??= this.create()
    win.setBounds({ x, y, width, height })
    const next = page(this.mode, step, this.enterprise, importing)
    if (this.last === next) return
    this.last = next
    void win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(next)).then(async () => {
      if (win.isDestroyed() || this.last !== next) return
      await win.webContents.executeJavaScript("document.querySelector('button').addEventListener('click', () => window.close())")
      if (!win.isDestroyed() && this.last === next) win.showInactive()
    }).catch(() => {
      if (!win.isDestroyed() && this.last === next) this.onClose()
    })
  }

  close() {
    if (this.window && !this.window.isDestroyed()) this.window.destroy()
  }

  private create() {
    const win = new electron.BrowserWindow({
      title: 'Window titles', show: false, type: 'panel', frame: false, transparent: true,
      alwaysOnTop: true, resizable: false, fullscreenable: false, focusable: false, skipTaskbar: true,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    })
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.on('will-navigate', e => e.preventDefault())
    win.once('closed', this.onClose)
    return win
  }
}
