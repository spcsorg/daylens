import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chooseProject, type CandidateClient } from '../../app/main/cleanProject.ts'

const client: CandidateClient = {
  id: 'c1', name: 'Lumen Quay', aliases: ['Quayvio', 'LQ-42', 'Draft', ''],
  projects: [
    { id: 'a', name: 'Annual audit', signals: ['ledger', 'trial balance'], assigned: true },
    { id: 'b', name: 'Tax filing', signals: ['ledger', 'rebate'], assigned: false },
  ],
}
const other = { ...client, id: 'c2', name: 'Velluna', aliases: ['Velluna North'] }
const clients = [client, other]
const none = { clientId: null, projectId: null, confidence: 'low', suggestions: [] }
const correction = { clientId: 'c1', projectId: 'b', signal: 'ledger' }

test('returns only IDs and confidence for bounded names, aliases and signals', () => {
  for (const title of ['ＬＵＭＥＮ–Quay / trial_balance', 'Quayvio: Annual audit', 'LQ-42 ledger']) {
    assert.deepEqual(chooseProject(title, clients, []),
      { clientId: 'c1', projectId: 'a', confidence: 'high', suggestions: [] })
  }
  assert.equal(chooseProject('Velluna rebate', clients, []).clientId, 'c2')
  assert.deepEqual(chooseProject('Lumen Quay ledger rebate', clients, []),
    { clientId: 'c1', projectId: 'b', confidence: 'medium', suggestions: [] })
})

test('a full client name can stand alone but assignment cannot pick the project', () => {
  assert.deepEqual(chooseProject('Lumen Quay notes', clients, []), { ...none, clientId: 'c1', confidence: 'medium' })
  assert.deepEqual(chooseProject('Lumen Quay', [], [correction]), none)
})

test('project clues, corrections and assignments cannot supply identity', () => {
  for (const title of ['', 'Annual audit ledger', 'Quayvio', 'Velluna', 'Draft ledger', 'LQ-420 ledger',
    'éQuayvio ledger', 'Lumen Quays ledger', 'Quayvio ledgers', 'Quayvio trial new balance',
    'https://example.invalid/Quayvio/ledger', 'Quayvio@example.invalid ledger']) {
    assert.deepEqual(chooseProject(title, clients, [correction]), none, title)
  }
  for (const name of ['Review', 'Payroll', 'Document', 'Meeting', 'Budget', '2029', 'IT']) {
    assert.deepEqual(chooseProject(name + ' ledger', [{ ...client, name }], [correction]), none)
  }
})

test('cannot reuse the client words as a project signal or correction', () => {
  const repeated = { ...client, aliases: ['Ledgerlyn'], projects: [
    { id: 'a', name: 'Client work', signals: ['', 'Ledgerlyn'], assigned: true },
  ] }
  assert.deepEqual(chooseProject('Ledgerlyn Ledgerlyn client work', [repeated], [
    { clientId: 'c1', projectId: 'a', signal: 'Ledgerlyn' },
  ]), none)
  const project = { id: 'x', name: 'Quayvio rollout', signals: ['rollout'], assigned: true }
  assert.deepEqual(chooseProject(project.name, [{ ...client, projects: [project] }], []), none)
})

test('conflicting identities and shared aliases prevent attribution', () => {
  assert.deepEqual(chooseProject('Quayvio and Velluna ledger', clients, [correction]), none)
  assert.deepEqual(chooseProject('Quayvio ledger', [client, { ...other, aliases: ['QUAYVIO'] }], []), none)
})

test('only a matching correction for a current project of this client wins', () => {
  const title = 'Quayvio ledger'
  assert.equal(chooseProject(title, clients, [correction]).projectId, 'b')
  assert.equal(chooseProject('Quayvio new schedule', clients, [{ ...correction, signal: 'new-schedule' }]).projectId, 'b')
  assert.equal(chooseProject(title, clients, [
    { ...correction, clientId: 'c2' }, { ...correction, projectId: 'gone' },
    { ...correction, signal: 'led' }, { ...correction, signal: '' },
  ]).projectId, 'a')
})

test('ties stay open with at most two stable suggestions despite duplicate signals', () => {
  const projects = ['c', 'b', 'a'].map(id => ({ id, name: id, assigned: true, signals: ['ledger'] }))
  projects[0]!.signals.push('LEDGER')
  const tied = { ...none, suggestions: [{ clientId: 'c1', projectId: 'a' }, { clientId: 'c1', projectId: 'b' }] }
  assert.deepEqual(chooseProject('Quayvio ledger', [{ ...client, projects }], []), tied)
  assert.deepEqual(chooseProject('Quayvio ledger', clients, [correction, { ...correction, projectId: 'a' }]), tied)
})
