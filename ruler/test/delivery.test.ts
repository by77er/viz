/**
 * A destination has been told something once it accepted it (D112).
 *
 * Properties held here:
 *   - a destination that was away hears what is true now, within a minute after it is back, and
 *     nothing that is over; what it was told before an outage it is also told the end of;
 *   - only an accepted notification counts: for the repeat interval, for the log a group decides
 *     from, and for what the monitor's page says;
 *   - a try without an answer may have arrived, so what it said is taken back when it stops being
 *     true;
 *   - one message that a receiver refuses holds up no other, and a receiver that is gone costs a
 *     bounded number of tries however much waits for it;
 *   - while a request is out, everybody else is told what they are to be told, and when;
 *   - rows of the release before are read as what they are, and lead to the same end.
 *
 * `run` steps through the alarms the object arms, at the times it armed them for, and fails when
 * one is armed again and again for the same moment. Everything at random is in `belief.test.ts`.
 */
import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test'
import { describe, expect, it } from 'vitest'
import type { AlertNotifyState, AlertUpdateV2 as AlertUpdate, DeliveryFailure, WebhookPayload } from '../contracts-proposal/rules.v2'
import { DESTINATION_REMOVED, END_KEPT_MS, GIVEN_UP } from '../src/notifier'
import { fingerprint } from '../src/util'
import { Crash, T0, tenantWorld, world, type Received } from './harness'
import { MIN, newTenant, notifierStub, ok } from './helpers'

const SEC = 1000
const HOUR = 60 * MIN
const hook = (name: string) => `https://${name}.example.com/hook`

/** One receiver with these webhooks, Alertmanager's default timers except `group_wait`, and delivery as it is when nobody sets it. */
const config = (webhooks: Record<string, unknown>[] = [{ url: hook('ops') }], route: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => ({
  route: { receiver: 'ops', group_by: ['alertname'], group_wait: '0s', group_interval: '5m', repeat_interval: '4h', ...route },
  receivers: [{ name: 'ops', webhook_configs: webhooks }],
  ...extra,
})

const labelsOf = (instance: string, alertname = 'Down') => ({ alertname, instance })
const fp = (instance: string, alertname = 'Down') => fingerprint(labelsOf(instance, alertname))
const upd = (status: 'firing' | 'resolved', at: number, instance: string, alertname = 'Down'): AlertUpdate => ({
  fingerprint: fp(instance, alertname), labels: labelsOf(instance, alertname), annotations: {}, status, startsAt: at, endsAt: status === 'resolved' ? at : null,
  value: 1, at, generator: { group: 'g', rule: alertname, monitor: 'm_1' }, expiresAt: null,
})

/** `firing:a+b resolved:c`, whatever the order in the body. */
const says = (r: Received): string => {
  const alerts = (r.body as WebhookPayload).alerts
  return (['firing', 'resolved'] as const).map((s) => [s, alerts.filter((a) => a.status === s).map((a) => a.labels.instance).sort().join('+')]).filter(([, who]) => who !== '').map((x) => x.join(':')).join(' ')
}

async function start(cfg: unknown = config()) {
  world.now = T0
  const tenant = newTenant('dlv')
  const stub = notifierStub(tenant)
  const w = tenantWorld(tenant)
  ok(await stub.setConfig(tenant, cfg))
  const run = async (until: number) => {
    let again = 0
    for (;;) {
      const at = ok(await stub.health(tenant)).alarmAtMs
      if (at === null || at > until) break
      again = at <= world.now ? again + 1 : 0
      expect(again, `alarms in a row at ${world.now - T0} ms`).toBeLessThan(20)
      world.now = Math.max(world.now, at)
      expect(await runDurableObjectAlarm(stub)).toBe(true)
    }
    world.now = Math.max(world.now, until)
  }
  /** Alerts change at clock time `at`; everything due before it has happened. */
  const send = async (at: number, status: 'firing' | 'resolved', ...instances: string[]) => {
    await run(at)
    ok(await stub.ingest(tenant, `${tenant}/0`, instances.map((i) => upd(status, at, i))))
  }
  /** What was accepted: [seconds since T0, what it says]. `respond` answers by the clock, so asking it again is allowed. */
  const taken: [number, string][] = []
  const answers = (respond: (r: Received, n: number) => ReturnType<typeof w.respond>) => {
    w.respond = async (r, n) => {
      const answer = await respond(r, n)
      if (answer === 200) taken.push([(r.at - T0) / SEC, says(r)])
      return answer
    }
  }
  answers(() => 200)
  const state = async (instance = 'a'): Promise<AlertNotifyState> => ok(await stub.describe(tenant, [{ ref: 'm', labels: { alertname: 'Down' }, fingerprints: [fp(instance)] }])).results[0]!.alerts[0]!
  const history = async () =>
    ok(await stub.notificationLog(tenant, 'm_1')).entries.flatMap((e) => (e.kind === 'notified' ? [{ status: e.status, repeat: e.repeat, delivered: e.deliveredAt === null ? null : (e.deliveredAt - T0) / SEC, failed: e.failed }] : []))
  const rows = (sql: string) => runInDurableObject(stub, (_i, st) => st.storage.sql.exec(sql).toArray())
  const nothingLeft = async () => {
    const h = ok(await stub.health(tenant))
    expect(h).toMatchObject({ alerts: { resolved: 0 }, outboxDepth: 0, deadLetters: 0 })
    expect(await rows(`SELECT k FROM meta WHERE k IN ('failing', 'sending')`)).toEqual([])
    return h
  }
  return { tenant, stub, w, run, send, answers, taken, state, history, rows, nothingLeft }
}

describe('a receiver that is away and comes back', () => {
  it('down for ten minutes: it is told within a minute after it is back, and the repeat counts from then', async () => {
    const t = await start()
    t.answers((r) => (r.at < T0 + 10 * MIN ? 500 : 200))
    await t.send(T0, 'firing', 'a')
    await t.run(T0 + 9 * MIN)
    expect(await t.state()).toMatchObject({ known: true, lastNotifiedAt: null, nextRepeatAt: null })
    await t.run(T0 + 11 * MIN)
    expect(t.taken).toHaveLength(1)
    const [at, what] = t.taken[0]!
    expect(what).toBe('firing:a')
    expect(at).toBeGreaterThanOrEqual(600)
    expect(at).toBeLessThan(660)
    expect(await t.state()).toMatchObject({ lastNotifiedAt: T0 + at * SEC, lastFailure: null, nextRepeatAt: T0 + 4 * HOUR + 10 * MIN })
    await t.run(T0 + 4 * HOUR + 9 * MIN)
    expect(t.taken).toHaveLength(1)
    await t.run(T0 + 4 * HOUR + 10 * MIN)
    expect(t.taken.slice(1)).toEqual([[4 * 3600 + 600, 'firing:a']])
    // One notification, one key and one body however often it was tried; the repeat is another one.
    expect(new Set(t.w.received.map((r) => r.key)).size).toBe(2)
    expect(new Set(t.w.received.map((r) => r.raw)).size).toBe(1)
    await t.nothingLeft()
  })

  it('refused for 45 seconds (a receiver being deployed): told within a minute after that', async () => {
    const t = await start()
    t.answers((r) => (r.at < T0 + 45 * SEC ? 404 : 200))
    await t.send(T0, 'firing', 'a')
    await t.run(T0 + 105 * SEC)
    expect(t.taken.map(([, what]) => what)).toEqual(['firing:a'])
    await t.run(T0 + 3 * HOUR)
    expect(t.taken).toHaveLength(1)
  })

  it('an alert that was over before it was back: nobody is told anything, and the history says why', async () => {
    const t = await start()
    t.answers((r) => (r.at < T0 + 20 * MIN ? 503 : 200))
    await t.send(T0, 'firing', 'a')
    await t.send(T0 + 7 * MIN, 'resolved', 'a')
    await t.run(T0 + HOUR)
    expect(t.taken).toEqual([])
    expect(t.w.received.every((r) => r.at < T0 + 11 * MIN)).toBe(true) // not tried any more after the next tick
    expect(await t.history()).toEqual([{ status: 'firing', repeat: false, delivered: null, failed: `HTTP 503; ${GIVEN_UP.over}` }])
    expect((await t.nothingLeft()).alarmAtMs).toBeNull()
  })

  it('told before it went away: the end arrives once it is back, and until then the alert is kept', async () => {
    const t = await start()
    t.answers((r) => (r.at >= T0 + 2 * MIN && r.at < T0 + 3 * HOUR ? 'network' : 200))
    await t.send(T0, 'firing', 'a')
    await t.send(T0 + 6 * MIN, 'resolved', 'a')
    await t.run(T0 + 2 * HOUR)
    expect(ok(await t.stub.health(t.tenant))).toMatchObject({ alerts: { firing: 0, resolved: 1 }, outboxDepth: 1 })
    await t.run(T0 + 4 * HOUR)
    expect(t.taken.map(([, what]) => what)).toEqual(['firing:a', 'resolved:a'])
    expect(t.taken[1]![0]).toBeLessThan(3 * 3600 + 120)
    expect((await t.nothingLeft()).alarmAtMs).toBeNull()
  })

  it('things changed meanwhile: it hears one message with the state now, not one for each change', async () => {
    const t = await start()
    t.answers((r) => (r.at < T0 + 23 * MIN ? 500 : 200))
    await t.send(T0, 'firing', 'a', 'b')
    await t.send(T0 + 6 * MIN, 'firing', 'c')
    await t.send(T0 + 12 * MIN, 'resolved', 'b')
    await t.run(T0 + 30 * MIN)
    // b came and went unheard; its end would be news to nobody.
    expect(t.taken.map(([, what]) => what)).toEqual(['firing:a+c'])
    const replaced = { status: 'firing', repeat: false, delivered: null, failed: `HTTP 500; ${GIVEN_UP.replaced}` }
    expect(await t.history()).toEqual([replaced, replaced, { status: 'firing', repeat: false, delivered: t.taken[0]![0], failed: null }])
    await t.nothingLeft()
  })

  it('what it was told before is ended in the same message that says what is new', async () => {
    const t = await start()
    t.answers((r) => (r.at >= T0 + MIN && r.at < T0 + 23 * MIN ? 500 : 200))
    await t.send(T0, 'firing', 'a', 'b')
    await t.send(T0 + 6 * MIN, 'resolved', 'b')
    await t.send(T0 + 12 * MIN, 'firing', 'c')
    await t.run(T0 + 30 * MIN)
    expect(t.taken.map(([, what]) => what)).toEqual(['firing:a+b', 'firing:a+c resolved:b'])
    await t.nothingLeft()
  })

  it('an alert that came and went meanwhile is not spoken of, neither by itself nor beside what is new', async () => {
    const t = await start()
    t.answers((r) => (r.at >= T0 + MIN && r.at < T0 + 23 * MIN ? 500 : 200))
    await t.send(T0, 'firing', 'a')
    await t.send(T0 + 6 * MIN, 'firing', 'b')
    await t.send(T0 + 12 * MIN, 'resolved', 'b')
    await t.run(T0 + HOUR)
    expect(t.taken).toEqual([[0, 'firing:a']])
    expect((await t.history())[1]!.failed).toBe(`HTTP 500; ${GIVEN_UP.over}`)
    await t.nothingLeft()

    // Back at the very tick that decides anew, while the object still has the alert that is over.
    const u = await start()
    u.answers((r) => (r.at >= T0 + MIN && r.at < T0 + 15 * MIN ? 404 : 200))
    await u.send(T0, 'firing', 'a')
    await u.send(T0 + 6 * MIN, 'firing', 'b')
    await u.send(T0 + 12 * MIN, 'resolved', 'b')
    await u.send(T0 + 13 * MIN, 'firing', 'c')
    await u.run(T0 + HOUR)
    expect(u.taken).toEqual([[0, 'firing:a'], [15 * 60, 'firing:a+c']])
    await u.nothingLeft()
  })

  it('an alert that ended and fired again meanwhile: the end is not told any more, and what it was told stays true', async () => {
    const t = await start()
    t.answers((r) => (r.at >= T0 + MIN && r.at < T0 + 23 * MIN ? 500 : 200))
    await t.send(T0, 'firing', 'a')
    await t.send(T0 + 6 * MIN, 'resolved', 'a')
    await t.send(T0 + 12 * MIN, 'firing', 'a')
    await t.run(T0 + HOUR)
    expect(t.taken).toEqual([[0, 'firing:a']])
    expect((await t.history())[1]).toEqual({ status: 'resolved', repeat: false, delivered: null, failed: `HTTP 500; ${GIVEN_UP.again}` })
    // Nothing was accepted since, so the repeat still counts from the beginning.
    await t.run(T0 + 4 * HOUR)
    expect(t.taken.slice(1)).toEqual([[4 * 3600, 'firing:a']])
  })

  it('while something waits for a destination, no repeat is announced for it', async () => {
    const t = await start()
    t.answers((r) => (r.at >= T0 + MIN && r.at < T0 + 20 * MIN ? 500 : 200))
    await t.send(T0, 'firing', 'a')
    await t.send(T0 + 2 * MIN, 'firing', 'b')
    await t.run(T0 + 7 * MIN)
    expect(await t.state()).toMatchObject({ lastNotifiedAt: T0, nextRepeatAt: null })
    await t.run(T0 + 30 * MIN)
    expect((await t.state()).nextRepeatAt).toBeGreaterThan(T0 + 4 * HOUR)
  })

  it('an alert that ended and fired again before it was told of at all: the notification says since when it fires now', async () => {
    const t = await start()
    t.answers((r) => (r.at < T0 + 8 * MIN ? 500 : 200))
    await t.send(T0, 'firing', 'a')
    await t.send(T0 + MIN, 'resolved', 'a')
    await t.send(T0 + 2 * MIN, 'firing', 'a')
    await t.run(T0 + 12 * MIN)
    expect(t.taken.map(([, what]) => what)).toEqual(['firing:a'])
    expect((t.w.received.at(-1)!.body as WebhookPayload).alerts[0]!.startsAt).toBe(new Date(T0 + 2 * MIN).toISOString())
  })

  it('an alarm that comes late, when an alert has ended and begun again since the tick: that tick says nothing about it, and what waits stays', async () => {
    const t = await start()
    t.answers((r) => (r.at < T0 + 5 * MIN ? 500 : 200))
    await t.send(T0, 'firing', 'a')
    await t.run(T0 + 5 * MIN - 1)
    await t.rows(`UPDATE outbox SET next_attempt_at = ${T0 + 6 * MIN}`)
    for (const [s, status] of [[5, 'resolved'], [6, 'firing']] as const) {
      world.now = T0 + 5 * MIN + s * SEC
      ok(await t.stub.ingest(t.tenant, `${t.tenant}/0`, [upd(status, world.now, 'a')]))
    }
    await t.run(T0 + 9 * MIN)
    expect(t.taken[0]).toEqual([6 * 60, 'firing:a'])
  })

  it('what is due when its group has news goes out as it is, and the news right after it', async () => {
    const t = await start()
    t.answers((r) => (r.at < T0 + 5 * MIN ? 500 : 200))
    await t.send(T0, 'firing', 'a')
    expect(await runDurableObjectAlarm(t.stub)).toBe(true)
    // No alarm runs before the group's next tick.
    world.now = T0 + 2 * MIN
    ok(await t.stub.ingest(t.tenant, `${t.tenant}/0`, [upd('firing', world.now, 'b')]))
    world.now = T0 + 5 * MIN
    await t.run(T0 + 6 * MIN)
    expect(t.taken).toEqual([[300, 'firing:a'], [300, 'firing:a+b']])
  })

  it('an alert that came and went while a notification waited is not spoken of after it, although it is kept', async () => {
    const t = await start(config(undefined, { routes: [{ match: { alertname: 'Other' }, group_interval: '1h' }] }, { inhibit_rules: [{ source_match: { alertname: 'Datacentre' }, target_match: { alertname: 'Down' } }] }))
    t.answers((r) => (r.at < T0 + 7 * MIN ? 500 : 200))
    await t.send(T0, 'firing', 'a')
    await t.send(T0 + MIN, 'firing', 'b')
    await t.send(T0 + 2 * MIN, 'resolved', 'b')
    await t.run(T0 + 30 * MIN)
    expect(ok(await t.stub.health(t.tenant)).alerts).toEqual({ firing: 1, resolved: 1 })
    expect(t.taken.map(([, what]) => what)).toEqual(['firing:a'])
  })

  it('for good: an alert is over for a day before its end is given up on, and then nothing is left and nothing is tried', async () => {
    const t = await start()
    t.answers((r) => (r.at >= T0 + MIN ? 502 : 200))
    await t.send(T0, 'firing', 'a')
    await t.send(T0 + 6 * MIN, 'resolved', 'a')
    await t.run(T0 + 6 * MIN + END_KEPT_MS - 10 * MIN)
    expect(ok(await t.stub.health(t.tenant)).outboxDepth).toBe(1)
    await t.run(T0 + 2 * END_KEPT_MS)
    expect((await t.history())[1]).toEqual({ status: 'resolved', repeat: false, delivered: null, failed: `HTTP 502; ${GIVEN_UP.late}` })
    const h = ok(await t.stub.health(t.tenant))
    expect(h).toMatchObject({ alerts: { firing: 0, resolved: 0 }, groups: 0, outboxDepth: 0, alarmAtMs: null })
  })
})

describe('only what was accepted counts', () => {
  it('a repeat that fails is not a repeat: it is tried until it arrives, and the next one counts from there', async () => {
    const t = await start()
    t.answers((r) => (r.at >= T0 + HOUR && r.at < T0 + 6 * HOUR + 30 * MIN ? 500 : 200))
    await t.send(T0, 'firing', 'a')
    await t.run(T0 + 12 * HOUR)
    expect(t.taken.map(([, what]) => what)).toEqual(['firing:a', 'firing:a', 'firing:a'])
    const at = t.taken[1]![0]
    expect(at).toBeGreaterThanOrEqual(6.5 * 3600)
    expect(at).toBeLessThan(6.5 * 3600 + 120)
    expect(t.taken[2]![0]).toBe(4 * 3600 + Math.floor(at / 300) * 300)
    expect((await t.history()).map((h) => h.repeat)).toEqual([false, true, true])
  })

  it('the page says what arrived: when somebody was told, else the last failure, with its reason and the next try', async () => {
    const t = await start(config([{ url: hook('ops') }]))
    t.answers((r) => (r.at < T0 + 10 * MIN ? 503 : 200))
    await t.send(T0, 'firing', 'a')
    expect((await t.state()).lastFailure).toBeNull() // not tried yet
    await t.run(T0)
    const first = (await t.state()).lastFailure as DeliveryFailure
    expect(first).toEqual({ at: T0, receiver: 'ops', integration: 'webhook[0]', channel: null, reason: 'HTTP 503', nextAttemptAt: ok(await t.stub.health(t.tenant)).alarmAtMs })
    await t.run(T0 + 5 * MIN)
    const later = (await t.state()).lastFailure as DeliveryFailure
    expect(later.at).toBe(t.w.received.at(-1)!.at)
    expect(later.nextAttemptAt).toBeGreaterThan(T0 + 5 * MIN)
    // An alert that began since is not told to anybody either, and says the same although nothing about it was tried.
    await t.send(T0 + 5 * MIN + SEC, 'firing', 'b')
    expect(await t.state('b')).toMatchObject({ known: true, lastNotifiedAt: null, lastFailure: null }) // its tick has not come
    await t.run(T0 + 11 * MIN)
    expect(await t.state()).toMatchObject({ lastFailure: null, lastNotifiedAt: T0 + t.taken[0]![0] * SEC })
    expect(await t.state('b')).toMatchObject({ lastFailure: null, lastNotifiedAt: T0 + t.taken[0]![0] * SEC })
  })

  it('of two destinations the one that did not hear is named, by its channel too, while the other one has been told', async () => {
    const t = await start({
      ...config(),
      receivers: [{ name: 'ops', webhook_configs: [{ url: hook('ops') }], slack_configs: [{ api_url: hook('slack'), channel: '#ops' }] }],
    })
    t.w.respond = (r) => (r.url === hook('slack') ? 405 : 200)
    await t.send(T0, 'firing', 'a')
    await t.run(T0)
    expect(await t.state()).toMatchObject({
      lastNotifiedAt: T0, nextRepeatAt: T0 + 4 * HOUR,
      lastFailure: { at: T0, receiver: 'ops', integration: 'slack[0]', channel: '#ops', reason: 'HTTP 405' },
    })
  })

  it('the history says that it failed once it was refused or `max_attempts` tries were in vain, also of what never had its turn, and takes it back when it arrives', async () => {
    const t = await start(config(undefined, { group_by: ['alertname', 'instance'] }, { delivery: { max_attempts: 3 } }))
    t.answers((r) => (r.at < T0 + 10 * MIN ? 500 : 200))
    await t.send(T0, 'firing', 'a')
    await t.run(T0)
    expect(await t.history()).toEqual([{ status: 'firing', repeat: false, delivered: null, failed: null }])
    await t.run(T0 + 2 * MIN)
    expect(await t.history()).toEqual([{ status: 'firing', repeat: false, delivered: null, failed: 'HTTP 500' }])
    // The address has failed three times in a row, so what is new for it counts as failed from the start.
    await t.send(T0 + 2 * MIN, 'firing', 'b')
    await t.run(T0 + 2 * MIN)
    expect((await t.history())[1]).toEqual({ status: 'firing', repeat: false, delivered: null, failed: 'HTTP 500' })
    await t.run(T0 + 12 * MIN)
    expect((await t.history()).map((h) => [h.delivered !== null, h.failed])).toEqual([[true, null], [true, null]])

    const r = await start()
    r.answers((x) => (x.at < T0 + MIN ? { status: 302, location: 'https://elsewhere.example.com/' } : 200))
    await r.send(T0, 'firing', 'a')
    await r.run(T0)
    expect((await r.history())[0]!.failed).toMatch(/^HTTP 302: the receiver points to another address/)
  })

  it('acknowledged while a repeat waits: it is not tried after the next tick, and the page has nothing outstanding', async () => {
    const t = await start()
    t.answers((r) => (r.at >= T0 + HOUR && r.at < T0 + 5 * HOUR ? 500 : 200))
    await t.send(T0, 'firing', 'a')
    await t.run(T0 + 4 * HOUR + MIN)
    expect((await t.state()).lastFailure).toMatchObject({ reason: 'HTTP 500' })
    ok(await t.stub.acknowledge(t.tenant, [fp('a')], 'key:k1'))
    await t.run(T0 + 9 * HOUR)
    expect(t.taken).toEqual([[0, 'firing:a']])
    expect((await t.history())[1]).toEqual({ status: 'firing', repeat: true, delivered: null, failed: `HTTP 500; ${GIVEN_UP.acknowledged}` })
    expect(await t.state()).toMatchObject({ lastNotifiedAt: T0, lastFailure: null, nextRepeatAt: null })
    // Given back: nobody has heard of it for nine hours, so the repeat is due at once.
    ok(await t.stub.unacknowledge(t.tenant, [fp('a')], 'key:k1'))
    await t.run(world.now)
    expect(t.taken.slice(1)).toEqual([[9 * 3600, 'firing:a']])
  })

  it('silenced while the first notification waits: it is held back, and told when the silence ends', async () => {
    const t = await start()
    t.answers((r) => (r.at < T0 + 20 * MIN ? 500 : 200))
    await t.send(T0, 'firing', 'a')
    await t.run(T0 + MIN)
    ok(await t.stub.silenceAlerts(t.tenant, [fp('a')], HOUR, 'key:k1', ''))
    await t.run(T0 + HOUR)
    expect(t.taken).toEqual([])
    expect(await t.history()).toEqual([{ status: 'firing', repeat: false, delivered: null, failed: `HTTP 500; ${GIVEN_UP.muted}` }])
    expect((await t.state()).lastFailure).toBeNull()
    await t.run(T0 + 2 * HOUR)
    expect(t.taken).toEqual([[65 * 60, 'firing:a']])
  })

  it('a receiver that does not want resolutions: the end of an alert withdraws what it did not hear, and a new firing is told', async () => {
    const t = await start(config([{ url: hook('ops'), send_resolved: false }]))
    t.answers((r) => (r.at < T0 + 20 * MIN ? 500 : 200))
    await t.send(T0, 'firing', 'a')
    await t.send(T0 + 6 * MIN, 'resolved', 'a')
    await t.run(T0 + 30 * MIN)
    expect(t.taken).toEqual([])
    expect((await t.nothingLeft()).alarmAtMs).toBeNull()
    await t.send(T0 + 31 * MIN, 'firing', 'a')
    await t.send(T0 + 36 * MIN, 'resolved', 'a')
    await t.send(T0 + 47 * MIN, 'firing', 'a')
    await t.run(T0 + HOUR)
    expect(t.taken.map(([, what]) => what)).toEqual(['firing:a', 'firing:a'])
  })
})

describe('a try that was not answered may have arrived', () => {
  it('the end is told although the beginning was never confirmed; after a plain refusal it is not', async () => {
    for (const [answer, end] of [['timeout', true], ['network', true], [504, true], [524, true], [500, false], [503, false], [404, false]] as const) {
      const t = await start()
      t.answers((r) => (r.at < T0 + 11 * MIN ? answer : 200))
      await t.send(T0, 'firing', 'a')
      await t.send(T0 + 6 * MIN, 'resolved', 'a') // decided at the tick at 10 minutes
      await t.run(T0 + HOUR)
      expect(t.taken.map(([, what]) => what), String(answer)).toEqual(end ? ['resolved:a'] : [])
      expect((await t.nothingLeft()).alarmAtMs, String(answer)).toBeNull()
    }
  })

  it('an end that may have arrived is taken back when the alert fires again', async () => {
    const t = await start()
    t.answers((r) => (r.at >= T0 + MIN && r.at < T0 + 11 * MIN ? 'timeout' : r.at >= T0 + 11 * MIN && r.at < T0 + 13 * MIN ? 500 : 200))
    await t.send(T0, 'firing', 'a')
    await t.send(T0 + 6 * MIN, 'resolved', 'a') // tried from the tick at 10m on: no answer, then an error
    await t.send(T0 + 12 * MIN, 'firing', 'a')
    await t.run(T0 + 20 * MIN)
    const told = t.taken.map(([, what]) => what)
    expect(told.at(-1)).toBe('firing:a')
    expect(told).toHaveLength(told.includes('resolved:a') ? 3 : 2)
    await t.nothingLeft()
  })

  it('an end that may have arrived, and is not asked for again before the alert fires: that it fires is said once more', async () => {
    const t = await start()
    t.answers((r) => (r.at >= T0 + MIN && r.at < T0 + 11 * MIN ? 'timeout' : r.at >= T0 + 11 * MIN && r.at < T0 + 16 * MIN ? 500 : 200))
    await t.send(T0, 'firing', 'a')
    await t.send(T0 + 6 * MIN, 'resolved', 'a')
    await t.send(T0 + 12 * MIN, 'firing', 'a')
    await t.run(T0 + 18 * MIN)
    expect(t.taken.map(([, what]) => what)).toEqual(['firing:a', 'firing:a'])
    await t.nothingLeft()
  })

  it('so may one that was out when the object stopped: its end is told, whatever a later try brought', async () => {
    const t = await start()
    // The receiver has the first request; the object dies before it can write that down, and every later try is refused.
    t.answers((r, n) => (n === 0 || r.at >= T0 + 11 * MIN ? 200 : 500))
    await t.send(T0, 'firing', 'a')
    t.w.faults.add('notifier:sent')
    await expect(runInDurableObject(t.stub, (inst) => inst.alarm())).rejects.toThrow(Crash)
    await evictDurableObject(t.stub)
    await t.run(T0 + 5 * MIN)
    expect(new Set(t.w.received.map((r) => r.key)).size).toBe(1)
    await t.send(T0 + 6 * MIN, 'resolved', 'a')
    await t.run(T0 + HOUR)
    expect(t.taken.map(([, what]) => what)).toEqual(['firing:a', 'resolved:a'])
    await t.nothingLeft()
  })
})

describe('an end is told once', () => {
  const rules = { inhibit_rules: [{ source_match: { alertname: 'Datacentre' }, target_match: { alertname: 'Down' } }] }

  it('although the alert is kept for a neighbour that has not heard of it', async () => {
    const t = await start(config([{ url: hook('away') }, { url: hook('ok') }]))
    t.w.respond = (r) => (r.url === hook('away') && r.at >= T0 + MIN ? 500 : 200)
    await t.send(T0, 'firing', 'a', 'b')
    await t.send(T0 + 6 * MIN, 'resolved', 'a')
    await t.send(T0 + 16 * MIN, 'firing', 'c')
    await t.send(T0 + 26 * MIN, 'firing', 'd')
    // Muted while the next thing is told, and not muted any more after that.
    ok(await t.stub.createSilence(t.tenant, { matchers: [{ name: 'instance', value: 'a', isRegex: false, isEqual: true }], startsAt: T0 + 28 * MIN, endsAt: T0 + 32 * MIN, createdBy: 'me', comment: 'x' }))
    await t.send(T0 + 36 * MIN, 'firing', 'e')
    await t.run(T0 + HOUR)
    expect(ok(await t.stub.health(t.tenant)).alerts).toEqual({ firing: 4, resolved: 1 })
    expect(t.w.received.filter((r) => r.url === hook('ok')).map((r) => [(r.at - T0) / MIN, says(r)])).toEqual([
      [0, 'firing:a+b'], [10, 'firing:b resolved:a'], [20, 'firing:b+c'], [30, 'firing:b+c+d'], [40, 'firing:b+c+d+e'],
    ])
  })

  it('although it was silenced when a notification after it was withdrawn', async () => {
    const t = await start(config(undefined, { routes: [{ match: { alertname: 'Other' }, group_interval: '1h' }] }, rules))
    t.answers((r) => (r.at >= T0 + 19 * MIN && r.at < T0 + 26 * MIN ? 500 : 200))
    await t.send(T0, 'firing', 'a', 'b')
    await t.send(T0 + 6 * MIN, 'resolved', 'a')
    await t.send(T0 + 16 * MIN, 'firing', 'c')
    await t.send(T0 + 22 * MIN, 'resolved', 'c')
    ok(await t.stub.createSilence(t.tenant, { matchers: [{ name: 'instance', value: 'a', isRegex: false, isEqual: true }], startsAt: T0 + 23 * MIN, endsAt: T0 + 27 * MIN, createdBy: 'me', comment: 'x' }))
    await t.run(T0 + 50 * MIN)
    expect(ok(await t.stub.health(t.tenant)).alerts).toEqual({ firing: 1, resolved: 2 })
    expect(t.taken).toEqual([[0, 'firing:a+b'], [600, 'firing:b resolved:a']])
  })

  it('although the alert is kept for the inhibition rules', async () => {
    const t = await start(config(undefined, { routes: [{ match: { alertname: 'Other' }, group_interval: '1h' }] }, rules))
    await t.send(T0, 'firing', 'a', 'b')
    await t.send(T0 + 6 * MIN, 'resolved', 'a')
    await t.send(T0 + 16 * MIN, 'firing', 'c')
    await t.run(T0 + 25 * MIN)
    expect(ok(await t.stub.health(t.tenant)).alerts).toEqual({ firing: 2, resolved: 1 })
    expect(t.taken).toEqual([[0, 'firing:a+b'], [600, 'firing:b resolved:a'], [1200, 'firing:b+c']])
    // When it fires again and ends again, both are news.
    await t.send(T0 + 31 * MIN, 'firing', 'a')
    await t.send(T0 + 36 * MIN, 'resolved', 'a')
    await t.run(T0 + 45 * MIN)
    expect(t.taken.slice(3)).toEqual([[35 * 60, 'firing:a+b+c'], [40 * 60, 'firing:b+c resolved:a']])
  })
})

describe('what a failing receiver costs, and whom', () => {
  it('after `max_attempts` tries at an address, whatever waits for it says that it failed, also what was tried less often itself', async () => {
    const t = await start()
    t.answers(() => 503)
    ok(await t.stub.ingest(t.tenant, `${t.tenant}/0`, [upd('firing', T0, 'a'), upd('firing', T0, 'x', 'Other'), upd('firing', T0, 'y', 'Third')]))
    for (let n = 0; n < 8; n++) {
      expect((await t.history()).map((e) => e.failed)).toEqual(n === 0 ? [] : [null, null, null])
      while (t.w.received.length === n) await t.run(world.now + 100)
    }
    expect(t.w.received).toHaveLength(8)
    expect((await t.history()).map((e) => e.failed)).toEqual(['HTTP 503', 'HTTP 503', 'HTTP 503'])
    // What was not tried since says why, too: the address's last answer.
    ok(await t.stub.ingest(t.tenant, `${t.tenant}/0`, [upd('firing', world.now, 'z', 'Fourth')]))
    await t.run(world.now)
    const seen = ok(await t.stub.describe(t.tenant, [{ ref: 'm', labels: { alertname: 'Fourth' }, fingerprints: [fp('z', 'Fourth')] }])).results[0]!.alerts[0]!
    expect(t.w.received).toHaveLength(8)
    expect(seen.lastFailure).toMatchObject({ reason: 'HTTP 503' })
    expect(seen.lastFailure!.nextAttemptAt!).toBeGreaterThan(world.now)
  })

  it('an address that has taken something starts its pauses again, although something else still waits for it', async () => {
    const t = await start()
    let tries = 0
    t.answers((r) => (JSON.stringify(r.body).includes('Choke') || (JSON.stringify(r.body).includes('Third') && tries++ === 0) ? 500 : 200))
    ok(await t.stub.ingest(t.tenant, `${t.tenant}/0`, [upd('firing', T0, 'x', 'Choke')]))
    await t.send(T0 + 2 * HOUR, 'firing', 'a')
    await t.run(T0 + 2 * HOUR + SEC)
    const at = world.now
    ok(await t.stub.ingest(t.tenant, `${t.tenant}/0`, [upd('firing', at, 'c', 'Third')]))
    await t.run(at + 10 * MIN)
    expect(t.taken.map(([, what]) => what)).toEqual(['firing:a', 'firing:c'])
    expect(t.taken[1]![0] - t.taken[0]![0]).toBeLessThan(20)
  })

  it('one message that it refuses holds up no other, and is tried ever more rarely', async () => {
    const t = await start(config())
    const poison = (r: Received) => says(r).includes('bad')
    t.answers((r) => (poison(r) ? 400 : 200))
    ok(await t.stub.ingest(t.tenant, `${t.tenant}/0`, [upd('firing', T0, 'bad', 'Bad')]))
    for (let i = 1; i <= 12; i++) {
      const at = T0 + i * HOUR
      await t.run(at)
      ok(await t.stub.ingest(t.tenant, `${t.tenant}/0`, [upd('firing', at, `i${i}`, `Rule${i}`)]))
      await t.run(at)
      expect(t.taken.at(-1), `hour ${i}`).toEqual([i * 3600, `firing:i${i}`])
    }
    await t.run(T0 + 24 * HOUR)
    const tries = t.w.received.filter(poison).map((r) => r.at)
    expect(tries.length).toBeLessThan(700)
    const last = tries.slice(-20).map((at, i, all) => (i === 0 ? Infinity : at - all[i - 1]!)).slice(1)
    expect(Math.min(...last)).toBeGreaterThanOrEqual(2.5 * MIN)
    expect(Math.max(...last)).toBeLessThanOrEqual(5 * MIN)
  })

  it('down with forty notifications waiting it is asked as often as with one, and when it is back all of them arrive', async () => {
    const tries = async (alerts: number) => {
      const t = await start(config(undefined, { group_by: ['alertname', 'instance'] }))
      t.answers((r) => (r.at < T0 + 2 * HOUR ? 503 : 200))
      await t.send(T0, 'firing', ...Array.from({ length: alerts }, (_, i) => `i${i}`))
      await t.run(T0 + 2 * HOUR - 1)
      const n = t.w.received.length
      await t.run(T0 + 2 * HOUR + 3 * MIN)
      expect(t.taken).toHaveLength(alerts)
      await t.nothingLeft()
      return n
    }
    const one = await tries(1)
    const forty = await tries(40)
    expect(one).toBeGreaterThan(100) // within a minute, for the first hours
    expect(one).toBeLessThan(200)
    expect(forty).toBeLessThan(200)
  })

  it('refusing everything, it gets each new notification once and then one at a time', async () => {
    const t = await start(config(undefined, { group_by: ['alertname', 'instance'] }))
    t.answers(() => 404)
    await t.send(T0, 'firing', ...Array.from({ length: 40 }, (_, i) => `i${i}`))
    await t.run(T0)
    expect(t.w.received).toHaveLength(40)
    expect(new Set(t.w.received.map((r) => r.key)).size).toBe(40)
    await t.run(T0 + 2 * HOUR)
    expect(t.w.received.length).toBeLessThan(40 + 200)
    // The turn goes round: nothing is tried a third time before everything had its second.
    const counts = new Map<string, number>()
    for (const r of t.w.received) counts.set(r.key!, (counts.get(r.key!) ?? 0) + 1)
    expect(Math.max(...counts.values()) - Math.min(...counts.values())).toBeLessThanOrEqual(1)
  })

  it('no second is lost to a dead receiver by a healthy one', async () => {
    const t = await start(config([{ url: hook('dead') }, { url: hook('ok') }], { group_by: ['alertname', 'instance'] }))
    t.w.respond = (r) => (r.url === hook('dead') ? 'network' : 200)
    await t.send(T0, 'firing', 'a')
    await t.send(T0 + HOUR, 'firing', 'b')
    await t.run(T0 + HOUR)
    expect(t.w.received.filter((r) => r.url === hook('ok')).map((r) => [r.at - T0, says(r)])).toEqual([[0, 'firing:a'], [HOUR, 'firing:b']])
  })

  it('one message that it chokes on holds up no other, for days, and nothing new waits for more than a minute once a receiver is back', async () => {
    const t = await start(config(undefined, {}, { delivery: { max_backoff: '1h' } }))
    const poison = (r: Received) => says(r).includes('bad')
    t.answers((r) => (poison(r) ? 500 : 200))
    ok(await t.stub.ingest(t.tenant, `${t.tenant}/0`, [upd('firing', T0, 'bad', 'Bad')]))
    for (const h of [1, 12, 96]) {
      const at = T0 + h * HOUR
      await t.run(at)
      ok(await t.stub.ingest(t.tenant, `${t.tenant}/0`, [upd('firing', at, `i${h}`, `Rule${h}`)]))
      await t.run(at)
      expect(t.taken.at(-1), `hour ${h}`).toEqual([h * 3600, `firing:i${h}`])
    }
    // Away for four days, and back just after something new was tried.
    const u = await start(config(undefined, { group_by: ['alertname', 'instance'] }, { delivery: { max_backoff: '1h' } }))
    const back = T0 + 96 * HOUR + 1
    u.answers((r) => (r.at < back ? 503 : 200))
    await u.send(T0, 'firing', 'old')
    await u.send(back - 1, 'firing', 'new', 'newer')
    await u.run(back + MIN)
    expect(u.taken.length).toBeGreaterThan(0)
    expect(u.w.received.length).toBeLessThan(2000)
  })

  it('a short `max_backoff` holds while a failure is new; after `max_attempts` tries the pauses are those of everybody', async () => {
    const tries = async (delivery: Record<string, unknown>) => {
      const t = await start(config(undefined, {}, { delivery }))
      t.answers(() => 500)
      await t.send(T0, 'firing', 'a')
      await t.run(T0 + HOUR)
      return t.w.received.map((r) => r.at - T0)
    }
    const often = await tries({ max_backoff: '1s', base_backoff: '1s', max_attempts: 8 })
    expect(often[7]).toBeLessThan(8 * SEC)
    expect(often.length).toBeLessThan((await tries({})).length + 20)
    expect(Math.min(...often.slice(-20).map((x, i, all) => (i === 0 ? Infinity : x - all[i - 1]!)))).toBeGreaterThanOrEqual(30 * SEC)
  })

  it('receivers that take a request and never answer hold up nobody at another address', async () => {
    const t = await start(config([...['s1', 's2', 's3', 's4'].map((n) => ({ url: hook(n) })), { url: hook('ok') }], { group_by: ['alertname', 'instance'] }))
    let over = false
    t.w.respond = async (r) => {
      if (r.url === hook('ok')) return 200
      while (!over) await new Promise((done) => setTimeout(done, 5))
      return 'timeout'
    }
    ok(await t.stub.ingest(t.tenant, `${t.tenant}/0`, ['a', 'b'].map((i) => upd('firing', T0, i))))
    const alarm = runDurableObjectAlarm(t.stub)
    await expect.poll(() => t.w.received.filter((r) => r.url === hook('ok')).map(says)).toEqual(['firing:a', 'firing:b'])
    // The others have one request each, which nobody has answered.
    expect(t.w.received.filter((r) => r.url !== hook('ok')).map((r) => r.url).sort()).toEqual(['s1', 's2', 's3', 's4'].map(hook))
    expect(await t.rows(`SELECT COUNT(*) AS n FROM outbox`)).toEqual([{ n: 8 }])
    over = true
    await alarm
    expect(await t.rows(`SELECT k FROM meta WHERE k = 'sending'`)).toEqual([])
  })

  /** Storage that fails when told to: the next `n` statements, or none; `from` the first that matches. */
  const failing = async (t: Awaited<ReturnType<typeof start>>) => {
    const left: { n: number; from?: RegExp } = { n: 0 }
    await runInDurableObject(t.stub, (o) => {
      const it = o as unknown as { exec: (...a: unknown[]) => unknown }
      const exec = it.exec.bind(o)
      it.exec = (...a) => {
        if (left.n === 0 || (left.from && !left.from.test(a[0] as string))) return exec(...a)
        left.n--
        delete left.from
        throw new Error('a storage error')
      }
    })
    return left
  }

  it('five requests are out at most: an object may have six, and one stays free', async () => {
    const t = await start(config(Array.from({ length: 9 }, (_, i) => ({ url: hook(`s${i}`) }))))
    let [out, most, over] = [0, 0, false]
    t.w.respond = async () => {
      most = Math.max(most, ++out)
      while (!over) await new Promise((done) => setTimeout(done, 5))
      out--
      return 200
    }
    ok(await t.stub.ingest(t.tenant, `${t.tenant}/0`, [upd('firing', T0, 'a')]))
    const alarm = runDurableObjectAlarm(t.stub)
    await expect.poll(() => out).toBeGreaterThanOrEqual(5)
    await new Promise((done) => setTimeout(done, 50))
    expect(out).toBe(5)
    over = true
    await alarm
    expect(most).toBe(5)
    expect(new Set(t.w.received.map((r) => r.url)).size).toBe(9)
  })

  it('what one address answered cannot be stored: the alarm waits for the other requests that are out', async () => {
    const t = await start(config([{ url: hook('a') }, { url: hook('b') }]))
    const storage = await failing(t)
    let [answer, ended] = [false, false]
    t.w.respond = async (r) => {
      if (r.url === hook('a')) {
        if (t.w.received.length > 2) return 200
        await new Promise((done) => setTimeout(done, 20))
        storage.n = 1
      } else while (!answer) await new Promise((done) => setTimeout(done, 5))
      return 200
    }
    ok(await t.stub.ingest(t.tenant, `${t.tenant}/0`, [upd('firing', T0, 'a')]))
    const alarm = runDurableObjectAlarm(t.stub).catch((e: unknown) => String(e)).finally(() => (ended = true))
    await expect.poll(() => t.w.received.length).toBe(2)
    await new Promise((done) => setTimeout(done, 50))
    expect(ended).toBe(false)
    answer = true
    expect(await alarm).toContain('a storage error')
    await t.run(T0 + HOUR)
    expect(t.w.received.map((r) => r.url).sort()).toEqual([hook('a'), hook('a'), hook('b')])
    await t.nothingLeft()
  })

  it('storage fails twice while a hand-off is stored, and an alarm is the next to come: it decides what is due', async () => {
    const t = await start()
    await t.send(T0, 'firing', 'a')
    await t.send(T0 + MIN, 'firing', 'b')
    const storage = await failing(t)
    Object.assign(storage, { n: 2, from: /^INSERT/ })
    world.now = T0 + 2 * MIN
    const c = runInDurableObject(t.stub, (o) => o.ingest(t.tenant, `${t.tenant}/0`, [upd('firing', world.now, 'c')]).then(() => 'stored', String))
    expect(await c).toContain('a storage error')
    world.now = T0 + 5 * MIN
    expect(await runDurableObjectAlarm(t.stub)).toBe(true)
    expect(t.taken).toEqual([[0, 'firing:a'], [300, 'firing:a+b']])
  })

  it.each([[404, 8], [500, 1], [200, 8]])('storage fails three times while another request is out, which is then answered %i (max_attempts %i): both are told', async (status, max_attempts) => {
    const t = await start(config([{ url: hook('a') }, { url: hook('b') }], {}, { delivery: { max_attempts } }))
    const storage = await failing(t)
    let asked = 0
    t.w.respond = async (r) => {
      if (++asked > 2) return 200
      if (r.url === hook('a')) {
        await new Promise((done) => setTimeout(done, 20))
        storage.n = 3
        return 200
      }
      await new Promise((done) => setTimeout(done, 60))
      return status
    }
    ok(await t.stub.ingest(t.tenant, `${t.tenant}/0`, [upd('firing', T0, 'a')]))
    expect(await runDurableObjectAlarm(t.stub).catch((e: unknown) => String(e))).toContain('a storage error')
    await t.run(T0 + HOUR)
    // Not known to be stored, so asked again; the other only if it did not take it.
    expect(t.w.received.slice(2).map((r) => r.url).sort()).toEqual(status === 200 ? [hook('a')] : [hook('a'), hook('b')])
    await t.nothingLeft()
  })

  it('kept alerts make room: a receiver that is away does not keep new alerts out', async () => {
    const t = await start(config(undefined, { group_by: ['alertname', 'instance'] }))
    const many = Array.from({ length: 100 }, (_, i) => `i${i}`)
    await t.send(T0, 'firing', ...many)
    await t.run(T0 + MIN)
    t.answers(() => 503)
    await t.send(T0 + MIN, 'resolved', ...many)
    await t.run(T0 + 10 * MIN)
    expect(ok(await t.stub.health(t.tenant)).alerts).toEqual({ firing: 0, resolved: 100 })
    const fill = Array.from({ length: 4950 }, (_, i) => upd('firing', world.now, `new${i}`, 'Many'))
    expect(await t.stub.ingest(t.tenant, `${t.tenant}/0`, fill)).toMatchObject({ status: 'ok', applied: 4950 })
    expect(ok(await t.stub.health(t.tenant)).alerts).toEqual({ firing: 4950, resolved: 50 })
    // Only what is over makes room; an alert that fires is never dropped for another.
    expect(await t.stub.ingest(t.tenant, `${t.tenant}/0`, Array.from({ length: 51 }, (_, i) => upd('firing', world.now, `more${i}`, 'More')))).toMatchObject({ status: 'overloaded' })
    expect(ok(await t.stub.health(t.tenant)).alerts).toEqual({ firing: 4950, resolved: 50 })
  })
})

describe('several rules with the same name and labels', () => {
  const hands = (t: Awaited<ReturnType<typeof start>>) => async (at: number, status: 'firing' | 'resolved', key: string | undefined, more: Partial<AlertUpdate['generator']> & { value?: number; evaluated?: number } = {}) => {
    await t.run(T0 + at * SEC)
    const { value = 1, evaluated = at, ...rest } = more
    const u = upd(status, T0 + evaluated * SEC, 'a')
    return ok(await t.stub.ingest(t.tenant, `${t.tenant}/0`, [{ ...u, value, annotations: { summary: `of ${key}` }, generator: { group: 'g', rule: 'Down', monitor: `m_${key}`, ...(key ? { key } : {}), ...rest } }])).applied
  }
  const heardOf = async (t: Awaited<ReturnType<typeof start>>, monitor: string) => ok(await t.stub.notificationLog(t.tenant, monitor)).entries.flatMap((e) => (e.kind === 'notified' ? [e.status] : []))

  it('one alert: told once, over when it is over for all of them, and in the history of each', async () => {
    const t = await start()
    const hand = hands(t)
    expect(await hand(0, 'firing', '1', { value: 200 })).toBe(1)
    expect(await hand(0, 'firing', '2', { value: 300 })).toBe(1)
    await hand(0, 'firing', '3')
    await t.run(T0 + 10 * SEC)
    expect(t.taken).toEqual([[0, 'firing:a']])
    // The one that is shown ends, then another one: the third still fires.
    expect(await hand(20, 'resolved', '1')).toBe(1)
    const shown = async () => ok(await t.stub.listAlerts(t.tenant)).alerts.map((a) => [a.status, a.annotations.summary])
    expect(await shown()).toEqual([['firing', 'of 2']])
    await evictDurableObject(t.stub)
    expect(await hand(30, 'resolved', '2')).toBe(1)
    // Handed over again, and one that was decided earlier and comes late: nothing changes.
    for (const key of ['1', '2']) {
      expect(await hand(31, 'firing', key, { evaluated: 0 })).toBe(0)
      expect(await hand(31, 'resolved', key, { evaluated: 31 })).toBe(0)
    }
    expect(await shown()).toEqual([['firing', 'of 3']])
    await t.run(T0 + 20 * MIN)
    expect(t.taken).toHaveLength(1)
    expect(await hand(1210, 'resolved', '3')).toBe(1)
    await t.run(T0 + 30 * MIN)
    expect(t.taken.slice(1)).toEqual([[1500, 'resolved:a']])
    expect(await heardOf(t, 'm_1')).toEqual(['firing', 'resolved'])
    // It began after the first message.
    expect(await heardOf(t, 'm_3')).toEqual(['resolved'])
    await t.nothingLeft()
  })

  it('rules that are evaluated at different times: an end is held to what was last heard of its own rule', async () => {
    const t = await start()
    const hand = hands(t)
    await hand(0, 'firing', '1')
    await hand(50, 'firing', '2')
    // Evaluated before the second began, handed over after it.
    expect(await hand(51, 'resolved', '1', { evaluated: 40 })).toBe(1)
    expect(await hand(52, 'resolved', '2')).toBe(1)
    await t.run(T0 + 10 * MIN)
    expect(t.taken).toEqual([[0, 'firing:a'], [300, 'resolved:a']])
    // It begins again with one of them: the end of that one is the end.
    await hand(700, 'firing', '2')
    // The end of one that is not known to have had it says nothing of this one.
    expect(await hand(710, 'resolved', '9')).toBe(0)
    await hand(720, 'resolved', '2')
    await t.run(T0 + 30 * MIN)
    expect(ok(await t.stub.listAlerts(t.tenant)).alerts).toEqual([])
  })

  it('a ruler before this one says no key: the rule is known by its group and name, and one alert stays one', async () => {
    const t = await start()
    const hand = hands(t)
    await hand(0, 'firing', undefined, { monitor: 'm_1' })
    // The ruler is a new one now.
    expect(await hand(10, 'resolved', '1')).toBe(1)
    await t.run(T0 + 10 * MIN)
    expect(t.taken).toEqual([[0, 'firing:a'], [300, 'resolved:a']])
    // And the notifier was an old one in between: it ended the alert with the first end, and forgot the second.
    await hand(700, 'firing', '1')
    await hand(701, 'firing', '2')
    await t.rows(`UPDATE alert SET body = json_set(body, '$.status', 'resolved', '$.endsAt', ${T0 + 710 * SEC}, '$.at', ${T0 + 710 * SEC}, '$.resolvedReceivedAt', ${T0 + 710 * SEC})`)
    await evictDurableObject(t.stub)
    await hand(720, 'firing', '1')
    await hand(730, 'resolved', '1')
    expect(ok(await t.stub.listAlerts(t.tenant)).alerts.map((a) => a.status)).toEqual(['resolved'])
  })

  it('an alert that an earlier release stored under one of its rules ends with the end of the other', async () => {
    for (const [evaluated, left] of [[20, ['resolved']], [-1, ['firing']]] as const) {
      const t = await start()
      const hand = hands(t)
      await hand(0, 'firing', undefined, { rule: 'Other' })
      await t.run(T0 + 10 * SEC)
      // The end of its own rule was dropped there, as older than what the other one said.
      expect(await hand(20, 'resolved', '1', { evaluated })).toBe(evaluated < 0 ? 0 : 1)
      expect(ok(await t.stub.listAlerts(t.tenant)).alerts.map((a) => a.status)).toEqual(left)
      await t.run(T0 + 20 * MIN)
      expect(t.taken.slice(1)).toEqual(evaluated < 0 ? [] : [[300, 'resolved:a']])
    }
  })

  it('monitors that are deleted are named no more, and the other one still is', async () => {
    const t = await start(config(undefined, { group_wait: '30s' }))
    const hand = hands(t)
    await hand(0, 'firing', '1')
    await hand(0, 'firing', '2')
    await hand(0, 'firing', '3')
    // One that is shown, and one that is not.
    await t.stub.dropLogs(t.tenant, ['m_1', 'm_2'])
    await hand(5, 'resolved', '1')
    await t.run(T0 + MIN)
    expect([await heardOf(t, 'm_1'), await heardOf(t, 'm_2'), await heardOf(t, 'm_3')]).toEqual([[], [], ['firing']])
  })
})

describe('while a request is out', () => {
  /** `slow` takes every request and answers once it is `free`; `others` answer by the clock. The alarm is at work until then. */
  const slowStart = async (webhooks: string[], others: (r: Received) => 200 | 500 = () => 200, route: Record<string, unknown> = {}) => {
    const t = await start(config(webhooks.map((n) => ({ url: hook(n) })), route))
    const gate = { free: false, ended: false }
    t.w.respond = async (r) => {
      if (!r.url.includes('slow')) return others(r)
      while (!gate.free) await new Promise((done) => setTimeout(done, 5))
      return 200
    }
    const ingest = async (status: 'firing' | 'resolved', at: number, ...who: string[]) => {
      world.now = Math.max(world.now, at)
      ok(await t.stub.ingest(t.tenant, `${t.tenant}/0`, who.map((i) => upd(status, at, i))))
    }
    /** What `name` was sent, by the clock. */
    const sent = (name: string) => t.w.received.filter((r) => r.url === hook(name)).map((r) => [(r.at - T0) / SEC, says(r)])
    const alarm = () => runDurableObjectAlarm(t.stub).then((ran) => ((gate.ended = true), ran))
    const free = async (work: Promise<boolean>) => {
      gate.free = true
      expect(await work).toBe(true)
    }
    return { t, gate, ingest, sent, alarm, free }
  }

  it('a new alert is told to the others when it comes, and a group looks at its own times; the slow one hears all of it in one message after', async () => {
    const { t, gate, ingest, sent, alarm, free } = await slowStart(['slow', 'ok'])
    await ingest('firing', T0, 'a')
    const work = alarm()
    await expect.poll(() => sent('ok')).toEqual([[0, 'firing:a']])
    // Another group: at once.
    world.now = T0 + 20 * SEC
    ok(await t.stub.ingest(t.tenant, `${t.tenant}/0`, [upd('firing', world.now, 'z', 'Other')]))
    await expect.poll(() => sent('ok')).toEqual([[0, 'firing:a'], [20, 'firing:z']])
    // The same one: not before its time, 300 s, and then without anybody waking it.
    await ingest('firing', T0 + 300 * SEC - 40, 'b')
    await new Promise((done) => setTimeout(done, 20))
    expect(sent('ok')).toHaveLength(2)
    world.now = T0 + 300 * SEC
    await expect.poll(() => sent('ok')).toEqual([[0, 'firing:a'], [20, 'firing:z'], [300, 'firing:a+b']])
    expect(sent('slow')).toEqual([[0, 'firing:a']])
    expect(gate.ended).toBe(false)
    await free(work)
    await t.run(T0 + HOUR)
    expect(sent('slow')).toEqual([[0, 'firing:a'], [300, 'firing:z'], [300, 'firing:a+b']])
    expect(sent('ok')).toHaveLength(3)
    await t.nothingLeft()
  })

  it('what another one did not take is tried again when its pause is over', async () => {
    const { t, ingest, sent, alarm, free } = await slowStart(['slow', 'ok'], (r) => (r.at === T0 ? 500 : 200))
    await ingest('firing', T0, 'a')
    const work = alarm()
    await expect.poll(async () => (await t.rows(`SELECT attempts FROM outbox WHERE attempts > 0`)).length).toBe(1)
    const [{ next_attempt_at: next }] = (await t.rows(`SELECT next_attempt_at FROM outbox WHERE attempts > 0`)) as [{ next_attempt_at: number }]
    // The alarm waits for that time by the real clock, a second or less.
    world.now = next
    await expect.poll(() => sent('ok').length, { timeout: 5000 }).toBe(2)
    await free(work)
    await t.nothingLeft()
  })

  it('what changes meanwhile for the one that is being told does not keep the alarm busy', async () => {
    const { t, ingest, alarm, free } = await slowStart(['slow'])
    await ingest('firing', T0, 'a')
    let passes = 0
    await runInDurableObject(t.stub, (o) => {
      const it = o as unknown as { pass: (now: number) => void }
      const pass = it.pass.bind(o)
      it.pass = (now) => (passes++, pass(now))
    })
    const work = alarm()
    await expect.poll(() => t.w.received.length).toBe(1)
    await ingest('firing', T0 + MIN, 'b')
    await ingest('resolved', T0 + 2 * MIN, 'b')
    await ingest('firing', T0 + 3 * MIN, 'd')
    // Its group has a turn at five minutes, and something to say then, once the answer is there.
    await ingest('firing', T0 + 6 * MIN, 'c')
    await new Promise((done) => setTimeout(done, 100))
    // One to begin with, and one for each of the four changes.
    expect(passes).toBeLessThanOrEqual(5)
    await free(work)
    await t.run(T0 + HOUR)
    await t.nothingLeft()
  })

  it('a place stays free for one that answers, however many others do not', async () => {
    const dead = Array.from({ length: 7 }, (_, i) => `slow${i}`)
    const { t, gate, ingest, sent, alarm, free } = await slowStart([...dead, 'ok'])
    // All of them have failed before, and are due again.
    await runInDurableObject(t.stub, (o) => {
      const { failing } = o as unknown as { failing: Map<string, unknown> }
      for (const n of dead) failing.set(hook(n), { n: 3, since: T0 - MIN, at: T0 - MIN, why: 'HTTP 503', away: true, next: T0 })
    })
    await ingest('firing', T0, 'a')
    const work = alarm()
    await expect.poll(() => sent('ok')).toEqual([[0, 'firing:a']])
    expect(new Set(t.w.received.map((r) => r.url)).size).toBe(5)
    expect(gate.ended).toBe(false)
    await free(work)
    expect(new Set(t.w.received.map((r) => r.url)).size).toBe(8)
    await t.nothingLeft()
  })

  it('after ten minutes the alarm begins nothing more and ends, and another goes on with what is left', async () => {
    const { t, gate, ingest, sent, alarm } = await slowStart(['slow'], undefined, { group_by: ['instance'] })
    await ingest('firing', T0, 'a', 'b', 'c')
    const work = alarm()
    await expect.poll(() => sent('slow').length).toBe(1)
    world.now = T0 + 10 * MIN
    await ingest('firing', T0 + 10 * MIN, 'd')
    gate.free = true
    expect(await work).toBe(true)
    expect(sent('slow')).toHaveLength(1)
    expect(ok(await t.stub.health(t.tenant)).alarmAtMs).toBeLessThanOrEqual(world.now)
    await t.run(T0 + 11 * MIN)
    expect(sent('slow').map(([, what]) => what)).toEqual(['firing:a', 'firing:b', 'firing:c', 'firing:d'])
    await t.nothingLeft()
  })

  it('the mark of what is being sent holds what is out and nothing else, and a change then leaves an alarm that is due at once', async () => {
    const { t, ingest, sent, alarm, free } = await slowStart(['slow', 'ok'])
    await ingest('firing', T0, 'a')
    const work = alarm()
    await expect.poll(() => sent('ok').length).toBe(1)
    const [{ id }] = (await t.rows(`SELECT id FROM outbox`)) as [{ id: number }]
    await expect.poll(() => t.rows(`SELECT v FROM meta WHERE k = 'sending'`)).toEqual([{ v: `[${id}]` }])
    // If the object stops now, that is the alarm it has: whoever was being told is asked again then.
    await ingest('firing', T0 + MIN, 'b')
    expect(ok(await t.stub.health(t.tenant)).alarmAtMs).toBe(T0 + MIN)
    await free(work)
    expect(ok(await t.stub.health(t.tenant)).alarmAtMs).toBe(T0 + 5 * MIN)
  })
})

describe('what a destination has been told moves with it', () => {
  it('its receiver gets another name: it is not told again, and hears the end', async () => {
    const t = await start()
    await t.send(T0, 'firing', 'a')
    await t.run(T0 + 2 * MIN)
    ok(await t.stub.setConfig(t.tenant, { ...config(undefined, { receiver: 'on-call' }), receivers: [{ name: 'on-call', webhook_configs: [{ url: hook('ops') }] }] }))
    expect(await t.state()).toMatchObject({ lastNotifiedAt: T0, nextRepeatAt: T0 + 4 * HOUR })
    await t.send(T0 + 12 * MIN, 'resolved', 'a')
    await t.run(T0 + HOUR)
    expect(t.taken).toEqual([[0, 'firing:a'], [900, 'resolved:a']])
    expect((t.w.received[1]!.body as WebhookPayload).receiver).toBe('on-call')
    await t.nothingLeft()
  })

  it('another address takes its place: that one has been told nothing, so it hears what fires now, and only that', async () => {
    const t = await start()
    await t.send(T0, 'firing', 'a', 'b')
    await t.send(T0 + 6 * MIN, 'resolved', 'b')
    await t.run(T0 + 12 * MIN)
    expect(t.taken).toEqual([[0, 'firing:a+b'], [600, 'firing:a resolved:b']])
    ok(await t.stub.setConfig(t.tenant, config([{ url: hook('new') }])))
    await t.run(T0 + 13 * MIN)
    expect(t.w.received.slice(2).map((r) => [r.url, r.at - T0, says(r)])).toEqual([[hook('new'), 12 * MIN, 'firing:a']])
    await t.send(T0 + 16 * MIN, 'resolved', 'a')
    await t.run(T0 + HOUR)
    expect(t.w.received.slice(3).map((r) => [r.url, says(r)])).toEqual([[hook('new'), 'resolved:a']])
    await t.nothingLeft()
  })

  it.each([
    ['a try that nobody answered', 'timeout' as const, false],
    ['a request that is out when the settings change', 500, true],
  ])('and what it may have heard: %s, then other messages are asked for, and the alert ends before one is accepted', async (_what, answer, meanwhile) => {
    const t = await start()
    const json = config([{ url: hook('ops'), format: 'json' }])
    t.w.respond = async () => {
      if (meanwhile && t.w.received.length === 1) ok(await notifierStub(t.tenant).setConfig(t.tenant, json))
      return t.w.received.length === 1 ? answer : 500
    }
    await t.send(T0, 'firing', 'a')
    await t.run(T0)
    if (!meanwhile) ok(await t.stub.setConfig(t.tenant, json))
    await t.run(T0 + 2 * MIN)
    // Refused in the new form until the group has decided that `a` is over. Whether it had the first one nobody knows, so it is told.
    await t.send(T0 + 2 * MIN, 'resolved', 'a')
    t.w.respond = (r) => (r.at < T0 + 5 * MIN ? 500 : 200)
    await t.run(T0 + HOUR)
    expect(t.w.received.filter((r) => r.at >= T0 + 5 * MIN).map((r) => (r.body as any).status)).toEqual(['resolved'])
    await t.nothingLeft()
  })

  it('a dead neighbour is taken out: the healthy one, now first in the list, is not told again, and hears the end', async () => {
    const t = await start(config([{ url: hook('dead') }, { url: hook('ok') }]))
    t.w.respond = (r) => (r.url === hook('dead') ? 500 : 200)
    await t.send(T0, 'firing', 'a')
    await t.run(T0 + 2 * MIN)
    ok(await t.stub.setConfig(t.tenant, config([{ url: hook('ok') }])))
    expect((await t.history())[0]).toEqual({ status: 'firing', repeat: false, delivered: null, failed: `HTTP 500; ${DESTINATION_REMOVED}` })
    expect(await t.state()).toMatchObject({ lastNotifiedAt: T0, lastFailure: null })
    await t.send(T0 + 12 * MIN, 'resolved', 'a')
    await t.run(T0 + 20 * MIN)
    const got = t.w.received.filter((r) => r.url === hook('ok'))
    expect(got.map(says)).toEqual(['firing:a', 'resolved:a'])
    expect(new Set(got.map((r) => r.key)).size).toBe(2)
    await t.nothingLeft()
  })

  it('and one that waits for it goes on waiting in its new place, with what it had been told before', async () => {
    const t = await start(config([{ url: hook('gone') }, { url: hook('ops') }]))
    t.w.respond = (r) => (r.url === hook('ops') && r.at >= T0 + MIN && r.at < T0 + 20 * MIN ? 500 : 200)
    await t.send(T0, 'firing', 'a')
    await t.send(T0 + 2 * MIN, 'firing', 'b')
    await t.run(T0 + 6 * MIN)
    const waiting = t.w.received.at(-1)!
    expect(says(waiting)).toBe('firing:a+b')
    ok(await t.stub.setConfig(t.tenant, config([{ url: hook('ops') }])))
    // b ends unheard; a, which the destination was told of before it moved, is still true.
    await t.send(T0 + 7 * MIN, 'resolved', 'b')
    await t.run(T0 + HOUR)
    expect(t.w.received.filter((r) => r.url === hook('ops') && (r.at < T0 + MIN || r.at >= T0 + 20 * MIN)).map(says)).toEqual(['firing:a'])
    expect((await t.history()).at(-1)!.failed).toBe(`HTTP 500; ${GIVEN_UP.over}`)
    await t.nothingLeft()
  })

  it('a destination that is new in a place where another one was gets a key of its own', async () => {
    const t = await start(config([{ url: hook('x') }]))
    t.w.respond = (r) => (r.url === hook('x') ? 500 : 200)
    await t.send(T0, 'firing', 'a')
    await t.run(T0)
    ok(await t.stub.setConfig(t.tenant, config([{ url: hook('y') }, { url: hook('x') }])))
    ok(await t.stub.setConfig(t.tenant, config([{ url: hook('y') }])))
    ok(await t.stub.setConfig(t.tenant, config([{ url: hook('y') }, { url: hook('z') }])))
    await t.run(T0 + 10 * MIN)
    const keys = (name: string) => new Set(t.w.received.filter((r) => r.url === hook(name)).map((r) => r.key))
    expect(keys('y').size + keys('z').size).toBe(2)
    expect(new Set([...keys('x'), ...keys('y'), ...keys('z')]).size).toBe(3)
    // Under one key x's would read as delivered now.
    expect((await t.history()).map((h) => h.delivered !== null)).toEqual([false, true, true])
  })

  it('a route that names another receiver: that one is told, and the first one hears no more of it', async () => {
    const two = (receiver: string) => ({ ...config(), route: { receiver, group_by: ['alertname'], group_wait: '0s', group_interval: '5m', repeat_interval: '4h' }, receivers: ['ops', 'dba'].map((name) => ({ name, webhook_configs: [{ url: hook(name) }] })) })
    const t = await start(two('ops'))
    await t.send(T0, 'firing', 'a')
    await t.run(T0 + MIN)
    ok(await t.stub.setConfig(t.tenant, two('dba')))
    await t.run(T0 + 10 * MIN)
    expect(t.w.received.map((r) => [r.url, says(r)])).toEqual([[hook('ops'), 'firing:a'], [hook('dba'), 'firing:a']])

    // The same while the first one's notification waits: it goes, because the new route says what fires.
    const u = await start(two('ops'))
    u.w.respond = (r) => (r.url === hook('ops') ? 500 : 200)
    await u.send(T0, 'firing', 'a')
    await u.run(T0 + MIN)
    const n = u.w.received.length
    ok(await u.stub.setConfig(u.tenant, two('dba')))
    await u.run(T0 + 10 * MIN)
    expect(u.w.received.slice(n).map((r) => r.url)).toEqual([hook('dba')])
    expect((await u.history())[0]!.failed).toBe(`HTTP 500; ${GIVEN_UP.rerouted}`)
    await u.nothingLeft()
  })

  it('an end that waits when its route goes away is still told, but not for ever', async () => {
    const other = { route: { receiver: 'ops', group_by: ['instance'], group_wait: '0s' }, receivers: [{ name: 'ops', webhook_configs: [{ url: hook('ops') }] }] }
    const t = await start({ ...config(), route: { ...config().route, routes: [{ receiver: 'ops', match: { alertname: 'Down' } }] } })
    t.answers((r) => (r.at >= T0 + MIN && r.at < T0 + 6 * MIN ? 500 : 200))
    await t.send(T0, 'firing', 'a')
    await t.send(T0 + 2 * MIN, 'resolved', 'a')
    await t.run(T0 + 5 * MIN)
    ok(await t.stub.setConfig(t.tenant, other))
    await t.run(T0 + 10 * MIN)
    expect(t.taken.map(([, what]) => what)).toEqual(['firing:a', 'resolved:a'])
    await t.nothingLeft()

    const u = await start({ ...config(), route: { ...config().route, routes: [{ receiver: 'ops', match: { alertname: 'Down' } }] } })
    u.answers((r) => (r.at >= T0 + MIN ? 500 : 200))
    await u.send(T0, 'firing', 'a')
    await u.send(T0 + 2 * MIN, 'resolved', 'a')
    await u.run(T0 + 5 * MIN)
    ok(await u.stub.setConfig(u.tenant, other))
    await u.run(T0 + HOUR)
    expect(ok(await u.stub.health(u.tenant))).toMatchObject({ outboxDepth: 0, deadLetters: 0, alarmAtMs: null })
    expect((await u.history())[1]!.failed).toBe('HTTP 500')
  })
})

describe('rows of the release before', () => {
  /** What that release left of a notification: no `about`, and given up on after its attempts. */
  const older = (t: Awaited<ReturnType<typeof start>>, status: 'pending' | 'dead') =>
    runInDurableObject(t.stub, (_i, st) => {
      st.storage.sql.exec(`UPDATE outbox SET about = NULL, status = ?, attempts = 8`, status)
      st.storage.sql.exec(`DELETE FROM meta WHERE k IN ('failing', 'sending')`)
    })

  it('given up on, and the alert still fires: it is told after all, under the key it had', async () => {
    const t = await start()
    t.answers((r) => (r.at < T0 + 10 * MIN ? 500 : 200))
    await t.send(T0, 'firing', 'a')
    await t.run(T0 + 2 * MIN)
    await older(t, 'dead')
    await evictDurableObject(t.stub)
    // Any alarm will do: here a heartbeat arrives.
    await t.run(T0 + 11 * MIN)
    ok(await t.stub.ingest(t.tenant, `${t.tenant}/0`, [{ ...upd('firing', T0 + 11 * MIN, 'x', 'Watchdog'), expiresAt: T0 + 5 * HOUR }]))
    await t.run(T0 + 16 * MIN)
    expect(t.taken.filter(([, what]) => what === 'firing:a')).toHaveLength(1)
    expect(new Set(t.w.received.filter((r) => says(r) === 'firing:a').map((r) => r.key)).size).toBe(1)
    await t.nothingLeft()
  })

  it('still waiting, and the alert is over: the end is told, because nobody knows what the receiver had heard', async () => {
    const t = await start()
    t.answers((r) => (r.at < T0 + 8 * MIN ? 500 : 200))
    await t.send(T0, 'firing', 'a')
    await t.run(T0 + 2 * MIN)
    await older(t, 'pending')
    await evictDurableObject(t.stub)
    await t.send(T0 + 4 * MIN, 'resolved', 'a')
    await t.run(T0 + 20 * MIN)
    expect(t.taken.map(([, what]) => what)).toEqual(['resolved:a'])
    await t.nothingLeft()
  })

  it('that belong to no group any more: one that waits is tried as often as it was then, one given up on goes after a day', async () => {
    const t = await start()
    t.answers(() => 500)
    await t.send(T0, 'firing', 'a')
    await t.run(T0)
    await runInDurableObject(t.stub, (_i, st) => {
      st.storage.sql.exec(`UPDATE outbox SET about = NULL, idem_key = 'of-an-earlier-decision', attempts = 0`)
      st.storage.sql.exec(`INSERT INTO outbox SELECT tenant, 900, 'no such group', receiver, integration, url, 'given-up', body, 'dead', 8, created_at, next_attempt_at, 'HTTP 500', subjects, NULL FROM outbox LIMIT 1`)
    })
    await evictDurableObject(t.stub)
    await t.run(T0 + 2 * HOUR)
    expect(t.w.received.filter((r) => r.key === 'of-an-earlier-decision').length).toBe(8)
    expect(t.w.received.filter((r) => r.key === 'given-up')).toEqual([])
    expect(await t.rows(`SELECT idem_key FROM outbox WHERE idem_key IN ('of-an-earlier-decision', 'given-up')`)).toEqual([{ idem_key: 'given-up' }])
    await t.run(T0 + 25 * HOUR)
    expect(await t.rows(`SELECT idem_key FROM outbox WHERE idem_key = 'given-up'`)).toEqual([])
  })

  it('an earlier one of the same group never arrives after a later one', async () => {
    const t = await start()
    t.answers((r) => (r.at < T0 + 6 * MIN ? 500 : 200))
    await t.send(T0, 'firing', 'a')
    await t.run(T0)
    // The release before kept what it had overtaken, and sent both.
    await runInDurableObject(t.stub, (_i, st) => {
      st.storage.sql.exec(`INSERT INTO outbox SELECT tenant, 0, gkey, receiver, integration, url, 'overtaken', body, 'pending', 3, created_at, ?, 'HTTP 500', subjects, NULL FROM outbox LIMIT 1`, T0 + 30 * MIN)
    })
    await t.run(T0 + HOUR)
    expect(t.taken.map(([, what]) => what)).toEqual(['firing:a'])
    expect(t.w.received.filter((r) => r.key === 'overtaken')).toEqual([])
    await t.nothingLeft()
  })
})
