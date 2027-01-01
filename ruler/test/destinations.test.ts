/**
 * Where a notification goes, and what becomes of one that is still waiting (a receiver that does
 * not answer, a retry to come) when the configuration changes under it.
 *
 * Properties held here:
 *   - whoever the settings name is told what fires, at once and once, in the form they ask for;
 *   - a notification is only ever sent to an address the tenant's settings hold when it is sent;
 *   - one that is given up on leaves the reason in the monitor's history;
 *   - an address stored before the rule for them costs nobody else a notification, and is named;
 *   - a redirect is not followed, and what was answered with one is sent there again after `repeat_interval`, or when the settings change;
 *   - whoever was told that an alert fires is told that it is over, also when its group or its route goes in between;
 *   - the alarm is never armed for a time already past by work it will not do.
 *
 * control's destination under the same changes is in `wiring.test.ts`, against control's real object.
 */
import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test'
import { beforeEach, describe, expect, it } from 'vitest'
import type { AlertUpdateV2 as AlertUpdate, ReceiverSummary, WebhookPayload } from '../contracts-proposal/rules.v2'
import { DESTINATION_REMOVED, END_KEPT_MS, GIVEN_UP, UNUSABLE_CONFIG_RETRY_MS } from '../src/notifier'
import { verifySignature } from '../src/signature'
import { fingerprint } from '../src/util'
import { T0, tenantWorld, world, type Received } from './harness'
import { MIN, newTenant, notifierStub, ok, runNotifierUntil } from './helpers'

const SEC = 1000
const SECRET = 'a-signing-secret-of-this-receiver-0001'
const hook = (name: string) => `https://${name}.example.com/hook`
/** What the history says of a notification that had failed (`waiting`) when its destination was removed, changed, or left out by the routes. */
const [REMOVED, CHANGED, REROUTED] = [DESTINATION_REMOVED, GIVEN_UP.changed, GIVEN_UP.rerouted].map((why) => `HTTP 500; ${why}`) as [string, string, string]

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

/** The same with receivers of these names, each with these addresses; the first is the one the route names, or `to`. */
const named = (receivers: Record<string, string[]>, to = Object.keys(receivers)[0]!, route: Record<string, unknown> = {}) => ({
  ...config([]),
  route: { ...config([]).route, receiver: to, ...route },
  receivers: Object.entries(receivers).map(([name, hooks]) => ({ name, webhook_configs: hooks.map((h) => ({ url: hook(h) })) })),
})

/** Each integration's `problem`, receiver by receiver, as a read shows them. (Part of the answer is `unknown`, which the stub's types make `never`.) */
const problemsOf = async (stub: ReturnType<typeof notifierStub>, tenant: string) =>
  ok((await stub.getConfig(tenant)) as unknown as { status: 'ok'; receivers: ReceiverSummary[] }).receivers.map((r) => [r.name, r.integrations.map((i) => i.problem)])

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
  ok(await stub.ingest(tenant, `${tenant}/0`, [down(world.now)]))
  await runNotifierUntil(stub, tenant, world.now)
  const before = w.received.length
  expect(before).toBeGreaterThan(0)
  /** The stored rows, with the address in full, which no RPC shows. */
  const outbox = () => runInDurableObject(stub, (_i, st) => st.storage.sql.exec(`SELECT status, attempts, url, integration, last_error AS lastError FROM outbox WHERE tenant = ? ORDER BY id`, tenant).toArray())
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

/**
 * Alertmanager 0.29.0 does the same in every row that says so: it was given the first config with a
 * receiver that fails, and then the next one by a reload. The cases are those of an independent review.
 */
describe('settings changed because a receiver does not answer', () => {
  const ops = named({ ops: ['a'] })
  const cases: { name: string; first: unknown; then: unknown[]; told: string; gaveUp: string }[] = [
    { name: 'its receiver gets another name, and the route with it (as Alertmanager)', first: ops, then: [named({ 'on-call': ['a'] })], told: 'a', gaveUp: REROUTED },
    { name: 'another receiver at another address takes its place (as Alertmanager)', first: ops, then: [named({ other: ['b'] })], told: 'b', gaveUp: REMOVED },
    { name: 'the address is taken out and put back half a minute later (as Alertmanager)', first: ops, then: [named({ ops: [] }), ops], told: 'a', gaveUp: REMOVED },
    { name: 'a second address goes beside it, and then the first one out (as Alertmanager)', first: ops, then: [named({ ops: ['a', 'b'] }), named({ ops: ['b'] })], told: 'b', gaveUp: REMOVED },
    { name: 'its address is replaced', first: ops, then: [named({ ops: ['b'] })], told: 'b', gaveUp: CHANGED },
    { name: 'the route goes to another receiver, and both stay', first: named({ ops: ['a'], other: ['b'] }), then: [named({ ops: ['a'], other: ['b'] }, 'other')], told: 'b', gaveUp: REROUTED },
    { name: 'the route goes to another receiver, and groups by something else too', first: ops, then: [named({ other: ['b'] }, 'other', { group_by: ['alertname', 'x'] })], told: 'b', gaveUp: REMOVED },
  ]
  it.each(cases)('$name: whoever is named now is told at once, and once', async ({ first, then, told, gaveUp }) => {
    const s = await waiting(first)
    // The failure is 20 s old and the next try some seconds away: what comes at once comes because of the change.
    await s.until(T0 + 20 * SEC)
    s.w.respond = () => 200
    const from = s.w.received.length
    for (const [i, next] of then.entries()) {
      if (i > 0) world.now += 30 * SEC
      ok(await s.stub.setConfig(s.tenant, next))
    }
    const saved = world.now
    await s.until(T0 + 3 * 60 * MIN)
    expect(s.w.received.slice(from).map((r) => [r.url, r.at])).toEqual([[hook(told), saved]])
    expect(await s.history()).toEqual([{ integration: 'webhook[0]', delivered: false, failed: gaveUp }, { integration: 'webhook[0]', delivered: true, failed: null }])
    expect(ok(await s.stub.health(s.tenant))).toMatchObject({ outboxDepth: 0, deadLetters: 0 })
  })

  it('a second address is told as soon as it is there, and not again when the first one goes', async () => {
    const s = await waiting(ops)
    const from = s.w.received.length
    s.w.respond = (r) => (r.url === hook('a') ? 500 : 200)
    await s.until(T0 + 20 * SEC)
    ok(await s.stub.setConfig(s.tenant, named({ ops: ['a', 'b'] })))
    await s.until(T0 + MIN)
    ok(await s.stub.setConfig(s.tenant, named({ ops: ['b'] })))
    await s.until(T0 + 60 * MIN)
    expect(s.w.received.slice(from).filter((r) => r.url === hook('b')).map((r) => r.at)).toEqual([T0 + 20 * SEC])
    expect(s.w.received.at(-1)!.at).toBeLessThanOrEqual(T0 + MIN)
  })

  /** What a receiver answers that takes only messages of one form. */
  const takes = (fits: (body: any) => boolean) => (r: Received) => (fits(r.body) ? 200 : 400)
  const slack = (channel: string) => ({ ...config([]), receivers: [{ name: 'ops', slack_configs: [{ api_url: hook('slack'), channel }] }] })
  it.each([
    ['the format', config([{ url: hook('a') }]), config([{ url: hook('a'), format: 'json' }]), takes((b) => b.version === 'viz.notification/v1')],
    ['the address and the format', config([{ url: hook('a') }]), config([{ url: hook('b'), format: 'json' }]), (r: Received) => (r.url === hook('b') && (r.body as any).version === 'viz.notification/v1' ? 200 : 400)],
    ['the Slack channel', slack('#alrets'), slack('#alerts'), takes((b) => b.channel === '#alerts')],
    ['how many alerts a message may list', config([{ url: hook('a') }]), config([{ url: hook('a'), max_alerts: 2 }]), takes((b) => b.alerts.length <= 2)],
    ['what it names as its origin', config([{ url: hook('a') }]), { ...config([{ url: hook('a') }]), external_url: 'https://viz.example.com' }, takes((b) => b.externalURL !== '')],
  ] as const)('a receiver that refuses the message as it is: once %s is right, the alerts arrive in that form', async (_what, wrong, right, respond) => {
    const tenant = newTenant('form')
    const stub = notifierStub(tenant)
    const w = tenantWorld(tenant)
    w.respond = respond
    ok(await stub.setConfig(tenant, wrong))
    ok(await stub.ingest(tenant, `${tenant}/0`, ['x', 'y', 'z'].map((instance) => down(T0, 'm_1', { alertname: 'Down', instance }))))
    await runNotifierUntil(stub, tenant, T0 + 2 * MIN)
    const refused = w.received.length
    expect(refused).toBeGreaterThan(5)
    ok(await stub.setConfig(tenant, right))
    await runNotifierUntil(stub, tenant, T0 + 3 * 60 * MIN)
    expect(w.received.slice(refused).map((r) => [r.at, respond(r)])).toEqual([[T0 + 2 * MIN, 200]])
    const entries = ok(await stub.notificationLog(tenant, 'm_1')).entries.flatMap((e) => (e.kind === 'notified' ? [e.failed] : []))
    expect(entries).toEqual([`HTTP 400; ${GIVEN_UP.changed}`, null])
  })
})

describe('a notification still waiting when the configuration changes', () => {
  it('its receiver was removed: it goes at once, the history says why, and nothing more goes to the old address', async () => {
    const s = await waiting(config([{ url: hook('old'), secret: SECRET }]))
    expect(await s.outbox()).toMatchObject([{ status: 'pending', url: hook('old') }])
    ok(await s.stub.setConfig(s.tenant, { route: { receiver: 'other' }, receivers: [{ name: 'other', webhook_configs: [{ url: hook('other') }] }] }))
    // In the same transaction as the change: before any alarm has run.
    expect(await s.outbox()).toEqual([])
    expect(await s.history()).toEqual([{ integration: 'webhook[0]', delivered: false, failed: REMOVED }])
    s.w.respond = () => 200
    await s.until(T0 + 10 * MIN)
    // The alert still fires, and the new receiver has not heard of it.
    expect(s.sent().map((r) => r.url)).toEqual([hook('other')])
  })

  it('its address was replaced: it goes at once, the new address gets a notification of its own, signed with its secret, and the old one nothing more', async () => {
    const s = await waiting(config([{ url: hook('old'), secret: 'the-secret-of-the-old-address-0001' }]))
    ok(await s.stub.setConfig(s.tenant, config([{ url: hook('new'), secret: SECRET }])))
    expect(await s.outbox()).toEqual([])
    s.w.respond = () => 200
    await s.until(T0 + 10 * MIN)
    const [r, ...more] = s.sent()
    expect([r!.url, r!.at, more]).toEqual([hook('new'), T0, []])
    expect(r!.key).not.toBe(s.w.received[0]!.key)
    expect(await verifySignature(SECRET, r!.signature!, r!.key!, r!.raw!, r!.at)).toBe(true)
    expect(await s.history()).toEqual([{ integration: 'webhook[0]', delivered: false, failed: CHANGED }, { integration: 'webhook[0]', delivered: true, failed: null }])
  })

  it('nothing about its destination changed: it stays, with its key, and is tried again at once', async () => {
    const s = await waiting(config([{ url: hook('a') }]))
    await s.until(T0 + 40 * SEC)
    // It has just been tried again, so the next try is at least four seconds away.
    await s.until(ok(await s.stub.health(s.tenant)).alarmAtMs as number)
    world.now += SEC
    const [n, at] = [s.w.received.length, world.now]
    s.w.respond = () => 200
    ok(await s.stub.setConfig(s.tenant, config([{ url: hook('a'), secret: SECRET }], { inhibit_rules: [] })))
    await s.until(T0 + 10 * MIN)
    const [r, ...more] = s.w.received.slice(n)
    expect([r!.at, r!.key, more]).toEqual([at, s.w.received[0]!.key, []])
    // The secret is not part of a notification: it is read when that is sent.
    expect(await verifySignature(SECRET, r!.signature!, r!.key!, r!.raw!, r!.at)).toBe(true)
  })

  it('one of two webhooks was removed: the other, now first in the list, keeps its own notification and gets no second one', async () => {
    const s = await waiting(config([{ url: hook('a') }, { url: hook('b'), secret: SECRET }]))
    const keyOf = (url: string) => s.w.received.find((r) => r.url === url)!.key
    const [a, b] = [keyOf(hook('a')), keyOf(hook('b'))]
    ok(await s.stub.setConfig(s.tenant, config([{ url: hook('b'), secret: SECRET }])))
    expect(await s.outbox()).toMatchObject([{ status: 'pending', url: hook('b'), integration: 'webhook[0]' }])
    s.w.respond = () => 200
    await s.until(T0 + 10 * MIN)
    expect(s.sent().map((r) => [r.url, r.key])).toEqual([[hook('b'), b]])
    expect(a).not.toBe(b)
    expect(await verifySignature(SECRET, s.sent()[0]!.signature!, s.sent()[0]!.key!, s.sent()[0]!.raw!, s.sent()[0]!.at)).toBe(true)
    // The history keeps the names the two had when they were decided.
    expect(await s.history()).toEqual([{ integration: 'webhook[0]', delivered: false, failed: REMOVED }, { integration: 'webhook[1]', delivered: true, failed: null }])
  })

  it('while a request is out: what that request brings does not undo the change, and the rows behind it are not sent to the old address', async () => {
    const other = { route: { receiver: 'other' }, receivers: [{ name: 'other' }] }
    let saved = 0
    // The first retry is out (to a) when both destinations go; it then fails, or is refused.
    for (const status of [503, 404]) {
      const s = await waiting(config([{ url: hook('a') }, { url: hook('b') }]))
      // Their pauses are drawn; the second is to be the longer one, or both requests are out.
      await runInDurableObject(s.stub, (_i, st) => void st.storage.sql.exec(`UPDATE outbox SET next_attempt_at = next_attempt_at + 2000 WHERE id = (SELECT MAX(id) FROM outbox)`))
      s.w.respond = async () => {
        await saveMeanwhile(s.tenant, other)
        saved++
        return status
      }
      saved = 0
      await s.until(world.now + 10 * MIN)
      expect([saved, s.sent().length]).toEqual([1, 1])
      expect(await s.outbox()).toEqual([])
      expect((await s.history()).map((e) => e.failed)).toEqual([REMOVED, REMOVED])
    }
    // Accepted by the receiver after all: that is what the history says.
    const u = await waiting(config([{ url: hook('a') }]))
    u.w.respond = async () => {
      await saveMeanwhile(u.tenant, other)
      saved++
      return 200
    }
    await u.until(world.now + 10 * MIN)
    expect([saved, u.sent().length]).toEqual([2, 1])
    expect(await u.outbox()).toEqual([])
    expect(await u.history()).toEqual([{ integration: 'webhook[0]', delivered: true, failed: null }])
  })

  it('while a request is out: what waits behind it for the same address is not sent there any more', async () => {
    const s = await waiting(config([{ url: hook('a') }]))
    ok(await s.stub.ingest(s.tenant, `${s.tenant}/0`, [down(world.now, 'm_2', { alertname: 'DownToo' })]))
    await s.until(world.now + SEC)
    expect(await s.outbox()).toHaveLength(2)
    const before = s.sent().length
    s.w.respond = async () => {
      await saveMeanwhile(s.tenant, { route: { receiver: 'other' }, receivers: [{ name: 'other' }] })
      return 200
    }
    // Both are due by now, so one pass has them.
    world.now += 10 * MIN
    await runDurableObjectAlarm(s.stub)
    expect(s.sent().length - before).toBe(1)
    expect(await s.outbox()).toEqual([])
    expect([...(await s.history('m_1')), ...(await s.history('m_2'))].map((e) => e.failed).sort()).toEqual([REMOVED, null])
  })

  it('a failure of the old address does not count against the new one', async () => {
    const s = await waiting(config([{ url: hook('old') }]))
    s.w.respond = async (r) => {
      if (r.url !== hook('old')) return 200
      await saveMeanwhile(s.tenant, config([{ url: hook('new') }]))
      return 404 // a refusal, by the old address
    }
    await s.until(T0 + 10 * MIN)
    expect(s.sent().map((r) => r.url)).toEqual([hook('old'), hook('new')])
    expect(await s.outbox()).toEqual([])
    expect(await s.history()).toEqual([{ integration: 'webhook[0]', delivered: false, failed: CHANGED }, { integration: 'webhook[0]', delivered: true, failed: null }])
  })

  it('the old address accepts a request that was out: the history says so, and the new one is told all the same', async () => {
    const s = await waiting(config([{ url: hook('old') }]))
    s.w.respond = async (r) => {
      if (r.url === hook('old')) await saveMeanwhile(s.tenant, config([{ url: hook('new') }]))
      return 200
    }
    await s.until(T0 + 10 * MIN)
    expect(s.sent().map((r) => r.url)).toEqual([hook('old'), hook('new')])
    expect((await s.history()).map((e) => [e.delivered, e.failed])).toEqual([[true, null], [true, null]])
  })
})

describe('an address stored before the rule for them (contracts/webhook.ts)', () => {
  /** A tenant whose storage holds what an earlier release accepted, written past `setConfig`. */
  async function stored(key: 'config' | 'control_target', value: unknown) {
    const tenant = newTenant('old')
    const stub = notifierStub(tenant)
    ok(await stub.health(tenant))
    await runInDurableObject(stub, (_i, st) => void st.storage.sql.exec(`INSERT INTO meta (tenant, k, v) VALUES (?, ?, ?)`, tenant, key, JSON.stringify(value)))
    await evictDurableObject(stub)
    ok(await stub.ingest(tenant, `${tenant}/0`, [down(T0)]))
    await runNotifierUntil(stub, tenant, T0 + 10 * MIN)
    const history = ok(await stub.notificationLog(tenant, 'm_1')).entries.filter((e) => e.kind === 'notified').map((e) => ({ integration: e.integration, delivered: e.deliveredAt !== null, failed: e.failed }))
    return { tenant, stub, w: tenantWorld(tenant), history }
  }
  const OLD = config([{ url: 'http://plain.example.com/hook' }, { url: 'https://10.0.0.1/hook' }, { url: hook('fine') }, { url: 'https://user:pass@named.example.com/hook' }])

  it('the config keeps working: what may be reached is sent to, what cannot be fails at once with the reason, and the receiver says what is wrong', async () => {
    const s = await stored('config', OLD)
    expect(s.w.received.map((r) => r.url)).toEqual(['http://plain.example.com/hook', hook('fine'), 'https://user:pass@named.example.com/hook'])
    const why = 'the address must name a public host, not an IP address; give this receiver another one'
    expect(s.history).toEqual([
      { integration: 'webhook[0]', delivered: true, failed: null },
      { integration: 'webhook[1]', delivered: false, failed: why },
      { integration: 'webhook[2]', delivered: true, failed: null },
      { integration: 'webhook[3]', delivered: true, failed: null },
    ])
    // One row says so, however many ticks pass, and no alarm comes for it. (The one that is armed is for the repeat.)
    expect(ok(await s.stub.health(s.tenant))).toMatchObject({ outboxDepth: 0, deadLetters: 1, alarmAtMs: T0 + 240 * MIN })
    expect(await problemsOf(s.stub, s.tenant)).toEqual([['ops', [
      'the address must be https: over http, anyone on the way can read and change what is sent. It is still used, but no change of the notifier config can be saved until it is replaced',
      'the address must name a public host, not an IP address. Nothing can arrive there, so every notification for it fails',
      null,
      'the address must not hold a user name or a password. It is still used, but no change of the notifier config can be saved until it is replaced',
    ]], ['viz:default', []]])
  })

  it('saved again it is held to the rule: each address is refused with its path and what to do, and the stored config stays', async () => {
    const s = await stored('config', OLD)
    const r = await s.stub.setConfig(s.tenant, OLD)
    expect(r).toMatchObject({ status: 'invalid' })
    if (r.status !== 'invalid') return
    expect(r.errors.map((e) => [e.path, e.message])).toEqual([
      ['receivers[0].webhook_configs[0].url', 'must be https: over http, anyone on the way can read and change what is sent'],
      ['receivers[0].webhook_configs[1].url', 'must name a public host, not an IP address'],
      ['receivers[0].webhook_configs[3].url', 'must not hold a user name or a password'],
    ])
    for (const e of r.errors) expect(e.fix).not.toBe('')
    ok(await s.stub.ingest(s.tenant, `${s.tenant}/0`, [down(world.now, 'm_1', { alertname: 'Later' })]))
    const n = s.w.received.length
    await runNotifierUntil(s.stub, s.tenant, world.now + 10 * MIN)
    expect(s.w.received.slice(n).map((x) => x.url)).toContain(hook('fine'))
  })

  it('the destination set in control is held to it too', async () => {
    const s = await stored('control_target', { version: 1, target: { url: 'https://localhost/hook', format: 'json', sendResolved: true, secret: null } })
    expect(s.w.received).toEqual([])
    expect(s.history).toEqual([{ integration: 'webhook[0]', delivered: false, failed: 'the address must name a public host: ".localhost" is reserved or private; give this receiver another one' }])
    expect(await problemsOf(s.stub, s.tenant)).toEqual([['viz:default', [expect.stringContaining('Nothing can arrive there')]]])
  })
})

describe('a receiver that redirects', () => {
  it('is not followed, whatever the kind of redirect: the notification counts as failed at once, and the history says what to do without quoting where it points', async () => {
    for (const status of [301, 302, 303, 307, 308]) {
      const s = await waiting(config([{ url: hook('moved'), secret: SECRET }]))
      s.w.respond = (r) => (r.url === hook('moved') ? { status, location: `https://elsewhere.example.com/T0K3N-${status}` } : 200)
      await s.until(world.now + SEC)
      const why = `HTTP ${status}: the receiver points to another address, and viz does not follow; save the address it points to`
      expect(await s.history()).toEqual([{ integration: 'webhook[0]', delivered: false, failed: why }])
      await s.until(world.now + 30 * SEC)
      expect(await s.outbox()).toMatchObject([{ status: 'dead', lastError: why }])
      expect(new Set(s.sent().map((r) => r.url)), String(status)).toEqual(new Set([hook('moved')]))
    }
  })
})

describe('a receiver that does its work and then redirects to the result', () => {
  const start = async () => {
    const tenant = newTenant('dest')
    const [stub, w] = [notifierStub(tenant), tenantWorld(tenant)]
    w.respond = () => ({ status: 302, location: 'https://elsewhere.example.com/result' })
    ok(await stub.setConfig(tenant, config([{ url: hook('script') }])))
    const ingest = async (...updates: AlertUpdate[]) => ok(await stub.ingest(tenant, `${tenant}/0`, updates))
    const until = (at: number) => runNotifierUntil(stub, tenant, at)
    const heard = () => w.received.map((r) => [(r.at - T0) / MIN, (r.body as WebhookPayload).status, (r.body as WebhookPayload).alerts.map((a) => a.labels.instance).join('+')])
    return { tenant, stub, w, ingest, until, heard }
  }
  const at = (instance: string, now: number, status: 'firing' | 'resolved' = 'firing'): AlertUpdate => ({ ...down(now, 'm_1', { alertname: 'Down', instance }), status, endsAt: status === 'resolved' ? now : null })

  it('gets the beginning and what is new at once, each again after `repeat_interval`, the end for a day, and nothing is left then', async () => {
    const s = await start()
    await s.ingest(at('a', T0))
    await s.until(T0 + 7 * 60 * MIN)
    expect(s.heard()).toEqual([[0, 'firing', 'a'], [240, 'firing', 'a']])
    expect(ok(await s.stub.describe(s.tenant, [{ ref: 'm', labels: {}, fingerprints: [at('a', T0).fingerprint] }])).results[0]!.alerts[0]).toMatchObject({ lastNotifiedAt: null, lastFailure: { reason: expect.stringMatching(/^HTTP 302: the receiver points to another address/), nextAttemptAt: T0 + 8 * 60 * MIN } })
    await s.ingest(at('b', world.now))
    await s.until(T0 + 9 * 60 * MIN)
    await s.ingest(at('a', world.now, 'resolved'), at('b', world.now, 'resolved'))
    const over = world.now
    await s.until(T0 + 40 * 60 * MIN)
    const heard = s.heard().map(([, ...what]) => what.join(' '))
    expect([heard.slice(0, 3), [...new Set(heard.slice(3))], heard.length]).toEqual([['firing a', 'firing a', 'firing a+b'], ['resolved a+b'], 3 + 7])
    expect(s.w.received.at(-1)!.at).toBeLessThanOrEqual(over + END_KEPT_MS)
    // Whoever tells copies apart by their key does so.
    expect(new Set(s.w.received.map((r) => r.key)).size).toBe(3)
    expect(ok(await s.stub.health(s.tenant))).toMatchObject({ alerts: { firing: 0, resolved: 0 }, outboxDepth: 0, deadLetters: 0, alarmAtMs: null })
  })

  it('is sent it again when the settings change, whatever changed in them, and an eviction changes nothing', async () => {
    const s = await start()
    await s.ingest(at('a', T0))
    await s.until(T0 + 60 * MIN)
    await evictDurableObject(s.stub)
    await s.until(T0 + 120 * MIN)
    expect(s.heard()).toHaveLength(1)
    s.w.respond = () => 200
    ok(await s.stub.setConfig(s.tenant, config([{ url: hook('script') }], { delivery: { max_attempts: 5 } })))
    await s.until(T0 + 180 * MIN)
    expect(s.heard()).toEqual([[0, 'firing', 'a'], [120, 'firing', 'a']])
  })
})

describe('a receiver that redirects for a while', () => {
  const HOUR = 60 * MIN
  const run = async (answer: (at: number, n: number) => number, route: Record<string, unknown> = {}) => {
    const tenant = newTenant('dest')
    const [stub, w] = [notifierStub(tenant), tenantWorld(tenant)]
    w.respond = (r, n) => answer(r.at - T0, n)
    ok(await stub.setConfig(tenant, { ...config([{ url: hook('ops') }]), route: { ...config([]).route, ...route } }))
    ok(await stub.ingest(tenant, `${tenant}/0`, [down(T0)]))
    const heard = () => w.received.map((r) => [(r.at - T0) / HOUR, (r.body as WebhookPayload).status])
    return { tenant, stub, w, heard, until: (h: number) => runNotifierUntil(stub, tenant, T0 + h * HOUR), over: async () => ok(await stub.ingest(tenant, `${tenant}/0`, [{ ...down(world.now), status: 'resolved', endsAt: world.now }])) }
  }

  it('is told after `repeat_interval`, and then as often as anybody', async () => {
    const s = await run((at) => (at < 2 * MIN ? 302 : 200))
    await s.until(3)
    await evictDurableObject(s.stub)
    await s.until(17)
    expect(s.heard()).toEqual([0, 4, 8, 12, 16].map((h) => [h, 'firing']))
    // The first two are one notification; the others are repeats of their own.
    expect(new Set(s.w.received.map((r) => r.key)).size).toBe(4)
  })

  it('a repeat that meets a redirect does not end the repeats', async () => {
    const s = await run((_at, n) => (n === 1 ? 302 : 200))
    await s.until(13)
    expect(s.heard()).toEqual([0, 4, 8, 12].map((h) => [h, 'firing']))
  })

  it('hears of an end that met one, however often alerts are repeated, but not of one that is over for a day', async () => {
    for (const repeat_interval of ['1m', '7d']) {
      world.now = T0
      const s = await run((at) => (at >= 30 * MIN && at < HOUR ? 302 : 200), { repeat_interval })
      await s.until(0.5)
      const n = s.w.received.length
      await s.over()
      await s.until(48)
      expect(s.heard().slice(n), repeat_interval).toEqual([[expect.closeTo(0.5, 1), 'resolved'], [expect.closeTo(4.5, 1), 'resolved']])
      expect(ok(await s.stub.health(s.tenant))).toMatchObject({ alerts: { resolved: 0 }, outboxDepth: 0, deadLetters: 0, alarmAtMs: null })
    }
  })

  it('hears of an end within four hours when the message tells of a firing alert too, however long `repeat_interval` is', async () => {
    const other = (): AlertUpdate => down(world.now, 'm_1', { alertname: 'Other' })
    for (const [repeat_interval, h] of [['1h', 1], ['25h', 4], ['7d', 4]] as const) {
      world.now = T0
      const s = await run((at) => (at >= 30 * MIN && at < HOUR ? 302 : 200), { repeat_interval, group_by: ['zone'] })
      ok(await s.stub.ingest(s.tenant, `${s.tenant}/0`, [other()]))
      await s.until(0.5)
      const n = s.w.received.length
      await s.over()
      await s.until(30)
      const ends = s.w.received.slice(n).filter((r) => (r.body as WebhookPayload).alerts.some((a) => a.status === 'resolved')).map((r) => (r.at - T0) / HOUR)
      expect(ends, repeat_interval).toEqual([expect.closeTo(0.5, 1), expect.closeTo(0.5 + h, 1)])
    }
  })

  it('is not sent it again while somebody has acknowledged the alert', async () => {
    const s = await run(() => 302)
    await s.until(1)
    ok(await s.stub.acknowledge(s.tenant, [down(T0).fingerprint], 'x'))
    await s.until(9)
    expect(s.heard()).toHaveLength(1)
    ok(await s.stub.unacknowledge(s.tenant, [down(T0).fingerprint], 'x'))
    await s.until(10)
    expect(s.heard()).toHaveLength(2)
  })

  it('a redirect, and then a receiver that is down: tried again as any other', async () => {
    const s = await run((at) => (at < MIN ? 302 : at < 5 * HOUR ? 503 : 200))
    await s.until(6)
    const times = s.w.received.map((r) => (r.at - T0) / HOUR)
    expect(times.slice(0, 2)).toEqual([0, 4])
    expect(times.length).toBeGreaterThan(10)
    expect(times.at(-1)).toBeLessThan(5 + 2 / 60)
  })
})

describe('the end of an alert, when groups or routes change', () => {
  const fires = (alertname: string, zone = 'z') => down(world.now, 'm_1', { alertname, zone })
  const over = (alertname: string, zone = 'z'): AlertUpdate => ({ ...fires(alertname, zone), status: 'resolved', endsAt: world.now })
  const by = (group_by: string[], hooks = ['a']) => named({ ops: hooks }, 'ops', { group_by })
  const start = async (cfg: unknown) => {
    const tenant = newTenant('dest')
    const [stub, w] = [notifierStub(tenant), tenantWorld(tenant)]
    ok(await stub.setConfig(tenant, cfg))
    const says = (r: Received) => `${r.url === hook('a') ? 'a' : 'b'}: ${(r.body as WebhookPayload).alerts.map((x) => `${x.status} ${x.labels.alertname}`).sort().join(', ')}`
    return {
      tenant, stub, w,
      ingest: async (...u: AlertUpdate[]) => ok(await stub.ingest(tenant, `${tenant}/0`, u)),
      save: async (next: unknown) => ok(await stub.setConfig(tenant, next)),
      until: (sec: number) => runNotifierUntil(stub, tenant, T0 + sec * SEC),
      heard: (from = 0) => w.received.slice(from).map(says),
    }
  }

  it('it fell between two ticks of a group that goes: whoever heard the beginning hears it at once, and only that; what fires is told by the new group', async () => {
    const s = await start(by(['zone']))
    await s.ingest(fires('Down'), fires('Slow'))
    await s.until(30)
    await s.ingest(over('Down'))
    // Nobody ever heard of this one.
    await s.ingest(fires('Late', 'y'))
    await s.ingest(over('Late', 'y'))
    await s.until(36)
    await s.save(by(['alertname']))
    await s.until(30 * 3600)
    expect(s.heard().slice(0, 3).sort()).toEqual(['a: firing Down, firing Slow', 'a: firing Slow', 'a: resolved Down'])
    expect([...new Set(s.heard().slice(3))]).toEqual(['a: firing Slow'])
    expect(s.w.received[1]!.at - T0).toBe(36 * SEC)
  })

  it('the route goes to another receiver between two ticks: the first is told the end, the other what fires', async () => {
    const two = (to: string) => named({ ops: ['a'], other: ['b'] }, to, { group_by: ['zone'] })
    const s = await start(two('ops'))
    await s.ingest(fires('Down'), fires('Slow'))
    await s.until(30)
    await s.ingest(over('Down'))
    await s.save(two('other'))
    await s.until(3600)
    expect(s.heard(1).filter((x) => x.startsWith('a'))).toEqual(['a: resolved Down'])
    expect(s.heard().at(-1)).toMatch(/^b: firing Slow/)
  })

  it('a request that says that it fires is out when the groups change, and is not answered: its end is told all the same', async () => {
    const s = await start(by(['zone']))
    s.w.respond = async (_r, n) => {
      if (n > 0) return 200
      const stub = notifierStub(s.tenant)
      world.now += SEC
      ok(await stub.ingest(s.tenant, `${s.tenant}/0`, [over('Down')]))
      ok(await stub.setConfig(s.tenant, by(['alertname'])))
      return 'timeout'
    }
    await s.ingest(fires('Down'))
    await s.until(3600)
    expect(s.heard()).toEqual(['a: firing Down', 'a: resolved Down'])
  })

  it('an end that waits is not told once the alert fires again, whether that comes before the change or after it', async () => {
    for (const before of [false, true]) {
      world.now = T0
      const s = await start(by(['zone']))
      await s.ingest(fires('Down'))
      await s.until(30)
      s.w.respond = () => 503
      await s.ingest(over('Down'))
      await s.until(62)
      if (before) await s.ingest(fires('Down'))
      await s.save(by(['alertname']))
      world.now += SEC
      if (!before) await s.ingest(fires('Down'))
      await s.until(64)
      s.w.respond = () => 200
      const n = s.w.received.length
      await s.until(3600)
      expect(s.heard(n), String(before)).toEqual(['a: firing Down'])
      expect(ok(await s.stub.notificationLog(s.tenant, 'm_1')).entries.flatMap((e) => (e.kind === 'notified' ? [e.failed] : []))).toContain(`HTTP 503; ${GIVEN_UP.again}`)
    }
  })

  it('two ends wait in one message and one of the alerts fires again: the message goes, so nobody hears that this one is over', async () => {
    const s = await start(by(['zone']))
    await s.ingest(fires('Down'), fires('Slow'))
    await s.until(30)
    s.w.respond = () => 503
    await s.ingest(over('Down'), over('Slow'))
    await s.until(62)
    await s.save(by(['alertname']))
    world.now += SEC
    await s.ingest(fires('Down'))
    await s.until(64)
    s.w.respond = () => 200
    const n = s.w.received.length
    await s.until(3600)
    expect(s.heard(n)).toEqual(['a: firing Down'])
  })

  it('it comes in the millisecond of a tick that is decided, and the message then has to wait: told after the beginning', async () => {
    const s = await start(by(['zone']))
    let end = true
    s.w.respond = async () => {
      if (!end) return 200
      end = false
      ok(await notifierStub(s.tenant).ingest(s.tenant, `${s.tenant}/0`, [over('Down')]))
      return 503
    }
    await s.ingest(fires('Down'))
    await s.until(3600)
    expect(s.heard()).toEqual(['a: firing Down', 'a: firing Down', 'a: resolved Down'])
  })
})

describe('a route is the same one wherever it stands in its list', () => {
  const route = (alertname: string, receiver: string, more: Record<string, unknown> = {}) => ({ receiver, match: { alertname }, ...more })
  const none = { receiver: 'b', match: { alertname: 'Nothing' } }
  const tree = (...routes: Record<string, unknown>[]) => named({ ops: ['ops'], a: ['a'], b: ['b'] }, 'ops', { routes })
  const over = (alertname: string): AlertUpdate => ({ ...down(world.now, 'm_1', { alertname }), status: 'resolved', endsAt: world.now })
  const start = async (cfg: unknown, ...names: string[]) => {
    const tenant = newTenant('dest')
    const [stub, w] = [notifierStub(tenant), tenantWorld(tenant)]
    ok(await stub.setConfig(tenant, cfg))
    const s = {
      stub, w,
      ingest: async (...u: AlertUpdate[]) => ok(await stub.ingest(tenant, `${tenant}/0`, u)),
      save: async (next: unknown) => ok(await stub.setConfig(tenant, next)),
      until: (sec: number) => runNotifierUntil(stub, tenant, T0 + sec * SEC),
      said: () => w.received.map((r) => `${new URL(r.url).hostname.split('.')[0]}: ${(r.body as WebhookPayload).alerts.map((x) => `${x.status} ${x.labels.alertname}`).sort().join(', ')}`),
      names: () => w.received.map((r) => (r.body as WebhookPayload).groupKey),
      sql: (q: string) => runInDurableObject(stub, (_i, st) => st.storage.sql.exec(q).toArray()),
      keys: async () => (await s.sql(`SELECT gkey FROM agg_group ORDER BY gkey`)).map((x) => x.gkey),
    }
    await s.ingest(...names.map((alertname) => down(world.now, 'm_1', { alertname })))
    await s.until(0)
    return s
  }

  it('another one in front of it, and gone again: nobody is told anything for it, and the end comes under the name that the beginning had', async () => {
    const s = await start(tree(route('One', 'a'), route('Two', 'b')), 'One', 'Two', 'Three')
    const first = ['a: firing One', 'b: firing Two', 'ops: firing Three']
    expect(s.said().sort()).toEqual(first)
    await s.until(30)
    await s.save(tree(none, route('One', 'a'), route('Two', 'b')))
    // Under the keys that an earlier release would look for.
    expect(await s.keys()).toEqual(['{}/{alertname="One"}/1:{alertname="One"}', '{}/{alertname="Two"}/2:{alertname="Two"}', '{}:{alertname="Three"}'])
    await evictDurableObject(s.stub)
    await s.until(200)
    await s.save(tree(route('Two', 'b'), route('One', 'a')))
    await s.until(400)
    await s.save(tree(route('One', 'a'), route('Two', 'b')))
    await s.until(600)
    expect(s.said().sort()).toEqual(first)
    await s.ingest(over('One'))
    await s.until(700)
    expect(s.said().slice(3)).toEqual(['a: resolved One'])
    expect(s.names()[3]).toBe('{}/{alertname="One"}:{alertname="One"}')
    expect(s.names()).toContain(s.names()[3])
    // The repeat is where it was.
    await s.until(4 * 3600 + 60)
    expect(s.said().slice(4).sort()).toEqual(['b: firing Two', 'ops: firing Three'])
    expect(s.w.received.slice(4).map((r) => r.at - T0)).toEqual([4 * 3600 * SEC, 4 * 3600 * SEC])
  })

  it('so is one under it, and what waits for its destination goes along', async () => {
    const s = await start(tree({ receiver: 'a', match: { zone: 'z' }, routes: [] }))
    const inner = (...routes: Record<string, unknown>[]) => tree(none, { receiver: 'a', match_re: { alertname: 'O.*' }, routes })
    await s.save(inner(route('One', 'b')))
    s.w.respond = () => 503
    await s.ingest(down(world.now, 'm_1', { alertname: 'One' }))
    await s.until(0)
    await s.save(tree({ receiver: 'a', match_re: { alertname: 'O.*' }, routes: [none, route('One', 'b')] }))
    expect(await s.sql(`SELECT gkey FROM outbox`)).toEqual([{ gkey: '{}/{alertname=~"O.*"}/0/{alertname="One"}/1:{alertname="One"}' }])
    const before = s.w.received.length
    s.w.respond = () => 200
    await s.until(600)
    expect(s.w.received).toHaveLength(before + 1)
    expect(new Set(s.said())).toEqual(new Set(['b: firing One']))
    // One notification, tried until it was taken: no other took its place.
    expect(new Set(s.w.received.map((r) => `${r.key} ${r.raw}`)).size).toBe(1)
    expect(await s.sql(`SELECT id FROM outbox`)).toEqual([])
    expect(await s.keys()).toEqual(['{}/{alertname=~"O.*"}/0/{alertname="One"}/1:{alertname="One"}'])
  })

  it('of two with the same matchers each keeps its own: the first goes, and its destination hears the end that it was owed', async () => {
    const [x, y] = [route('One', 'a', { continue: true }), route('One', 'b', { continue: true })]
    const s = await start(tree(x, y), 'One')
    expect(s.said().sort()).toEqual(['a: firing One', 'b: firing One'])
    expect(s.names().sort()).toEqual(['{}/{alertname="One"}/1:{alertname="One"}', '{}/{alertname="One"}:{alertname="One"}'])
    await s.save(tree(y, x))
    await s.until(120)
    expect(s.said()).toHaveLength(2)
    await s.save(tree(x, y))
    await s.until(150)
    await s.ingest(over('One'))
    await s.save(tree(y))
    await s.until(300)
    expect(s.said().slice(2).sort()).toEqual(['a: resolved One', 'b: resolved One'])
    expect(await s.sql(`SELECT gkey FROM outbox UNION SELECT gkey FROM agg_group`)).toEqual([])
  })

  it('a group that an earlier release began keeps the name that its destinations know', async () => {
    const s = await start(tree(none, route('One', 'a')), 'One')
    await s.sql(`UPDATE agg_group SET body = json_remove(body, '$.name')`)
    await evictDurableObject(s.stub)
    await s.save(tree(none, none, route('One', 'a')))
    await s.save(tree(route('One', 'a')))
    await s.ingest(over('One'))
    await s.until(300)
    expect(s.said()).toEqual(['a: firing One', 'a: resolved One'])
    expect(s.names()[1]).toBe('{}/{alertname="One"}/1:{alertname="One"}')
  })
})

describe('a notification an earlier release left waiting', () => {
  it('its address was replaced since: the new one gets a notification of its own', async () => {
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
    expect(await s.history()).toEqual([{ integration: 'webhook[0]', delivered: false, failed: CHANGED }, { integration: 'webhook[0]', delivered: true, failed: null }])
  })

  it('its receiver was given another name since: the group belongs to that one, and an unrelated change tells nobody again', async () => {
    const onCall = (more: Record<string, string[]> = {}) => named({ 'on-call': ['a'], ...more })
    const s = await waiting(onCall())
    // That release kept the name the receiver had when the group began.
    const rename = () => runInDurableObject(s.stub, (_i, st) => void st.storage.sql.exec(`UPDATE agg_group SET body = json_set(body, '$.receiver', 'ops')`))
    await rename()
    await evictDurableObject(s.stub)
    s.w.respond = () => 200
    await s.until(T0 + 10 * MIN)
    expect(s.sent().map((r) => r.url)).toEqual([hook('a')])
    await rename()
    await evictDurableObject(s.stub)
    ok(await s.stub.setConfig(s.tenant, onCall({ other: ['b'] })))
    await s.until(T0 + 60 * MIN)
    expect(s.sent()).toHaveLength(1)
  })
})

describe('the alarm is armed only for work it will do', () => {
  it('rows an earlier release left waiting without a destination go, and leave the reason in the history', async () => {
    const s = await waiting(config([{ url: hook('old') }]))
    // What such storage looks like: the row waits, and no config names its receiver.
    await runInDurableObject(s.stub, (_i, st) => void st.storage.sql.exec(`DELETE FROM meta WHERE k = 'config'`))
    await evictDurableObject(s.stub)
    // The alert is not new any more, so nobody asks control each minute whether there is a destination.
    world.now += 61 * MIN
    expect(await dueAlarms(s)).toEqual({ ran: 1, nextInMs: null })
    expect(s.sent()).toEqual([])
    expect(await s.outbox()).toEqual([])
    expect(await s.history()).toEqual([{ integration: 'webhook[0]', delivered: false, failed: REMOVED }])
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

  it('an alert that comes under such a config is told once it can be', async () => {
    const s = await waiting(config([{ url: hook('a') }]))
    s.w.respond = () => 200
    await s.until(world.now + 10 * MIN)
    expect(await s.outbox()).toEqual([])
    const before = s.sent().length
    const set = (v: string) => runInDurableObject(s.stub, (_i, st) => void st.storage.sql.exec(`UPDATE meta SET v = ? WHERE k = 'config'`, v))
    const good = await runInDurableObject(s.stub, (_i, st) => st.storage.sql.exec(`SELECT v FROM meta WHERE k = 'config'`).one().v as string)
    await set(JSON.stringify({ ...JSON.parse(good), route: { receiver: 'nobody' } }))
    await evictDurableObject(s.stub)
    ok(await s.stub.ingest(s.tenant, `${s.tenant}/0`, [down(world.now, 'm_2', { alertname: 'Late' })]))
    await s.until(world.now + 40 * MIN)
    expect(s.sent()).toHaveLength(before)
    await set(good)
    await evictDurableObject(s.stub)
    await s.until(world.now + UNUSABLE_CONFIG_RETRY_MS)
    expect(s.sent().slice(before).map((r) => (r.body as WebhookPayload).alerts.map((a) => a.labels.alertname))).toEqual([['Late']])
  })

  it('a batch whose call ended after it was stored and before the alarm was set: handed over again, it sets the alarm', async () => {
    const tenant = newTenant('dest')
    const stub = notifierStub(tenant)
    ok(await stub.setConfig(tenant, config([{ url: hook('a') }])))
    const batch = [down(T0)]
    await runInDurableObject(stub, (o) => {
      ;(o as unknown as { rearm: () => Promise<void> }).rearm = async () => { throw new Error('the object stopped') }
    })
    await expect(runInDurableObject(stub, (o) => o.ingest(tenant, `${tenant}/0`, batch))).rejects.toThrow('the object stopped')
    await evictDurableObject(stub)
    expect(ok(await stub.health(tenant))).toMatchObject({ alerts: { firing: 1 }, alarmAtMs: null })
    expect(await stub.ingest(tenant, `${tenant}/0`, batch)).toEqual({ status: 'ok', applied: 0 })
    await runNotifierUntil(stub, tenant, T0)
    expect(tenantWorld(tenant).received).toHaveLength(1)
  })

  it('one that cannot work out when to come back comes back all the same', async () => {
    const s = await waiting(config([{ url: hook('a') }]))
    s.w.respond = () => 200
    const broken = (on: boolean) => runInDurableObject(s.stub, (o) => {
      const it = o as unknown as { rearm?: () => Promise<void> }
      if (on) it.rearm = async () => { throw new Error('a storage error') }
      else delete it.rearm
    })
    await broken(true)
    world.now += MIN
    await runDurableObjectAlarm(s.stub).catch(() => {})
    await broken(false)
    const next = ok(await s.stub.health(s.tenant)).alarmAtMs!
    expect(next).toBeGreaterThan(world.now)
    expect(next).toBeLessThanOrEqual(world.now + SEC)
    await s.until(world.now + MIN)
    expect(s.sent()).toHaveLength(1)
  })
})
