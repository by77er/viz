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
import { MAX_ERROR_CHARS, RULE_HEALTH_CHUNK } from '../src/health'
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
    const t2 = await nextTick(stub, tenant)
    expect(await healthRows(stub, tenant)).toHaveLength(1)
    // The cursor release 3 wrote is replaced at this first tick, before its heartbeat period is up.
    expect(await cursorOf(stub, tenant)).toMatchObject({ at: t2, ruleHealth: 1 })
    await evictDurableObject(stub)
    expect(await healthOf(stub, tenant)).toEqual({ Fine: { health: 'ok', lastError: null, lastEvaluationMs: t2 }, Broken: { health: 'err', lastError: NOPE, lastEvaluationMs: t2 } })
  })

  it('rows are not trusted under a cursor a release before them wrote (a rollback and roll forward): unknown until the next tick, never the stale health', async () => {
    const { tenant, stub, w } = await setup({ heartbeatMs: 30 * MIN })
    w.evaluate = failNope
    ok(await stub.saveGroups(tenant, twoRules()))
    await nextTick(stub, tenant)
    expect(await healthRows(stub, tenant)).toHaveLength(1)
    // The previous release ran meanwhile (Broken was fixed there) and wrote its own heartbeat.
    await asPreviousReleaseCursor(stub, tenant)
    await evictDurableObject(stub)
    expect((await healthOf(stub, tenant)).Broken).toEqual({ health: 'unknown', lastError: null, lastEvaluationMs: null })
    w.evaluate = () => vec()
    const t = await nextTick(stub, tenant)
    expect((await healthOf(stub, tenant)).Broken).toEqual({ health: 'ok', lastError: null, lastEvaluationMs: t })
    await evictDurableObject(stub)
    expect((await healthOf(stub, tenant)).Broken).toEqual({ health: 'ok', lastError: null, lastEvaluationMs: t })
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
    // Another tenant's row under the same group name, naming the same rules, is neither read nor touched.
    const keys = ok(await stub.rules(tenant)).rules.map((r) => r.key)
    const theirs = JSON.stringify({ v: 1, rules: Object.fromEntries(keys.map((k) => [k, { health: 'err', lastError: 'theirs', lastEvaluationMs: 1, lastDurationMs: null, noData: false }])) })
    await runInDurableObject(stub, (_i, s) => s.storage.sql.exec(`INSERT INTO rule_health (tenant, grp, chunk, body) VALUES (?, 'g', 1, ?)`, 'someone-else', theirs))
    await evictDurableObject(stub)
    expect(ok(await stub.rules(tenant)).rules.map((r) => [r.name, r.health, r.lastError])).toEqual([['Fine', 'ok', null], ['Broken', 'err', NOPE]])
    w.evaluate = () => vec()
    await nextTick(stub, tenant)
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

    const old: GroupBundle = { ...exported.bundle, health: undefined }
    const other = rulerStub(tenant, '2')
    ok(await other.configure(tenant, { deadman: false }))
    expect(await other.importGroup(tenant, old)).toEqual({ status: 'ok' })
    expect(Object.values(await healthOf(other, tenant)).map((h) => h.health)).toEqual(['unknown', 'unknown'])
  })
})
