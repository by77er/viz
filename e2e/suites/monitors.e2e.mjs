// Monitors, from the definition to the message: what the API takes and refuses, the life of an alert
// on an exact clock, recording rules, backtests, and what a webhook receiver is sent.
//
// How an alert's life is judged: a rule group is evaluated at `offset + n × interval`, and the answer
// that saves it says when next, so the time of every evaluation is known beforehand. The tests write
// the series themselves, 2.5 s before the evaluation that is to see them, so what Prometheus'
// documented rules make of them can be written down: `pending@1 firing@3 resolved@6`. The monitor's
// history must say exactly that, to the millisecond.
//
// The tests of a describe block run side by side, each with a rule group of its own; the file takes
// about as long as its longest test.
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { after, before, describe, test } from 'node:test'
import { cleanup, eventually, http, mint, ok, onCleanup, prom, remoteWrite, runId, sleep, target } from '../lib/viz.mjs'
import { STALE, addToNotifier, groupsOf, life, monitorsApi, named, openSink } from '../lib/monitors.mjs'

after(cleanup)

const SEC = 1_000
const R = `run="${runId}"`
let api // may read, change and acknowledge monitors
let group // makes a rule group on a known clock (lib/monitors.mjs)
let reader // reads data
let w // writes it
before(async () => {
  const [m, r, d] = await Promise.all([mint(['monitors:read', 'monitors:write', 'monitors:ack']), mint(['read']), mint(['write'])])
  api = monitorsApi(m.key)
  reader = r.key
  w = d.key
  group = groupsOf(api, w)
})

/** A monitor or a refusal; what was made is taken away at the end. */
const create = async (monitor, query) => {
  const res = await api.create(monitor, query)
  if (res.status === 201) onCleanup(`monitor ${monitor.name}`, async () => ok(await api.remove(res.json.id), 200, 404))
  return res
}
const made = async (monitor) => ok(await create(monitor), 201).json
const get = async (id) => ok(await api.get(id), 200).json
const listed = async (id) => (await api.list()).monitors.find((m) => m.id === id)

// ───────────────────────── definitions ─────────────────────────

describe('defining monitors', { concurrency: true }, () => {
  const KINDS = {
    threshold: {
      give: { query: 'sum(rate(e2e_none[5m]))', condition: { op: '>', threshold: 0.5, unit: 'req/s' }, for: '5m', keepFiringFor: '2m', noData: 'alerting', noDataFor: '3m', labels: { severity: 'page', team: 'a' }, annotations: { dashboard: 'd1' }, message: 'errors at {{ $value }}', description: 'why', runbookUrl: 'https://example.com/r', owner: 'team a' },
      read: { expr: '(sum(rate(e2e_none[5m]))) > 0.5', query: 'sum(rate(e2e_none[5m]))', condition: { op: '>', threshold: 0.5, unit: 'req/s' }, thresholdText: '> 0.5 req/s for 5m', forMs: 300_000, keepFiringForMs: 120_000, noData: 'alerting', noDataForMs: 180_000, labels: { severity: 'page', team: 'a' }, message: 'errors at {{ $value }}', description: 'why', runbookUrl: 'https://example.com/r', owner: 'team a' },
    },
    expression: { give: { expr: 'e2e_none == 0' }, read: { expr: 'e2e_none == 0', query: null, condition: null, forMs: 0, keepFiringForMs: 0, noData: 'ok', labels: {} } },
    anomaly: { give: { query: 'e2e_none', anomaly: { detector: 'threshold', params: { above: 500 }, severity: 'page', unit: 'ms' } }, read: { query: 'e2e_none', condition: null, forMs: 0, keepFiringForMs: 600_000 } },
    slo: {
      give: { slo: { objective: 0.999, sli: { bad: 'sum(increase(e2e_none{code="500"}[$window]))', total: 'sum(increase(e2e_none[$window]))' } } },
      read: { query: null, condition: null },
    },
  }

  test('MON-01 each kind of monitor (threshold, expression, anomaly, SLO) is created, read back, listed, replaced under the same id, and deleted', async () => {
    for (const [kind, { give, read }] of Object.entries(KINDS)) {
      const monitor = { name: named(kind), group: named(`kinds ${kind}`), ...give }
      const { id } = await made(monitor)
      const { monitor: got, history } = await get(id)
      assert.deepEqual(Object.fromEntries(Object.keys(read).map((k) => [k, got[k]])), read, kind)
      assert.equal(got.name, monitor.name)
      assert.equal(kind === 'anomaly' ? got.anomaly.detector : kind === 'slo' ? got.slo.objective : null, { anomaly: 'threshold', slo: 0.999 }[kind] ?? null)
      assert.deepEqual(history.entries.map((e) => e.kind), ['created'])
      assert.equal((await listed(id)).name, monitor.name)

      const renamed = ok(await api.put(id, { ...monitor, name: named(`${kind} renamed`) }), 200).json
      assert.equal(renamed.id, id)
      const after = await get(id)
      assert.equal(after.monitor.name, named(`${kind} renamed`))
      assert.deepEqual(after.history.entries.map((e) => e.kind), ['created', 'edited'], 'the history is kept')

      assert.deepEqual(ok(await api.remove(id), 200).json, { dryRun: false, deleted: true, id, firingAlertsResolved: 0 })
      assert.equal(await listed(id), undefined)
      for (const res of [await api.get(id), await api.put(id, monitor), await api.remove(id)]) assert.equal(res.status, 404, res.what)
    }
  })

  test('MON-02 every write has a dry run, by `?dryRun=true` or `"dryRun": true`, that answers what would happen and changes nothing', async () => {
    const monitor = { name: named('dry'), group: named('dry'), expr: 'e2e_none == 1' }
    const none = async () => {
      assert.ok(!(await api.list()).monitors.some((m) => m.name === monitor.name))
      assert.ok(!(await api.groups()).some((g) => g.name === monitor.group))
    }
    for (const res of [await create(monitor, { dryRun: true }), await create({ ...monitor, dryRun: true })]) {
      assert.equal(ok(res, 200).json.dryRun, true)
      assert.deepEqual([res.json.expr, res.json.group], [monitor.expr, monitor.group])
    }
    const rules = [{ alert: monitor.name, expr: monitor.expr }]
    assert.equal(ok(await api.putGroup(monitor.group, { rules }, { dryRun: true }), 200).json.dryRun, true)
    assert.equal(ok(await api.putGroup(monitor.group, { rules, dryRun: true }), 200).json.dryRun, true)
    assert.equal(ok(await api.raw('POST', '/rulefile', { json: { groups: [{ name: monitor.group, rules }] }, query: { dryRun: true } }), 200).json.dryRun, true)
    await none()

    const { id } = await made(monitor)
    const before = await get(id)
    for (const res of [
      await api.put(id, { ...monitor, expr: 'e2e_none == 2' }, { dryRun: true }), await api.put(id, { ...monitor, expr: 'e2e_none == 2', dryRun: true }),
      await api.remove(id, { dryRun: true }), await api.removeGroup(monitor.group, { dryRun: true }),
      await api.act(id, 'acknowledge', { dryRun: true }), await api.act(id, 'silence', { duration: '5m', dryRun: true }),
    ]) assert.equal(ok(res, 200).json.dryRun, true, res.what)
    const now = await get(id)
    assert.equal(now.monitor.expr, monitor.expr)
    assert.deepEqual(now.history, before.history)
  })

  test('MON-03 a `dryRun` in another spelling, or in the body of a DELETE, is refused or taken as a dry run, never carried out', async () => {
    const done = []
    const at = { group: named('dry spelled'), expr: 'e2e_none == 1' }
    const tries = [[{ dryRun: 'true' }], [{ dryRun: 1 }], [{}, { dryRun: 'TRUE' }], [{}, { dryRun: 'yes' }], [{}, { dryRun: '' }]]
    for (const [i, [body, query]] of tries.entries()) if ((await create({ name: named(`dry ${i}`), ...at, ...body }, query)).status === 201) done.push(['POST', body, query])
    const { id } = await made({ name: named('dry delete'), ...at })
    await api.raw('DELETE', `/${id}`, { json: { dryRun: true } })
    if ((await api.get(id)).status === 404) done.push(['DELETE', { dryRun: true }])
    assert.deepEqual(done, [])
  })

  test('MON-04 a wrong monitor is refused with 422, which says where, what is wrong and what to write instead', async () => {
    const good = { name: named('wrong'), group: named('wrong'), query: 'e2e_none', condition: { op: '>', threshold: 1 } }
    const wrong = [
      [{ name: undefined }, 'name', 'Give the monitor a name.'],
      [{ condition: undefined }, 'condition', 'Add { "op": ">", "threshold": 0.5 }.'],
      [{ expr: 'e2e_none > 1' }, 'expr', 'Remove one of them.'],
      [{ condition: { op: '=>', threshold: 1 } }, 'condition.op', 'Use ">" for "above" and "<" for "below".'],
      [{ condition: { op: '>', threshold: '1' } }, 'condition.threshold', 'Give the threshold in the unit the query returns: a ratio of 1% is 0.01.'],
      [{ query: 'sum(e2e_none' }, 'query', 'Check that every "(" has a matching ")".'],
      [{ for: '5 minutes' }, 'for', 'Use units y, w, d, h, m, s, ms in that order, e.g. "5m" or "1h30m".'],
      [{ interval: '1s' }, 'interval', 'Use an interval of at least 10s.'],
      [{ labels: { 'team-name': 'x' } }, 'labels.team-name', 'Names start with a letter or underscore and contain only letters, digits and underscores.'],
      [{ noData: 'page' }, 'noData', 'Use "ok" (resolve), "alerting" (fire after noDataFor) or "keep" (keep the last state).'],
    ]
    for (const [change, path, fix] of wrong) {
      const res = await create({ ...good, ...change })
      assert.equal(res.status, 422, `${path}: ${res.text.slice(0, 200)}`)
      const p = res.json.problems.find((x) => x.path === path)
      assert.ok(p, `${path} is named in ${res.text}`)
      assert.equal(p.fix, fix, path)
      assert.ok(p.message.length > 0)
    }
    const unknown = await create({ ...good, treshold: 3 })
    assert.deepEqual([unknown.status, unknown.json.problems[0].path], [422, 'treshold'])
    assert.match(unknown.json.problems[0].fix, /^A monitor has: name, expr, query, condition, /)
    const many = await create({ ...good, name: '', noData: 'y', condition: { op: '=>', threshold: '1' } })
    assert.deepEqual([many.status, many.json.problems.map((p) => p.path)], [422, ['name', 'condition.op', 'condition.threshold', 'noData']])
    assert.equal(many.json.error.message, '4 problems found; nothing was saved')
    assert.ok(!(await api.groups()).some((g) => g.name === good.group))
  })

  test('MON-05 a rule group is saved whole, says when it will be evaluated, is replaced and deleted, and a mistake in one rule saves none', async () => {
    const name = named('whole')
    const rules = [{ record: `e2e:none_${runId}`, expr: 'sum(e2e_none)', labels: { team: 'a' } }, { alert: 'Whole', expr: `e2e:none_${runId} > 1`, for: '1m', labels: { severity: 'page' }, annotations: { summary: 'it is {{ $value }}' } }]
    const res = ok(await api.putGroup(name, { interval: '30s', rules }), 200).json
    onCleanup('group whole', async () => ok(await api.removeGroup(name), 200, 404))
    const g = res.groups[0]
    assert.deepEqual([g.name, g.intervalMs, g.rules.map((r) => [r.name, r.kind])], [name, 30_000, [[`e2e:none_${runId}`, 'record'], ['Whole', 'alert']]])
    assert.equal((g.nextEvaluationMs - g.offsetMs) % 30_000, 0)
    assert.ok(g.nextEvaluationMs > Date.now() - 5 * SEC && g.nextEvaluationMs <= Date.now() + 30 * SEC)

    const read = (await api.groups()).find((x) => x.name === name)
    const plain = (r) => Object.fromEntries(['record', 'alert', 'expr', 'for', 'labels', 'annotations'].filter((k) => r[k] !== undefined).map((k) => [k, r[k]]))
    assert.deepEqual([read.interval, read.rules.map(plain)], ['30s', rules])

    const bad = await api.putGroup(name, { interval: '30s', rules: [rules[0], { alert: 'Whole', expr: 'sum(' }] })
    assert.equal(bad.status, 422)
    assert.match(bad.json.problems[0].path, /rules\[1\]/)
    assert.deepEqual((await api.groups()).find((x) => x.name === name).rules.map(plain), rules, 'the saved group is untouched')

    ok(await api.putGroup(name, { interval: '30s', rules: [rules[0]] }), 200)
    assert.deepEqual((await api.groups()).find((x) => x.name === name).rules.map(plain), [rules[0]])
    ok(await api.removeGroup(name), 200)
    assert.ok(!(await api.groups()).some((x) => x.name === name))
    assert.equal((await api.removeGroup(name)).status, 404)
  })

  const FILE = (run) => `groups:
  - name: imported ${run}
    interval: 1m
    rules:
      - record: job:e2e_${run}:rate5m
        expr: sum by (job) (rate(e2e_none[5m]))
      # What a busy service looks like.
      - alert: HighErrorRate
        expr: |
          sum(rate(e2e_none{code=~"5.."}[5m]))
            / sum(rate(e2e_none[5m])) > 0.05
        for: 10m
        keep_firing_for: 5m
        labels:
          severity: page
        annotations:
          summary: 'High error rate: {{ $value | humanizePercentage }}'
          description: "{{ $labels.job }} on {{ $labels.instance }}"
`
  test('MON-06 a Prometheus rule file is imported as it is, and its export imports again as the same groups', async () => {
    const name = `imported ${runId}`
    onCleanup('the imported group', async () => ok(await api.removeGroup(name), 200, 404))
    const post = (body) => api.raw('POST', '/rulefile', { body, headers: { 'Content-Type': 'application/yaml' } })
    ok(await post(FILE(runId)), 200)
    const read = async () => (await api.groups()).find((g) => g.name === name)
    const first = await read()
    const plain = (r) => [r.record ?? r.alert, r.expr, r.for, r.keep_firing_for, r.labels, r.annotations]
    const want = [
      [`job:e2e_${runId}:rate5m`, 'sum by (job) (rate(e2e_none[5m]))', undefined, undefined, undefined, undefined],
      ['HighErrorRate', 'sum(rate(e2e_none{code=~"5.."}[5m]))\n  / sum(rate(e2e_none[5m])) > 0.05\n', '10m', '5m', { severity: 'page' }, { summary: 'High error rate: {{ $value | humanizePercentage }}', description: '{{ $labels.job }} on {{ $labels.instance }}' }],
    ]
    assert.deepEqual([first.interval, first.rules.map(plain)], ['1m', want])

    // Only this run's group out of the export: the file has every group of the tenant.
    const res = ok(await api.raw('GET', '/rulefile', { query: { extensions: false } }), 200)
    assert.match(res.headers.get('content-type'), /yaml/)
    const mine = res.text.split(/^groups:\n/m)[1].split(/^(?= {2}- name:)/m).find((g) => g.startsWith(`  - name: ${name}\n`))
    ok(await api.removeGroup(name), 200)
    ok(await post(`groups:\n${mine}`), 200)
    assert.deepEqual((await read()).rules.map(plain), want)
  })

  test('MON-07 the exported rule file has only what a Prometheus rule file may have', { todo: 'MON-F14: every alerting rule carries `monitor:`, which Prometheus and promtool refuse; ?extensions=false leaves it out, and the documentation does not say so' }, async () => {
    const { id } = await made({ name: named('export'), group: named('export'), expr: 'e2e_none == 7' })
    const res = ok(await api.raw('GET', '/rulefile'), 200)
    await api.remove(id)
    // By the rule's own first line: the group's name stands at the end of the rule before it.
    const rule = res.text.split(/^(?=\s*- (?:alert|record):)/m).find((b) => /^\s*- alert:/.test(b) && b.split('\n', 1)[0].includes(named('export')))
    assert.ok(rule, `the rule is in the file:\n${res.text.slice(0, 2_000)}`)
    const keys = [...rule.matchAll(/^ {8}(\w+):/gm)].map((m) => m[1])
    assert.deepEqual(keys.filter((x) => !['record', 'alert', 'expr', 'for', 'keep_firing_for', 'labels', 'annotations'].includes(x)), [])
  })

  test('MON-08 `monitors:read` reads, `monitors:write` changes, `monitors:ack` acknowledges and silences; `read` alone does none of it', async () => {
    const [r, wr, ack, data] = await Promise.all([['monitors:read'], ['monitors:write'], ['monitors:read', 'monitors:ack'], ['read']].map(async (scopes) => monitorsApi((await mint(scopes)).key)))
    const { id } = await made({ name: named('scopes'), group: named('scopes'), expr: 'e2e_none == 1' })
    const body = { name: named('scopes'), group: named('scopes'), expr: 'e2e_none == 1' }
    const statuses = async (a) => [
      (await a.raw('GET', '')).status, (await a.get(id)).status, (await a.raw('GET', '/groups')).status, (await a.raw('GET', '/rulefile')).status, (await a.raw('GET', '/notifier')).status, (await a.raw('GET', '/silences')).status,
      (await a.act(id, 'backtest', { range: '10m' })).status,
      (await a.create(body, { dryRun: true })).status, (await a.put(id, body, { dryRun: true })).status, (await a.remove(id, { dryRun: true })).status, (await a.putGroup(body.group, { rules: [] }, { dryRun: true })).status,
      (await a.act(id, 'acknowledge', { dryRun: true })).status, (await a.act(id, 'silence', { duration: '5m', dryRun: true })).status,
    ].map((s) => (s === 403 ? 'no' : s === 401 ? 401 : 'yes')).join(' ')
    assert.equal(await statuses(r), 'yes yes yes yes yes yes yes no no no no no no', 'monitors:read')
    assert.equal(await statuses(ack), 'yes yes yes yes yes yes yes no no no no yes yes', 'monitors:ack')
    assert.equal(await statuses(data), Array(13).fill('no').join(' '), 'read')
    assert.equal((await statuses(wr)).split(' ').slice(7, 11).join(' '), 'yes yes yes yes', 'monitors:write')
    assert.equal((await statuses(wr)).split(' ').slice(11).join(' '), 'no no', 'monitors:write does not acknowledge')
    assert.equal((await monitorsApi('viz_0000000000000000_0000000000000000000000000000000000000000').get(id)).status, 401)
  })

  test('MON-09 another tenant neither sees a monitor nor can change, acknowledge or silence it', { skip: target().other ? false : 'needs other.key' }, async () => {
    const other = monitorsApi((await mint(['monitors:read', 'monitors:write', 'monitors:ack'], { by: target().other })).key)
    const body = { name: named('mine'), group: named('mine'), expr: 'e2e_none == 1' }
    const { id } = await made(body)
    for (const res of [await other.get(id), await other.put(id, body), await other.remove(id), await other.act(id, 'acknowledge'), await other.act(id, 'silence', { duration: '5m' }), await other.act(id, 'backtest', { range: '10m' }), await other.removeGroup(body.group)]) {
      assert.equal(res.status, 404, `${res.what}: ${res.text.slice(0, 200)}`)
    }
    for (const text of [JSON.stringify(await other.list()), JSON.stringify(await other.groups()), JSON.stringify(await other.rules()), (await other.raw('GET', '/rulefile')).text]) assert.ok(!text.includes(runId))
    assert.equal((await get(id)).monitor.name, body.name)
  })

  test('MON-10 a monitor can be made with each detector at its defaults, and the other monitors of its group can still be changed', { todo: 'MON-F7: after a seasonal monitor with its default parameters, every change to another monitor of the group is refused (anomaly.params.acceptAfter must be greater than 0)' }, async () => {
    const { detectors } = ok(await api.raw('GET', '/detectors'), 200).json
    const need = { threshold: { above: 5 }, seasonal: { periodMs: 3_600_000 } }
    for (const { name } of detectors.filter((d) => d.inRules)) {
      const at = { group: named(`detector ${name}`), query: 'e2e_none' }
      const plain = { name: named(`beside ${name}`), ...at, anomaly: {} }
      const { id } = await made(plain)
      const { id: its } = await made({ name: named(name), ...at, anomaly: { detector: name, ...(need[name] ? { params: need[name] } : {}) } })
      const change = await api.put(id, { ...plain, description: 'changed' })
      await api.remove(its) // first, or the group could not be taken away
      assert.equal(change.status, 200, `${name}: ${change.text.slice(0, 300)}`)
    }
  })

  test('MON-11 a new monitor is in the list at once as `unknown`, and has its first result within one interval', async () => {
    const { id } = await made({ name: named('new'), group: named('new'), expr: 'vector(1) > 2', interval: '10s' })
    const at = Date.now()
    const m = await listed(id)
    assert.deepEqual([m.state, m.health, m.lastEvaluationMs, m.alerts], ['unknown', 'unknown', null, []])
    const { value } = await eventually('the first result', async () => { const x = await listed(id); return x.lastEvaluationMs !== null && x }, { within: 20 * SEC, every: 500 })
    assert.deepEqual([value.state, value.health, value.lastError], ['ok', 'ok', null])
    assert.ok(value.lastEvaluationMs - at <= 10 * SEC, `evaluated ${value.lastEvaluationMs - at} ms after it was made`)
  })

  test('MON-12 a body that is not an object is refused by every write as a mistake of the caller', async () => {
    const wrong = []
    for (const [method, path] of [['POST', ''], ['PUT', '/notifier'], ['PUT', `/groups/${encodeURIComponent(named('null'))}`], ['POST', '/backtest'], ['POST', '/silences/undo']]) {
      const { status } = await api.raw(method, path, { body: 'null', type: 'application/json' })
      if (status < 400 || status > 499) wrong.push(`${method} ${path}: ${status}`)
    }
    assert.deepEqual(wrong, [])
  })
})

// ───────────────────────── the life of an alert ─────────────────────────

/** Whether `n` lies in one of the intervals. Samples fall at n = 0.25 and 0.75 past an evaluation, so `[0.5, 5.5]` is seen by evaluations 1 to 5. */
const within = (n, ...intervals) => intervals.some(([a, b]) => n > a && n < b)
const HIGH = 50
const LOW = 1
/** One sample for each `[who, value]` that has a value. */
const samples = (name, values) => values.filter(([, v]) => v !== null).map(([who, value]) => ({ labels: { __name__: name, run: runId, who }, value }))

describe('the life of an alert', { concurrency: true }, () => {
  test('MON-20 an alert is pending for its `for`, fires, and resolves, each at the exact evaluation; a breach shorter than `for` never fires', async () => {
    const g = await group('for', [{ alert: 'For', expr: `e2e_mon_for{${R}} > 10`, for: '20s' }])
    const who = { long: [[0.5, 5.5]], short: [[0.5, 2.5]], again: [[0.5, 2.5], [3.5, 6.5]] }
    const f = g.feed((n) => samples('e2e_mon_for', Object.entries(who).map(([name, on]) => [name, within(n, ...on) ? HIGH : LOW])))
    await g.reached(3)
    const { monitor } = await g.monitor('For')
    const states = Object.fromEntries(monitor.alerts.map((a) => [a.labels.who, a.state]))
    assert.deepEqual([monitor.state, states.long, states.short], ['firing', 'firing', undefined])
    assert.equal(monitor.firingSince, g.tick(3))
    await g.reached(7)
    await f.stop()
    const m = await g.monitor('For')
    const of = (name) => life(m, g, (l) => l.who === name)
    assert.equal(of('long'), 'pending@1 firing@3 resolved@6')
    assert.equal(of('short'), 'pending@1 cleared@3')
    assert.equal(of('again'), 'pending@1 cleared@3 pending@4 firing@6 resolved@7')
    assert.deepEqual([m.monitor.state, m.monitor.alerts], ['ok', []])
  })

  test('MON-21 with `keep_firing_for` an alert outlasts a gap that is shorter, and resolves that long after the breach ended', async () => {
    const g = await group('keep', [{ alert: 'Keep', expr: `e2e_mon_keep{${R}} > 10`, keep_firing_for: '20s' }])
    const f = g.feed((n) => samples('e2e_mon_keep', [['a', within(n, [0.5, 2.5], [3.5, 4.5]) ? HIGH : LOW]]))
    await g.reached(7)
    await f.stop()
    assert.equal(life(await g.monitor('Keep'), g), 'firing@1 resolved@7')
  })

  test('MON-22 when a series ends with a stale marker, its alert resolves at the next evaluation; without one it is still seen', async () => {
    const g = await group('ends', [{ alert: 'Ends', expr: `e2e_mon_ends{${R}} > 10` }])
    const f = g.feed((n) => samples('e2e_mon_ends', [['marked', n < 2 ? HIGH : n < 2.5 ? STALE : null], ['silent', n < 2.5 ? HIGH : null]]))
    await g.reached(5)
    await f.stop()
    const m = await g.monitor('Ends')
    assert.equal(life(m, g, (l) => l.who === 'marked'), 'firing@0 resolved@3')
    assert.equal(life(m, g, (l) => l.who === 'silent'), 'firing@0', 'within the five minutes a query looks back')
  })

  test('MON-23 an evaluation that fails changes no alert; the monitor says it failed and why, and is well again after the next good one', async () => {
    const g = await group('fails', [{ alert: 'Fails', expr: `e2e_mon_f{${R}} > 10 and on (run) (e2e_mon_f{${R}} * on (run) e2e_mon_one{${R}} > 0)` }])
    const f = g.feed((n) => [
      { labels: { __name__: 'e2e_mon_f', run: runId }, value: within(n, [0.5, 6.5]) ? HIGH : LOW },
      { labels: { __name__: 'e2e_mon_one', run: runId, copy: 'a' }, value: 1 },
      ...(within(n, [2.5, 4]) ? [{ labels: { __name__: 'e2e_mon_one', run: runId, copy: 'b' }, value: 1 }] : n > 4 && n < 4.5 ? [{ labels: { __name__: 'e2e_mon_one', run: runId, copy: 'b' }, value: STALE }] : []),
    ])
    await g.reached(3)
    const { monitor } = await g.monitor('Fails')
    assert.deepEqual([monitor.health, monitor.alerts.map((a) => a.state)], ['err', ['firing']])
    assert.match(monitor.lastError, /many-to-many|duplicate series|multiple matches/i)
    const rule = (await api.rules({ 'rule_group[]': g.name }))[0].rules[0]
    assert.deepEqual([rule.health, rule.lastError, rule.state], ['err', monitor.lastError, 'firing'], 'and /api/v1/rules says the same')
    await g.reached(5)
    assert.deepEqual([(await g.monitor('Fails')).monitor.health, (await g.monitor('Fails')).monitor.lastError], ['ok', null])
    await g.reached(7)
    await f.stop()
    assert.equal(life(await g.monitor('Fails'), g), 'firing@1 resolved@7')
  })

  test('MON-24 when its data stops, a monitor resolves (`ok`), fires for the missing data (`alerting`) or keeps its state (`keep`), as it was told', async () => {
    const rule = (who, more) => ({ alert: who, expr: `e2e_mon_nd{${R},who="${who}"} > 10`, no_data_expr: `e2e_mon_nd{${R},who="${who}"}`, ...more })
    const g = await group('no data', [rule('ok', {}), rule('alerting', { no_data: 'alerting', no_data_for: '20s' }), rule('keep', { no_data: 'keep' })])
    const f = g.feed((n) => samples('e2e_mon_nd', ['ok', 'alerting', 'keep'].map((who) => [who, n < 3 ? HIGH : n < 3.5 ? STALE : n < 7.5 ? null : LOW])))
    await g.reached(6)
    const states = await Promise.all(['ok', 'alerting', 'keep'].map(async (who) => { const { monitor } = await g.monitor(who); return [monitor.state, monitor.alerts.map((a) => [a.state, a.noData, a.labels.viz_no_data])] }))
    assert.deepEqual(states, [['ok', []], ['no_data', [['firing', true, 'true']]], ['firing', [['firing', false, undefined]]]])
    await g.reached(8)
    await f.stop()
    const series = (l) => l.viz_no_data === undefined
    assert.equal(life(await g.monitor('ok'), g), 'firing@0 resolved@4')
    assert.equal(life(await g.monitor('keep'), g), 'firing@0 resolved@8')
    const m = await g.monitor('alerting')
    assert.equal(life(m, g, series), 'firing@0 resolved@4')
    // (An evaluation before the first sample finds no data either.)
    assert.match(life(m, g, (l) => !series(l)), /^(pending@-1 cleared@0 )?pending@4 firing@6 resolved@8$/)
  })

  /** A monitor that fires on a value of 50, then is changed; its state and history 25 s later, and since when it fired. */
  async function changedWhileFiring(name, monitor, change) {
    const g = await group(name, [])
    const f = g.feed(() => samples('e2e_mon_edit', [[name, HIGH]]))
    const whole = { name: named(name), group: g.name, interval: '10s', query: `e2e_mon_edit{${R},who="${name}"}`, condition: { op: '>', threshold: 10 }, for: '10s', ...monitor }
    const { id } = await made(whole)
    const { value } = await eventually('the monitor to fire', async () => { const m = await listed(id); return m.state === 'firing' && m }, { within: 60 * SEC })
    ok(await api.put(id, { ...whole, ...change }), 200)
    await sleep(25 * SEC)
    await f.stop()
    const { monitor: m, history } = await get(id)
    return { m, since: value.firingSince, kinds: history.entries.filter((e) => e.source === 'ruler').map((e) => e.kind) }
  }
  const UNCHANGED = ['created', 'pending', 'firing', 'edited']

  test('MON-25 changing the words of a firing monitor leaves its alert firing, since when it did, with the new words', async () => {
    const { m, since, kinds } = await changedWhileFiring('words', { message: 'at {{ $value }}' }, { message: 'now {{ $value }}', description: 'new words', runbookUrl: 'https://example.com/new' })
    assert.deepEqual([m.state, m.firingSince, kinds], ['firing', since, UNCHANGED])
    const [alert] = (await api.alerts()).filter((a) => a.labels.run === runId && a.labels.who === 'words')
    assert.deepEqual(alert.annotations, { summary: 'now 50', description: 'new words', runbook_url: 'https://example.com/new' })
  })

  test('MON-26 a firing monitor whose threshold is changed to one the value is still over, or whose `for` is made longer, goes on firing, as in Prometheus', { todo: 'MON-F4: the alert is resolved, everybody is told so, and it fires again when `for` has passed once more' }, async () => {
    const got = await Promise.all([
      changedWhileFiring('threshold', {}, { condition: { op: '>', threshold: 20 } }),
      changedWhileFiring('longer', {}, { for: '1h' }),
    ])
    for (const { m, since, kinds } of got) assert.deepEqual([m.state, m.firingSince, kinds], ['firing', since, UNCHANGED])
  })

  test('MON-27 a backtest over the time a monitor was live gives the pending and firing times it had', async () => {
    const g = await group('backtest', [{ alert: 'Back', expr: `e2e_mon_back{${R}} > 10`, for: '10s' }])
    const f = g.feed((n) => samples('e2e_mon_back', [['a', within(n, [0.5, 3.5]) ? HIGH : LOW], ['b', within(n, [1.5, 2.5], [4.5, 6.5]) ? HIGH : LOW]]))
    await g.reached(7)
    await f.stop()
    const m = await g.monitor('Back')
    const lived = ['a', 'b'].map((who) => life(m, g, (l) => l.who === who))
    assert.deepEqual(lived, ['pending@1 firing@2 resolved@4', 'pending@2 cleared@3 pending@5 firing@6 resolved@7'])
    const { intervals, summary } = ok(await api.act(g.id('Back'), 'backtest', { fromMs: g.tick(0), toMs: g.tick(7) }), 200).json
    const at = (ms) => (ms - g.tick(0)) / (10 * SEC)
    const would = (who) => intervals.filter((i) => i.labels.who === who).sort((x, y) => x.startMs - y.startMs).map((i) => `${i.state} ${at(i.startMs)}-${at(i.endMs)}`)
    assert.deepEqual([would('a'), would('b')], [['pending 1-2', 'firing 2-4'], ['pending 2-3', 'pending 5-6', 'firing 6-7']])
    assert.deepEqual([summary.firingCount, summary.series, summary.firingAtEnd], [2, 2, false])
  })

  test('MON-28 /api/v1/rules and /api/v1/alerts answer as Prometheus does: state, `activeAt`, the filled-in annotations, health', async () => {
    const rules = [
      { alert: 'Shape', expr: `e2e_mon_shape{${R}} > 10`, for: '20s', keep_firing_for: '1m', labels: { severity: 'page', at: 'level {{ $value }}' }, annotations: { summary: '{{ $labels.who }} is at {{ $value | printf "%.1f" }}' } },
      { alert: 'Quiet', expr: `e2e_mon_shape{${R}} > 100` },
      { record: `e2e:shape_${runId}`, expr: `sum(e2e_mon_shape{${R}})`, labels: { team: 'a' } },
    ]
    const g = await group('shape', rules)
    const f = g.feed(() => samples('e2e_mon_shape', [['a', HIGH], ['b', LOW]]))
    const goTime = (ms) => new Date(ms).toISOString().replace(/\.?0+Z$/, 'Z') // Go writes no zeros at the end
    const alert = (state) => ({ labels: { alertname: 'Shape', run: runId, who: 'a', severity: 'page', at: 'level 50' }, annotations: { summary: 'a is at 50.0' }, state, activeAt: goTime(g.tick(0)), value: '5e+01' })
    const mine = async () => (await api.alerts()).filter((a) => a.labels.run === runId && a.labels.alertname === 'Shape')
    await g.reached(1)
    assert.deepEqual(await mine(), [alert('pending')])
    await g.reached(3)
    await f.stop()
    assert.deepEqual(await mine(), [alert('firing')])
    const [answer, ...others] = await api.rules({ 'rule_group[]': g.name })
    assert.deepEqual([others, answer.name, answer.interval], [[], g.name, 10])
    const of = (r, ...keys) => Object.fromEntries(keys.map((k) => [k, r[k]]))
    const [shape, quiet, record] = answer.rules
    assert.deepEqual(of(shape, 'type', 'name', 'query', 'duration', 'keepFiringFor', 'labels', 'annotations', 'state', 'health', 'alerts'), { type: 'alerting', name: 'Shape', query: rules[0].expr, duration: 20, keepFiringFor: 60, labels: rules[0].labels, annotations: rules[0].annotations, state: 'firing', health: 'ok', alerts: [alert('firing')] })
    assert.deepEqual(of(quiet, 'type', 'name', 'state', 'health', 'alerts'), { type: 'alerting', name: 'Quiet', state: 'inactive', health: 'ok', alerts: [] })
    assert.deepEqual(of(record, 'type', 'name', 'query', 'labels', 'health'), { type: 'recording', name: rules[2].record, query: rules[2].expr, labels: { team: 'a' }, health: 'ok' })
    assert.ok(answer.rules.every((r) => (Date.parse(r.lastEvaluation) - g.offset) % (10 * SEC) === 0 && r.evaluationTime > 0))

    const names = async (query) => (await api.rules({ 'rule_group[]': g.name, ...query })).flatMap((x) => x.rules.map((r) => r.name))
    assert.deepEqual(await names({ type: 'record' }), [rules[2].record])
    assert.deepEqual(await names({ type: 'alert' }), ['Shape', 'Quiet'])
    assert.deepEqual(await names({ 'rule_name[]': ['Quiet'] }), ['Quiet'])
    assert.ok((await api.rules({ 'rule_group[]': g.name, exclude_alerts: true }))[0].rules.every((r) => (r.alerts ?? []).length === 0))
  })

  test('MON-30 a recording rule writes its expression\'s value at each evaluation; a later rule and an alert of the group see it in the same one', async () => {
    const [sum, twice] = [`e2e:mon_sum_${runId}`, `e2e:mon_twice_${runId}`]
    const g = await group('records', [
      { record: sum, expr: `sum by (run) (e2e_mon_rec{${R}})`, labels: { team: 'a' } },
      { record: twice, expr: `${sum} * 2` },
      { alert: 'OnRecorded', expr: `${twice} > 100` },
    ])
    const value = (n) => 10 + 4 * Math.round(n + 0.25) // the nth evaluation reads the sample at n - 0.25
    const f = g.feed((n) => samples('e2e_mon_rec', [['a', value(n)], ['b', value(n) + 20]]))
    await g.reached(6)
    await f.stop()
    const read = async (query) => (await eventually(`${query} at the sixth evaluation`, async () => { const { result } = await prom.range(reader, query, { start: g.tick(0) / 1000, end: g.tick(6) / 1000, step: 10 }); return result[0]?.values.length === 7 && result }, { within: 30 * SEC }))
      .value.map((s) => [s.metric, s.values.map(([t, v]) => [t * 1000, Number(v)])])
    const want = [0, 1, 2, 3, 4, 5, 6].map((n) => [g.tick(n), 2 * value(n) + 20])
    assert.deepEqual(await read(sum), [[{ __name__: sum, run: runId, team: 'a' }, want]])
    assert.deepEqual(await read(twice), [[{ __name__: twice, run: runId, team: 'a' }, want.map(([t, v]) => [t, 2 * v])]])
    // 2 × (2 × value + 20) passes 100 when value passes 15.
    assert.equal(life(await g.monitor('OnRecorded'), g), `firing@${[0, 1, 2, 3, 4, 5, 6].find((n) => value(n) > 15)}`)
  })

  test('MON-31 a recorded series ends when its source does, as in Prometheus', { todo: 'MON-F8: no stale marker is written, so queries and alerts keep seeing the last value for five minutes' }, async () => {
    const name = `e2e:mon_ends_${runId}`
    const g = await group('record ends', [{ record: name, expr: `e2e_mon_src{${R}}` }, { alert: 'StillThere', expr: `${name} > 10` }])
    const f = g.feed((n) => samples('e2e_mon_src', [['a', n < 2 ? HIGH : n < 2.5 ? STALE : null]]))
    await g.reached(4)
    await f.stop()
    assert.deepEqual((await prom.query(reader, name, { time: g.tick(1) / 1000 })).result.map((x) => x.value[1]), ['50'], 'it was recorded')
    assert.deepEqual((await prom.query(reader, name, { time: g.tick(4) / 1000 })).result, [])
    assert.equal(life(await g.monitor('StillThere'), g), 'firing@0 resolved@3')
  })

  /** 58 minutes of `at(n)`, one sample every `every` ms, up to the first sample of the feed. */
  const history = async (g, at, every = 10 * SEC) => {
    const series = new Map()
    for (let n = Math.ceil((Date.now() - 58 * 60 * SEC - g.tick(0)) / (10 * SEC)) - 0.25; n < -0.3; n += every / (10 * SEC)) {
      for (const { labels, value } of at(n)) {
        const k = JSON.stringify(labels)
        series.set(k, { labels, samples: [...(series.get(k)?.samples ?? []), [Math.round(g.tick(0) + n * 10 * SEC), value]] })
      }
    }
    ok(await remoteWrite(w, [...series.values()]), 204)
  }

  test('MON-32 an anomaly monitor reads the past first, is quiet on noise, and fires at the first evaluation after a fault, saying what it saw', async () => {
    const g = await group('anomaly', [])
    const noise = (n) => Math.sin(n * 129.898) * Math.sin(n * 78.233) // between -1 and 1, the same every run
    const at = (n) => samples('e2e_mon_an', [['a', 100 + (within(n, [3.5, 5.5]) ? 30 : noise(n))]])
    await history(g, at)
    const f = g.feed(at)
    const { id } = await made({ name: named('anomaly'), group: g.name, interval: '10s', query: `e2e_mon_an{${R}}`, anomaly: {}, keepFiringFor: '10s' })
    await g.reached(2)
    const { monitor: quiet } = await get(id)
    assert.deepEqual([quiet.state, quiet.anomaly.detector, quiet.anomaly.status.warmup.status, quiet.anomaly.status.scored], ['ok', 'robust_z', 'done', 1])
    assert.ok(quiet.anomaly.status.warmup.points > 340, `${quiet.anomaly.status.warmup.points} points of 58 minutes read`)
    await g.reached(4)
    const [alert] = (await get(id)).monitor.alerts
    const [seen] = (await api.alerts()).filter((a) => a.labels.run === runId && a.labels.alertname === named('anomaly'))
    assert.deepEqual([alert.state, alert.value, alert.labels.severity], ['firing', 130, 'ticket'])
    assert.match(seen.annotations.description, /^130 is \d+(\.\d+)? times the 99th-percentile deviation, above the median of the last 250 minutes \((100|99\.\d|100\.\d)\)$/)
    await g.reached(7)
    await f.stop()
    assert.equal(life(await get(id), g), 'firing@4 resolved@7')
  })

  /** Ten requests a second as two counters, one of errors; `bad(n)` says whether the requests before that sample failed. */
  const counters = (name, bad) => {
    const count = { 200: 0, 500: 0 }
    return (n, seconds) => {
      count[bad(n) ? 500 : 200] += 10 * seconds
      return ['200', '500'].map((code) => ({ labels: { __name__: name, run: runId, code }, value: count[code] }))
    }
  }
  const sli = (name) => ({ bad: `sum(increase(${name}{${R},code="500"}[$window]))`, total: `sum(increase(${name}{${R}}[$window]))` })

  test('MON-35 an anomaly monitor with `for: 2m` fires on a tenfold rise that has lasted ten minutes', { todo: 'MON-F11: the default detector takes the rise for normal once it fills 1% of its history, so `for` is never reached, and saving such a monitor does not say so' }, async () => {
    const end = Math.floor(Date.now() / 10_000) * 10_000
    const samples = Array.from({ length: 330 }, (_, i) => end - (329 - i) * 10_000).map((t) => [t, (t > end - 600 * SEC ? 1000 : 100) + Math.sin(t)])
    ok(await remoteWrite(w, [{ labels: { __name__: 'e2e_mon_rise', run: runId }, samples }]), 204)
    await eventually('the data to be there', async () => (await prom.query(reader, `count_over_time(e2e_mon_rise{${R}}[1h]) == 330`, { time: end / 1000 })).result.length === 1, { within: 30 * SEC })
    const monitor = { name: named('rise'), query: `e2e_mon_rise{${R}}`, anomaly: {}, interval: '10s', for: '2m' }
    const { summary } = ok(await api.backtest({ monitor, fromMs: end - 900 * SEC, toMs: end, step: '10s' }), 200).json
    assert.deepEqual([summary.series, summary.firingCount], [1, 1])
  })

  test('MON-33 an SLO monitor fires when both windows burn faster than its rate, at the evaluation the arithmetic gives, and says how much of the budget is gone', async () => {
    const g = await group('slo', [])
    const at = counters('e2e_mon_slo', (n) => n > 3)
    await history(g, (n) => at(n, 5), 5 * SEC)
    const f = g.feed((n) => at(n, 5))
    const alerts = [{ severity: 'page', longWindow: '5m', shortWindow: '1m', burnRate: 10 }]
    const { id } = await made({ name: named('slo'), group: g.name, interval: '10s', slo: { objective: 0.99, window: '7d', sli: sli('e2e_mon_slo'), alerts } })
    await g.reached(8)
    await f.stop()
    // Every request from the fourth evaluation on fails. The five-minute window has 30 buckets of ten
    // seconds: k bad ones are an error ratio of k/30, that is a burn of k/30 / 1% = 3.33 k. More than 10 needs k = 4.
    const m = await get(id)
    assert.equal(life(m, g), 'firing@7')
    const [{ annotations, labels }] = (await api.alerts()).filter((a) => a.labels.alertname === named('slo'))
    assert.equal(labels.severity, 'page')
    assert.match(annotations.description, /^error budget burning at \d+(\.\d)?× over 5 minutes and \d+(\.\d)?× over 1 minute \(page threshold 10×\); .* of the 1 week budget for a 99% objective was spent in the last 5 minutes; /)
    assert.ok(m.monitor.slo.status.budgetRemaining < 1)
    const first = m.history.entries.find((e) => e.kind === 'firing')
    assert.ok(Math.abs(first.value - 40 / 3) < 1e-9, `burning at ${first.value} when it fired`)
  })

  test('MON-34 an SLO monitor sees an outage in data that is sent once a minute, as OpenTelemetry SDKs and Prometheus do unless told otherwise', async () => {
    const minute = 60 * SEC
    const end = Math.floor(Date.now() / minute) * minute - minute
    const at = counters('e2e_mon_slo60', () => true) // every request fails, for 57 minutes
    const series = new Map()
    for (let t = end - 57 * minute; t <= end; t += minute) for (const { labels, value } of at(t, 60)) series.set(labels.code, { labels, samples: [...(series.get(labels.code)?.samples ?? []), [t, value]] })
    ok(await remoteWrite(w, [...series.values()]), 204)
    const monitor = { name: named('slo once a minute'), slo: { objective: 0.999, sli: sli('e2e_mon_slo60') } }
    const { value } = await eventually('the data to be there', async () => (await prom.query(reader, `count_over_time(e2e_mon_slo60{${R},code="500"}[1h])`, { time: end / 1000 })).result[0], { within: 30 * SEC })
    assert.equal(value.value[1], '58')
    const { summary } = ok(await api.backtest({ monitor, fromMs: end - 55 * minute, toMs: end, step: '1m' }), 200).json
    assert.deepEqual([summary.series, summary.firingCount], [1, 1])
  })

  test('MON-34b evaluated twice as often as samples come, an SLO monitor fires at the evaluation the counts give; one whose counters do not exist says that it has no data, not that all is well', async () => {
    const g = await group('slo seldom', [])
    const at = counters('e2e_mon_slo20', (n) => n > 3)
    await history(g, (n) => at(n, 20), 20 * SEC)
    const f = g.feed((n) => ((n + 0.25) % 2 === 0 ? at(n, 20) : [])) // a sample 2.5 s before every second evaluation
    const slo = (metric) => ({ objective: 0.99, window: '7d', sli: sli(metric), alerts: [{ severity: 'page', longWindow: '5m', shortWindow: '1m', burnRate: 10 }] })
    const { id } = await made({ name: named('slo seldom'), group: g.name, interval: '10s', slo: slo('e2e_mon_slo20') })
    const { id: none } = await made({ name: named('slo of nothing'), group: g.name, interval: '10s', slo: slo('e2e_mon_slo_none') })
    await g.reached(8)
    await f.stop()
    // The samples before evaluations 4 and 6 each bring 200 failed requests; five minutes hold some 3,000. A burn of 10 needs 300.
    assert.equal(life(await get(id), g), 'firing@6')
    const { monitor } = await get(none)
    assert.deepEqual([monitor.state, monitor.slo.status.status], ['no_data', 'no_data'])
    assert.ok(monitor.slo.status.message.length > 0)
  })
})

// ───────────────────────── what the receiver is told ─────────────────────────

const sink = openSink()
/** On every test below, not on its `describe`: a skipped `describe` leaves its tests out of the report. */
const needsSink = sink ? false : 'needs --sink'
const tag = (name) => `${runId}-${name}`
const webhook = (name, { wrong, ...more } = {}) => ({ url: sink.hook(tag(name), wrong), secret: sink.secret, format: 'json', ...more })
const receiver = (name, more) => ({ name: named(name), webhook_configs: [webhook(name, more)] })
/** Alerts with the label `scn` go to the receiver of that name: at once, and changes ten seconds apart. */
const route = (scn, more) => ({ matchers: [R, `scn="${scn}"`], receiver: named(scn), group_by: ['alertname'], group_wait: '0s', group_interval: '10s', repeat_interval: '4h', ...more })
/** What a receiver got: `firing a b` or `resolved a`, with a mark on an alert whose state is not the message's. */
const said = (records) => records.map(({ json }) => `${json.status} ${json.alerts.map((a) => a.labels.who + (a.status === json.status ? '' : ` (${a.status})`)).sort().join(' ')}`)
/** Every request a receiver got; and those a careful receiver keeps, one for each Idempotency-Key. */
const requests = (name) => sink.received(tag(name))
const got = async (name) => (await requests(name)).filter((r, i, all) => all.findIndex((x) => x.idempotencyKey === r.idempotencyKey) === i)
/** Message i came at most five seconds after `due[i]`, in seconds from `start`. */
const onTime = (records, start, due) => {
  for (const [i, s] of due.entries()) { const at = (records[i].receivedAt - start) / SEC; assert.ok(at >= s && at < s + 5, `message ${i} came after ${at} s, due at ${s}`) }
}
/** Alerts `Ring`, one for each `who`, that fire while `on(who, n)`. */
const ring = async (scn, who, on, labels = () => ({})) => {
  const g = await group(`ring ${scn}`, [{ alert: 'Ring', expr: `e2e_mon_ring{${R},scn="${scn}"} > 10`, annotations: { summary: '{{ $labels.who }} at {{ $value }}' } }])
  const f = g.feed((n) => who.map((x) => ({ labels: { __name__: 'e2e_mon_ring', run: runId, scn, who: x, ...labels(x) }, value: on(x, n) ? HIGH : LOW })))
  onCleanup(`the samples of ${scn}`, () => f.stop())
  return { ...g, stop: f.stop }
}

const PLAIN = ['steady', 'group', 'repeat', 'tiers', 'gold', 'metal', 'inhibit', 'twin', 'names', 'fast', 'gone', 'ack', 'silence']
const NAMES = [...PLAIN, 'quiet', 'again', 'refused', 'down', 'slow', 'moved', 'moved-to']
let down // the receiver `down` refuses everything until then
/** The routes and receivers of every test below, saved once: a tenant has one notifier config. */
let saved
const configured = () => (saved ??= sink && configure())
async function configure() {
  down = Date.now() + 150 * SEC
  // A receiver's first request makes its Durable Object, which can take longer than viz waits for an answer.
  await Promise.all(['content', 'content-am', 'content-slack', ...NAMES].map(requests))
  await addToNotifier(api, {
    routes: [
      // MON-40 measures from the evaluation. With an interval as long as the rule's own, a resolution that comes a moment later after its
      // evaluation than the alert did misses the group's turn and waits for the next, ten seconds on.
      route('content', { group_interval: '2s' }), route('steady', { group_by: ['who'] }), route('group', { group_by: ['alertname', 'team'], group_wait: '15s', group_interval: '20s' }), route('repeat', { repeat_interval: '20s' }), route('quiet'),
      route('tiers', { group_by: ['alertname', 'who'], routes: [{ matchers: ['who="gold"'], receiver: named('gold'), continue: true }, { matchers: ['who=~"gold|silver"'], receiver: named('metal') }] }),
      route('inhibit', { group_by: ['alertname', 'who'] }), route('again'), route('refused'), route('moved', { repeat_interval: '20s' }), route('down'), route('slow', { group_by: ['who'] }), route('fast'), route('gone'), route('twin'), route('names'), route('ack', { group_by: ['who'], repeat_interval: '20s' }), route('silence', { group_by: ['who'], repeat_interval: '20s' }),
    ],
    receivers: [
      { name: named('content'), webhook_configs: [webhook('content'), webhook('content-am', { format: 'alertmanager' })], slack_configs: [{ api_url: sink.hook(tag('content-slack')), channel: '#e2e', send_resolved: true }] },
      ...PLAIN.map((name) => receiver(name)),
      receiver('quiet', { send_resolved: false }),
      receiver('again', { wrong: { status: 500, times: 2 } }),
      receiver('refused', { wrong: { status: 404, until: Date.now() + 45 * SEC } }),
      receiver('moved', { wrong: { status: 302, until: Date.now() + 45 * SEC, to: tag('moved-to') } }),
      receiver('down', { wrong: { status: 500, until: down } }),
      receiver('slow', { wrong: { slow: 8_000 } }),
    ],
    inhibitRules: [{ source_matchers: [R, 'severity="page"'], target_matchers: [R, 'severity="warning"'], equal: ['svc'] }],
  })
}

describe('notifications', { concurrency: true }, () => {
  before(configured)

  test('MON-40 a webhook is told within seconds of the evaluation that an alert fires, and that it has resolved; as viz JSON, as Alertmanager sends it, and as a Slack message', { skip: needsSink }, async () => {
    const g = await ring('content', ['a'], (_, n) => n < 1.5)
    await g.reached(2)
    await g.stop()
    const [mine, theirs, slack] = await Promise.all(['content', 'content-am', 'content-slack'].map(got))
    for (const records of [mine, theirs, slack]) {
      assert.equal(records.length, 2)
      onTime(records, g.tick(0), [0, 20])
    }
    const labels = { alertname: 'Ring', run: runId, scn: 'content', who: 'a' }
    const annotations = { summary: 'a at 50' }
    const [startsAt, endsAt] = [g.tick(0), g.tick(2)].map((t) => new Date(t).toISOString())
    const [{ json }, { json: resolved }] = mine
    const alert = { status: 'firing', name: 'Ring', labels, annotations, startsAt, endsAt: null, value: HIGH, fingerprint: json.alerts[0].fingerprint }
    assert.deepEqual({ ...json, groupKey: '', externalURL: '' }, { version: 'viz.notification/v1', idempotencyKey: mine[0].idempotencyKey, status: 'firing', receiver: named('content'), groupKey: '', groupLabels: { alertname: 'Ring' }, externalURL: '', truncatedAlerts: 0, alerts: [alert] })
    assert.deepEqual([resolved.status, resolved.alerts], ['resolved', [{ ...alert, status: 'resolved', endsAt }]])

    // https://prometheus.io/docs/alerting/latest/configuration/#webhook_config
    const { groupKey, externalURL, alerts: [{ generatorURL, ...first }], ...am } = theirs[0].json
    assert.ok(groupKey.length > 0)
    assert.deepEqual([typeof externalURL, typeof generatorURL], ['string', 'string'])
    assert.deepEqual(am, { version: '4', truncatedAlerts: 0, status: 'firing', receiver: named('content'), groupLabels: { alertname: 'Ring' }, commonLabels: labels, commonAnnotations: annotations })
    assert.deepEqual(first, { status: 'firing', labels, annotations, startsAt, endsAt: '0001-01-01T00:00:00Z', fingerprint: alert.fingerprint })
    assert.deepEqual([theirs[1].json.status, theirs[1].json.alerts[0].endsAt], ['resolved', endsAt])

    assert.deepEqual(slack.map((r) => [r.json.channel, r.json.text, r.json.attachments[0].color, r.json.attachments[0].text]), [['#e2e', '[FIRING:1] Ring', 'danger', '• a at 50'], ['#e2e', '[RESOLVED] Ring', 'good', '✓ a at 50']])
  })

  test('MON-41 a webhook with a secret is signed: HMAC-SHA256 over the time it was sent, the Idempotency-Key and the body, joined by dots', { skip: needsSink }, async () => {
    const g = await ring('quiet', ['a'], (_, n) => n < 1.5)
    await g.reached(3)
    await g.stop()
    const records = await got('quiet')
    assert.deepEqual(said(records), ['firing a'], 'send_resolved: false')
    const { signature, idempotencyKey, body, receivedAt, contentType } = records[0]
    const { t, v1 } = Object.fromEntries(signature.split(',').map((x) => x.split('=')))
    const sign = (secret) => createHmac('sha256', secret).update(`${t}.${idempotencyKey}.${body}`).digest('hex')
    assert.equal(v1, sign(sink.secret))
    assert.notEqual(v1, sign('another secret of the same length'))
    assert.ok(Math.abs(receivedAt - t * 1000) < 5 * SEC)
    assert.match(contentType, /^application\/json/)
  })

  test('MON-42 alerts are grouped by the labels the route names, wait `group_wait` for each other, and changes come `group_interval` apart', { skip: needsSink }, async () => {
    const team = { a1: 'a', a2: 'a', a3: 'a', b1: 'b' }
    const g = await ring('group', Object.keys(team), (who, n) => n < 4.5 && !(who === 'a3' && n < 2.5), (who) => ({ team: team[who] }))
    await g.reached(7)
    await g.stop()
    const records = await got('group')
    const a = records.filter((r) => r.json.groupLabels.team === 'a')
    assert.deepEqual(said(a), ['firing a1 a2', 'firing a1 a2 a3', 'resolved a1 a2 a3'])
    assert.deepEqual(said(records.filter((r) => r.json.groupLabels.team === 'b')), ['firing b1', 'resolved b1'])
    // The group's own clock: 15 s after its first alert, then every 20 s.
    onTime(a, g.tick(0), [15, 35, 55])
  })

  test('MON-43 while an alert fires its receiver is told again every `repeat_interval`, each time with a new Idempotency-Key', { skip: needsSink }, async () => {
    const g = await ring('repeat', ['a'], (_, n) => n < 4.5)
    await g.reached(6)
    await g.stop()
    const records = await got('repeat')
    assert.deepEqual(said(records), ['firing a', 'firing a', 'firing a', 'resolved a'])
    assert.equal(new Set(records.map((r) => r.idempotencyKey)).size, 4)
    onTime(records.slice(0, 3), g.tick(0), [0, 20, 40])
  })

  test('MON-44 routes choose by label, go on after a match with `continue`, and fall back to the parent; an inhibited alert is not sent while the other fires', { skip: needsSink }, async () => {
    const [t, i] = await Promise.all([
      ring('tiers', ['gold', 'silver', 'bronze'], () => true),
      ring('inhibit', ['page x', 'warn x', 'warn y'], (who, n) => !(who === 'page x' && n > 2.5), (who) => ({ severity: who.startsWith('page') ? 'page' : 'warning', svc: who.at(-1) })),
    ])
    await i.reached(2)
    assert.deepEqual([said(await got('gold')), said(await got('metal')).sort(), said(await got('tiers'))], [['firing gold'], ['firing gold', 'firing silver'], ['firing bronze']])
    assert.deepEqual(said(await got('inhibit')).sort(), ['firing page x', 'firing warn y'])
    await i.reached(4)
    await Promise.all([t.stop(), i.stop()])
    assert.deepEqual(said(await got('inhibit')).sort(), ['firing page x', 'firing warn x', 'firing warn y', 'resolved page x'])
  })

  test('MON-45 a receiver that answers 500 is sent the same message again, byte for byte and with the same Idempotency-Key, until it takes it; then no more', { skip: needsSink }, async () => {
    const g = await ring('again', ['a'], () => true)
    await g.reached(2)
    await g.stop()
    const records = await requests('again')
    assert.deepEqual(records.map((r) => r.answered), [500, 500, 204])
    assert.deepEqual([new Set(records.map((r) => r.idempotencyKey)).size, new Set(records.map((r) => r.body)).size], [1, 1])
    assert.ok(records.every((r) => r.signatureValid))
    const sent = (await g.monitor('Ring')).history.entries.filter((e) => e.kind === 'notified')
    assert.deepEqual(sent.map((e) => [e.receiver, e.status, e.idempotencyKey, e.failed, e.deliveredAt !== null]), [[named('again'), 'firing', records[0].idempotencyKey, null, true]])
  })

  test('MON-46 a message that was refused is sent once the receiver takes messages again, while its alert still fires', { skip: needsSink }, async () => {
    const rings = await Promise.all([ring('refused', ['a'], () => true), ring('down', ['a'], () => true)])
    const heard = (name) => async () => (await requests(name)).some((r) => r.answered < 300)
    // The first receiver answered 404 for its first 45 s, the second 500 for its first 150 s.
    await eventually('the message that got a 404', heard('refused'), { within: 90 * SEC, every: 2 * SEC })
    await eventually('the message that got 500s', heard('down'), { within: down + 60 * SEC - Date.now(), every: 2 * SEC })
    await Promise.all(rings.map((g) => g.stop()))
  })

  test('MON-55 a redirect is not followed: the monitor says so, and the receiver is told at the next repeat once it takes messages itself', { skip: needsSink }, async () => {
    const g = await ring('moved', ['a'], () => true)
    const { value: monitor } = await eventually('the failed message on the monitor', async () => { const { monitor: m } = await g.monitor('Ring'); return m.lastFailure && m }, { within: 60 * SEC, every: 2 * SEC })
    assert.deepEqual([monitor.lastFailure.receiver, monitor.lastNotifiedAt], [named('moved'), null])
    assert.match(monitor.lastFailure.reason, /^HTTP 302: .*save the address it points to$/)
    // It pointed elsewhere for its first 45 s.
    await eventually('the message, taken by the receiver itself', async () => (await requests('moved')).some((r) => r.answered < 300), { within: 90 * SEC, every: 2 * SEC })
    await g.stop()
    const all = await requests('moved')
    assert.ok(all.slice(1).every((r, i) => r.receivedAt - all[i].receivedAt > 15 * SEC), `sent again no sooner than a repeat: ${all.map((r) => r.receivedAt - all[0].receivedAt)}`)
    assert.deepEqual(await requests('moved-to'), [], 'nothing was sent to the address it points to')
  })

  test('MON-48 deleting a monitor that fires tells its receiver, at once, that the alert has resolved', { skip: needsSink }, async () => {
    const g = await ring('gone', ['a'], () => true)
    await g.reached(1)
    const at = Date.now()
    assert.equal(ok(await api.remove(g.id('Ring')), 200).json.firingAlertsResolved, 1)
    const { value } = await eventually('the resolution', async () => { const r = await got('gone'); return r.length > 1 && r }, { within: 15 * SEC })
    await g.stop()
    assert.deepEqual(said(value), ['firing a', 'resolved a'])
    assert.ok(value[1].receivedAt - at < 12 * SEC, `${value[1].receivedAt - at} ms after the deletion`)
  })

  test('MON-49 a wrong notifier config is refused with the place and the fix, a receiver type viz cannot send to by name, and the saved one stays', async () => {
    const before = ok(await api.raw('GET', '/notifier'), 200).json.config
    const conf = (more) => ({ route: { receiver: 'a' }, receivers: [{ name: 'a', webhook_configs: [{ url: 'https://example.com/x' }] }], ...more })
    const wrong = [
      [conf({ route: { receiver: 'b' } }), 'route.receiver'],
      [conf({ route: { receiver: 'a', group_wait: 'soon' } }), 'route.group_wait'],
      [conf({ route: { receiver: 'a', routes: [{ matchers: ['=x'] }] } }), 'route.routes[0].matchers[0]'],
      [conf({ receivers: [{ name: 'a', webhook_configs: [{ url: 'example.com' }] }] }), 'receivers[0].webhook_configs[0].url'],
      [conf({ receivers: [{ name: 'a' }, { name: 'a' }] }), 'receivers[1].name'],
      [conf({ time_intervals: [] }), 'time_intervals'],
      ...['pagerduty', 'email', 'opsgenie', 'msteams', 'discord', 'telegram', 'victorops', 'sns'].map((x) => [conf({ receivers: [{ name: 'a', [`${x}_configs`]: [{}] }] }), `receivers[0].${x}_configs`]),
    ]
    for (const [config, path] of wrong) {
      const res = await api.raw('PUT', '/notifier', { json: config })
      assert.equal(res.status, 422, `${path}: ${res.text.slice(0, 300)}`)
      const p = res.json.problems.find((x) => x.path === path)
      assert.ok(p?.fix.length > 0, `${path} is named, with a fix, in ${res.text.slice(0, 500)}`)
    }
    assert.deepEqual(ok(await api.raw('GET', '/notifier'), 200).json.config, before)
  })

  test('MON-54 a misspelled field anywhere in a notifier config is refused', async () => {
    const hook = { url: 'https://example.com/x' }
    const conf = ({ receiver = { webhook_configs: [hook] }, ...more }) => ({ route: { receiver: 'a' }, receivers: [{ name: 'a', ...receiver }], ...more })
    const wrong = {
      route: conf({ route: { receiver: 'a', group_wiat: '3s' } }),
      receiver: conf({ receiver: { webhook_config: [hook] } }),
      webhook: conf({ receiver: { webhook_configs: [{ ...hook, send_resolve: false }] } }),
      slack: conf({ receiver: { slack_configs: [{ api_url: hook.url, chanel: '#a' }] } }),
      inhibition: conf({ inhibit_rules: [{ source_matchers: ['a="b"'], target_matchers: ['a="c"'], equals: ['x'] }] }),
      delivery: conf({ delivery: { max_attempt: 3 } }),
    }
    const taken = []
    for (const [what, json] of Object.entries(wrong)) if ((await api.raw('PUT', '/notifier', { json, query: { dryRun: true } })).status !== 422) taken.push(what)
    assert.deepEqual(taken, [])
  })

  test('MON-50 the secret of a webhook is never shown, and a config that is read and saved again still signs with it', { skip: needsSink }, async () => {
    const read = ok(await api.raw('GET', '/notifier'), 200)
    assert.ok(!read.text.includes(sink.secret))
    const shown = read.json.config.receivers.find((r) => r.name === named('content')).webhook_configs[0]
    assert.deepEqual([shown.secret, shown.has_secret], [undefined, true])
    ok(await api.raw('PUT', '/notifier', { json: read.json.config }), 200)
    // Every message of this file that comes after this proves the rest: MON-41 and MON-45 check signatures.
    const again = ok(await api.raw('GET', '/notifier'), 200).json.config
    assert.deepEqual(again, read.json.config)
  })

  test('MON-52 of two monitors with one name, the one that still fires is not reported as resolved when the other recovers', { skip: needsSink, todo: 'MON-F12: monitors with the same name and labels share one alert in the notifier: "resolved" is sent, and nothing after it' }, async () => {
    const g = await group('twin', [])
    for (const threshold of [10, 100]) await made({ name: 'Twin', group: g.name, interval: '10s', query: `e2e_mon_ring{${R},scn="twin"}`, condition: { op: '>', threshold } })
    const f = g.feed((n) => [{ labels: { __name__: 'e2e_mon_ring', run: runId, scn: 'twin', who: 'a' }, value: n < 2.5 ? 200 : 50 }])
    await g.reached(5)
    await f.stop()
    assert.deepEqual(said(await got('twin')), ['firing a'])
  })

  test('MON-53 a monitor names the receiver that its firing alert was sent to', { skip: needsSink, todo: "MON-F16: `notifies` is worked out from the monitor's own labels, so a route on a label of the series, as here, is left out" }, async () => {
    const g = await ring('names', ['a'], () => true)
    await g.reached(1)
    await g.stop()
    assert.deepEqual(said(await got('names')), ['firing a'])
    assert.deepEqual((await g.monitor('Ring')).monitor.notifies.map((r) => r.name), [named('names')])
  })

  // ───────────────────────── on call ─────────────────────────

  test('MON-60 an acknowledged alert is not repeated, stays listed as firing with who and when, and starts anew when it fires again; taking it back repeats it at once', { skip: needsSink }, async () => {
    const g = await ring('ack', ['a', 'b'], (who, n) => !(who === 'a' && within(n, [10.5, 11.5])))
    const id = g.id('Ring')
    const about = async (who) => said(await got('ack')).filter((x) => x.endsWith(who)).length
    await eventually('two messages about each', async () => (await about('a')) >= 2 && (await about('b')) >= 2, { within: 45 * SEC })
    const fingerprint = (await get(id)).monitor.alerts.find((a) => a.labels.who === 'a').fingerprint
    const res = ok(await api.act(id, 'acknowledge', { fingerprint }), 200).json
    assert.deepEqual(res.acknowledged, [fingerprint])
    const [a, b] = [await about('a'), await about('b')]
    await sleep(45 * SEC)
    assert.deepEqual([await about('a'), (await about('b')) >= b + 2], [a, true], 'only the other alert is repeated')
    const { monitor } = await get(id)
    const alert = monitor.alerts.find((x) => x.fingerprint === fingerprint)
    assert.deepEqual([alert.state, alert.acknowledged.by, typeof alert.acknowledged.at], ['firing', res.by, 'number'])
    assert.equal((await api.act(id, 'acknowledge', { fingerprint: '0000000000000000' })).status, 404)

    ok(await api.act(id, 'unacknowledge', { fingerprint }), 200)
    await eventually('the overdue message', async () => (await about('a')) === a + 1, { within: 8 * SEC })
    ok(await api.act(id, 'acknowledge', { fingerprint }), 200)
    await g.reached(12)
    assert.equal((await get(id)).monitor.alerts.find((x) => x.fingerprint === fingerprint).acknowledged, null, 'it resolved and fired again')
    await g.stop()
    const kinds = (await get(id)).history.entries.map((e) => e.kind).filter((x) => /acknowledged/.test(x))
    assert.deepEqual(kinds, ['acknowledged', 'unacknowledged', 'acknowledged'])
  })

  test('MON-61 a silence holds back messages about the alerts that fire now, for its time and no other; they come again after it, and an undo ends it early', { skip: needsSink }, async () => {
    const g = await ring('silence', ['a', 'b'], (who, n) => who === 'a' || n > 1.5)
    const id = g.id('Ring')
    const about = async (who) => (await got('silence')).filter((r) => r.json.alerts[0].labels.who === who)
    await eventually('the first message', async () => (await about('a')).length > 0, { within: 25 * SEC })
    const res = ok(await api.act(id, 'silence', { duration: '40s', comment: 'deploying' }), 200).json
    assert.deepEqual(res.silences.map((s) => [s.comment, s.matchers.map((m) => `${m.name}=${m.value}`).sort()]), [['deploying', ['alertname=Ring', `run=${runId}`, 'scn=silence', 'who=a']]])
    const before = (await about('a')).length
    const until = res.silences[0].endsAt
    const m = await listed(id)
    assert.deepEqual([m.state, m.alerts.find((x) => x.labels.who === 'a').silencedUntil], ['firing', until])
    assert.ok((await api.list({ filter: 'silenced' })).monitors.some((x) => x.id === id))
    await sleep(until - Date.now() - 2 * SEC)
    assert.equal((await about('a')).length, before)
    assert.ok((await about('b')).length > 0, 'an alert that began during the silence is not covered by it')
    await eventually('a message after the silence', async () => (await about('a')).length > before, { within: 25 * SEC })

    const second = ok(await api.act(id, 'silence', { duration: '1h' }), 200).json
    assert.equal(second.silences.length, 2)
    assert.deepEqual(ok(await api.raw('POST', '/silences/undo', { json: { undoToken: second.undoToken } }), 200).json.removed.sort(), second.silences.map((s) => s.id).sort())
    assert.equal((await api.raw('POST', '/silences/undo', { json: { undoToken: second.undoToken } })).status, 404)
    assert.equal((await listed(id)).silencedUntil, null)
    await g.stop()
  })
})

// These two reach every receiver of the tenant, so they have it to themselves.
describe('notifications, one test at a time', () => {
  before(configured)

  test('MON-51 a route added to the notifier config does not send the messages of the other routes again', { skip: needsSink, todo: "MON-F6: a route's place in the list is part of its groups' identity, so every firing alert of the routes after the new one is sent again, under a new Idempotency-Key" }, async () => {
    const g = await ring('steady', ['a', 'b', 'c'], () => true)
    await g.reached(1)
    assert.deepEqual(said(await got('steady')).sort(), ['firing a', 'firing b', 'firing c'])
    await addToNotifier(api, { routes: [{ matchers: ['e2e="nothing has this"'], receiver: named('steady') }] })
    await g.reached(3)
    await g.stop()
    assert.equal((await got('steady')).length, 3)
  })

  test('MON-47 a receiver that takes eight seconds to answer does not hold up the messages to another', { skip: needsSink, todo: 'MON-F5: a new alert is decided only when the requests that are out have ended, so it can wait for as long as the slow receiver takes' }, async () => {
    // By itself, because for now it holds up those of every other test too.
    const [slow, fast] = await Promise.all([ring('slow', ['a', 'b', 'c'], () => true), ring('fast', ['a'], (_, n) => n > 0.5)])
    await Promise.all([slow.reached(3), fast.reached(4)])
    await Promise.all([slow.stop(), fast.stop()])
    onTime(await got('fast'), fast.tick(1), [0])
  })
})
