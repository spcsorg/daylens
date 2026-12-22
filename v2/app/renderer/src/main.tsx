// The clock moves to DAYLENS_TEST_NOW before any other module can read the time.
import './lib/testClock.ts'
// Shared styles load before any screen's, so a screen's stylesheet can build on them.
import './styles/tokens.css'
import './styles/base.css'
import './ui/ui.css'
import './shell/shell.css'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App.tsx'
import { bridge } from './lib/api.ts'

if (import.meta.env.VITE_DAYLENS_ENTERPRISE === '1') {
  window.addEventListener('error', () => bridge.rendererError())
  window.addEventListener('unhandledrejection', () => bridge.rendererError())
}

document.documentElement.dataset.platform = bridge.platform

// The theme follows the shell's choice; "system" follows the operating system as it changes.
const media = window.matchMedia('(prefers-color-scheme: dark)')
const applyTheme = () => {
  document.documentElement.dataset.theme = media.matches ? 'dark' : 'light'
}
applyTheme()
media.addEventListener('change', applyTheme)

// The window shows on its first paint; waiting for its faces (local files, a few ms) keeps that paint in the right type.
// Enterprise sets everything in Geist, so it never loads the serif.
const faces = import.meta.env.VITE_DAYLENS_ENTERPRISE === '1' ? ['400 14px Geist'] : ['400 14px Geist', '400 28px "Hedvig Letters Serif"']
void Promise.all(faces.map((face) => document.fonts.load(face)))
  .catch(() => {})
  .then(() =>
    createRoot(document.getElementById('root')!).render(
      <StrictMode>
        <App />
      </StrictMode>,
    ),
  )
