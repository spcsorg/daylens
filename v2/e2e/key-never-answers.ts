import { safeStorage } from 'electron'

// macOS is asking whether Daylens may read its saved key, and nobody answers. The older call holds the whole app.
const forever = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0)
safeStorage.isEncryptionAvailable = () => (forever(), true)
safeStorage.decryptString = () => (forever(), '')
safeStorage.decryptStringAsync = () => new Promise(() => {})
await import('../app/main/main.ts')
