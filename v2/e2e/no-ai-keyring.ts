import { safeStorage } from 'electron'

safeStorage.isEncryptionAvailable = () => true
safeStorage.getSelectedStorageBackend = () => 'gnome_libsecret'
safeStorage.encryptString = value => Buffer.from(value).reverse()
safeStorage.decryptString = value => Buffer.from(value).reverse().toString()
await import('../app/main/main.ts')
