// What Ask carries of the conversation before a question: every exchange, whole, checked the same way wherever it
// crosses into the reader. No Node or database code, so the interface can use it.

/** Where the record stood when an answer was read: the change log's last entry and the last deletion begun. */
export interface Stamp {
  changes: number
  deletions: number
}

/** A question and answer before this one: never evidence, only what the question may refer to. */
export interface Earlier {
  question: string
  // Null when there is no answer to carry: Ask only searched, or a correction since outdated it.
  answer: string | null
  // When it was asked, so "today" in it keeps meaning that day.
  asked_at: number
  stamp: Stamp
}

const isStamp = (s: unknown): s is Stamp =>
  typeof s === 'object' && s !== null && Number.isSafeInteger((s as Stamp).changes) && Number.isSafeInteger((s as Stamp).deletions)

const isEarlier = (e: unknown): e is Earlier =>
  typeof e === 'object' &&
  e !== null &&
  typeof (e as Earlier).question === 'string' &&
  ((e as Earlier).answer === null || typeof (e as Earlier).answer === 'string') &&
  Number.isFinite((e as Earlier).asked_at) &&
  isStamp((e as Earlier).stamp)

/** The conversation a question arrived with, refused whole if any exchange is malformed, and copied without anything else it carried. */
export function parseEarlier(earlier: unknown): Earlier[] {
  if (!Array.isArray(earlier) || !earlier.every(isEarlier)) throw new TypeError('Ask got a conversation it can’t read.')
  return earlier.map((e) => ({ question: e.question, answer: e.answer, asked_at: e.asked_at, stamp: { changes: e.stamp.changes, deletions: e.stamp.deletions } }))
}
