// node --test deploy/test/: what the smoke test asks of a viz with a key (lib/checks.mjs), against a viz in this process that is
// broken in one way after another (fake-viz.mjs); and the key a deploy makes for it (lib/smoke-key.mjs), against a stub of
// Cloudflare's KV. Nothing outside this process is reached.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { DEPLOY_KEY_SCOPES, deployKeyOf } from '../../contracts/deploy-key.mjs'
import { WITHIN_MS, checkData } from '../lib/checks.mjs'
import { KV, base62, configNamespace, makeSmokeKey } from '../lib/smoke-key.mjs'
import { fakeViz } from './fake-viz.mjs'

const OWN = `viz_${'O'.repeat(16)}_${'o'.repeat(40)}`
const GIVEN = `viz_${'G'.repeat(16)}_${'g'.repeat(40)}`
const KEYS = { [OWN]: { tenant: 'smoke', scopes: [...DEPLOY_KEY_SCOPES] }, [GIVEN]: { tenant: 'acme', scopes: ['write', 'read', 'monitors:read'] } }
/** Long enough for this fake, which needs some tens of milliseconds, and short for a check that must give up. */
const WITHIN = Object.fromEntries(Object.keys(WITHIN_MS).map((k) => [k, 400]))

/** Runs the checks against a viz with `faults`: `{ r, by, viz }`, `by` the checks by name. The viz is closed after. */
async function checked(faults, { own = true, viz: options = {}, before = () => {}, ...more } = {}) {
  const viz = await fakeViz({ keys: KEYS, faults, ...options })
  try {
    before(viz)
    const r = await checkData({ base: viz.url, key: own ? OWN : GIVEN, own, tenant: own ? 'smoke' : null, within: WITHIN, tick: 5, settleMs: 0, lines: 60, ...more })
    return { r, by: Object.fromEntries(r.checks.map((c) => [c.name, c])), viz }
  } finally {
    await viz.close()
  }
}
const names = (r, ok) => r.checks.filter((c) => c.ok === ok).map((c) => c.name)

test('a viz that works passes every check, each with what it saw, and keeps no rule of the check', async () => {
  const { r, by, viz } = await checked({})
  assert.equal(r.ok, true, JSON.stringify(r.checks))
  assert.deepEqual(r.checks.map((c) => c.name), ['metrics', 'logs', 'traces', 'storage', 'control', 'agents', 'rules'])
  assert.deepEqual(names(r, true), r.checks.map((c) => c.name))
  assert.equal(r.samples, 9)
  assert.match(by.metrics.said, /^9 samples written, and returned by PromQL \d+\.\d s later$/)
  assert.match(by.logs.said, /^3 records written, and returned by LogQL/)
  assert.match(by.traces.said, /^a trace of 3 spans written, read back by its id and found by TraceQL/)
  assert.match(by.storage.said, /written, flushed to R2 and read back from one file/)
  assert.match(by.control.said, /^whoami knows the key \(tenant smoke\), with the scopes write, read, monitors:read, monitors:write$/)
  assert.match(by.agents.said, /computed what it was asked/)
  assert.match(by.rules.said, /^a recording rule was evaluated, and its result stored, .* after it was saved; the last evaluation was \d+ s ago$/)
  assert.equal(viz.store.groups.size, 0, 'the rule of the check is gone')
  assert.ok(viz.store.logs.some((l) => /^viz-smoke-storage-/.test(l.service)) && viz.store.logs.length === 63)
})

// What the operations review of December 2026 broke on a stage, one after another, while the smoke test passed; and more of the kind.
const BROKEN = [
  ['acknowledges everything and keeps nothing', { keepsNothing: true }, ['metrics', 'logs', 'traces', 'storage'], { metrics: /9 samples were accepted \(204\), and .* later PromQL returned 0 of the 9/, logs: /LogQL returned 0 lines/, traces: /by its id, answered 404/, storage: /LogQL counts 0 of them/ }],
  ['never writes to R2 (no queue, no consumer, no bucket, or a handler that throws)', { neverFlushes: true }, ['storage'], { storage: /0\.1 MB of log lines were accepted, and .* they are still read from the ingest buffer, not from a file/ }],
  ['loses rows on the way to a file', { lakeLosesOne: true }, ['storage'], { storage: /LogQL counts 59 of them/ }],
  ['refuses samples', { metricsRefused: true }, ['metrics'], { metrics: /Remote Write was not accepted: 400 bad request/ }],
  ['returns other values than were written', { wrongValues: true }, ['metrics'], { metrics: /PromQL returned 0 of the 9 samples written, and 9 that were not/ }],
  ['returns samples nobody wrote', { extraSamples: true }, ['metrics'], { metrics: /returned 9 of the 9 samples written, and 1 that were not/ }],
  ['loses a sample', { metricsLoseOne: true }, ['metrics'], { metrics: /returned 8 of the 9 samples written$/ }],
  ['answers what nobody foresaw', { oddAnswer: true }, ['metrics'], { metrics: /^the check itself broke: .*not iterable/ }],
  ['answers no PromQL', { query500: true }, ['metrics', 'rules'], { metrics: /PromQL answered 500 .*no ledger/, rules: /PromQL answered 500/ }],
  ['takes no logs', { logs500: true }, ['logs', 'storage'], { logs: /\/v1\/logs answered 500 .*logs broken/, storage: /\/v1\/logs answered 500/ }],
  ['takes logs and does not serve them', { logsQuery500: true }, ['logs', 'storage'], { logs: /3 records were accepted, and .* LogQL answered 500 log query broken/ }],
  ['takes part of the logs', { logsPartly: true }, ['logs', 'storage'], { logs: /\/v1\/logs refused 2 of what was sent: too old/ }],
  ['loses a log line', { logsLoseOne: true }, ['logs', 'storage'], { logs: /returned 2 lines, 2 of them of the 3 written/ }],
  ['has lost logs and traces altogether', { signalsOff: true }, ['logs', 'traces', 'storage'], { traces: /\/v1\/traces answered 404/ }],
  ['takes no traces', { traces500: true }, ['traces'], { traces: /\/v1\/traces answered 500/ }],
  ['loses a span', { tracesLoseOne: true }, ['traces'], { traces: /came back with the spans \["GET \/smoke","smoke read"\]/ }],
  ['cannot search traces', { search500: true }, ['traces'], { traces: /TraceQL answered 500 search broken/ }],
  ['finds no trace', { searchFindsNone: true }, ['traces'], { traces: /TraceQL found 0 traces, and not the one written/ }],
  ['finds every trace', { searchFindsAll: true }, ['traces'], { traces: /TraceQL found 2 traces, the one written among them/ }],
  ['has a control that fails', { control500: true }, ['control'], { control: /whoami answered 500/ }],
  ['takes the key for another tenant\'s', { otherTenant: true }, ['control'], { control: /names another tenant than smoke/ }],
  ['has tools that fail', { toolsFail: true }, ['agents'], { agents: /the tool query failed: .*the query service did not answer/ }],
  ['has tools that compute something else', { toolsWrong: true }, ['agents'], { agents: /was asked for 42 and answered .*41/ }],
  ['has lost its MCP server', { mcp404: true }, ['agents'], { agents: /\/mcp answered 404/ }],
  ['evaluates no rule', { rulesAsleep: true }, ['rules'], { rules: /a recording rule was saved, and .* it has recorded nothing; the last evaluation was 2\d\d s ago/ }],
  ['evaluates rules and loses what they record', { ruleResultLost: true }, ['rules'], { rules: /it has recorded nothing; the last evaluation was 0 s ago/ }],
  ['saves no rule', { rulesRefused: true }, ['rules'], { rules: /saving a recording rule answered 503/ }],
  ['has lost its ruler', { ruler404: true }, ['rules'], { rules: /saving a recording rule answered 404/ }],
]
for (const [what, faults, fails, said] of BROKEN)
  test(`a viz that ${what} fails at ${fails.join(', ')}, and nowhere else`, async () => {
    const { r, by, viz } = await checked(faults)
    assert.deepEqual(names(r, false), fails, JSON.stringify(r.checks))
    assert.equal(r.ok, false)
    assert.deepEqual(names(r, null), [])
    for (const [name, pattern] of Object.entries(said)) assert.match(by[name].said, pattern)
    assert.equal(viz.store.groups.size, 0)
  })

test('what answers wrongly at first and rightly later passes: right after a promotion a location may still run the version before', async () => {
  const { r } = await checked({ flaky: 2 }, { within: Object.fromEntries(Object.keys(WITHIN_MS).map((k) => [k, 2_000])) })
  assert.equal(r.ok, true, JSON.stringify(r.checks))
})

test('the key is in nothing the checks say, whoever echoes it', async () => {
  const { r, by } = await checked({ metricsRefused: true })
  assert.match(by.metrics.said, /400 bad request of viz_…/)
  assert.ok(!JSON.stringify(r).includes('o'.repeat(40)))
})

test('/mcp may answer as JSON or as an event stream', async () => {
  assert.equal((await checked({ mcpJson: true })).by.agents.ok, true)
})

test('a release that takes no logs or traces: not checked where that may be, a failure where it may not', async () => {
  const both = await checked({ signalsOff: true }, { mayBeOff: { logs: true, traces: true } })
  assert.equal(both.r.ok, true)
  assert.deepEqual(names(both.r, null), ['logs', 'traces', 'storage'])
  assert.match(both.by.traces.said, /takes no traces \(404\)/)
  const one = await checked({ signalsOff: true }, { mayBeOff: { logs: true, traces: false } })
  assert.deepEqual([names(one.r, null), names(one.r, false)], [['logs', 'storage'], ['traces']])
})

test('checks that the serving release cannot pass yet are named as not made, and nothing is asked for them', async () => {
  const { r, by, viz } = await checked({}, { only: ['metrics', 'logs', 'traces', 'storage'], why: 'an older control' })
  assert.equal(r.ok, true)
  assert.deepEqual(names(r, null), ['control', 'agents', 'rules'])
  assert.equal(by.agents.said, 'an older control')
  assert.deepEqual(Object.keys(viz.seen).filter((x) => /whoami|mcp|monitors/.test(x)), [])
})

test('a key given to us writes no rule: the tenant\'s own watchdog must be evaluated after the check began', async () => {
  const watched = (viz) => (viz.store.watched = true)
  const good = await checked({}, { own: false, before: watched })
  assert.equal(good.r.ok, true, JSON.stringify(good.r.checks))
  assert.match(good.by.rules.said, /^the tenant's watchdog was evaluated \d+ s ago, after this check began$/)
  assert.match(good.by.control.said, /^whoami knows the key, with the scopes/, 'which tenant that is is not for a public log')
  assert.deepEqual(Object.keys(good.viz.seen).filter((x) => /monitors/.test(x)), ['GET /api/v1/monitors'])

  const asleep = await checked({ rulesAsleep: true }, { own: false, before: watched })
  assert.deepEqual(names(asleep.r, false), ['rules'])
  assert.match(asleep.by.rules.said, /^no rule is evaluated: .* the watchdog was evaluated last 2\d\d s ago$/)

  const none = await checked({}, { own: false })
  assert.deepEqual([none.r.ok, names(none.r, null)], [true, ['rules']])
  assert.match(none.by.rules.said, /no rule was ever saved in this tenant/)

  const viz = await fakeViz({ keys: { [GIVEN]: { tenant: 'acme', scopes: ['write', 'read'] } } })
  try {
    const r = await checkData({ base: viz.url, key: GIVEN, within: WITHIN, tick: 5, lines: 60 })
    assert.deepEqual([r.ok, names(r, null), r.checks.at(-1).said], [true, ['rules'], 'the key lacks the scope monitors:read'])
  } finally {
    await viz.close()
  }
})

test('rules left behind by a smoke test that was killed are deleted after a quarter of an hour; a running one\'s and anybody else\'s are not', async () => {
  const s = Math.floor(Date.now() / 1000)
  const rules = [{ record: 'x', labels: {} }]
  const { viz, r } = await checked({}, {
    before: (v) => {
      for (const n of [`viz-deploy-${s - 1000}-abc`, `viz-deploy-${s - 60}-def`, 'viz-deploy-notes', 'monitors/1m', `my-viz-deploy-${s - 1000}-abc`]) v.store.groups.set(n, { rules, savedAt: Date.now() })
    },
  })
  assert.equal(r.ok, true, JSON.stringify(r.checks))
  assert.deepEqual([...viz.store.groups.keys()].sort(), ['monitors/1m', `my-viz-deploy-${s - 1000}-abc`, 'viz-deploy-notes', `viz-deploy-${s - 60}-def`].sort())
})

test('nobody asks for a key made a moment ago until control has seen it', async () => {
  const viz = await fakeViz({ keys: KEYS })
  const order = []
  let firstAt = null
  const real = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    const { pathname } = new URL(url)
    firstAt ??= Date.now()
    order.push(pathname)
    const res = await real(url, init)
    if (pathname.endsWith('/whoami')) order.push('control has seen it')
    return res
  }
  try {
    const start = Date.now()
    await checkData({ base: viz.url, key: OWN, own: true, tenant: 'smoke', within: WITHIN, tick: 5, settleMs: 120, lines: 60 })
    assert.deepEqual(order.slice(0, 2), ['/api/v1/control/whoami', 'control has seen it'])
    assert.equal(order.filter((p) => p.endsWith('/whoami')).length, 1)
    assert.ok(firstAt - start >= 115, `the first question came after ${firstAt - start} ms`)
  } finally {
    globalThis.fetch = real
    await viz.close()
  }
})

// ─────────────────────────────── the key ───────────────────────────────

const PLAN = { resources: { kv: { CONFIG: 'viz-config' }, r2: ['viz-lake'] } }
const stubKv = (namespaces = { 'viz-config': 'ns-prod', 'viz-dep-config': 'ns-dep' }) => {
  const calls = []
  return { calls, namespace: async (title) => (calls.push(['namespace', title]), namespaces[title] ?? null), put: async (...a) => void calls.push(['put', ...a]), remove: async (...a) => void calls.push(['remove', ...a]) }
}

test('the key: only the hash of its secret goes to Cloudflare, in a record that control takes and that ends by itself', async () => {
  const kv = stubKv()
  const now = Date.now()
  const k = await makeSmokeKey(PLAN, 'dep', kv, now)
  assert.match(k.key, /^viz_[A-Za-z0-9]{16}_[A-Za-z0-9]{40}$/, 'the shape every redactor knows')
  const [, keyId, secret] = k.key.split('_')
  assert.deepEqual(kv.calls[0], ['namespace', 'viz-dep-config'])
  const [, namespace, name, text, ttl] = kv.calls[1]
  assert.deepEqual([namespace, name, ttl], ['ns-dep', `key:${keyId}`, 900])
  assert.deepEqual(JSON.parse(text), { tenant: 'smoke', secretSha256: createHash('sha256').update(secret).digest('hex'), scopes: ['write', 'read', 'monitors:read', 'monitors:write'], disabled: false, deploy: { v: 1, endsAt: now + 900_000 } })
  assert.deepEqual(deployKeyOf(text, now), { secretSha256: createHash('sha256').update(secret).digest('hex'), endsAt: now + 900_000 })
  assert.ok(!JSON.stringify(kv.calls).includes(secret))
  assert.equal(await k.end(), null)
  assert.deepEqual(kv.calls.at(-1), ['remove', 'ns-dep', `key:${keyId}`])
  const other = await makeSmokeKey(PLAN, null, kv, now)
  assert.notEqual(other.key, k.key)
  assert.equal(kv.calls.at(-1)[1], 'ns-prod')
  assert.equal(configNamespace(PLAN, null), 'viz-config')
})

test('no key without the namespace or the write; one that cannot be deleted says when it ends', async () => {
  await assert.rejects(makeSmokeKey(PLAN, 'gone', stubKv()), /there is no KV namespace viz-gone-config/)
  await assert.rejects(makeSmokeKey(PLAN, null, { ...stubKv(), put: async () => { throw new Error('Cloudflare API 403') } }), /403/)
  const k = await makeSmokeKey(PLAN, null, { ...stubKv(), remove: async () => { throw new Error('unreachable') } }, Date.parse('2026-12-24T04:00:00Z'))
  assert.equal(await k.end(), 'its record could not be deleted (unreachable); it ends by itself at 2026-12-24T04:15:00.000Z')
})

test('letters and digits are drawn evenly: a byte past the last multiple of 62 is drawn again', () => {
  const bytes = [[255, 248, 0, 61], [62, 247, 249, 1]]
  assert.equal(base62(4, () => Buffer.from(bytes.shift())), '0z0z')
  const many = base62(62_000)
  assert.match(many, /^[A-Za-z0-9]{62000}$/)
  const count = {}
  for (const c of many) count[c] = (count[c] ?? 0) + 1
  assert.equal(Object.keys(count).length, 62)
  assert.ok(Math.min(...Object.values(count)) > 800 && Math.max(...Object.values(count)) < 1200, JSON.stringify(count))
})

test('the calls to KV: the namespace by its exact title, the value as plain text with its end, and a delete that finds nothing', async () => {
  const saved = [globalThis.fetch, process.env.CLOUDFLARE_API_TOKEN, process.env.CLOUDFLARE_ACCOUNT_ID]
  const calls = []
  process.env.CLOUDFLARE_API_TOKEN = 'dummy'
  process.env.CLOUDFLARE_ACCOUNT_ID = 'acct'
  globalThis.fetch = async (url, init) => {
    calls.push([init.method, String(url).replace(/^.*\/acct/, ''), init.headers['Content-Type'], init.body])
    if (init.method === 'DELETE') return Response.json({ success: false, errors: [{ code: 10009, message: 'key not found' }] }, { status: 404 })
    return Response.json({ success: true, result: init.method === 'GET' ? [{ id: 'n1', title: 'old-viz-config' }, { id: 'n2', title: 'CONFIG' }, { id: 'n3', title: 'viz-config' }] : null })
  }
  try {
    assert.equal(await KV.namespace('viz-config'), 'n3')
    assert.equal(await KV.namespace('viz-x-config'), null)
    await KV.put('n3', 'key:a1', '{"tenant":"smoke"}', 900)
    await KV.remove('n3', 'key:a1')
    assert.deepEqual(calls.slice(2), [['PUT', '/storage/kv/namespaces/n3/values/key%3Aa1?expiration_ttl=900', 'text/plain', '{"tenant":"smoke"}'], ['DELETE', '/storage/kv/namespaces/n3/values/key%3Aa1', undefined, undefined]])
  } finally {
    globalThis.fetch = saved[0]
    for (const [i, name] of ['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID'].entries()) {
      if (saved[i + 1] === undefined) delete process.env[name]
      else process.env[name] = saved[i + 1]
    }
  }
})
