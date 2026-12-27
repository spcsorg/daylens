// What setup tells someone joining their firm: never a promise the app doesn't keep.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { FIRM_NEVER_SEES, FIRM_SEES, FIRM_WHEN, firmSees, resendIn, WELCOME_STEPS, WRONG_CODE } from '../../app/renderer/src/screens/onboarding/copy.ts'

test('the welcome steps read as the frames do', () => {
  assert.deepEqual(WELCOME_STEPS.map((s) => [s.title, s.lead]), [
    ['Your calendar fills itself in', 'Meetings, documents and email become your day, grouped by client.'],
    ['Calls are picked up for you', 'Teams calls land in your day on their own.'],
    ['Ask about any day', 'Chat answers from what you worked on.'],
  ])
})

test('the welcome’s last page and Settings say what the firm sees and never sees', () => {
  assert.equal(firmSees('Example Firm'), 'What Example Firm sees')
  assert.deepEqual(FIRM_SEES.map(([, text]) => text), ['When you work for a client, including right now', 'The app and the kind of work, like Excel or a meeting', 'The client and project', 'Anything you change or write in an entry'])
  assert.deepEqual(FIRM_NEVER_SEES.map(([, text]) => text), ['Time that matches no client, unless you add it', 'Window titles or file names', 'Websites you visit', 'Screenshots, sound, or what you type in other apps'])
  assert.match(FIRM_WHEN, /Keep any session private in Today. Pause any time in Settings/)
})

test('a wrong code says what to do next, and Resend counts down in minutes and seconds', () => {
  assert.equal(WRONG_CODE, 'That code didn’t work. Try the newest email.')
  assert.equal(resendIn(57), 'Resend in 0:57')
  assert.equal(resendIn(60), 'Resend in 1:00')
  assert.equal(resendIn(5), 'Resend in 0:05')
})
