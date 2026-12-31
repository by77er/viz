/**
 * What one row may hold (`src/sizes.ts`).
 *
 * Properties held here:
 *   - however long labels and annotations are, and however many alerts one message is about, no row
 *     that the ruler or the notifier writes is longer than a row may be;
 *   - a long series, group or history delays nobody: neither another rule of its group nor another alert;
 *   - what was shortened or left out is counted and named, in the message and in the monitor's history.
 */
import { evictDurableObject, runInDurableObject } from 'cloudflare:test'
import { describe, expect, it } from 'vitest'
import type { AlertUpdateV2 as AlertUpdate, JsonNotification, WebhookPayload } from '../contracts-proposal/rules.v2'
import { boundLabels, CUT_ANNOTATION, jsonBytes, MAX_ANNOTATIONS_BYTES, MAX_LABELS_BYTES, ROW_BYTES } from '../src/sizes'
import { byteLength, fingerprint, type Labels } from '../src/util'
import { T0, tenantWorld, world, type TestNotifier, type TestRuler } from './harness'
import { MIN, newTenant, nextTick, notifierStub, ok, runNotifierUntil, setup, vec } from './helpers'

const HOUR = 60 * MIN
const SLO = { alert: 'CheckoutSLO', slo: { objective: 0.999, sli: { bad: 'sum(increase(errors_total[$window]))', total: 'sum(increase(requests_total[$window]))' } } }

/** The longest value there is in any row of the object, in bytes. */
const longest = (stub: DurableObjectStub<TestNotifier> | DurableObjectStub<TestRuler>): Promise<number> =>
  runInDurableObject(stub as DurableObjectStub<TestNotifier>, (_i, st) => {
    let max = 0
    const sql = st.storage.sql
    for (const { name } of sql.exec<{ name: string }>(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_%' ESCAPE '\\' AND name NOT LIKE 'sqlite%'`).toArray()) {
      for (const row of sql.exec(`SELECT * FROM ${name}`)) max = Math.max(max, Object.values(row).reduce<number>((n, v) => n + (typeof v === 'string' ? byteLength(v) : 0), 0))
    }
    return max
  })

const upd = (labels: Labels, annotations: Labels = {}): AlertUpdate => ({
  fingerprint: fingerprint(labels), labels, annotations, status: 'firing', startsAt: T0, endsAt: null, value: 1, at: T0,
  generator: { group: 'g', rule: 'r', monitor: 'm_1' }, expiresAt: null,
})

/** The presentation block of a monitor. */
const monitorId = (name: string) => `mon_${fingerprint({ name })}`
const MONITOR = (name: string) => ({ id: monitorId(name), owner: '', startInvestigation: false, condition: null, createdAt: T0, createdBy: 'k', updatedAt: T0, updatedBy: 'k' })

const wide = (names: number, value: string): Labels => Object.fromEntries(Array.from({ length: names }, (_, i) => [`l${String(i).padStart(3, '0')}`, value]))

async function start(integrations: Record<string, unknown> = { webhook_configs: [{ url: 'https://receiver.example.com/hook' }] }, route: Record<string, unknown> = {}) {
  world.now = T0
  const tenant = newTenant('sz')
  const stub = notifierStub(tenant)
  const w = tenantWorld(tenant)
  ok(await stub.setConfig(tenant, { route: { receiver: 'ops', group_by: ['alertname'], group_wait: '0s', ...route }, receivers: [{ name: 'ops', ...integrations }] }))
  const send = async (...updates: AlertUpdate[]) => {
    for (let i = 0; i < updates.length; i += 200) ok(await stub.ingest(tenant, `${tenant}/0`, updates.slice(i, i + 200)))
  }
  /** Alarms up to `until`; one that fails is what the caller asserts on. */
  const run = (until: number) => runNotifierUntil(stub, tenant, until)
  const about = (name: string) => w.received.filter((r) => (r.body as WebhookPayload).groupLabels.alertname === name)
  const notified = async () => ok(await stub.notificationLog(tenant, 'm_1')).entries.flatMap((e) => (e.kind === 'notified' ? [e] : []))
  return { tenant, stub, w, send, run, about, notified }
}

describe('a notification', () => {
  it.each(['alertmanager', 'json'])('about 500 alerts with a lot of text (%s): as many as fit are in it, the rest are counted, and another alert is told as well', async (format) => {
    const t = await start({ webhook_configs: [{ url: 'https://receiver.example.com/hook', format }] })
    const text = wide(20, 'x'.repeat(1000))
    await t.send(...Array.from({ length: 500 }, (_, i) => upd({ alertname: 'Big', instance: `i${i}`, ...text })), upd({ alertname: 'Small' }))
    await t.run(T0 + MIN)
    expect(t.about('Small')).toHaveLength(1)
    expect(t.about('Big')).toHaveLength(1)
    const { alerts, truncatedAlerts } = t.about('Big')[0]!.body as WebhookPayload | JsonNotification
    expect(alerts.length + truncatedAlerts).toBe(500)
    expect(alerts.length).toBeGreaterThan(30)
    expect(alerts[0]!.labels.l000).toBe(text.l000)
    expect(await longest(t.stub)).toBeLessThan(ROW_BYTES)
    expect((await t.notified()).map((e) => [e.fingerprints.length, e.truncatedAlerts ?? 0, e.deliveredAt])).toEqual([[500, truncatedAlerts, T0], [1, 0, T0]])
  })

  it('with a series whose labels take megabytes as JSON: the longest are shortened, and the message and the history say which and by how much', async () => {
    const t = await start()
    await t.send(upd({ alertname: 'Big', instance: 'a', ...wide(120, '\u0001'.repeat(8000)) }, { summary: 'short' }), upd({ alertname: 'Small' }))
    await t.run(T0 + MIN)
    expect(t.about('Small')).toHaveLength(1)
    const [alert] = (t.about('Big')[0]!.body as WebhookPayload).alerts
    expect(alert!.labels).toMatchObject({ alertname: 'Big', instance: 'a', l000: expect.stringMatching(/^\u0001{100,}…$/) })
    expect(alert!.annotations).toEqual({ summary: 'short', [CUT_ANNOTATION]: expect.stringMatching(/^label l000: \d+ of 8000 characters; label l001: .*; and 100 more$/) })
    expect(await longest(t.stub)).toBeLessThan(ROW_BYTES)
    const [big, small] = await t.notified()
    expect(big!.shortened).toEqual(alert!.annotations[CUT_ANNOTATION]!.split('; '))
    expect(small).not.toHaveProperty('shortened')
  })

  it('about an alert that was stored longer than one may be: it is told, shortened, and so is the next one', async () => {
    const t = await start()
    t.w.respond = () => 500
    const [big, long] = [upd({ alertname: 'Big' }), wide(125, '\u0001'.repeat(8192))]
    await t.send(big)
    await runInDurableObject(t.stub, (_i, st) => {
      const a = JSON.parse(st.storage.sql.exec(`SELECT body FROM alert`).one().body as string) as AlertUpdate
      st.storage.sql.exec(`UPDATE alert SET body = ?`, JSON.stringify({ ...a, labels: { ...a.labels, ...long } }))
    })
    await evictDurableObject(t.stub)
    t.w.respond = () => 200
    world.now += 1000
    // It goes on firing, too.
    await t.send({ ...big, labels: { ...big.labels, ...long }, value: 2, at: world.now }, upd({ alertname: 'Small' }))
    await t.run(T0 + 20 * MIN)
    expect([t.about('Big').length, t.about('Small').length]).toEqual([1, 1])
    const [alert] = (t.about('Big')[0]!.body as WebhookPayload).alerts
    expect([alert!.fingerprint, alert!.labels.l000!.endsWith('…')]).toEqual([fingerprint({ alertname: 'Big' }), true])
    expect(alert!.annotations[CUT_ANNOTATION]).toMatch(/^label l000: \d+ of 8192 characters; /)
    expect(await longest(t.stub)).toBeLessThan(ROW_BYTES)
  })

  it('about an alert whose annotations were stored longer than they may be: they are shortened when it is read, and the message says so', async () => {
    const t = await start()
    t.w.respond = () => 500
    await t.send(upd({ alertname: 'Big' }))
    await runInDurableObject(t.stub, (_i, st) => {
      const a = JSON.parse(st.storage.sql.exec(`SELECT body FROM alert`).one().body as string) as AlertUpdate
      st.storage.sql.exec(`UPDATE alert SET body = ?`, JSON.stringify({ ...a, annotations: { summary: 'x'.repeat(200_000) } }))
    })
    await evictDurableObject(t.stub)
    t.w.respond = () => 200
    await t.run(T0 + 20 * MIN)
    const { annotations } = (t.about('Big')[0]!.body as WebhookPayload).alerts[0]!
    expect(annotations.summary!.endsWith('…')).toBe(true)
    expect(annotations[CUT_ANNOTATION]).toMatch(/^annotation summary: \d+ of 200000 characters/)
    expect(await longest(t.stub)).toBeLessThan(ROW_BYTES)
  })

  it('grouped by labels of any length', async () => {
    const t = await start(undefined, { group_by: ['...'] })
    await t.send(upd({ alertname: 'Big', ...wide(120, '\u0001"'.repeat(4000)) }, { description: '\u0002'.repeat(60_000) }), upd({ alertname: 'Small' }))
    await t.run(T0 + MIN)
    expect([t.about('Small').length, t.about('Big').length]).toEqual([1, 1])
    expect(await longest(t.stub)).toBeLessThan(ROW_BYTES)
  })

  it('to Slack: twenty long lines, each cut with its length', async () => {
    const t = await start({ slack_configs: [{ api_url: 'https://receiver.example.com/slack' }] })
    await t.send(...Array.from({ length: 30 }, (_, i) => upd({ alertname: 'Down', instance: `i${i}` }, { summary: '&'.repeat(20_000) })))
    await t.run(T0 + MIN)
    expect((t.w.received[0]!.body as { attachments: { text: string }[] }).attachments[0]!.text).toMatch(/^• (&amp;){5000}… \(5000 of 20000 characters\)\n[^]*\n… and 10 more$/)
    expect((await t.notified()).map((e) => [e.truncatedAlerts, e.shortened])).toEqual([[10, ['line: 5000 of 20000 characters']]])
    expect(await longest(t.stub)).toBeLessThan(ROW_BYTES)
  })
})

describe('labels and annotations', () => {
  it('that fit stay as they are, and those that do not take at most the bytes they may, exactly counted', () => {
    const fine = { a: 'é"\\\n\u0001😀\ud800', b: 'x'.repeat(MAX_LABELS_BYTES - 100) }
    expect(boundLabels(fine, MAX_LABELS_BYTES, 'label')).toEqual({ value: fine, cut: [] })
    for (const s of ['', 'plain', 'é"\\\n\u0001\u007f😀\ud800x\udc00', '\b\t\f\r/']) expect(jsonBytes(s), JSON.stringify(s)).toBe(byteLength(JSON.stringify(s)))
    for (const unit of ['x', 'é', '…', '😀', '"', '\u0001']) {
      const r = boundLabels({ alertname: 'A', short: 'stays', ...wide(3, unit.repeat(100_000)) }, MAX_ANNOTATIONS_BYTES, 'annotation')
      const bytes = byteLength(JSON.stringify(r.value))
      expect(bytes, unit).toBeLessThanOrEqual(MAX_ANNOTATIONS_BYTES)
      expect(bytes, unit).toBeGreaterThan(MAX_ANNOTATIONS_BYTES * 0.95)
      expect(r.value).toMatchObject({ alertname: 'A', short: 'stays' })
      expect(r.value.l000, unit).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])/)
      expect(r.cut).toHaveLength(3)
    }
  })

  it('names count too: the longest are left out when the names alone take more than half, never the name of the alert', () => {
    const many = Object.fromEntries(Array.from({ length: 127 }, (_, i) => [`${'\u0001'.repeat(1000)}${i}`, 'v']))
    const r = boundLabels({ alertname: 'A', ...many }, MAX_LABELS_BYTES, 'label')
    expect(byteLength(JSON.stringify(r.value))).toBeLessThanOrEqual(MAX_LABELS_BYTES)
    expect(r.value.alertname).toBe('A')
    // Also when it is among the longest.
    const short = boundLabels({ alertname: 'A', ...Object.fromEntries(Array.from({ length: 15_000 }, (_, i) => [`n${i}`, ''])) }, MAX_LABELS_BYTES, 'label')
    expect(short.value.alertname).toBe('A')
    expect(short.cut.length).toBeGreaterThan(100)
    expect(r.cut.length).toBe(128 - Object.keys(r.value).length)
    expect(r.cut[0]).toMatch(/: left out$/)
  })
})

describe("a monitor's history", () => {
  it('of notifications: the oldest entries make room, and are counted', async () => {
    const t = await start({ webhook_configs: Array.from({ length: 8 }, (_, i) => ({ url: `https://receiver.example.com/${i}` })) })
    const many = Array.from({ length: 2500 }, (_, i) => upd({ alertname: 'Down', instance: `i${i}` }))
    const fingerprints = many.slice(0, 1000).map((u) => u.fingerprint)
    const old = Array.from({ length: 95 }, (_, i) => ({ at: T0 - HOUR + i, source: 'notifier', kind: 'notified', receiver: 'ops', integration: 'webhook[0]', channel: null, status: 'firing', repeat: false, fingerprints, idempotencyKey: `k${i}`, deliveredAt: T0, failed: null }))
    await runInDurableObject(t.stub, (_i, st) => void st.storage.sql.exec(`INSERT INTO notify_log (tenant, monitor, body) VALUES (?, 'm_1', ?)`, t.tenant, JSON.stringify({ entries: old, dropped: 7 })))
    await t.send(...many)
    await t.run(T0 + MIN)
    expect(t.w.received).toHaveLength(8)
    const { entries, dropped } = ok(await t.stub.notificationLog(t.tenant, 'm_1'))
    expect(entries.length + dropped).toBe(95 + 7 + 8)
    expect(entries.length).toBeGreaterThan(20)
    expect(entries.slice(-8).map((e) => e.kind === 'notified' && [e.fingerprints.length, e.deliveredAt])).toEqual(Array(8).fill([2500, T0]))
    expect(byteLength(JSON.stringify(entries))).toBeLessThanOrEqual(1_000_000)
  })
})

describe('the ruler', () => {
  const rule = (name: string, expr: string, extra: Record<string, unknown> = {}) => ({ alert: name, expr, monitor: MONITOR(name), ...extra })

  it('hands over 200 series with a lot of text in as many rows as they need, and all of them are told', async () => {
    const r = await setup()
    ok(await r.notifier.setConfig(r.tenant, { route: { receiver: 'ops', group_by: ['...'], group_wait: '0s' }, receivers: [{ name: 'ops', webhook_configs: [{ url: 'https://receiver.example.com/hook' }] }] }))
    const text = wide(6, 'x'.repeat(8000))
    r.w.evaluate = (q) => (q === 'big' ? vec(...Array.from({ length: 200 }, (_, i): [Labels, number] => [{ instance: `i${i}`, ...text }, 1])) : vec([{ instance: 'a' }, 1]))
    ok(await r.stub.saveGroups(r.tenant, { groups: [{ name: 'g', interval: '1m', rules: [rule('Big', 'big'), rule('Small', 'small')] }] }))
    r.w.notifierDown = true
    await nextTick(r.stub, r.tenant)
    expect(await longest(r.stub)).toBeLessThan(ROW_BYTES)
    const waiting = ok(await r.stub.health(r.tenant)).outboxDepth
    expect(waiting).toBeGreaterThan(9)
    expect(waiting).toBeLessThan(15)
    // The numbers of the rows go on where they were: nothing is overwritten and nothing left behind.
    r.w.evaluate = () => vec()
    // The alarm also comes for the rows that wait; the group's next tick is a minute after the first.
    for (const end = world.now + MIN; world.now < end; ) await nextTick(r.stub, r.tenant)
    expect(ok(await r.stub.health(r.tenant)).outboxDepth).toBeGreaterThan(waiting)
    r.w.notifierDown = false
    await nextTick(r.stub, r.tenant)
    expect(ok(await r.stub.health(r.tenant)).outboxDepth).toBe(0)
    expect(r.w.ingestCalls.flat().filter((u) => u.status === 'firing').map((u) => u.labels.instance)).toEqual([...Array.from({ length: 200 }, (_, i) => `i${i}`), 'a'])
    expect(r.w.ingestCalls.flat().filter((u) => u.status === 'resolved')).toHaveLength(201)
    expect(ok(await r.stub.health(r.tenant)).outboxDepth).toBe(0)
  })

  it('shortens the longest labels of a series, says so in its alert, and evaluates the other rules of the group', async () => {
    const r = await setup()
    r.w.evaluate = (q) => (q === 'big' ? vec([{ instance: 'a', ...wide(120, '\u0001'.repeat(8000)) }, 1], [{ instance: 'b', ...wide(120, '\u0001'.repeat(8000)) }, 1]) : vec([{ instance: 'a' }, 1]))
    ok(await r.stub.saveGroups(r.tenant, { groups: [{ name: 'g', interval: '1m', rules: [rule('Big', 'big', { annotations: { summary: 'on {{ $labels.instance }}' } }), rule('Small', 'small')] }] }))
    for (let i = 0; i < 3; i++) await nextTick(r.stub, r.tenant)
    const rules = ok(await r.stub.rules(r.tenant)).rules
    expect(rules.map((x) => [x.name, x.health, x.alerts.map((a) => [a.labels.instance, a.state])])).toEqual([['Big', 'ok', [['a', 'firing'], ['b', 'firing']]], ['Small', 'ok', [['a', 'firing']]]])
    expect(rules[0]!.alerts[0]!.annotations).toEqual({ summary: 'on a', [CUT_ANNOTATION]: expect.stringMatching(/^label l000: \d+ of 8000 characters; /) })
    expect(await longest(r.stub)).toBeLessThan(ROW_BYTES)
    // Each of them once: which alert a series is does not depend on what was cut.
    expect(r.w.ingestCalls.flat()).toHaveLength(3)
  })

  it('refuses a rule whose alerts take more than it may keep together, and only that rule', async () => {
    const r = await setup()
    r.w.evaluate = (q) => (q === 'big' ? vec(...Array.from({ length: 170 }, (_, i): [Labels, number] => [{ instance: `i${i}`, ...wide(12, 'x'.repeat(8000)) }, 1])) : vec([{ instance: 'a' }, 1]))
    ok(await r.stub.saveGroups(r.tenant, { groups: [{ name: 'g', interval: '1m', rules: [rule('Big', 'big'), rule('Small', 'small')] }] }))
    await nextTick(r.stub, r.tenant)
    expect(ok(await r.stub.rules(r.tenant)).rules.map((x) => [x.name, x.health, x.alerts.length, x.lastError])).toEqual([
      ['Big', 'err', 0, expect.stringMatching(/^the labels and annotations of 170 alerts take more than 16000000 bytes together; .*the longest here is label l0/)],
      ['Small', 'ok', 1, null],
    ])
  })

  it("keeps a monitor's history within a row, the newest entries", async () => {
    const r = await setup()
    const text = wide(6, 'x'.repeat(8000))
    let on = true
    r.w.evaluate = () => (on ? vec(...Array.from({ length: 60 }, (_, i): [Labels, number] => [{ instance: `i${i}`, ...text }, 1])) : vec())
    ok(await r.stub.saveGroups(r.tenant, { groups: [{ name: 'g', interval: '1m', rules: [rule('Big', 'big')] }] }))
    await nextTick(r.stub, r.tenant)
    on = false
    await nextTick(r.stub, r.tenant)
    expect(await longest(r.stub)).toBeLessThan(ROW_BYTES)
    const log = ok(await r.stub.timeline(r.tenant, monitorId('Big')))
    expect(log.entries.length).toBeGreaterThan(15)
    expect(log.entries.at(-1)).toMatchObject({ kind: 'resolved' })
    expect(log.entries.length + log.dropped).toBe(120 + 1)
  })

  it('refuses an SLO rule whose series have more labels than its row may hold, and only that rule', async () => {
    const r = await setup()
    const text = wide(12, 'x'.repeat(8000))
    r.w.evaluate = (q) => (q.includes('viz_slo_part') ? vec(...Array.from({ length: 12 }, (_, i): [Labels, number][] => [[{ pod: `p${i}`, ...text, viz_slo_part: 'total' }, 10], [{ pod: `p${i}`, ...text, viz_slo_part: 'bad' }, 1]]).flat()) : vec([{ instance: 'a' }, 1]))
    ok(await r.stub.saveGroups(r.tenant, { groups: [{ name: 'g', interval: '1m', rules: [{ ...SLO, slo: { ...SLO.slo, max_series: 20 } }, rule('Small', 'small')] }] }))
    await nextTick(r.stub, r.tenant)
    const rules = ok(await r.stub.rules(r.tenant)).rules
    expect(rules.find((x) => x.name === 'CheckoutSLO')).toMatchObject({ health: 'err', slo: { status: 'series_cap_exceeded' }, lastError: expect.stringMatching(/^series_cap_exceeded: the labels of the SLI's 12 series take \d+ bytes; .* at most 1000000/) })
    expect(rules.find((x) => x.name === 'Small')).toMatchObject({ health: 'ok', alerts: [{ state: 'firing' }] })
    expect(await longest(r.stub)).toBeLessThan(ROW_BYTES)
  })

  it('an SLO rule whose series come and go: those that are gone make room, the oldest first', async () => {
    const r = await setup()
    const text = wide(12, 'x'.repeat(8000))
    let from = 0
    r.w.evaluate = () => vec(...Array.from({ length: 6 }, (_, i): [Labels, number][] => [[{ pod: `p${from + i}`, ...text, viz_slo_part: 'total' }, 10], [{ pod: `p${from + i}`, ...text, viz_slo_part: 'bad' }, 1]]).flat())
    ok(await r.stub.saveGroups(r.tenant, { groups: [{ name: 'g', interval: '1m', rules: [{ ...SLO, slo: { ...SLO.slo, max_series: 20 } }] }] }))
    const kept: (number | undefined)[] = []
    const pods = () => runInDurableObject(r.stub, (_i, st) => [...new Set(st.storage.sql.exec(`SELECT body FROM slo_state`).toArray().flatMap((x) => [...(x.body as string).matchAll(/"pod":"p(\d+)"/g)].map((m) => Number(m[1]))))])
    for (from = 0; from < 24; from += 6) {
      await nextTick(r.stub, r.tenant)
      const [rule] = ok(await r.stub.rules(r.tenant)).rules
      expect(rule!.lastError).toBeNull()
      kept.push(rule!.slo?.stateSeries)
      expect(await longest(r.stub)).toBeLessThan(1_100_000)
      // Those that are there, and of the others those that were there last.
      expect(await pods()).toHaveLength(rule!.slo!.stateSeries!)
      expect(Math.min(...(await pods()))).toBeGreaterThanOrEqual(from - 6)
    }
    expect(kept).toEqual([6, 10, 10, 10])
  })
})
