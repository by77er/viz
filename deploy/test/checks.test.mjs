// node --test deploy/test/: what the smoke test asks of a viz with a key (lib/checks.mjs), against a viz in this process that is
// broken in one way after another (fake-viz.mjs). Nothing outside this process is reached.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { WITHIN_MS, askKey, checkData } from '../lib/checks.mjs'
import { fakeViz } from './fake-viz.mjs'

/** One key that may write rules, and one that may only read them. */
const WRITER = `viz_${'O'.repeat(16)}_${'o'.repeat(40)}`
const READER = `viz_${'G'.repeat(16)}_${'g'.repeat(40)}`
const KEYS = { [WRITER]: { tenant: 'smoke', scopes: ['write', 'read', 'monitors:read', 'monitors:write'] }, [READER]: { tenant: 'acme', scopes: ['write', 'read', 'monitors:read'] } }
/** Long enough for this fake, which needs some tens of milliseconds, and short for a check that must give up. */
const WITHIN = Object.fromEntries(Object.keys(WITHIN_MS).map((k) => [k, 400]))

/** Runs the checks against a viz with `faults`: `{ r, by, viz }`, `by` the checks by name. The viz is closed after. */
async function checked(faults, { key = WRITER, viz: options = {}, before = () => {}, ...more } = {}) {
  const viz = await fakeViz({ keys: KEYS, faults, ...options })
  try {
    before(viz)
    const r = await checkData({ base: viz.url, key, within: WITHIN, tick: 5, lines: 60, ...more })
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
  assert.match(by.control.said, /^whoami knows the key, with the scopes write, read, monitors:read, monitors:write$/, 'which tenant that is is not for a public log')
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
  ['has rows in a file twice', { lakeRepeatsOne: true }, ['storage'], { storage: /LogQL counts 61 of them/ }],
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
  ['has a control that fails', { control500: true }, ['control'], { control: /whoami answered 500/, rules: /no rule was ever saved in this tenant/ }, ['rules']],
  ['has tools that fail', { toolsFail: true }, ['agents'], { agents: /the tool query failed: .*the query service did not answer/ }],
  ['has tools that compute something else', { toolsWrong: true }, ['agents'], { agents: /was asked for 42 and answered .*41/ }],
  ['has lost its MCP server', { mcp404: true }, ['agents'], { agents: /\/mcp answered 404/ }],
  ['evaluates no rule', { rulesAsleep: true }, ['rules'], { rules: /a recording rule was saved, and .* it has recorded nothing; the last evaluation was 2\d\d s ago/ }],
  ['evaluates rules and loses what they record', { ruleResultLost: true }, ['rules'], { rules: /it has recorded nothing; the last evaluation was 0 s ago/ }],
  ['saves no rule', { rulesRefused: true }, ['rules'], { rules: /saving a recording rule answered 503/ }],
  ['has lost its ruler', { ruler404: true }, ['rules'], { rules: /saving a recording rule answered 404/ }],
]
for (const [what, faults, fails, said, notMade = []] of BROKEN)
  test(`a viz that ${what} fails at ${fails.join(', ')}, and nowhere else`, async () => {
    const { r, by, viz } = await checked(faults)
    assert.deepEqual(names(r, false), fails, JSON.stringify(r.checks))
    assert.equal(r.ok, false)
    assert.deepEqual(names(r, null), notMade)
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

test('with a key that may only read rules none is written: the tenant\'s own watchdog must be evaluated after the check began', async () => {
  const watched = (viz) => (viz.store.watched = true)
  const good = await checked({}, { key: READER, before: watched })
  assert.equal(good.r.ok, true, JSON.stringify(good.r.checks))
  assert.match(good.by.rules.said, /^the tenant's watchdog was evaluated \d+ s ago, after this check began$/)
  assert.deepEqual(Object.keys(good.viz.seen).filter((x) => /monitors/.test(x)), ['GET /api/v1/monitors'])

  const asleep = await checked({ rulesAsleep: true }, { key: READER, before: watched })
  assert.deepEqual(names(asleep.r, false), ['rules'])
  assert.match(asleep.by.rules.said, /^no rule is evaluated: .* the watchdog was evaluated last 2\d\d s ago\. Where a ruler was put back just now, rules go on at the next quarter hour/)

  const none = await checked({}, { key: READER })
  assert.deepEqual([none.r.ok, names(none.r, null)], [true, ['rules']])
  assert.match(none.by.rules.said, /no rule was ever saved in this tenant/)

  const viz = await fakeViz({ keys: { [READER]: { tenant: 'acme', scopes: ['write', 'read'] } } })
  try {
    const r = await checkData({ base: viz.url, key: READER, within: WITHIN, tick: 5, lines: 60 })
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

test('an answer of whoami that lacks something is not quoted: it may name the tenant', async () => {
  const { by, r } = await checked({ whoamiShort: true })
  assert.equal(by.control.ok, false)
  assert.match(by.control.said, /whoami answered 200 without a list of scopes/)
  assert.doesNotMatch(JSON.stringify(r), /"tenant|smoke"/)
})

test('whether the key can be used is asked in one question: a key that is refused or lacks a scope is told from a viz in trouble and from none', async () => {
  const LESS = `viz_${'L'.repeat(16)}_${'l'.repeat(40)}`
  const ask = async (faults, key = READER) => {
    const viz = await fakeViz({ keys: { ...KEYS, [LESS]: { tenant: 'acme', scopes: ['read'] } }, faults })
    try {
      return { ...(await askKey({ base: viz.url, key, tick: 5 })), url: viz.url, times: viz.seen['GET /api/v1/control/whoami'] }
    } finally {
      await viz.close()
    }
  }
  const good = await ask({})
  assert.deepEqual([good.state, good.why, good.times], ['works', null, 1], 'a key that may not write rules is enough')
  const unknown = await ask({}, `viz_${'X'.repeat(16)}_${'x'.repeat(40)}`)
  assert.deepEqual([unknown.state, unknown.times], ['refused', 1])
  assert.match(unknown.why, /^the key in SMOKE_KEY does not work here \(whoami answered it 401 before the deploy\)$/)
  const less = await ask({}, LESS)
  assert.deepEqual([less.state, less.why], ['refused', 'the key in SMOKE_KEY lacks the scope write'])
  const sick = await ask({ control500: true })
  assert.deepEqual([sick.state, sick.times], ['unknown', 3])
  assert.match(sick.why, /whoami answered 500/)
  assert.deepEqual([(await ask({ whoamiShort: true })).state, (await ask({ flaky: 2 })).state], ['unknown', 'works'])
  assert.equal((await askKey({ base: good.url, key: READER, tick: 5 })).state, 'absent', 'nothing listens there any more')
})
