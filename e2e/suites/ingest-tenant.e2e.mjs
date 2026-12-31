// The slow half of ingest: what a change to a key, or to the tenant's own limits, does to a sender
// and how soon. Every change needs up to a minute to reach every machine, and a key can only be made
// to expire five minutes ahead, so this file takes about seven minutes.
//
// The tests of the tenant's limits refuse most of what the whole tenant sends while they run, so
// they are skipped unless asked for, against a tenant nothing else is using at that moment:
//   VIZ_E2E_TENANT_LIMITS=1 node e2e/run.mjs … --only ingest-tenant
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { attrs, cleanup, eventually, hexId, http, lokiPush, mint, ns, ok, onCleanup, runId, sleep, target, tempo } from '../lib/viz.mjs'
import { linesOf, metricsOf, otlpProto, partial, rpcStatus, samplesOf, spansOf, tracesOf, write, written } from '../lib/ingest.mjs'

after(cleanup)

const MINUTE = 60_000
/**
 * The page says a change to a key reaches every service within 60 s, and measured by hand it took 58. The
 * bound here is what the mechanism gives, so that a slow run is not a failure: ingest remembers a key's
 * record for 60 s (`HIT_TTL_MS`, edge/src/auth.ts), on top of the time KV takes to spread the new one.
 */
const soon = (ms) => assert.ok(ms <= 2 * MINUTE, `it took ${(ms / 1000).toFixed(1)} s to reach every machine`)
const owner = () => target().owner
const push = async (key) => (await write(key, [{ labels: { __name__: 'e2e_ingest_key', run: runId }, samples: [[Date.now(), 1]] }])).status
const KEYS = '/api/v1/control/keys'
const change = async (id, what, json = {}) => ok(await http('POST', `${KEYS}/${id}/${what}`, { key: owner(), json }), 200).json
/**
 * Machines learn of a change one by one, so for a while some answer the old way and some the new.
 * Resolves to how many milliseconds from now the last answer other than `status` was seen, once
 * there was none for ten seconds.
 */
const settles = async (key, status, what) => {
  const start = performance.now()
  for (let last = 0; ; ) {
    const answers = await Promise.all([push(key), push(key), push(key)])
    const at = performance.now() - start
    if (answers.some((a) => a !== status)) last = at
    else if (at - last > 10_000) return last
    if (at > 3 * MINUTE) throw new Error(`${what}: ${answers} after ${Math.round(at / 1000)} s`)
    await sleep(500)
  }
}
const named = (more = {}) => ({ name: `e2e ingest ${runId} ${hexId(3)}`, ...more })
const forget = (what, { key }) => onCleanup(what, async () => ok(await http('DELETE', `${KEYS}/${key.id}`, { key: owner(), query: { confirmName: key.name } }), 200, 204, 404))

describe('a change to a key', { concurrency: true }, () => {
  test('ING-05 a disabled key is refused by every machine within two minutes, and accepted again within two of being enabled', async () => {
    const { id, key } = await mint(['write'], named())
    assert.equal(await push(key), 204)
    await change(id, 'disable')
    soon(await settles(key, 401, 'the disabled key'))
    await change(id, 'enable')
    soon(await settles(key, 204, 'the enabled key'))
  })

  test('ING-06 a key with an end is accepted until then and refused by every machine within two minutes after it', async () => {
    const expiresAt = Date.now() + 5 * MINUTE + 10_000 // at least five minutes ahead
    const { key } = await mint(['write'], named({ expiresAt: new Date(expiresAt).toISOString() }))
    while (Date.now() < expiresAt - 8_000) {
      assert.equal(await push(key), 204, 'before its end')
      await sleep(5_000)
    }
    await sleep(expiresAt - Date.now())
    soon(await settles(key, 401, 'the key past its end'))
  })

  test('ING-07 a rotated key: the new secret works at once, the old one for the whole overlap asked for and at most two minutes more', async () => {
    const { id, key: old } = await mint(['write'], named())
    const rotated = await change(id, 'rotate', { overlapSeconds: 120 })
    const at = Date.now()
    forget('the rotated key', rotated)
    const { ms } = await eventually('the new secret to be accepted', async () => (await push(rotated.secret)) === 204, { within: MINUTE, every: 250 })
    assert.ok(ms <= 10_000, `the new secret took ${Math.round(ms)} ms`)
    while (Date.now() < at + 115_000) {
      assert.equal(await push(old), 204, `the old secret, ${Math.round((Date.now() - at) / 1000)} s into the overlap`)
      await sleep(2_000)
    }
    await sleep(at + 120_000 - Date.now())
    soon(await settles(old, 401, 'the old secret after the overlap'))
    assert.equal(await push(rotated.secret), 204)
  })

  test('ING-08 the shortest overlap a rotation takes, 60 s, is an overlap: the old secret still works a few seconds later', { todo: 'ING-F4: with overlapSeconds 60 the old secret is refused at once' }, async () => {
    // Not `mint`, which uses the key: a machine that saw a key in the last minute remembers it, which hides the gap from some senders.
    const made = ok(await http('POST', KEYS, { key: owner(), json: named({ kind: 'key', scopes: ['write'] }) }), 201).json
    forget('the key to rotate', made)
    await sleep(3_000)
    const rotated = await change(made.key.id, 'rotate', { overlapSeconds: 60 })
    forget('the key rotated with 60 s', rotated)
    await sleep(2_000)
    assert.equal(await push(made.secret), 204)
  })
})

const LIMITS = '/api/v1/control/settings/limits'
const asked = process.env.VIZ_E2E_TENANT_LIMITS === '1'
// On each test and not on the `describe`: the tests of a skipped `describe` are missing from the results, not skipped.
const skip = asked ? false : 'refuses most of what the tenant sends for minutes: VIZ_E2E_TENANT_LIMITS=1, on a tenant nothing else is using'
describe('the tenant\'s own limits', () => {
  let key
  const S = (s) => ({ stringValue: s })
  const set = async (value) => ok(await http('PUT', LIMITS, { key: owner(), json: { value } }), 200)
  before(async () => {
    if (!asked) return
    key = (await mint(['write', 'read'], named())).key
    const { version, value } = ok(await http('GET', LIMITS, { key: owner() }), 200).json
    // A record cannot be emptied again; the default number of active series is the same as no record.
    onCleanup('the limits', () => set(version > 0 && value && Object.keys(value).length ? value : { active_series: 1_000_000 }))
  })

  test('ING-90 past the active-series limit new series are refused and counted, and the series the tenant has are still written', { skip }, async () => {
    const series = (names) => names.map((c) => ({ labels: { __name__: 'e2e_active', run: runId, c }, samples: [[Date.now(), 1]] }))
    const old = Array.from({ length: 20 }, (_, i) => `old${i}`)
    assert.equal(written(ok(await write(key, series(old)), 204)), 20)
    await set({ active_series: 10 })
    // Machines learn of a limit one by one too: it counts as applied once every new series has been refused for ten seconds.
    let n = 0
    let since = null
    const { value: refused } = await eventually('the limit to be applied by every machine', async () => {
      const answers = await Promise.all([0, 1, 2].map(() => write(key, series([`probe${n++}`]))))
      const taken = answers.some((res) => res.status === 204)
      since = taken ? null : (since ?? performance.now())
      return !taken && performance.now() - since > 10_000 && answers[0]
    }, { within: 3 * MINUTE, every: 500 })
    ok(refused, 400) // 400 and not 429: a sender would retry a 429 for ever (D21)
    const res = ok(await write(key, series([...old, 'new1', 'new2', 'new3'])), 400)
    assert.match(res.text, /^active series limit reached: the limit is 10 active series per tenant \(\d+ on each of its shards, \d+ active on the fullest\); 3 new series with 3 samples refused; samples of series that are already active were accepted; 20 samples written$/)
    assert.equal(written(res), 20)
    // Each shard holds its share of the limit to its own series, and this sender's may be one with none yet: it takes at most the whole limit, 10.
    const t = ns(Date.now())
    const points = Array.from({ length: 40 }, (_, i) => ({ asDouble: 1, timeUnixNano: t, attributes: attrs({ i }) }))
    const p = partial(ok(await otlpProto(key, 'metrics', metricsOf(attrs({ 'service.name': 'active', run: runId }), [{ name: 'e2e.active.otlp', gauge: { dataPoints: points } }])), 200))
    assert.ok(p.rejected >= 30, `${p.rejected} of 40 refused`)
    assert.match(p.message, /^active series limit reached: /)
    ok(await lokiPush(key, [{ stream: { run: runId, c: 'active' }, values: [[t, 'x']] }]), 204)
    const stored = (await samplesOf(key, `e2e_active{run="${runId}"}`)).map((s) => s.labels.c)
    assert.deepEqual(stored.filter((c) => c.startsWith('old')).length, 20)
    assert.deepEqual(stored.filter((c) => c.startsWith('new')), [])
    assert.equal((await samplesOf(key, `e2e_active_otlp{run="${runId}"}`)).length, 40 - p.rejected, 'what was not refused is stored, and nothing else')
  })

  test('ING-91 past the tenant\'s log or trace rate a request gets 429 and nothing of it is stored; sent again after Retry-After it is, and metrics are not touched', { skip }, async () => {
    await set({ active_series: 1_000_000, log_ingest_bytes_per_second: 2_048, trace_ingest_bytes_per_second: 2_048 })
    const pad = 'x'.repeat(1_000)
    let n = 0
    const logs = () => {
      const c = `rate${n++}`
      const at = BigInt(Date.now()) * 1_000_000n
      const send = () => lokiPush(key, [{ stream: { run: runId, c }, values: Array.from({ length: 12 }, (_, i) => [`${at + BigInt(i)}`, `${i} ${pad}`]) }])
      return { send, count: async () => (await linesOf(key, `{run="${runId}",c="${c}"}`)).length, told: (res) => res.text }
    }
    const traces = () => {
      const traceId = hexId(16)
      const spans = Array.from({ length: 12 }, () => ({ traceId, spanId: hexId(8), name: 'op', startTimeUnixNano: ns(Date.now()), endTimeUnixNano: ns(Date.now()), attributes: [{ key: 'pad', value: S(pad) }] }))
      const send = () => otlpProto(key, 'traces', tracesOf(attrs({ 'service.name': 'rate', run: runId }), spans))
      return { send, count: async () => { const res = await tempo.trace(key, traceId); return res.status === 404 ? 0 : spansOf(ok(res, 200).json).length }, told: (res) => rpcStatus(res).message }
    }
    for (const [field, make, accepted] of [['log_ingest_bytes_per_second', logs, 204], ['trace_ingest_bytes_per_second', traces, 200]]) {
      const { value: { item, res } } = await eventually(`${field} to be applied`, async () => {
        const item = make()
        const res = ok(await item.send(), accepted, 429)
        return res.status === 429 && { item, res }
      }, { within: 3 * MINUTE, every: 1_500 })
      const wait = Number(res.headers.get('retry-after'))
      assert.ok(Number.isInteger(wait) && wait >= 1 && wait <= 900, `Retry-After: ${res.headers.get('retry-after')}`)
      const told = item.told(res)
      for (const words of ['limit is 2048 bytes a second', field, 'nothing was stored', 'retry the whole request']) assert.ok(told.includes(words), `"${words}" in "${told}"`)
      assert.equal(await item.count(), 0, 'nothing of a refused request is stored')
      assert.equal(await push(key), 204, 'metrics are not touched')
      await sleep(wait * 1_000)
      ok(await item.send(), accepted)
      assert.equal(await item.count(), 12, 'after the wait the server asked for, the same request is stored whole')
    }
  })

  test('ING-92 a limit that is taken away stops refusing within two minutes', { skip }, async () => {
    await set({ active_series: 1_000_000 })
    const lines = () => lokiPush(key, [{ stream: { run: runId, c: 'open' }, values: Array.from({ length: 40 }, (_, i) => [`${BigInt(Date.now()) * 1_000_000n + BigInt(i)}`, 'x'.repeat(1_000)]) }])
    await eventually('forty kilobytes of logs to be accepted ten times in a row', async () => {
      for (let i = 0; i < 10; i++) if ((await lines()).status !== 204) return false
      return true
    }, { within: 2 * MINUTE, every: 2_000 })
  })
})
