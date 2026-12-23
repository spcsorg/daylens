// What of an hour's words is true of a session, which starts and ends where the work did and not on the hour.
import { clocks } from '../../engine/validate.ts'
import { withSiteNames } from '../shared/sites.ts'

// Each asks no more than whether a sentence may be false: one left out costs less than one that isn't so.
const LENGTH = /\d\s*(?:h|m|hrs?|mins?|secs?)\b|\dh\d|\b(?:hours?|hrs?|minutes?|mins?|seconds)\b|\b(?:all|whole|entire|rest of the) (?:day|morning|afternoon|evening|night|time)\b|\b(?:most|half|much|part|some|the bulk|the rest) (?:of )?(?:the|your|that|this) (?:day|morning|afternoon|evening|night|time)\b/i
const RECORD = /\bunrecorded\b|\b(?:not|nothing|no|never|\w+n[’']t)(?: \w+){0,3} (?:record(?:ed|ing)?|activity)\b|\bgaps?\b.*\brecord|\bDaylens (?:recorded|stopped|paused|was|wasn[’']t|didn[’']t|did not)\b/i
const ABSENT = /\b(?:away|asleep|idle|locked)\b|\b(?:screen|computer|laptop) (?:was |went )?off\b/i
const ANOTHER_DAY = /\b(?:yesterday|tomorrow)\b(?![’']s)|\blast night\b/i
// What follows a sentence left out may lean on it.
const LEANS = /^(?:then|after|afterwards|later|next|also|it|its|they|that|this|those|these|both|she|he)\b/i

// Ways a length sits in a sentence that reads the same without it.
const AMOUNT = String.raw`(?:(?:about|around|roughly|just|only|under|over|nearly|almost|another) )*(?:\d+|a few|a couple of|half an|an) (?:minutes?|hours?)`
const TRIMS: [RegExp, string][] = [
  [new RegExp(String.raw`\bspent ${AMOUNT}(?: of (?:this|the) hour)? (?=(?:on|in|with|at|\w+ing)\b)`, 'gi'), 'spent time '],
  [new RegExp(String.raw`(\b(?:and|then),? |, )${AMOUNT} (?=(?:on|in|with|at|\w+ing)\b)`, 'gi'), '$1'],
  [new RegExp(String.raw`,? for ${AMOUNT}(?=[,.;]|$| (?:on|in|with|at|and|then|before|after)\b)`, 'gi'), ''],
  [/ (?:(?:in|during) )?(?:this|the) hour(?=[,.;]|$)/gi, ''],
]

const NUMBERS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve']
const minute = (t: number) => new Date(t).getHours() * 60 + new Date(t).getMinutes()

/** Whether text names a time of day outside [start, end], taking a time that could be morning or evening either way. */
export function outside(text: string, start: number, end: number): boolean {
  const spelled = text
    .replace(new RegExp(String.raw`\b(?:${NUMBERS.join('|')})\b`, 'gi'), (n) => String(NUMBERS.indexOf(n.toLowerCase()) + 1))
    .replace(/\b(?:noon|midday)\b/gi, '12:00 PM')
    .replace(/\bmidnight\b/gi, '12:00 AM')
    .replace(/\b(\d{1,2})\.(\d\d)(?=\s*[ap]\.?m\b)/gi, '$1:$2')
    .replace(/\b(half|(?:a )?quarter) (past|to) (\d{1,2})\b/gi, (_, part, way, h) => `${way === 'to' ? ((+h + 10) % 12) + 1 : h}:${/half/i.test(part) ? 30 : way === 'to' ? 45 : 15}`)
    // "9 to 10 AM", "3 o'clock", "until 3" and "from 9 to 11" name a time without its minutes.
    .replace(/\b(\d{1,2})(?=\s*(?:–|-|to|and|until|or)\s*\d{1,2}(?::\d\d)?\s*[ap]\.?m\b)/gi, '$1:00')
    .replace(/\b(\d{1,2})\s*o[’']clock\b/gi, '$1:00')
    .replace(/\b(at|by|from|to|since|until|till|before|after|around) (\d{1,2})(?=[,.;!?)]*(?:$|\s+(?:and|or|to|until|till|with|for|on|before|after|when)\b|[,.;!?)]\s))/gi, '$1 $2:00')
  const from = minute(start)
  const to = new Date(start).toDateString() === new Date(end).toDateString() ? minute(end) : 24 * 60 + minute(end)
  return clocks(spelled).some(([, readings]) => !readings.some((t) => (t >= from && t <= to) || (t + 24 * 60 >= from && t + 24 * 60 <= to)))
}

/** A sentence without its lengths, or as it was when what is left could lean on one ("…and 10 on the prices"). */
function trimmed(sentence: string): string {
  const s = TRIMS.reduce((t, [from, to]) => t.replace(from, to), sentence)
  return new RegExp(String.raw`\d|\brest\b|\b(?:${NUMBERS.join('|')})\b`, 'i').test(s.replace(/\b\d{1,2}:\d\d\b/g, '')) ? sentence : s
}

// Where every page is says nothing about the work.
const IN_BROWSER = /,? (?:in|on|using) (?:the|your|a) (?:web )?browser(?=[,.;!?]|$| (?:and|then|with|while|for|before|after)\b)/g
const NOTHING_LEFT = /^You (?:(?:only|just|also) )?(?:were|spent (?:some |the )?time|worked|stayed)[.!]?$/i

/** The sentences of a summary that hold for [start, end]. None says how long anything took: the card counts that. */
export function summaryFor(text: string | null, start: number, end: number): string | null {
  const kept: string[] = []
  let gap = false
  // A full stop after a capital or a single letter is an abbreviation's.
  for (const sentence of withSiteNames(text ?? '').trim().split(/(?<=[\p{Ll}\p{N})”"’'][\p{Ll}\p{N})”"’'][.!?][”"’')]?|M[.!?])\s+(?=[\p{Lu}\p{N}“"‘])/u)) {
    const s = trimmed(sentence).replace(IN_BROWSER, '')
    const holds: boolean = s !== '' && !NOTHING_LEFT.test(s) && ![LENGTH, RECORD, ABSENT, ANOTHER_DAY].some((x) => x.test(s)) && !outside(s, start, end) && !(gap && LEANS.test(s))
    if (holds) kept.push(s)
    gap = !holds
  }
  return kept.join(' ') || null
}

/** A written title, unless it says how long something took, nobody was there, nothing was recorded, or a time outside [start, end]. */
export const titleFor = (title: string | null, start: number, end: number): string | null =>
  title && ![LENGTH, RECORD, ABSENT].some((x) => x.test(title)) && !outside(title, start, end) ? withSiteNames(title.replace(IN_BROWSER, '')) : null
