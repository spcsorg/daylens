// Daylens draws its own icon for itself, however the app is recorded.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isDaylens } from '../../app/main/ownApp.ts'

const DEV = '/invented/v2/node_modules/electron/dist/Electron.app'
const EXE = `${DEV}/Contents/MacOS/Electron`

test('Daylens is known by its bundle, executable, Store package or the Electron it runs in from source', () => {
  for (const [id, recorded] of [
    ['com.daylens.desktop', '/Applications/Daylens.app'],
    ['com.daylens.enterprise', null],
    ['C:\\Users\\Alex\\AppData\\Local\\Programs\\Daylens\\Daylens.exe', null],
    ['C:\\Program Files\\Daylens Enterprise\\Daylens Enterprise.exe', null],
    ['12345Example.Daylens_abc123!Daylens', null],
    ['/opt/Daylens/daylens', null],
    ['com.github.Electron', DEV],
  ] as const)
    assert.equal(isDaylens(id, recorded, EXE), true, id)
})

test('another app, and another Electron app run from source, are not', () => {
  for (const [id, recorded] of [
    ['com.github.Electron', '/invented/other/node_modules/electron/dist/Electron.app'],
    ['com.example.daylensish', null],
    ['C:\\Daylens\\notes.exe', null],
  ] as const)
    assert.equal(isDaylens(id, recorded, EXE), false, id)
})
