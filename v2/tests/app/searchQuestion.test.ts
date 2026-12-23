import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isQuestion } from '../../app/renderer/src/screens/search/question.ts'

test('a question goes to the AI first, and words to look for don’t', () => {
  for (const q of ['what did I send Dana last week?', 'What did I do today', 'pricing memo?', 'summarise my week please', 'walk me through yesterday']) assert.equal(isQuestion(q), true, q)
  for (const q of ['pricing memo', 'odoo', 'what', 'show notes', 'the doc about how we price', '']) assert.equal(isQuestion(q), false, q)
})
