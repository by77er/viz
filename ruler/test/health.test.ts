/**
 * A rule's health and its last evaluation (time, duration, error, no data) are durable: storage
 * is the only source of truth, and an object rebuilt from SQLite (after an eviction, a restart, a
 * deploy) answers the monitors list and `/api/v1/rules` as the object that evaluated did.
 *
 * Reported from a live stage: about half of the 30-second polls of `GET /api/v1/monitors` showed
 * monitors as `unknown` ("not evaluated yet"), because health lived only in memory.
 */
import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test'
import { describe, expect, it } from 'vitest'
import type { GroupBundle, MonitorView } from '../contracts-proposal/rules.v2'
import { errorKey, MAX_ERROR_CHARS, RULE_HEALTH_CHUNK } from '../src/health'
import { DEADMAN_ALERT, DEADMAN_GROUP } from '../src/rules'
import { RULER_SCHEMA } from '../src/schema'
import { apiKey, call } from './api'
import { tenantWorld, world, T0, type TestRuler } from './harness'
import { MIN, newTenant, nextTick, ok, rulerStub, setup, sqlWrites, vec } from './helpers'
import { dumpOf, install, schemaRow } from './storage'

async function scene() {
  world.now = T0
  const tenant = newTenant('hl')
  const key = await apiKey(tenant)
  const w = tenantWorld(tenant)
  const ruler = rulerStub(tenant)
  ok(await ruler.configure(tenant, { deadman: false }))
  const list = async () => (await call(key.auth, 'GET', '/api/v1/monitors')).json as { monitors: MonitorView[]; counts: Record<string, number>; lastEvaluationMs: number | null }
  const promRules = async () => (await call(key.auth, 'GET', '/api/v1/rules')).json.data.groups as { name: string; lastEvaluation: string; rules: { name: string; health: string; lastError?: string; lastEvaluation: string }[] }[]
  return { tenant, key, w, ruler, list, promRules }
}

/** The fields of a monitor that come from its last evaluation. */
const evaluated = (m: MonitorView) => ({ name: m.name, state: m.state, health: m.health, lastError: m.lastError, lastEvaluationMs: m.lastEvaluationMs })
const promEvaluated = (gs: Awaited<ReturnType<Awaited<ReturnType<typeof scene>>['promRules']>>) =>
  gs.flatMap((g) => g.rules.map((r) => ({ group: g.name, name: r.name, health: r.health, lastError: r.lastError ?? null, lastEvaluation: r.lastEvaluation })))

describe('rule health is rebuilt from storage', () => {
  it('the monitors list and /api/v1/rules answer the same after an eviction: health, error, no data and last evaluation', async () => {
    const s = await scene()
    for (const body of [
      { name: 'fine', query: 'up', condition: { op: '<', threshold: 1 } },
      { name: 'broken', expr: 'nope(x) > 1' },
      { name: 'quiet', query: 'gone', condition: { op: '>', threshold: 1 }, noData: 'keep' },
    ]) expect((await call(s.key.auth, 'POST', '/api/v1/monitors', body)).status).toBe(201)
    s.w.evaluate = (q) => {
      if (q.startsWith('nope')) throw new Error('1:1: parse error: unknown function "nope"')
      return vec()
    }
    const at = await nextTick(s.ruler, s.tenant)
    const before = await s.list()
    expect(before.monitors.map(evaluated).sort((a, b) => (a.name < b.name ? -1 : 1))).toEqual([
      { name: 'broken', state: 'error', health: 'err', lastError: '1:1: parse error: unknown function "nope"', lastEvaluationMs: at },
      { name: 'fine', state: 'ok', health: 'ok', lastError: null, lastEvaluationMs: at },
      { name: 'quiet', state: 'no_data', health: 'ok', lastError: null, lastEvaluationMs: at },
    ])
    const promBefore = promEvaluated(await s.promRules())

    await evictDurableObject(s.ruler)

    const after = await s.list()
    expect(after.monitors.map(evaluated)).toEqual(before.monitors.map(evaluated))
    expect(after.counts).toEqual(before.counts)
    expect(after.counts.unknown).toBe(0)
    expect(after.lastEvaluationMs).toBe(at)
    expect(promEvaluated(await s.promRules())).toEqual(promBefore)
    for (const m of after.monitors) {
      const one = (await call(s.key.auth, 'GET', `/api/v1/monitors/${m.id}`)).json.monitor as MonitorView
      expect(evaluated(one)).toEqual(evaluated(m))
    }
    // And the next tick, on the rebuilt object, agrees with it.
    const next = await nextTick(s.ruler, s.tenant)
    expect(next).toBe(at + MIN)
    expect((await s.list()).monitors.map((m) => ({ ...evaluated(m), lastEvaluationMs: m.lastEvaluationMs === next })).sort((a, b) => (a.name < b.name ? -1 : 1)))
      .toEqual(before.monitors.map((m) => ({ ...evaluated(m), lastEvaluationMs: true })).sort((a, b) => (a.name < b.name ? -1 : 1)))
  })
})

type Stub = DurableObjectStub<TestRuler>

/** Each rule's health fields, by name, as `rules()` reports them. */
async function healthOf(stub: Stub, tenant: string) {
  return Object.fromEntries(ok(await stub.rules(tenant)).rules.map((r) => [r.name, { health: r.health, lastError: r.lastError, lastEvaluationMs: r.lastEvaluationMs }]))
}
const snapRules = async (stub: Stub, tenant: string) =>
  Object.fromEntries(ok(await stub.snapshot(tenant)).groups.flatMap((g) => g.rules.map((r) => [r.rule.name, { health: r.health, lastError: r.lastError, lastEvaluationMs: r.lastEvaluationMs, lastDurationMs: r.lastDurationMs, noData: r.noData }])))
const healthRows = (stub: Stub, tenant: string) =>
  runInDurableObject(stub, (_i, s) => s.storage.sql.exec('SELECT grp, chunk, body FROM rule_health WHERE tenant = ? ORDER BY grp, chunk', tenant).toArray() as { grp: string; chunk: number; body: string }[])
const cursorOf = (stub: Stub, tenant: string) =>
  runInDurableObject(stub, (_i, s) => {
    const row = s.storage.sql.exec(`SELECT v FROM meta WHERE tenant = ? AND k = 'cursor'`, tenant).toArray()[0]
    return row ? (JSON.parse(row.v as string) as { at: number; groups: Record<string, unknown[]>; ruleHealth?: number }) : null
  })
/** Rewrite the stored cursor as a release before D95 writes it: no `ruleHealth`, five numbers a group. */
const asPreviousReleaseCursor = (stub: Stub, tenant: string) =>
  runInDurableObject(stub, (_i, s) => {
    const row = s.storage.sql.exec(`SELECT v FROM meta WHERE tenant = ? AND k = 'cursor'`, tenant).toArray()[0]!
    const c = JSON.parse(row.v as string) as { ruleHealth?: number; groups: Record<string, unknown[]> }
    delete c.ruleHealth
    for (const k of Object.keys(c.groups)) c.groups[k] = c.groups[k]!.slice(0, 5)
    s.storage.sql.exec(`UPDATE meta SET v = ? WHERE tenant = ? AND k = 'cursor'`, JSON.stringify(c), tenant)
  })

/** Put back rows as they were before a write by a release that does not know them. */
const restoreRows = (stub: Stub, tenant: string, rows: { grp: string; chunk: number; body: string }[]) =>
  runInDurableObject(stub, (_i, s) => {
    s.storage.sql.exec('DELETE FROM rule_health WHERE tenant = ?', tenant)
    for (const r of rows) s.storage.sql.exec('INSERT INTO rule_health (tenant, grp, chunk, body) VALUES (?, ?, ?, ?)', tenant, r.grp, r.chunk, r.body)
  })
const groupTimes = async (stub: Stub, tenant: string) => Object.fromEntries(ok(await stub.health(tenant)).groups.map((g) => [g.name, g.lastEvaluationMs]))
const twoRules = (extra: unknown[] = []) => ({ groups: [{ name: 'g', interval: '1m', rules: [{ alert: 'Fine', expr: 'up == 0' }, { alert: 'Broken', expr: 'nope(x) > 1' }, ...extra] }] })
const failNope = (q: string) => {
  if (q.startsWith('nope')) throw new Error('1:1: parse error: unknown function "nope"')
  return vec()
}
const NOPE = '1:1: parse error: unknown function "nope"'

describe('what is written, and when', () => {
  it('a change of health writes one row for the group; a tick without one writes none; after an eviction a rule\'s last evaluation is the later of its row\'s and its group\'s cursor, until the next tick', async () => {
    const { tenant, stub, w } = await setup({ heartbeatMs: 5 * MIN })
    w.evaluate = failNope
    ok(await stub.saveGroups(tenant, twoRules()))
    const w0 = await sqlWrites(stub, tenant)
    const t1 = await nextTick(stub, tenant)
    // unknown → ok and unknown → err: one rule_health row, and the first heartbeat's cursor.
    expect(await sqlWrites(stub, tenant) - w0).toBe(2)
    expect((await healthRows(stub, tenant)).map((r) => [r.grp, r.chunk])).toEqual([['g', 0]])
    // Steady ticks write nothing, whatever the time and duration of each evaluation.
    const w1 = await sqlWrites(stub, tenant)
    const t2 = await nextTick(stub, tenant)
    const t3 = await nextTick(stub, tenant)
    expect(await sqlWrites(stub, tenant)).toBe(w1)
    expect(await healthOf(stub, tenant)).toEqual({ Fine: { health: 'ok', lastError: null, lastEvaluationMs: t3 }, Broken: { health: 'err', lastError: NOPE, lastEvaluationMs: t3 } })

    await evictDurableObject(stub)
    // Health and error exactly; the time is t1, a time each rule was evaluated (the row's and the
    // cursor's), never one it was not, and never `null`.
    expect(await healthOf(stub, tenant)).toEqual({ Fine: { health: 'ok', lastError: null, lastEvaluationMs: t1 }, Broken: { health: 'err', lastError: NOPE, lastEvaluationMs: t1 } })
    expect(ok(await stub.health(tenant)).groups[0]).toMatchObject({ lastEvaluationMs: t1, rulesInError: [{ rule: 'Broken', error: NOPE }] })
    // The next tick evaluates t3 + 1m: t2 and t3 ran, unrecorded, and are counted as unobserved.
    const t4 = await nextTick(stub, tenant)
    expect([t2, t3, t4]).toEqual([t1 + MIN, t1 + 2 * MIN, t1 + 3 * MIN])
    expect(await healthOf(stub, tenant)).toEqual({ Fine: { health: 'ok', lastError: null, lastEvaluationMs: t4 }, Broken: { health: 'err', lastError: NOPE, lastEvaluationMs: t4 } })
    expect(await sqlWrites(stub, tenant)).toBe(0) // the rebuilt object's counters: the tick wrote nothing

    // Broken recovers: one row, written with the tick; after an eviction its time is the row's (later than the cursor's).
    w.evaluate = () => vec()
    const t5 = await nextTick(stub, tenant)
    expect(await sqlWrites(stub, tenant)).toBe(1)
    await evictDurableObject(stub)
    expect(await healthOf(stub, tenant)).toEqual({ Fine: { health: 'ok', lastError: null, lastEvaluationMs: t5 }, Broken: { health: 'ok', lastError: null, lastEvaluationMs: t5 } })

    // Nothing changes for a while: the next heartbeat moves the group's cursor past the row, and
    // after an eviction that is each rule's last evaluation (the cursor's, later than the row's).
    const hb = (await cursorOf(stub, tenant))!.at
    let last = t5
    while ((await cursorOf(stub, tenant))!.at === hb) last = await nextTick(stub, tenant)
    expect(last).toBeGreaterThan(t5)
    expect(JSON.parse((await healthRows(stub, tenant))[0]!.body).rules).toMatchObject(Object.fromEntries(ok(await stub.rules(tenant)).rules.map((r) => [r.key, { lastEvaluationMs: t5 }])))
    await evictDurableObject(stub)
    expect(await healthOf(stub, tenant)).toEqual({ Fine: { health: 'ok', lastError: null, lastEvaluationMs: last }, Broken: { health: 'ok', lastError: null, lastEvaluationMs: last } })
  })

  it('with a heartbeat every tick the group\'s last evaluation and duration, and every rule\'s time and no-data flag, come back exactly; a rule\'s duration is that of its last change', async () => {
    const { tenant, stub, w } = await setup({ heartbeatMs: 0 })
    w.evaluate = (q) => (q === 'gone' ? vec() : vec([{ job: 'a' }, 2]))
    ok(await stub.saveGroups(tenant, { groups: [{ name: 'g', interval: '1m', rules: [{ alert: 'Quiet', expr: '(gone) > 1', no_data: 'keep', no_data_expr: 'gone' }, { record: 'job:x', expr: 'x' }] }] }))
    await nextTick(stub, tenant)
    await nextTick(stub, tenant)
    const rules = await snapRules(stub, tenant)
    const group = ok(await stub.health(tenant)).groups[0]!
    expect(rules.Quiet).toMatchObject({ health: 'ok', noData: true })
    // A duration is not a change: the row holds the one of the evaluation that changed the health.
    const stored = Object.fromEntries(Object.entries(JSON.parse((await healthRows(stub, tenant))[0]!.body).rules as Record<string, { lastDurationMs: number | null }>).map(([k, v]) => [k, v.lastDurationMs]))
    const keyOf = Object.fromEntries(ok(await stub.rules(tenant)).rules.map((r) => [r.name, r.key]))
    await evictDurableObject(stub)
    const after = await snapRules(stub, tenant)
    for (const name of Object.keys(rules)) {
      expect({ ...after[name], lastDurationMs: 0 }).toEqual({ ...rules[name], lastDurationMs: 0 })
      expect(after[name]!.lastDurationMs).toBe(stored[keyOf[name]!])
    }
    expect(ok(await stub.health(tenant)).groups[0]).toMatchObject({ lastEvaluationMs: group.lastEvaluationMs, lastDurationMs: group.lastDurationMs })
  })

  it(`a group's rules are stored ${RULE_HEALTH_CHUNK} to a row: an engine outage that fails all of 450 rules writes 3 rows, its end 3 more, one rule's change 1, a steady tick none`, async () => {
    const { tenant, stub, w } = await setup({ heartbeatMs: 60 * MIN })
    w.batch = true
    let bad = ''
    w.evaluate = (q) => {
      if (q === bad) throw new Error('bad')
      return vec()
    }
    ok(await stub.saveGroups(tenant, { groups: [{ name: 'big', interval: '1m', rules: Array.from({ length: 450 }, (_, i) => ({ alert: `R${i}`, expr: `m${i} > 1` })) }] }))
    const perTick: number[] = []
    const tick = async () => {
      const before = await sqlWrites(stub, tenant)
      await nextTick(stub, tenant)
      perTick.push((await sqlWrites(stub, tenant)) - before)
    }
    await tick() // first evaluation: unknown → ok, 3 rows (and the first heartbeat)
    await tick() // steady
    w.batchFail = 'engine unreachable'
    await tick() // every rule fails
    await tick() // still failing, same error: nothing
    w.batchFail = null
    await tick() // all recover
    bad = 'm7 > 1'
    await tick() // one rule fails
    await tick() // steady
    expect(perTick).toEqual([3 + 1, 0, 3, 0, 3, 1, 0])
    expect((await healthRows(stub, tenant)).map((r) => r.chunk)).toEqual([0, 1, 2])
    expect(Math.max(...(await healthRows(stub, tenant)).map((r) => new TextEncoder().encode(r.body).length))).toBeLessThan(64 * 1024)
    await evictDurableObject(stub)
    const rules = ok(await stub.rules(tenant)).rules
    expect(rules.filter((r) => r.health === 'ok').length).toBe(449)
    expect(rules.find((r) => r.name === 'R7')).toMatchObject({ health: 'err', lastError: 'bad' })
  })

  it('another error message, or data going missing, is a change: one row each, and both come back after an eviction', async () => {
    const { tenant, stub, w } = await setup({ heartbeatMs: 60 * MIN })
    w.batch = true
    let message = 'first failure'
    let data = true
    w.evaluate = (q) => {
      if (q === 'x > 1') throw new Error(message)
      return data ? vec([{ job: 'a' }, 0]) : vec()
    }
    ok(await stub.saveGroups(tenant, { groups: [{ name: 'g', interval: '1m', rules: [{ alert: 'Failing', expr: 'x > 1' }, { alert: 'Quiet', expr: '(lat) > 5', no_data: 'keep', no_data_expr: 'lat' }] }] }))
    await nextTick(stub, tenant)
    const w0 = await sqlWrites(stub, tenant)
    message = 'second failure'
    await nextTick(stub, tenant)
    expect(await sqlWrites(stub, tenant) - w0).toBe(1)
    data = false
    await nextTick(stub, tenant)
    expect(await sqlWrites(stub, tenant) - w0).toBe(2)
    const before = await snapRules(stub, tenant)
    expect([before.Failing!.lastError, before.Quiet!.noData]).toEqual(['second failure', true])
    await evictDurableObject(stub)
    const after = await snapRules(stub, tenant)
    expect([after.Failing!.health, after.Failing!.lastError, after.Quiet!.health, after.Quiet!.noData]).toEqual(['err', 'second failure', 'ok', true])
  })

  it('review H-4 (the reviewer\'s F4, extended): an error whose numbers move every tick (over the group limit) is no change: 0 rows a tick; memory shows the latest text, a restart the stored one until the next tick', async () => {
    const { tenant, stub, w } = await setup({ heartbeatMs: 60 * MIN })
    let n = 2
    w.evaluate = () => vec(...Array.from({ length: n }, (_, i) => [{ i: String(i) }, 1] as [Record<string, string>, number]))
    ok(await stub.saveGroups(tenant, { groups: [{ name: 'g', interval: '1m', limit: 1, rules: [{ alert: 'Many', expr: 'm > 0' }] }] }))
    await nextTick(stub, tenant)
    expect((await healthOf(stub, tenant)).Many!.lastError).toBe('exceeded limit of 1 with 2 alerts')
    const perTick: number[] = []
    for (let i = 0; i < 5; i++) {
      n++
      const before = await sqlWrites(stub, tenant)
      await nextTick(stub, tenant)
      perTick.push((await sqlWrites(stub, tenant)) - before)
    }
    expect(perTick).toEqual([0, 0, 0, 0, 0])
    expect((await healthOf(stub, tenant)).Many!.lastError).toBe('exceeded limit of 1 with 7 alerts')
    await evictDurableObject(stub)
    expect((await healthOf(stub, tenant)).Many).toMatchObject({ health: 'err', lastError: 'exceeded limit of 1 with 2 alerts' })
    await nextTick(stub, tenant)
    expect((await healthOf(stub, tenant)).Many!.lastError).toBe('exceeded limit of 1 with 7 alerts')
    // Another error (not only other numbers) is a change.
    w.evaluate = () => {
      throw new Error('engine: unknown function "m"')
    }
    const before = await sqlWrites(stub, tenant)
    await nextTick(stub, tenant)
    expect(await sqlWrites(stub, tenant) - before).toBe(1)
  })

  // The reviewer's round-2 probes (design/reviews/d95-rule-health.md, R2-1), ported with credit.
  it('review round 2, R2-1: an engine answer that changes only its HTTP status (429 → 400) is a change: stored, and shown after a restart', async () => {
    const { tenant, stub, w } = await setup({ heartbeatMs: 30 * MIN })
    let status = 429
    w.evaluate = () => {
      throw new Error(`HTTP ${status}: the query service answered ${status}`)
    }
    ok(await stub.saveGroups(tenant, { groups: [{ name: 'g', interval: '1m', rules: [{ alert: 'A', expr: 'x > 1' }] }] }))
    await nextTick(stub, tenant)
    status = 400
    const before = await sqlWrites(stub, tenant)
    await nextTick(stub, tenant)
    expect(await sqlWrites(stub, tenant) - before).toBe(1)
    const live = (await healthOf(stub, tenant)).A!.lastError
    expect(live).toBe('HTTP 400: the query service answered 400')
    await evictDurableObject(stub)
    expect((await healthOf(stub, tenant)).A!.lastError).toBe(live)
  })

  it('review round 2, R2-1: an error naming a series that changes only in digits (10.0.0.1 → 10.0.0.2) is a change', async () => {
    const { tenant, stub, w } = await setup({ heartbeatMs: 30 * MIN })
    let host = 1
    w.evaluate = () => {
      throw new Error(`execution: series {instance="10.0.0.${host}:9100"} has too many samples`)
    }
    ok(await stub.saveGroups(tenant, { groups: [{ name: 'g', interval: '1m', rules: [{ alert: 'A', expr: 'x > 1' }] }] }))
    await nextTick(stub, tenant)
    host = 2
    await nextTick(stub, tenant)
    const live = (await healthOf(stub, tenant)).A!.lastError
    await evictDurableObject(stub)
    expect((await healthOf(stub, tenant)).A!.lastError).toBe(live)
  })

  it('errorKey masks only the counts of the ruler\'s own messages; every other number is compared exactly', () => {
    const same = (a: string, b: string) => errorKey(a) === errorKey(b)
    // The ruler's own, whose counts move every tick (statemachine.ts, anomaly.ts, slo.ts).
    expect(same('exceeded limit of 1 with 2 alerts', 'exceeded limit of 1 with 7 alerts')).toBe(true)
    expect(same('exceeded limit of 3 with 4 series', 'exceeded limit of 3 with 9 series')).toBe(true)
    expect(same('exceeded limit of 3 with 4 series', 'exceeded limit of 5 with 4 series')).toBe(false)
    expect(same('state_limit_exceeded: the detector state of one series ({host="a1"}) is 70000 bytes; the limit is 65536. Nothing was scored',
      'state_limit_exceeded: the detector state of one series ({host="a1"}) is 70400 bytes; the limit is 65536. Nothing was scored')).toBe(true)
    expect(same('state_limit_exceeded: the detector state of one series ({host="a1"}) is 70000 bytes; the limit is 65536',
      'state_limit_exceeded: the detector state of one series ({host="a2"}) is 70000 bytes; the limit is 65536')).toBe(false)
    expect(same("state_limit_exceeded: the rule's detector state would be 900000 bytes for 120 series; the limit is 800000",
      "state_limit_exceeded: the rule's detector state would be 910000 bytes for 121 series; the limit is 800000")).toBe(true)
    expect(same('series_cap_exceeded: the expression returned 1200 series; this rule scores at most 1000 (max_series).',
      'series_cap_exceeded: the expression returned 1300 series; this rule scores at most 1000 (max_series).')).toBe(true)
    expect(same('series_cap_exceeded: the SLI returned 60 series; this rule evaluates at most 50 (max_series)',
      'series_cap_exceeded: the SLI returned 61 series; this rule evaluates at most 50 (max_series)')).toBe(true)
    // Everyone else's: exact.
    expect(same('HTTP 429: the query service answered 429', 'HTTP 400: the query service answered 400')).toBe(false)
    expect(same('sink: the remote write answered 413', 'sink: the remote write answered 503')).toBe(false)
    expect(same('exceeded limit of 1 with 2 alerts (engine)', 'exceeded limit of 1 with 3 alerts (engine)')).toBe(false)
    expect(errorKey(null)).toBeNull()
  })

  it(`an error is kept to ${MAX_ERROR_CHARS} characters, in memory as in storage`, async () => {
    const { tenant, stub, w } = await setup()
    w.batch = true
    const long = `engine said: ${'é'.repeat(3000)}`
    w.evaluate = () => {
      throw new Error(long)
    }
    ok(await stub.saveGroups(tenant, { groups: [{ name: 'g', interval: '1m', rules: [{ alert: 'Long', expr: 'x > 1' }] }] }))
    await nextTick(stub, tenant)
    const before = (await healthOf(stub, tenant)).Long!
    expect(before.lastError).toBe(long.slice(0, MAX_ERROR_CHARS))
    await evictDurableObject(stub)
    expect((await healthOf(stub, tenant)).Long).toEqual({ ...before, lastEvaluationMs: before.lastEvaluationMs })
  })
})

describe('replays and crashes', () => {
  it('an alarm run again for the same evaluation time writes nothing more, before and after an eviction', async () => {
    const { tenant, stub, w } = await setup({ heartbeatMs: 30 * MIN })
    w.evaluate = failNope
    ok(await stub.saveGroups(tenant, twoRules()))
    await nextTick(stub, tenant)
    await nextTick(stub, tenant)
    const at = world.now
    const before = await healthOf(stub, tenant)
    const rows = await healthRows(stub, tenant)
    const again = async () => {
      await runInDurableObject(stub, (_i, s) => s.storage.setAlarm(at))
      expect(await runDurableObjectAlarm(stub)).toBe(true)
    }
    const w0 = await sqlWrites(stub, tenant)
    await again() // already done: skipped
    expect(await sqlWrites(stub, tenant)).toBe(w0)
    expect(await healthOf(stub, tenant)).toEqual(before)
    await evictDurableObject(stub)
    await again() // the cursor is older: evaluated again, with the same outcome, so no row is written
    expect(await sqlWrites(stub, tenant)).toBe(0)
    expect(await healthOf(stub, tenant)).toEqual(before)
    expect(await healthRows(stub, tenant)).toEqual(rows)
  })

  it('a crash inside the tick\'s transaction stores no health and leaves memory as storage is; the retry stores it once', async () => {
    const { tenant, stub, w } = await setup()
    w.evaluate = failNope
    ok(await stub.saveGroups(tenant, twoRules()))
    w.faults.add('ruler:commit')
    world.now = ok(await stub.health(tenant)).alarmAtMs!
    await expect(runDurableObjectAlarm(stub)).rejects.toThrow(/commit/)
    expect(await healthRows(stub, tenant)).toEqual([])
    // Memory was not ahead of storage.
    expect(Object.values(await healthOf(stub, tenant)).map((h) => h.health)).toEqual(['unknown', 'unknown'])
    await evictDurableObject(stub)
    expect(Object.values(await healthOf(stub, tenant)).map((h) => h.health)).toEqual(['unknown', 'unknown'])
    await nextTick(stub, tenant)
    expect((await healthOf(stub, tenant)).Broken).toMatchObject({ health: 'err', lastError: NOPE })
    expect(await healthRows(stub, tenant)).toHaveLength(1)
  })

  it('a crash after the commit: the health is stored with the transition and comes back without a re-run', async () => {
    const { tenant, stub, w } = await setup()
    w.evaluate = (q) => (q.startsWith('nope') ? failNope(q) : vec([{ instance: 'a' }, 0]))
    ok(await stub.saveGroups(tenant, twoRules()))
    w.faults.add('ruler:after-commit')
    const at = (world.now = ok(await stub.health(tenant)).alarmAtMs!)
    await expect(runDurableObjectAlarm(stub)).rejects.toThrow(/after-commit/)
    await evictDurableObject(stub)
    const h = await healthOf(stub, tenant)
    expect(h).toEqual({ Fine: { health: 'ok', lastError: null, lastEvaluationMs: at }, Broken: { health: 'err', lastError: NOPE, lastEvaluationMs: at } })
    expect(ok(await stub.rules(tenant)).rules.find((r) => r.name === 'Fine')!.alerts.map((a) => a.state)).toEqual(['firing'])
  })
})

describe('storage from before rule health, and rows that may be stale', () => {
  it('storage at version 3 migrates to 4 with no health rows: every rule is unknown until its next tick, then stored, and survives eviction', async () => {
    const { tenant, stub, w } = await setup({ heartbeatMs: 30 * MIN })
    w.evaluate = failNope
    ok(await stub.saveGroups(tenant, twoRules()))
    const t1 = await nextTick(stub, tenant)
    // What release 3 would have left: no rule_health table, its cursor, version 3.
    const v3 = await runInDurableObject(stub, (_i, s) => {
      const d = dumpOf(s)
      return {
        schema: d.schema.filter((x) => x.tbl_name !== 'rule_health'),
        rows: Object.fromEntries(Object.entries(d.rows).filter(([t]) => t !== 'rule_health').map(([t, rs]) => [t, t === 'viz_schema' ? rs.map((r) => ({ ...r, version: 3, compat: 1 })) : t === 'meta' ? rs.map((r) => (r.k === 'cursor' ? { ...r, v: (() => { const c = JSON.parse(r.v as string); delete c.ruleHealth; for (const k of Object.keys(c.groups)) c.groups[k] = c.groups[k].slice(0, 5); return JSON.stringify(c) })() } : r)) : rs])),
      }
    })
    await install(stub, v3)
    expect(await runInDurableObject(stub, (_i, s) => schemaRow(s))).toMatchObject({ version: RULER_SCHEMA.migrations.length, compat: 1 })
    expect(await healthRows(stub, tenant)).toEqual([])
    // Forward-safe: unknown, as release 3 served after a restart; the group's cursor is read as before.
    expect(await healthOf(stub, tenant)).toEqual({ Fine: { health: 'unknown', lastError: null, lastEvaluationMs: null }, Broken: { health: 'unknown', lastError: null, lastEvaluationMs: null } })
    expect(ok(await stub.health(tenant)).groups[0]!.lastEvaluationMs).toBe(t1)
    // Opening release 3's storage changes no row: its cursor is as it wrote it.
    expect((await cursorOf(stub, tenant))!.ruleHealth).toBeUndefined()
    const t2 = await nextTick(stub, tenant)
    expect(await healthRows(stub, tenant)).toHaveLength(1)
    // The cursor release 3 wrote is replaced at this first tick, before its heartbeat period is up.
    expect(await cursorOf(stub, tenant)).toMatchObject({ at: t2, ruleHealth: 1 })
    await evictDurableObject(stub)
    expect(await healthOf(stub, tenant)).toEqual({ Fine: { health: 'ok', lastError: null, lastEvaluationMs: t2 }, Broken: { health: 'err', lastError: NOPE, lastEvaluationMs: t2 } })
  })

  it('rows are not trusted under a cursor a release before them wrote (a rollback and roll forward): the load deletes them; unknown until the next tick, whose heartbeat sets the flag', async () => {
    const { tenant, stub, w } = await setup({ heartbeatMs: 30 * MIN })
    w.evaluate = failNope
    ok(await stub.saveGroups(tenant, twoRules()))
    await nextTick(stub, tenant)
    expect(await healthRows(stub, tenant)).toHaveLength(1)
    // The previous release ran meanwhile (Broken was fixed there) and wrote its own heartbeat.
    await asPreviousReleaseCursor(stub, tenant)
    await evictDurableObject(stub)
    expect((await healthOf(stub, tenant)).Broken).toEqual({ health: 'unknown', lastError: null, lastEvaluationMs: null })
    expect(await healthRows(stub, tenant)).toEqual([])
    expect((await cursorOf(stub, tenant))!.ruleHealth).toBeUndefined()
    // A restart before any tick finds nothing to trust either.
    await evictDurableObject(stub)
    expect((await healthOf(stub, tenant)).Broken).toEqual({ health: 'unknown', lastError: null, lastEvaluationMs: null })
    w.evaluate = () => vec()
    const t = await nextTick(stub, tenant)
    expect((await healthOf(stub, tenant)).Broken).toEqual({ health: 'ok', lastError: null, lastEvaluationMs: t })
    await evictDurableObject(stub)
    expect((await healthOf(stub, tenant)).Broken).toEqual({ health: 'ok', lastError: null, lastEvaluationMs: t })
  })

  // The review's reproductions (design/reviews/d95-rule-health.md, F1, F2, F4) are ported here from
  // the reviewer's scratch test, with credit; the others were written for its findings.
  it('review H-1 (the reviewer\'s F1): after a roll forward, a tick that evaluates only the fast group does not make the slow group\'s stale rows current again', async () => {
    const { tenant, stub, w } = await setup({ heartbeatMs: 0 })
    w.evaluate = (q) => {
      if (q.startsWith('nope')) throw new Error('broken')
      return vec()
    }
    ok(await stub.saveGroups(tenant, { groups: [
      { name: 'fast', interval: '1m', rules: [{ alert: 'FastFine', expr: 'up == 0' }] },
      { name: 'slow', interval: '1h', rules: [{ alert: 'SlowBroken', expr: 'nope(x) > 1' }] },
    ] }))
    for (let i = 0; i < 200; i++) {
      const g = await groupTimes(stub, tenant)
      if (g.fast !== null && g.slow !== null) break
      await nextTick(stub, tenant)
    }
    expect((await healthOf(stub, tenant)).SlowBroken!.health).toBe('err')
    // Rollback: the previous release evaluates `slow` (ok there), never touches rule_health, and
    // writes its heartbeat without the flag. Roll forward. Another tenant's row in the same storage
    // is not this load's to delete (review round 2, R2-2).
    await asPreviousReleaseCursor(stub, tenant)
    const theirs = (await healthRows(stub, tenant))[0]!
    await runInDurableObject(stub, (_i, s) => s.storage.sql.exec('INSERT INTO rule_health (tenant, grp, chunk, body) VALUES (?, ?, ?, ?)', 'someone-else', theirs.grp, theirs.chunk, theirs.body))
    await evictDurableObject(stub)
    w.evaluate = () => vec()
    expect((await healthOf(stub, tenant)).SlowBroken!.health).toBe('unknown')
    const slowBefore = (await groupTimes(stub, tenant)).slow
    await nextTick(stub, tenant) // only `fast` is due
    expect((await groupTimes(stub, tenant)).slow).toBe(slowBefore)
    expect((await cursorOf(stub, tenant))!.ruleHealth).toBe(1)
    await evictDurableObject(stub)
    // Not the 'err' from before the rollback: `slow` has not been evaluated by this release since.
    expect((await healthOf(stub, tenant)).SlowBroken).toEqual({ health: 'unknown', lastError: null, lastEvaluationMs: null })
    expect((await healthOf(stub, tenant)).FastFine!.health).toBe('ok')
    expect((await healthRows(stub, tenant)).map((r) => r.grp)).toEqual(['fast'])
    expect(await runInDurableObject(stub, (_i, s) => s.storage.sql.exec('SELECT body FROM rule_health WHERE tenant = ?', 'someone-else').toArray())).toEqual([{ body: theirs.body }])
  })

  it('review round 2, R2-3: a flag a later release raised (ruleHealth 2) is a flag: the rows are read, not deleted', async () => {
    const { tenant, stub, w } = await setup({ heartbeatMs: 30 * MIN })
    w.evaluate = failNope
    ok(await stub.saveGroups(tenant, twoRules()))
    const t = await nextTick(stub, tenant)
    await runInDurableObject(stub, (_i, s) => {
      const c = JSON.parse(s.storage.sql.exec(`SELECT v FROM meta WHERE tenant = ? AND k = 'cursor'`, tenant).one().v as string)
      s.storage.sql.exec(`UPDATE meta SET v = ? WHERE tenant = ? AND k = 'cursor'`, JSON.stringify({ ...c, ruleHealth: 2 }), tenant)
    })
    await evictDurableObject(stub)
    expect(await healthOf(stub, tenant)).toEqual({ Fine: { health: 'ok', lastError: null, lastEvaluationMs: t }, Broken: { health: 'err', lastError: NOPE, lastEvaluationMs: t } })
    expect(await healthRows(stub, tenant)).toHaveLength(1)
  })

  it('review H-2 (the reviewer\'s F2, as written): a group a release before rule_health shrank across a chunk boundary, then a roll forward: the stale chunk is never read', async () => {
    const { tenant, stub, w } = await setup({ heartbeatMs: 30 * MIN })
    w.batch = true
    let failing = true
    w.evaluate = (q) => {
      const n = Number(q.slice(1, q.indexOf(' ')))
      if (failing && n >= 250) throw new Error('old failure')
      return vec()
    }
    const rules = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => ({ alert: `R${from + i}`, expr: `m${from + i} > 1` }))
    ok(await stub.saveGroups(tenant, { groups: [{ name: 'big', interval: '1m', rules: rules(0, 300) }] }))
    await nextTick(stub, tenant)
    expect((await healthRows(stub, tenant)).map((r) => r.chunk)).toEqual([0, 1])
    const snapshot = await healthRows(stub, tenant)
    ok(await stub.saveGroups(tenant, { groups: [{ name: 'big', interval: '1m', rules: rules(150, 300) }] }))
    await restoreRows(stub, tenant, snapshot)
    await asPreviousReleaseCursor(stub, tenant)
    await evictDurableObject(stub)
    failing = false // the previous release saw R250..R299 recover
    await nextTick(stub, tenant)
    expect((await healthOf(stub, tenant)).R260!.health).toBe('ok')
    await evictDurableObject(stub)
    const first = (await healthOf(stub, tenant)).R260!
    await nextTick(stub, tenant)
    await evictDurableObject(stub)
    const second = (await healthOf(stub, tenant)).R260!
    expect([first.health, second.health]).toEqual(['ok', 'ok'])
    expect((await healthRows(stub, tenant)).map((r) => r.chunk)).toEqual([0])
  })

  it('review H-2: an entry is read only from the chunk its rule\'s position puts it in; a group reordered by a writer that did not move the rows reads those rules as unknown', async () => {
    const { tenant, stub, w } = await setup({ heartbeatMs: 30 * MIN })
    w.batch = true
    w.evaluate = (q) => {
      if (Number(q.slice(1, q.indexOf(' '))) >= 250) throw new Error('old failure')
      return vec()
    }
    const rule = (i: number) => ({ alert: `R${i}`, expr: `m${i} > 1` })
    const order = (ids: number[]) => ({ groups: [{ name: 'big', interval: '1m', rules: ids.map(rule) }] })
    const range = (a: number, b: number) => Array.from({ length: b - a }, (_, i) => a + i)
    ok(await stub.saveGroups(tenant, order(range(0, 300))))
    await nextTick(stub, tenant)
    const snapshot = await healthRows(stub, tenant)
    expect(snapshot.map((r) => r.chunk)).toEqual([0, 1])
    // A writer that does not know the layout (a release before rule_health, within one heartbeat of
    // this release's last, so the cursor keeps its flag) saves the group with R250..R299 first and
    // leaves the rows as they were: R250..R299's entries are in chunk 1, their positions in chunk 0.
    ok(await stub.saveGroups(tenant, order([...range(250, 300), ...range(0, 250)])))
    await restoreRows(stub, tenant, snapshot)
    await evictDurableObject(stub)
    const h = await healthOf(stub, tenant)
    // R260: entry in chunk 1, position 10 (chunk 0). R160: entry in chunk 0, position 210 (chunk 1).
    // R0 and R210 are where their entries are.
    expect([h.R260!.health, h.R160!.health, h.R0!.health, h.R210!.health]).toEqual(['unknown', 'unknown', 'ok', 'ok'])
  })

  it('review H-2, H-6: rows of a group that no longer exists, or past a group\'s last chunk, are deleted at load and never read; another tenant\'s are not touched', async () => {
    const { tenant, stub, w } = await setup({ heartbeatMs: 30 * MIN })
    w.batch = true
    w.evaluate = (q) => {
      if (Number(q.slice(1, q.indexOf(' '))) >= 250) throw new Error('old failure')
      return vec()
    }
    const rules = (a: number, b: number) => Array.from({ length: b - a }, (_, i) => ({ alert: `R${a + i}`, expr: `m${a + i} > 1` }))
    ok(await stub.saveGroups(tenant, { groups: [{ name: 'big', interval: '1m', rules: rules(0, 300) }, { name: 'gone', interval: '1m', rules: rules(250, 251) }] }))
    // Each group has its own offset in the minute: tick until both have been evaluated.
    for (let i = 0; i < 5 && (await healthRows(stub, tenant)).length < 3; i++) await nextTick(stub, tenant)
    const snapshot = await healthRows(stub, tenant)
    expect(snapshot.map((r) => [r.grp, r.chunk])).toEqual([['big', 0], ['big', 1], ['gone', 0]])
    // This release shrinking `big` to one chunk deletes the chunk past its end in the save.
    ok(await stub.saveGroups(tenant, { groups: [{ name: 'big', interval: '1m', rules: rules(150, 300) }] }))
    expect((await healthRows(stub, tenant)).map((r) => [r.grp, r.chunk])).toEqual([['big', 0], ['gone', 0]])
    ok(await stub.deleteGroup(tenant, 'gone'))
    // Within one heartbeat, a writer that does not know rule_health did the same and left every row.
    await restoreRows(stub, tenant, snapshot)
    const theirs = snapshot.map((r) => ({ ...r }))
    await runInDurableObject(stub, (_i, s) => { for (const r of theirs) s.storage.sql.exec('INSERT INTO rule_health (tenant, grp, chunk, body) VALUES (?, ?, ?, ?)', 'someone-else', r.grp, r.chunk, r.body) })
    await evictDurableObject(stub)
    // R250..R299 are now at positions 100..149 (chunk 0), and chunk 0's row holds no entry for them.
    expect((await healthOf(stub, tenant)).R260!.health).toBe('unknown')
    expect((await healthOf(stub, tenant)).R160!.health).toBe('ok')
    expect((await healthRows(stub, tenant)).map((r) => [r.grp, r.chunk])).toEqual([['big', 0]])
    expect(await runInDurableObject(stub, (_i, s) => s.storage.sql.exec('SELECT COUNT(*) AS n FROM rule_health WHERE tenant = ?', 'someone-else').one().n)).toBe(3)
    // Nothing left to delete: the next load writes nothing (the counter starts at construction).
    await evictDurableObject(stub)
    expect(await sqlWrites(stub, tenant)).toBe(0)
  })

  it('a row of another version is read as nothing and rewritten by the next change; an entry for a rule the group no longer has is ignored', async () => {
    const { tenant, stub, w } = await setup({ heartbeatMs: 30 * MIN })
    w.evaluate = failNope
    ok(await stub.saveGroups(tenant, twoRules()))
    await nextTick(stub, tenant)
    await runInDurableObject(stub, (_i, s) => s.storage.sql.exec(`UPDATE rule_health SET body = ? WHERE tenant = ?`, JSON.stringify({ v: 2, packed: 'x' }), tenant))
    await evictDurableObject(stub)
    expect(Object.values(await healthOf(stub, tenant)).map((h) => h.health)).toEqual(['unknown', 'unknown'])
    await nextTick(stub, tenant)
    expect(JSON.parse((await healthRows(stub, tenant))[0]!.body).v).toBe(1)
    const body = JSON.parse((await healthRows(stub, tenant))[0]!.body)
    body.rules.someoneElse = { health: 'err', lastError: 'x', lastEvaluationMs: 1, lastDurationMs: null, noData: false }
    await runInDurableObject(stub, (_i, s) => s.storage.sql.exec(`UPDATE rule_health SET body = ? WHERE tenant = ?`, JSON.stringify(body), tenant))
    await evictDurableObject(stub)
    expect(ok(await stub.rules(tenant)).rules.map((r) => [r.name, r.health])).toEqual([['Fine', 'ok'], ['Broken', 'err']])
    // Another tenant's row under the same group name and chunk, naming the same rules, is neither
    // read nor touched (this tenant's row deleted, so it is the only one a load could find).
    const keys = ok(await stub.rules(tenant)).rules.map((r) => r.key)
    const theirs = JSON.stringify({ v: 1, rules: Object.fromEntries(keys.map((k) => [k, { health: 'err', lastError: 'theirs', lastEvaluationMs: 1, lastDurationMs: null, noData: false }])) })
    await runInDurableObject(stub, (_i, s) => {
      s.storage.sql.exec(`DELETE FROM rule_health WHERE tenant = ?`, tenant)
      s.storage.sql.exec(`INSERT INTO rule_health (tenant, grp, chunk, body) VALUES (?, 'g', 0, ?)`, 'someone-else', theirs)
    })
    await evictDurableObject(stub)
    expect(ok(await stub.rules(tenant)).rules.map((r) => [r.name, r.health, r.lastError])).toEqual([['Fine', 'unknown', null], ['Broken', 'unknown', null]])
    w.evaluate = () => vec()
    await nextTick(stub, tenant)
    expect((await healthRows(stub, tenant)).map((r) => r.grp)).toEqual(['g'])
    expect(await runInDurableObject(stub, (_i, s) => s.storage.sql.exec(`SELECT body FROM rule_health WHERE tenant = ?`, 'someone-else').toArray())).toEqual([{ body: theirs }])
  })
})

describe('rules that were never evaluated, or have left', () => {
  it('a rule added since the last tick stays unknown after an eviction, though its group\'s cursor is later than nothing', async () => {
    const { tenant, stub, w } = await setup({ heartbeatMs: 30 * MIN })
    w.evaluate = failNope
    ok(await stub.saveGroups(tenant, twoRules()))
    const t1 = await nextTick(stub, tenant)
    world.now = t1 + 20_000
    ok(await stub.saveGroups(tenant, twoRules([{ alert: 'New', expr: 'fresh > 1' }])))
    await evictDurableObject(stub)
    expect(await healthOf(stub, tenant)).toEqual({
      Fine: { health: 'ok', lastError: null, lastEvaluationMs: t1 },
      Broken: { health: 'err', lastError: NOPE, lastEvaluationMs: t1 },
      New: { health: 'unknown', lastError: null, lastEvaluationMs: null },
    })
  })

  it('a rule removed and saved again starts unknown, not with the health it had; a deleted group\'s rows go with it', async () => {
    const { tenant, stub, w } = await setup({ heartbeatMs: 30 * MIN })
    w.evaluate = failNope
    ok(await stub.saveGroups(tenant, twoRules()))
    await nextTick(stub, tenant)
    ok(await stub.saveGroups(tenant, { groups: [{ name: 'g', interval: '1m', rules: [{ alert: 'Fine', expr: 'up == 0' }] }] }))
    ok(await stub.saveGroups(tenant, twoRules()))
    expect((await healthOf(stub, tenant)).Broken).toEqual({ health: 'unknown', lastError: null, lastEvaluationMs: null })
    await evictDurableObject(stub)
    expect((await healthOf(stub, tenant)).Broken).toEqual({ health: 'unknown', lastError: null, lastEvaluationMs: null })
    expect((await healthOf(stub, tenant)).Fine!.health).toBe('ok')
    ok(await stub.deleteGroup(tenant, 'g'))
    expect(await healthRows(stub, tenant)).toEqual([])
    ok(await stub.saveGroups(tenant, twoRules()))
    await evictDurableObject(stub)
    expect(Object.values(await healthOf(stub, tenant)).map((h) => h.health)).toEqual(['unknown', 'unknown'])
  })

  it('saving a group keeps the health of every rule it keeps: a recording rule\'s and a failing rule\'s too, which have no alerts', async () => {
    const { tenant, stub, w } = await setup({ heartbeatMs: 30 * MIN })
    w.evaluate = failNope
    ok(await stub.saveGroups(tenant, twoRules([{ record: 'job:x', expr: 'x' }])))
    await nextTick(stub, tenant)
    const before = await healthOf(stub, tenant)
    expect(Object.values(before).map((h) => h.health)).toEqual(['ok', 'err', 'ok'])
    ok(await stub.saveGroups(tenant, twoRules([{ record: 'job:x', expr: 'x' }, { alert: 'Added', expr: 'y > 1' }])))
    const after = await healthOf(stub, tenant)
    expect({ Fine: after.Fine, Broken: after.Broken, 'job:x': after['job:x'] }).toEqual(before)
    await evictDurableObject(stub)
    const evicted = await healthOf(stub, tenant)
    expect({ Fine: evicted.Fine, Broken: evicted.Broken, 'job:x': evicted['job:x'] }).toEqual(before)
  })
})

describe('the dead-man\'s switch, and a group saved under a gone group\'s name', () => {
  const deadman = async (stub: Stub, tenant: string) => (await healthOf(stub, tenant))[DEADMAN_ALERT]
  const deadmanRows = async (stub: Stub, tenant: string) => (await healthRows(stub, tenant)).filter((r) => r.grp === DEADMAN_GROUP)

  it('the switch\'s rule keeps its health when its interval changes, and loses its row when the switch is turned off', async () => {
    const { tenant, stub } = await setup({ deadman: true, heartbeatMs: 30 * MIN })
    ok(await stub.saveGroups(tenant, twoRules()))
    for (let i = 0; i < 10 && (await deadman(stub, tenant))?.health !== 'ok'; i++) await nextTick(stub, tenant)
    const before = (await deadman(stub, tenant))!
    expect(before.health).toBe('ok')
    expect(await deadmanRows(stub, tenant)).toHaveLength(1)
    // Another interval: the same rule, a new group runtime; its health is carried.
    ok(await stub.configure(tenant, { deadmanIntervalMs: 120_000 }))
    expect(await deadman(stub, tenant)).toEqual(before)
    // Turned off: the row goes in the configure transaction, as a deleted group's does.
    ok(await stub.configure(tenant, { deadman: false }))
    expect(await deadmanRows(stub, tenant)).toEqual([])
  })

  it('a group saved under the name of one whose rows are still there (left by a writer that did not know them) starts unknown', async () => {
    const { tenant, stub, w } = await setup({ heartbeatMs: 30 * MIN })
    w.evaluate = failNope
    ok(await stub.saveGroups(tenant, twoRules()))
    await nextTick(stub, tenant)
    const rows = await healthRows(stub, tenant)
    ok(await stub.deleteGroup(tenant, 'g'))
    // The group `g` is gone, but its row is back, as a release before rule_health would have left it
    // (a load deletes such a row too; this is the save's own guard, with no load in between).
    await runInDurableObject(stub, (_i, s) => { for (const r of rows) s.storage.sql.exec('INSERT INTO rule_health (tenant, grp, chunk, body) VALUES (?, ?, ?, ?)', tenant, r.grp, r.chunk, r.body) })
    ok(await stub.saveGroups(tenant, twoRules()))
    expect(await healthRows(stub, tenant)).toEqual([])
    await evictDurableObject(stub)
    expect(Object.values(await healthOf(stub, tenant)).filter((h) => h.health !== 'unknown')).toEqual([])
  })
})

describe('a group moved to another shard', () => {
  it('keeps its rules\' health and last evaluation, durably; a bundle without them reads as unknown', async () => {
    const { tenant, stub, w } = await setup({ heartbeatMs: 30 * MIN })
    w.evaluate = failNope
    ok(await stub.saveGroups(tenant, twoRules()))
    await nextTick(stub, tenant)
    const before = await healthOf(stub, tenant)
    const exported = await stub.exportGroup(tenant, 'g')
    if (exported.status !== 'ok') throw new Error(exported.status)
    expect(Object.keys(exported.bundle.health ?? {})).toHaveLength(2)
    const target = rulerStub(tenant, '1')
    ok(await target.configure(tenant, { deadman: false }))
    expect(await target.importGroup(tenant, exported.bundle)).toEqual({ status: 'ok' })
    expect(await healthOf(target, tenant)).toEqual(before)
    await evictDurableObject(target)
    expect(await healthOf(target, tenant)).toEqual(before)
    // The source releases the group: its rows go in the release's transaction (not at a later load).
    expect(await healthRows(stub, tenant)).toHaveLength(1)
    expect(await stub.releaseGroup(tenant, 'g')).toMatchObject({ status: 'ok' })
    expect(await healthRows(stub, tenant)).toEqual([])

    const old: GroupBundle = { ...exported.bundle, health: undefined }
    const other = rulerStub(tenant, '2')
    ok(await other.configure(tenant, { deadman: false }))
    expect(await other.importGroup(tenant, old)).toEqual({ status: 'ok' })
    expect(Object.values(await healthOf(other, tenant)).map((h) => h.health)).toEqual(['unknown', 'unknown'])
  })
})
