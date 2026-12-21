// What Ask Daylens says before there is an answer to show, and how it dates the hours it found.
import { dateKey, hourLabel, seenAt } from '../../lib/format.ts'

export const ASK_EMPTY = 'Ask about any day.'

export const SUGGESTIONS = ['What did I do this morning?', 'What did I work on yesterday afternoon?', 'What took most of my time yesterday?']

// The card in place of an answer while no AI is set up.
export const NO_KEY = {
  title: 'Add an Anthropic API key to get written answers.',
  detail: 'Anthropic gets your question, the earlier chat and only the hours it needs.',
}

/** A found hour's time: its day and hour, then the hour alone while the next hours stay on that day ("Mon 3 Mar · 1 PM", "2 PM"). */
export function hourWhen(ms: number, before?: number): string {
  if (before !== undefined && dateKey(new Date(before)) === dateKey(new Date(ms))) return hourLabel(ms)
  return seenAt(ms).replace(', ', ' · ')
}
