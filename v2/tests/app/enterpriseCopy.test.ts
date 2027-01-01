// What setup tells someone joining their firm: never a promise the app doesn't keep.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { OFF_DASHBOARD, PRIVATE_ITEMS, FIRM_CHAT, FIRM_SEES, FIRM_WHEN, firmSees, resendIn, WELCOME_LEAD, WELCOME_ROWS, welcomeTitle, WRONG_CODE } from '../../app/renderer/src/screens/onboarding/copy.ts'

test('the welcome reads as it was drawn, and says nothing about what the firm sees', () => {
  assert.equal(WELCOME_LEAD, 'Daylens puts client work in your timesheet.')
  assert.deepEqual(WELCOME_ROWS.map(([, title, text]) => [title, text]), [
    ['Work as usual', 'Daylens matches time to clients and projects.'],
    ['Review your week', 'Check the entries and add anything missing.'],
    ['Send for approval', 'Send your week when it’s ready.'],
  ])
})

test('the welcome greets someone by first name, or no one', () => {
  assert.equal(welcomeTitle('Lio Hart'), 'Welcome, Lio')
  assert.equal(welcomeTitle(' Lio '), 'Welcome, Lio')
  for (const name of [undefined, '', '  ', 'lio@example.com']) assert.equal(welcomeTitle(name), 'Welcome')
})

test('Settings and /start distinguish the dashboard from hosted Chat', () => {
  assert.equal(OFF_DASHBOARD, 'What stays off the dashboard')
  assert.match(FIRM_CHAT, /server passes the conversation and relevant activity to Anthropic/)
  assert.equal(firmSees('Example Firm'), 'What Example Firm sees')
  assert.deepEqual(FIRM_SEES.map(([, text]) => text), ['When you work for a client, from the next day', 'The apps you used, time in each and the task, like preparing a VAT return', 'The client, the project if known and whether Daylens matched it', 'Anything you change or write in an entry'])
  assert.deepEqual(PRIVATE_ITEMS.map(([, text]) => text), ['Time that matches no client, unless you add it', 'Window titles or file names', 'Websites you visit', 'Screenshots, sound, or what you type in other apps'])
  assert.match(FIRM_WHEN, /Keep any session private in Today. Pause any time in Settings/)
})

test('a wrong code says what to do next, and Resend counts down in minutes and seconds', () => {
  assert.equal(WRONG_CODE, 'That code didn’t work. Try the newest email.')
  assert.equal(resendIn(57), 'Resend in 0:57')
  assert.equal(resendIn(60), 'Resend in 1:00')
  assert.equal(resendIn(5), 'Resend in 0:05')
})
