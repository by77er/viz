// The harness itself, with no deployment: what it refuses, what it never prints, how it waits and
// how it reads node:test's report.
import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { summarise } from '../lib/results.mjs'
import { attrs, cleanup, eventually, http, ok, onCleanup, redact, targetFrom } from '../lib/viz.mjs'

const dir = mkdtempSync(join(tmpdir(), 'viz-e2e-'))
after(() => rmSync(dir, { recursive: true, force: true }))
const KEY = `viz_${'a'.repeat(16)}_${'B'.repeat(40)}`
const file = (name, text, mode = 0o600) => {
  writeFileSync(join(dir, name), text)
  chmodSync(join(dir, name), mode)
  return join(dir, name)
}

test('refuses production unless it is said to be meant', () => {
  const VIZ_E2E_KEY_FILE = file('owner.key', `${KEY}\n`)
  for (const host of ['viz.bitcru.sh', 'vis.bitcru.sh']) {
    assert.throws(() => targetFrom({ VIZ_E2E_URL: `https://${host}`, VIZ_E2E_KEY_FILE }), /is production/)
    assert.equal(targetFrom({ VIZ_E2E_URL: `https://${host}`, VIZ_E2E_KEY_FILE, VIZ_E2E_PRODUCTION: '1' }).owner, KEY)
  }
  assert.throws(() => targetFrom({}), /VIZ_E2E_URL is not set/)
})

test('refuses a key file others can read, or one that does not hold a key', () => {
  const at = (VIZ_E2E_KEY_FILE) => () => targetFrom({ VIZ_E2E_URL: 'https://viz-x-gateway.example.workers.dev', VIZ_E2E_KEY_FILE })
  assert.throws(at(file('open.key', KEY, 0o644)), /can be read by others/)
  assert.throws(at(file('empty.key', '')), /does not hold one viz key/)
})

test('takes key-shaped text out of everything it prints or throws', async () => {
  assert.equal(redact(`{"secret":"${KEY}"}`), '{"secret":"viz_<redacted>"}')
  assert.throws(() => ok({ status: 500, text: `leak ${KEY}`, what: 'GET /x' }, 200), (e) => !e.message.includes(KEY) && /500, not 200/.test(e.message))
  await assert.rejects(eventually('x', () => { throw new Error(KEY) }, { within: 5, every: 1 }), (e) => !e.message.includes(KEY))
})

test('eventually: waits for a value, counts a throw as not yet, and says what the last one was', async () => {
  let n = 0
  const r = await eventually('three', () => { if (++n < 3) throw new Error('not yet'); return n }, { within: 1_000, every: 1 })
  assert.deepEqual([r.value, r.attempts], [3, 3])
  await assert.rejects(eventually('never', () => { throw new Error('the reason') }, { within: 20, every: 5 }), /not within 0.02 s: never .*the reason/)
  assert.equal((await eventually('zero is an answer', () => 0, { within: 5, every: 1 })).value, 0)
})

test('http: a redirect is not followed, a parameter can repeat, and a failed GET is tried again but a POST is not', async () => {
  const seen = []
  let drop = 0
  const server = createServer((q, s) => {
    seen.push(`${q.method} ${q.url}`)
    if (drop-- > 0) return void q.socket.destroy()
    if (q.url.startsWith('/moved')) s.writeHead(308, { Location: '/elsewhere' })
    s.end('{"a":1}')
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${server.address().port}`
  try {
    assert.equal((await http('GET', `${base}/moved`)).status, 308)
    assert.deepEqual((await http('GET', `${base}/q`, { query: { 'match[]': ['a', 'b'], none: undefined } })).json, { a: 1 })
    assert.equal(seen.at(-1), 'GET /q?match%5B%5D=a&match%5B%5D=b')
    drop = 1
    assert.equal((await http('GET', `${base}/again`)).status, 200)
    drop = 1
    const before = seen.length
    await assert.rejects(http('POST', `${base}/once`, { json: {} }), /POST \/once: no answer/)
    assert.equal(seen.length, before + 1)
  } finally {
    server.close()
  }
})

test('cleanup: the last thing made goes first, and one failure does not stop the others', async () => {
  const order = []
  onCleanup('first', () => void order.push('first'))
  onCleanup('second', () => { order.push('second'); throw new Error(`no ${KEY}`) })
  onCleanup('third', () => void order.push('third'))
  await assert.rejects(cleanup(), (e) => /not cleaned up: second: no viz_<redacted>/.test(e.message))
  assert.deepEqual(order, ['third', 'second', 'first'])
  await cleanup()
})

test('attrs: OTLP attribute values keep their kinds', () => {
  assert.deepEqual(attrs({ s: 'x', i: 7, d: 1.5, b: true }).map((a) => a.value), [{ stringValue: 'x' }, { intValue: '7' }, { doubleValue: 1.5 }, { boolValue: true }])
})

test('summarise: one row per test, with the matrix id, and a todo is a known defect, not a pass', () => {
  const xml = `<testsuites>
  <testcase name="ING-01 a &lt;sample&gt; is stored" time="1.24" classname="test" file="/x/e2e/suites/ingest.e2e.mjs"/>
  <testcase name="ING-02 b" time="0.1" classname="test"><failure type="testCodeFailure" message="409, not 200">x</failure></testcase>
  <testcase name="ING-03 c" time="0" classname="test" failure="x"><skipped type="todo" message="ING-F1"/><failure type="testCodeFailure" message="1 !== 2">x</failure></testcase>
  <testcase name="ING-05 e" time="0" classname="test"><skipped type="todo" message="ING-F2"/></testcase>
  <testcase name="ING-04 d" time="0" classname="test"><skipped type="skipped" message="no sink"/></testcase>
</testsuites>`
  const r = summarise(xml)
  assert.deepEqual([r.passed, r.failed, r.todo, r.fixed, r.skipped], [1, 1, 1, 1, 1])
  assert.deepEqual(r.tests[0], { id: 'ING-01', name: 'ING-01 a <sample> is stored', file: 'ingest.e2e.mjs', outcome: 'passed', seconds: 1.2 })
  assert.deepEqual(r.tests.map((t) => t.note), [undefined, '409, not 200', 'ING-F1', 'ING-F2', 'no sink'])
})
