// What somebody who runs a viz can see of it from outside, and what anybody else must not: the health
// check, the one-time bootstrap route, which Workers are public, and whether each part of the platform
// (three signals, rules, the control plane, the agents' endpoint) does its work, not only answers.
// What needs the Cloudflare account or a deploy meanwhile is in e2e/ops/, each script saying how to run it.
import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { attrs, cleanup, eventually, hexId, http, loki, mint, ns, ok, onCleanup, otlp, prom, remoteWrite, runId, target, tempo } from '../lib/viz.mjs'

after(cleanup)

const WORKERS = ['publisher', 'ingest', 'control', 'query', 'ruler', 'mcp']
/** A write and read key and a monitors key for the file, made once. */
let made
const keys = () => (made ??= mint(['write', 'read', 'monitors:read', 'monitors:write']).then((k) => k.key))

// ───────────────────────── the health check ─────────────────────────

test('OPS-01 /healthz needs no key, is never cached, and says of every backend whether it answers and how fast', async () => {
  const res = ok(await http('GET', '/healthz'), 200)
  assert.match(res.headers.get('cache-control') ?? '', /no-store/)
  assert.equal(res.json.status, 'healthy')
  assert.deepEqual(Object.keys(res.json.backends).sort(), ['control', 'ingest', 'mcp', 'query', 'ruler'])
  for (const [name, b] of Object.entries(res.json.backends)) assert.ok(b.ok === true && b.status === 200 && Number.isFinite(b.ms), `${name}: ${JSON.stringify(b)}`)
})

test('OPS-02 /healthz names the release that serves: its commit, or when it was made if somebody deployed by hand', async () => {
  const { release } = ok(await http('GET', '/healthz'), 200).json
  // `local-<UTC time>` is what deploy/deploy.sh calls a release when nobody tells it the commit.
  assert.match(release, /^([0-9a-f]{40}|local-\d{8}T\d{6})$/)
})

test('OPS-03 /healthz says which release each part runs, so a deploy that stopped half way shows', { todo: 'OPS-F6: only the gateway\'s release is given; after a deploy that stopped half way it still names the old one, or already the new one, with nothing said of the other Workers' }, async () => {
  const { backends } = ok(await http('GET', '/healthz'), 200).json
  for (const [name, b] of Object.entries(backends)) assert.equal(typeof b.release, 'string', name)
})

test('OPS-04 /healthz covers every Worker of the deployment, the publisher too', { todo: 'OPS-F6: viz-publisher is not asked, so a publisher that is down looks healthy' }, async () => {
  const { backends } = ok(await http('GET', '/healthz'), 200).json
  assert.ok('publisher' in backends)
})

// ───────────────────────── what must not be public ─────────────────────────

test('OPS-05 nobody can make a tenant: without a one-time secret the bootstrap route is the ordinary 404', async () => {
  const nowhere = await http('POST', `/api/v1/no-such-route-${runId}`)
  assert.equal(nowhere.status, 404)
  for (const headers of [{}, { Authorization: `Bearer ${'A'.repeat(43)}` }, { Authorization: `Bearer ${target().owner}` }]) {
    const res = await http('POST', '/api/v1/bootstrap', { headers })
    assert.equal(res.status, 404)
    assert.equal(res.text, nowhere.text, 'the same answer as for a path that does not exist')
  }
})

test('OPS-06 only the gateway has a public address: no other Worker of the deployment answers on workers.dev', async (t) => {
  const { hostname } = target()
  if (!hostname.includes('-gateway.')) return t.skip('the deployment is behind a domain of its own: the names of its Workers cannot be told from it')
  for (const w of WORKERS) {
    const host = hostname.replace('-gateway.', `-${w}.`)
    const res = await http('GET', `https://${host}/healthz`)
    assert.equal(res.status, 404, `viz-…-${w}`)
    assert.ok(!res.text.startsWith('ok'), `viz-…-${w} answers its health check in public`)
  }
})

// ───────────────────────── every part does its work ─────────────────────────

test('OPS-07 within a minute of being written, a sample, a log line and a trace are each read back whole', async () => {
  const key = await keys()
  const t = Date.now() - 2_000
  const trace = hexId(16)
  const root = hexId(8)
  const span = (spanId, parentSpanId, name) => ({ traceId: trace, spanId, ...(parentSpanId ? { parentSpanId } : {}), name, kind: 2, startTimeUnixNano: ns(t), endTimeUnixNano: ns(t + 25) })
  const resource = { attributes: attrs({ 'service.name': `ops-${runId}` }) }
  const answers = await Promise.all([
    remoteWrite(key, [{ labels: { __name__: 'e2e_ops_parts', run: runId }, samples: [[t, 7.25]] }]),
    otlp(key, 'logs', { resourceLogs: [{ resource, scopeLogs: [{ logRecords: [{ timeUnixNano: ns(t), severityText: 'WARN', body: { stringValue: `the only line of ${runId}` } }] }] }] }),
    otlp(key, 'traces', { resourceSpans: [{ resource, scopeSpans: [{ spans: [span(root, null, 'request'), span(hexId(8), root, 'query')] }] }] }),
  ])
  assert.deepEqual(answers.map((r) => r.status), [204, 200, 200])
  await eventually('the sample', async () => (await prom.query(key, `e2e_ops_parts{run="${runId}"}`)).result[0]?.value[1] === '7.25')
  const lines = await eventually('the log line', async () => {
    const got = (await loki.range(key, `{service_name="ops-${runId}"}`, { start: ns(t - 60_000), end: ns(t + 60_000) })).result.flatMap((s) => s.values)
    return got.length > 0 && got
  })
  assert.deepEqual(lines.value.map(([at, line]) => [at, line]), [[ns(t), `the only line of ${runId}`]])
  const { value } = await eventually('the trace', async () => {
    const res = await tempo.trace(key, trace)
    return res.status === 200 && res.json
  })
  const spans = (value.batches ?? value.trace?.resourceSpans ?? value.resourceSpans).flatMap((b) => b.scopeSpans.flatMap((s) => s.spans))
  assert.deepEqual(spans.map((s) => s.name).sort(), ['query', 'request'])
})

test('OPS-08 rules are evaluated on time: a recording rule every 10 s leaves one sample every 10 s', async () => {
  const key = await keys()
  const group = `e2e-ops-${runId}`
  onCleanup(`rule group ${group}`, async () => ok(await http('DELETE', `/api/v1/monitors/groups/${group}`, { key }), 200, 404))
  ok(await http('PUT', `/api/v1/monitors/groups/${group}`, { key, json: { interval: '10s', rules: [{ record: `e2e_ops_beat_${runId}`, expr: 'vector(1)' }] } }), 200)
  const samples = async () => (await prom.query(key, `e2e_ops_beat_${runId}[5m]`)).result[0]?.values.map(([at]) => Math.round(at * 1000)) ?? []
  const { value } = await eventually('five recorded samples', async () => {
    const got = await samples()
    return got.length >= 5 && got
  }, { within: 120_000, every: 3_000 })
  for (let i = 1; i < value.length; i++) assert.equal(value[i] - value[i - 1], 10_000, `the samples are at ${value.map((x) => x - value[0]).join(', ')} ms`)
})

test('OPS-09 the watchdog rule of the tenant is evaluated and always fires, so that its absence can be alerted on', async () => {
  const key = await keys()
  const { value } = await eventually('the watchdog to have been evaluated', async () => {
    const { watchdog, nowMs } = ok(await http('GET', '/api/v1/monitors', { key }), 200).json
    return watchdog?.lastEvaluationMs && { ...watchdog, nowMs }
  }, { within: 120_000, every: 3_000 })
  assert.equal(value.firing, true)
  // It runs every minute, but the time shown may be five minutes older than the last run: a ruler that
  // was started again knows only what it last wrote down (`heartbeatMs`, contracts/rules.ts). OPS-08
  // shows by the samples of a rule that rules do run on time.
  const age = value.nowMs - value.lastEvaluationMs
  assert.ok(age < 6.5 * 60_000, `last evaluated ${Math.round(age / 1000)} s ago`)
})

test('OPS-10 a rule that cannot be evaluated is shown as failing, with the reason, in the rules API and in the list of monitors', async () => {
  const key = await keys()
  const t = Date.now()
  // Two series on each side with the same matching label: PromQL refuses the match, as Prometheus does.
  ok(await remoteWrite(key, ['a', 'b'].flatMap((x) => ['left', 'right'].map((side) => ({ labels: { __name__: `e2e_ops_${side}`, run: runId, one: '1', other: x }, samples: [[t, 1]] })))), 204)
  await eventually('the four series', async () => (await prom.query(key, `count({__name__=~"e2e_ops_(left|right)", run="${runId}"})`)).result[0]?.value[1] === '4')
  const name = `e2e ops cannot be evaluated ${runId}`
  const created = ok(await http('POST', '/api/v1/monitors', { key, json: { name, query: `e2e_ops_left{run="${runId}"} * on (one) e2e_ops_right{run="${runId}"}`, condition: { op: '>', threshold: 0 }, for: '0s', interval: '10s', message: 'never' } }), 201).json
  onCleanup(`monitor ${name}`, async () => ok(await http('DELETE', `/api/v1/monitors/${created.id}`, { key }), 200, 404))
  await eventually('the monitor to be shown as failing', async () => {
    const m = ok(await http('GET', '/api/v1/monitors', { key }), 200).json.monitors.find((m) => m.id === created.id)
    return m?.state === 'error'
  }, { within: 60_000, every: 2_000 })
  const rule = ok(await http('GET', '/api/v1/rules', { key }), 200).json.data.groups.flatMap((g) => g.rules).find((r) => r.name === name)
  assert.equal(rule.health, 'err')
  assert.match(rule.lastError, /many-to-many|duplicate/i)
})

test('OPS-11 the control plane and the agents\' endpoint do their work with a key: whoami, an MCP tool call', async () => {
  const key = await keys()
  // A location that was asked for the key before it had arrived there may refuse it for up to 60 s more.
  await eventually('whoami', async () => (await http('GET', '/api/v1/control/whoami', { key })).status === 200)
  const call = async (id, method, params) => {
    const res = ok(await http('POST', '/mcp', { key, headers: { Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2025-06-18' }, json: { jsonrpc: '2.0', id, method, params } }), 200)
    return res.json ?? JSON.parse(res.text.split('\n').find((l) => l.startsWith('data:')).slice(5))
  }
  const { value: tools } = await eventually('the list of tools', async () => (await call(1, 'tools/list', {})).result.tools)
  assert.ok(tools.some((t) => t.name === 'query'))
  const { result } = await call(2, 'tools/call', { name: 'query', arguments: { expr: 'vector(42)', instant: true } })
  assert.notEqual(result.isError, true, JSON.stringify(result).slice(0, 300))
  assert.match(JSON.stringify(result), /42/)
})

// ───────────────────────── a sender under refusal ─────────────────────────

test('OPS-12 a write that is refused says so before anything is stored, and the same body is counted once however often it is sent', async () => {
  const key = await keys()
  const t = Date.now() - 1_000
  const series = Array.from({ length: 50 }, (_, i) => ({ labels: { __name__: 'e2e_ops_resent', run: runId, i: String(i) }, samples: [[t, i]] }))
  ok(await remoteWrite(`viz_${'A'.repeat(16)}_${'B'.repeat(40)}`, series), 401)
  // Sent five times at once, as a sender does whose first answers were lost.
  const answers = await Promise.all(Array.from({ length: 5 }, () => remoteWrite(key, series)))
  for (const a of answers) ok(a, 204, 429, 503)
  assert.ok(answers.some((a) => a.status === 204))
  for (const a of answers) if (a.status !== 204) assert.ok(Number(a.headers.get('retry-after')) > 0, `${a.status} without Retry-After`)
  await eventually('all fifty series', async () => (await prom.query(key, `count(e2e_ops_resent{run="${runId}"})`)).result[0]?.value[1] === '50')
  // A later write of the same sender has arrived: whatever the five left behind has too.
  ok(await remoteWrite(key, [{ labels: { __name__: 'e2e_ops_resent_after', run: runId }, samples: [[t + 1, 1]] }]), 204)
  await eventually('a later write', async () => (await prom.query(key, `e2e_ops_resent_after{run="${runId}"}`)).result.length === 1)
  const counted = (await prom.query(key, `sum(count_over_time(e2e_ops_resent{run="${runId}"}[10m]))`)).result[0]?.value[1]
  assert.equal(counted, '50')
})

// ───────────────────────── why is it slow? ─────────────────────────

test('OPS-39 the headers of an answer say how long its query computed, so that a heavy query can be told from a slow store', { todo: 'OPS-F13: X-Viz-Engine-Ms is 0 in every answer' }, async () => {
  // 950,000 evaluations and no stored data: most of a second of computing, nothing to wait for.
  const res = ok(await http('GET', '/api/v1/query', { key: await keys(), query: { query: 'quantile_over_time(0.9, (sin(vector(time())) + cos(vector(time())))[11d:1s])' } }), 200)
  assert.ok(Number(res.headers.get('x-viz-engine-ms')) > 0, `x-viz-engine-ms: ${res.headers.get('x-viz-engine-ms')} for a query that took ${Math.round(res.ms)} ms`)
})
