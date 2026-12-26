// `npm run e2e`: from source after `npm run app:build`, or on a packaged test build with DAYLENS_E2E_APP set to its
// executable. One worker: each launch is a whole app with its own capture service and reader.
import { defineConfig } from '@playwright/test'

if (process.platform === 'darwin' && !process.env.GITHUB_ACTIONS && process.argv.includes('test') && !process.argv.includes('--list') && !process.argv.some((a) => a.includes('.spec.ts'))) {
  process.stderr.write('The full set runs on GitHub. On a Mac, name the files your change touches:\n  npm run e2e -- sidebar.spec.ts tray.spec.ts\n')
  process.exit(1)
}

export default defineConfig({
  testDir: '.',
  outputDir: '../build/e2e',
  workers: 1,
  retries: 0,
  forbidOnly: !!process.env.CI,
  timeout: 120_000,
  expect: { timeout: 15_000 },
  reporter: process.env.CI ? [['list'], ['github']] : 'list',
})
