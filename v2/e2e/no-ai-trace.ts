import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const [, , trace, edition] = process.argv
assert.ok(trace && (edition === 'personal' || edition === 'enterprise'))
const socket = /\{sa_family=AF_INET6?,[^{}]+\}/g
const addresses: string[] = readFileSync(trace, 'utf8').match(socket) ?? []
const endpoint = (ip: string, port: number) => `{sa_family=AF_INET, sin_port=htons(${port}), sin_addr=inet_addr("${ip}")}`
const expected = [endpoint('127.0.0.1', 43111), endpoint('127.0.0.1', 43112)]
if (edition === 'enterprise') expected.push(endpoint('127.0.0.2', 443), endpoint('127.0.0.1', 43210))
assert.deepEqual([...new Set(addresses.filter(address => !expected.includes(address)))], [], 'Unexpected outbound IP destinations with No AI')
for (const address of expected) assert.ok(addresses.includes(address), `Network trace did not see ${address}`)
