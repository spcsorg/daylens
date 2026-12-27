// Enterprise's words from the Polished Figma frames: short, one sentence where there is little to show, and never a
// promise the app doesn't keep.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ASK_EMPTY, hourWhen, NO_KEY, SUGGESTIONS } from '../../app/renderer/src/screens/ask/copy.ts'
import { FIRM_NEVER_SEES, FIRM_SEES, firmSees, resendIn, WELCOME_STEPS, WRONG_CODE } from '../../app/renderer/src/screens/onboarding/copy.ts'
import { SETTINGS_COPY, WHAT_GOES_TO_AI } from '../../app/renderer/src/screens/settings/copy.ts'
import { AWAY_TEXT, EMPTY } from '../../app/renderer/src/screens/today/copy.ts'

const sentences = (text: string) => text.split(/(?<=\.)\s+/).filter(Boolean).length

test('the welcome steps read as the frames do', () => {
  assert.deepEqual(WELCOME_STEPS.map((s) => [s.title, s.lead]), [
    ['Your calendar fills itself in', 'Meetings, documents and email become your day, grouped by client.'],
    ['Calls are picked up for you', 'Teams calls land in your day on their own.'],
    ['Change anything by asking', 'Type a sentence to fix an entry.'],
  ])
})

test('the welcome’s last page says what the firm sees and never sees, as Settings does', () => {
  assert.equal(firmSees('Example Firm'), 'What Example Firm sees')
  assert.deepEqual(FIRM_SEES.map(([, text]) => text), ['When you work, including right now', 'The app you’re in, like Excel or Teams', 'The client and project', 'Anything you change or write in an entry'])
  assert.deepEqual(FIRM_NEVER_SEES.map(([, text]) => text), ['Window titles or file names', 'Websites you visit', 'Screenshots, sound, or what you type in other apps'])
  for (const word of ['times', 'app', 'client', 'project', 'edit', 'indow titles', 'browsing']) assert.ok(SETTINGS_COPY.activitySynced.includes(word), word)
})

test('a wrong code says what to do next, and Resend counts down in minutes and seconds', () => {
  assert.equal(WRONG_CODE, 'That code didn’t work. Try the newest email.')
  assert.equal(resendIn(57), 'Resend in 0:57')
  assert.equal(resendIn(60), 'Resend in 1:00')
  assert.equal(resendIn(5), 'Resend in 0:05')
})

test('empty days and weeks say so in one short sentence', () => {
  for (const text of [...Object.values(EMPTY), ASK_EMPTY]) {
    assert.equal(sentences(text), 1, text)
    assert.ok(text.length <= 24, text)
  }
  assert.equal(EMPTY.week, 'Nothing this week.')
})

test('a gap in the day is one word or two, with no explainer', () => {
  assert.equal(AWAY_TEXT.asleep, 'Asleep')
  for (const text of Object.values(AWAY_TEXT)) assert.ok(!text.endsWith('.') && text.split(' ').length <= 3, text)
})

test('Ask without a key asks for one in a line and says what Anthropic gets in another', () => {
  assert.equal(NO_KEY.title, 'Add an Anthropic API key to get written answers.')
  assert.equal(NO_KEY.detail, 'Anthropic gets your question, the earlier chat and only the hours it needs.')
  assert.ok(SUGGESTIONS.length >= 2)
})

test('Settings rows use the frames’ shorter words', () => {
  assert.equal(SETTINGS_COPY.login, 'Open at login')
  assert.equal(SETTINGS_COPY.keep, 'Keep days on this computer')
  assert.equal(SETTINGS_COPY.keepDetail, 'Shorter deletes older days.')
  assert.equal(SETTINGS_COPY.never, 'Apps and sites Daylens skips.')
  assert.match(WHAT_GOES_TO_AI, /agent conversations/)
  assert.equal(sentences(WHAT_GOES_TO_AI), 3)
})

test('signed in, Your activity never claims nothing goes to the firm', () => {
  assert.equal(SETTINGS_COPY.activityLocal, 'Stays on this computer. Nothing is sent to your firm.')
  assert.doesNotMatch(SETTINGS_COPY.activitySynced, /nothing is sent/i)
  assert.match(SETTINGS_COPY.activitySynced, /Window titles and browsing stay on this computer/)
})

test('Ask dates the hours it found once per day, then gives each next hour alone', () => {
  const at = (day: number, hour: number) => new Date(2031, 2, day, hour).getTime()
  assert.equal(hourWhen(at(3, 13)), 'Mon 3 Mar · 1 PM')
  assert.equal(hourWhen(at(3, 14), at(3, 13)), '2 PM')
  assert.equal(hourWhen(at(4, 9), at(3, 14)), 'Tue 4 Mar · 9 AM')
})
