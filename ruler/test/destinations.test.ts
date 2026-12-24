/**
 * Where a notification goes, and what becomes of one that is still waiting (a receiver that does
 * not answer, a retry to come) when the configuration changes under it.
 *
 * Properties held here:
 *   - a notification is only ever sent to an address the tenant's settings hold when it is sent;
 *   - one whose destination is gone is given up on, and the monitor's history says why;
 *   - the alarm is never armed for a time already past by work it will not do.
 *
 * control's destination under the same changes is in `wiring.test.ts`, against control's real object.
 */
import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test'
import { beforeEach, describe, expect, it } from 'vitest'
import type { AlertUpdateV2 as AlertUpdate } from '../contracts-proposal/rules.v2'
import { DESTINATION_REMOVED, UNUSABLE_CONFIG_RETRY_MS } from '../src/notifier'
import { verifySignature } from '../src/signature'
import { fingerprint } from '../src/util'
import { T0, tenantWorld, world } from './harness'
import { MIN, newTenant, notifierStub, ok, runNotifierUntil } from './helpers'

const SEC = 1000
const SECRET = 'a-signing-secret-of-this-receiver-0001'
const hook = (name: string) => `https://${name}.example.com/hook`

beforeEach(() => {
  world.now = T0
})

/** One receiver `ops` with these webhooks; groups flush at once, retries stay within seconds. */
const config = (webhooks: Record<string, unknown>[], extra: Record<string, unknown> = {}) => ({
  route: { receiver: 'ops', group_by: ['alertname'], group_wait: '0s', group_interval: '1m', repeat_interval: '4h' },
  receivers: [{ name: 'ops', webhook_configs: webhooks }],
  delivery: { max_attempts: 20, base_backoff: '1s', max_backoff: '8s', timeout: '5s' },
  ...extra,
})

const down = (at: number, monitor = 'm_1', labels: Record<string, string> = { alertname: 'Down' }): AlertUpdate => ({
  fingerprint: fingerprint(labels), labels, annotations: {}, status: 'firing', startsAt: at, endsAt: null, value: 1, at,
  generator: { group: 'g', rule: 'Down', monitor }, expiresAt: null,
})

/** A tenant whose receiver answers 500, so that its notification is waiting for a retry. */
async function waiting(cfg: unknown) {
  const tenant = newTenant('dest')
  const stub = notifierStub(tenant)
  const w = tenantWorld(tenant)
  w.respond = () => 500
  ok(await stub.setConfig(tenant, cfg))
  ok(await stub.ingest(tenant, `${tenant}/0`, [down(T0)]))
  await runNotifierUntil(stub, tenant, T0)
  const before = w.received.length
  expect(before).toBeGreaterThan(0)
  const outbox = async () => ok(await stub.outbox(tenant)).entries.map((e) => ({ status: e.status, attempts: e.attempts, url: e.url, integration: e.integration, lastError: e.lastError }))
  const history = async (monitor = 'm_1') => ok(await stub.notificationLog(tenant, monitor)).entries.filter((e) => e.kind === 'notified').map((e) => ({ integration: e.integration, delivered: e.deliveredAt !== null, failed: e.failed }))
  /** Requests since the setup. */
  const sent = () => w.received.slice(before)
  return { tenant, stub, w, outbox, history, sent, until: (at: number) => runNotifierUntil(stub, tenant, at) }
}

/** Save a config from inside a request the notifier has out: with a stub of that context's own, since one the test made cannot be used there. */
const saveMeanwhile = async (tenant: string, cfg: unknown) => ok(await notifierStub(tenant).setConfig(tenant, cfg))

/** Run the alarm for as long as it is due, up to `max` times; how often it ran, and how far ahead it is armed then. */
async function dueAlarms(s: Awaited<ReturnType<typeof waiting>>, max = 20): Promise<{ ran: number; nextInMs: number | null }> {
  let ran = 0
  for (;;) {
    const at = ok(await s.stub.health(s.tenant)).alarmAtMs
    if (at === null || at > world.now || ran === max) return { ran, nextInMs: at === null ? null : at - world.now }
    expect(await runDurableObjectAlarm(s.stub)).toBe(true)
    ran++
  }
}

describe('a notification still waiting when the configuration changes', () => {
  it('its receiver was removed: it is given up on at once, the history says why, and nothing more goes to the old address', async () => {
    const s = await waiting(config([{ url: hook('old'), secret: SECRET }]))
    expect(await s.outbox()).toMatchObject([{ status: 'pending', url: hook('old') }])
    ok(await s.stub.setConfig(s.tenant, { route: { receiver: 'other' }, receivers: [{ name: 'other', webhook_configs: [{ url: hook('other') }] }] }))
    // In the same transaction as the change: before any alarm has run.
    expect(await s.outbox()).toEqual([{ status: 'dead', attempts: 1, url: hook('old'), integration: 'webhook[0]', lastError: DESTINATION_REMOVED }])
    expect(await s.history()).toEqual([{ integration: 'webhook[0]', delivered: false, failed: DESTINATION_REMOVED }])
    expect(ok(await s.stub.health(s.tenant))).toMatchObject({ outboxDepth: 0, deadLetters: 1 })
    s.w.respond = () => 200
    await s.until(T0 + 10 * MIN)
    expect(s.sent().filter((r) => r.url === hook('old'))).toEqual([])
    // There is nowhere to retry it to; it can still be discarded.
    const id = ok(await s.stub.outbox(s.tenant)).entries[0]!.id
    expect(await s.stub.retryDeadLetter(s.tenant, id)).toEqual({ status: 'not_found' })
    expect(await s.outbox()).toMatchObject([{ status: 'dead' }])
    expect(await s.stub.discardDeadLetter(s.tenant, id)).toEqual({ status: 'ok' })
  })

  it('its address was replaced: it goes to the new one, signed, with all its attempts, and never again to the old one', async () => {
    const s = await waiting(config([{ url: hook('old'), secret: SECRET }]))
    await s.until(T0 + 5 * SEC)
    const tried = (await s.outbox())[0]!.attempts
    expect(tried).toBeGreaterThan(1)
    const at = world.now
    ok(await s.stub.setConfig(s.tenant, config([{ url: hook('new'), secret: SECRET }])))
    expect(await s.outbox()).toMatchObject([{ status: 'pending', attempts: 0, url: hook('new') }])
    s.w.respond = () => 200
    const n = s.w.received.length
    await s.until(T0 + 10 * MIN)
    const after = s.w.received.slice(n)
    expect(after.map((r) => [r.url, r.at])).toEqual([[hook('new'), at]])
    expect(after[0]!.key).toBe(s.w.received[0]!.key)
    expect(await verifySignature(SECRET, after[0]!.signature!, after[0]!.key!, after[0]!.raw!, after[0]!.at)).toBe(true)
    expect(await s.history()).toEqual([{ integration: 'webhook[0]', delivered: true, failed: null }])
  })

  it('one of two webhooks was removed: the other, now first in the list, keeps its own notification and gets no second one', async () => {
    const s = await waiting(config([{ url: hook('a') }, { url: hook('b'), secret: SECRET }]))
    const keyOf = (url: string) => s.w.received.find((r) => r.url === url)!.key
    const [a, b] = [keyOf(hook('a')), keyOf(hook('b'))]
    ok(await s.stub.setConfig(s.tenant, config([{ url: hook('b'), secret: SECRET }])))
    expect(await s.outbox()).toMatchObject([
      { status: 'dead', url: hook('a'), integration: 'webhook[0]', lastError: DESTINATION_REMOVED },
      { status: 'pending', url: hook('b'), integration: 'webhook[0]' },
    ])
    s.w.respond = () => 200
    await s.until(T0 + 10 * MIN)
    expect(s.sent().map((r) => [r.url, r.key])).toEqual([[hook('b'), b]])
    expect(a).not.toBe(b)
    expect(await verifySignature(SECRET, s.sent()[0]!.signature!, s.sent()[0]!.key!, s.sent()[0]!.raw!, s.sent()[0]!.at)).toBe(true)
    // The history keeps the names the two had when they were decided.
    expect(await s.history()).toEqual([{ integration: 'webhook[0]', delivered: false, failed: DESTINATION_REMOVED }, { integration: 'webhook[1]', delivered: true, failed: null }])
  })

  it('while a request is out: what that request brings does not undo the change, and the rows behind it are not sent to the old address', async () => {
    const s = await waiting(config([{ url: hook('a') }, { url: hook('b') }]))
    const other = { route: { receiver: 'other' }, receivers: [{ name: 'other' }] }
    // The first retry is out (to a) when both destinations go; it then fails.
    let saved = 0
    s.w.respond = async () => {
      await saveMeanwhile(s.tenant, other)
      saved++
      return 503
    }
    await s.until(T0 + 10 * MIN)
    expect([saved, s.sent().length]).toEqual([1, 1])
    expect((await s.outbox()).map((e) => [e.status, e.lastError])).toEqual([['dead', DESTINATION_REMOVED], ['dead', DESTINATION_REMOVED]])
    // Accepted by the receiver after all: that is what the history says.
    const u = await waiting(config([{ url: hook('a') }]))
    u.w.respond = async () => {
      await saveMeanwhile(u.tenant, other)
      saved++
      return 200
    }
    await u.until(T0 + 10 * MIN)
    expect([saved, u.sent().length]).toEqual([2, 1])
    expect(await u.outbox()).toEqual([])
    expect(await u.history()).toEqual([{ integration: 'webhook[0]', delivered: true, failed: null }])
  })

  it('a failure of the old address does not count against the new one', async () => {
    const s = await waiting(config([{ url: hook('old') }]))
    s.w.respond = async (r) => {
      if (r.url !== hook('old')) return 200
      await saveMeanwhile(s.tenant, config([{ url: hook('new') }]))
      return 404 // permanent, for the old address
    }
    await s.until(T0 + 10 * MIN)
    expect(s.sent().map((r) => r.url)).toEqual([hook('old'), hook('new')])
    expect(await s.outbox()).toEqual([])
    expect(await s.history()).toEqual([{ integration: 'webhook[0]', delivered: true, failed: null }])
  })
})

describe('a notification an earlier release left waiting', () => {
  it('its address was replaced since: it goes to the new one, signed with that one\'s secret', async () => {
    const s = await waiting(config([{ url: hook('old') }]))
    // That release stored the new config and left the row as it was.
    await runInDurableObject(s.stub, (_i, st) => void st.storage.sql.exec(`UPDATE meta SET v = ? WHERE k = 'config'`, JSON.stringify(config([{ url: hook('new'), secret: SECRET }]))))
    await evictDurableObject(s.stub)
    expect(await s.outbox()).toMatchObject([{ status: 'pending', url: hook('old') }])
    s.w.respond = () => 200
    await s.until(T0 + 10 * MIN)
    const [r, ...more] = s.sent()
    expect([r!.url, more]).toEqual([hook('new'), []])
    expect(await verifySignature(SECRET, r!.signature!, r!.key!, r!.raw!, r!.at)).toBe(true)
    expect(await s.history()).toEqual([{ integration: 'webhook[0]', delivered: true, failed: null }])
  })
})

describe('the alarm is armed only for work it will do', () => {
  it('rows an earlier release left waiting without a destination are given up on, once', async () => {
    const s = await waiting(config([{ url: hook('old') }]))
    // What such storage looks like: the row waits, and no config names its receiver.
    await runInDurableObject(s.stub, (_i, st) => void st.storage.sql.exec(`DELETE FROM meta WHERE k = 'config'`))
    await evictDurableObject(s.stub)
    world.now += 10 * MIN
    expect(await dueAlarms(s)).toEqual({ ran: 1, nextInMs: null })
    expect(s.sent()).toEqual([])
    expect(await s.outbox()).toMatchObject([{ status: 'dead', lastError: DESTINATION_REMOVED }])
    expect(await s.history()).toEqual([{ integration: 'webhook[0]', delivered: false, failed: DESTINATION_REMOVED }])
  })

  it('under a stored config this release cannot use, waiting notifications are kept, looked at now and then, and sent once it can', async () => {
    const s = await waiting(config([{ url: hook('a') }]))
    const set = (v: string) => runInDurableObject(s.stub, (_i, st) => void st.storage.sql.exec(`UPDATE meta SET v = ? WHERE k = 'config'`, v))
    const good = await runInDurableObject(s.stub, (_i, st) => st.storage.sql.exec(`SELECT v FROM meta WHERE k = 'config'`).one().v as string)
    await set(JSON.stringify({ ...JSON.parse(good), route: { receiver: 'nobody' } }))
    await evictDurableObject(s.stub)
    world.now += 10 * MIN
    expect(await dueAlarms(s)).toEqual({ ran: 1, nextInMs: UNUSABLE_CONFIG_RETRY_MS })
    expect(s.sent()).toEqual([])
    expect(await s.outbox()).toMatchObject([{ status: 'pending', attempts: 1 }])
    // The release that can read it.
    await set(good)
    await evictDurableObject(s.stub)
    s.w.respond = () => 200
    await s.until(world.now + UNUSABLE_CONFIG_RETRY_MS)
    expect(s.sent().map((r) => r.url)).toEqual([hook('a')])
    expect(await s.outbox()).toEqual([])
  })
})
