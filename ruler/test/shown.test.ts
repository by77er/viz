/**
 * What a read shows of the notifier's config, and what becomes of it when it is sent back.
 *
 * Properties held here:
 *   - no answer holds a webhook's path, query or secret, or the value of a field viz does not use;
 *   - whoever may write the config can tell its destinations apart;
 *   - what was shown can be sent back, moved around and renamed: each address and secret stays with
 *     its entry, and a shown form that stands for no stored address is refused, never guessed at;
 *   - a dry run answers what the save would.
 */
import { evictDurableObject, runInDurableObject } from 'cloudflare:test'
import fc from 'fast-check'
import { beforeEach, describe, expect, it } from 'vitest'
import type { AlertUpdateV2 as AlertUpdate } from '../contracts-proposal/rules.v2'
import { keepSecrets, redactConfig } from '../src/amconfig'
import { verifySignature } from '../src/signature'
import { fingerprint } from '../src/util'
import { ALL_SCOPES, apiKey, call } from './api'
import { T0, tenantWorld, world } from './harness'
import { MIN, newTenant, notifierStub, ok, runNotifierUntil } from './helpers'

const NOTIFIER = '/api/v1/monitors/notifier'
/** Three addresses on one host, told apart only by what may not be shown. */
const A = 'https://hooks.example.com/services/T0K3N-of-a'
const B = 'https://hooks.example.com/services/T0K3N-of-b'
const C = 'https://hooks.example.com:8443/hook?key=T0K3N-of-c'
const SLACK = 'https://hooks.slack.example.com/services/T0K3N-of-slack'
const SECRET_A = 'T0K3N-signing-secret-of-a'
const SECRET_B = 'T0K3N-signing-secret-of-b'
const SHOWN = /^https:\/\/hooks\.example\.com\/…#[0-9a-f]{8}…$/

const route = { receiver: 'ops', group_by: ['alertname'], group_wait: '0s', group_interval: '1m', repeat_interval: '4h' }
const CONFIG = {
  route,
  receivers: [
    { name: 'ops', webhook_configs: [{ url: A, secret: SECRET_A }, { url: B, secret: SECRET_B, format: 'json' }, { url: C }], slack_configs: [{ api_url: SLACK, channel: '#ops' }] },
    { name: 'audit', webhook_configs: [{ url: B }] },
  ],
}

beforeEach(() => {
  world.now = T0
})

/** Requests to different addresses go out side by side, so only the order within one address says something. */
const byUrl = (sent: string[][]): string[][] => [...sent].sort(([a], [b]) => (a! < b! ? -1 : a! > b! ? 1 : 0))

async function saved(config: unknown = CONFIG) {
  const tenant = newTenant('shown')
  const [writer, reader] = [await apiKey(tenant), await apiKey(tenant, ['monitors:read'])]
  const put = (body: unknown, query = '') => call(writer.auth, 'PUT', `${NOTIFIER}${query}`, body)
  expect((await put(config)).status).toBe(200)
  const read = async () => (await call(reader.auth, 'GET', NOTIFIER)).json
  const stub = notifierStub(tenant)
  const w = tenantWorld(tenant)
  let n = 0
  /** Let a new alert fire, and say which address got it, and whether it was signed with which secret. */
  const delivered = async () => {
    const labels = { alertname: `Alert${n++}` }
    const before = w.received.length
    const at = world.now
    const alert: AlertUpdate = { fingerprint: fingerprint(labels), labels, annotations: {}, status: 'firing', startsAt: at, endsAt: null, value: 1, at, generator: { group: 'g', rule: 'r', monitor: 'm_1' }, expiresAt: null }
    ok(await stub.ingest(tenant, `${tenant}/0`, [alert]))
    await runNotifierUntil(stub, tenant, at)
    const by = async (r: (typeof w.received)[number]) => {
      if (!r.signature) return 'unsigned'
      for (const [name, secret] of [['a', SECRET_A], ['b', SECRET_B]] as const) if (await verifySignature(secret, r.signature, r.key!, r.raw!, r.at)) return name
      return 'unknown'
    }
    return byUrl(await Promise.all(w.received.slice(before).map(async (r) => [r.url, await by(r)])))
  }
  return { tenant, writer, reader, put, read, stub, w, delivered }
}

describe('what a read shows of an address', () => {
  it('no answer to any key holds a path, a query or a secret: the config, a dry run, a refusal, a monitor, the RPCs', async () => {
    const s = await saved()
    const monitor = await call(s.writer.auth, 'POST', '/api/v1/monitors', { name: 'm', query: 'up', condition: { op: '<', threshold: 1 }, notify: 'ops' })
    expect(monitor.status).toBe(201)
    s.w.respond = () => 500
    expect(await s.delivered()).toHaveLength(4)
    const answers = [
      ...(await Promise.all([s.writer, s.reader].flatMap((k) => [NOTIFIER, '/api/v1/monitors', `/api/v1/monitors/${monitor.json.id}`].map((p) => call(k.auth, 'GET', p))))),
      await s.put(CONFIG), await s.put(CONFIG, '?dryRun=true'), await s.put({ ...CONFIG, route: { receiver: 'nobody' } }),
      await s.put({ ...CONFIG, receivers: [{ name: 'ops', webhook_configs: [{ url: A.replace('https', 'http') }, { url: B, headers: { authorization: 'T0K3N-in-a-header' } }] }] }),
    ].map((r) => r.text)
    const rpcs = await Promise.all([s.stub.getConfig(s.tenant), s.stub.outbox(s.tenant), s.stub.health(s.tenant), s.stub.listAlerts(s.tenant), s.stub.notificationLog(s.tenant, 'm_1'), s.stub.describe(s.tenant, [{ ref: 'x', labels: {}, fingerprints: [] }])])
    expect(rpcs.map((r) => r.status)).toEqual(rpcs.map(() => 'ok'))
    expect([...answers, JSON.stringify(rpcs)].filter((text) => text.includes('T0K3N'))).toEqual([])
    expect(ok(await s.stub.outbox(s.tenant)).entries.map((e) => e.url.replace(/#[0-9a-f]{8}…$/, '#'))).toEqual([
      'https://hooks.example.com/…#', 'https://hooks.example.com/…#', 'https://hooks.example.com:8443/…#', 'https://hooks.slack.example.com/…#',
    ])
  })

  it('says where each points, and marks it: the same address the same everywhere, two on one host differently, in every read and after an eviction', async () => {
    const s = await saved()
    const { config } = await s.read()
    const [a, b, c] = config.receivers[0].webhook_configs.map((x: { url: string }) => x.url) as [string, string, string]
    expect(config.receivers[0]).toEqual({
      name: 'ops',
      webhook_configs: [{ url: expect.stringMatching(SHOWN), has_secret: true }, { url: expect.stringMatching(SHOWN), format: 'json', has_secret: true }, { url: expect.stringMatching(/^https:\/\/hooks\.example\.com:8443\/…#[0-9a-f]{8}…$/), has_secret: false }],
      slack_configs: [{ api_url: expect.stringMatching(/^https:\/\/hooks\.slack\.example\.com\/…#[0-9a-f]{8}…$/), channel: '#ops' }],
    })
    expect(new Set([a, b, c]).size).toBe(3)
    expect(config.receivers[1].webhook_configs[0].url, 'b again, in another receiver').toBe(b)
    await evictDurableObject(s.stub)
    expect((await s.read()).config).toEqual(config)
    // A save that keeps an address keeps its mark; one that has gone and comes back is a new one.
    await s.put({ route, receivers: [{ name: 'ops', webhook_configs: [{ url: B }] }] })
    expect((await s.read()).config.receivers[0].webhook_configs[0].url).toBe(b)
    await s.put(CONFIG)
    const again = (await s.read()).config.receivers[0].webhook_configs.map((x: { url: string }) => x.url)
    expect(again[1]).toBe(b)
    expect(again[0]).not.toBe(a)
  })

  it('a mark says nothing about the address: another tenant with the same config has other marks', async () => {
    const [x, y] = [await saved(), await saved()]
    const marks = async (s: typeof x) => JSON.stringify((await s.read()).config).match(/#[0-9a-f]{8}/g)!
    const [mx, my] = [await marks(x), await marks(y)]
    expect(mx).toHaveLength(5)
    expect(mx.filter((m) => my.includes(m))).toEqual([])
  })
})

describe('sending back what was shown', () => {
  it('as it is: every address and secret stays', async () => {
    const s = await saved()
    const before = await s.delivered()
    expect(before).toEqual([[A, 'a'], [B, 'b'], [C, 'unsigned'], [SLACK, 'unsigned']])
    const { config } = await s.read()
    expect((await s.put(config)).status).toBe(200)
    expect((await s.read()).config).toEqual(config)
    expect(await s.delivered()).toEqual(before)
  })

  it('reordered, one taken out, the receiver renamed: each entry keeps its own address and its own secret', async () => {
    const s = await saved()
    const { config } = await s.read()
    const [, b, c] = config.receivers[0].webhook_configs
    const changed = { route: { ...route, receiver: 'on-call' }, receivers: [{ name: 'on-call', slack_configs: config.receivers[0].slack_configs, webhook_configs: [c, b] }] }
    expect((await s.put(changed)).status).toBe(200)
    expect(await s.delivered()).toEqual(byUrl([[C, 'unsigned'], [B, 'b'], [SLACK, 'unsigned']]))
    // The same address stands in two receivers with and without a secret: each keeps what it has.
    const t = await saved()
    const shown = (await t.read()).config
    shown.receivers.reverse()
    expect((await t.put({ ...shown, route: { ...route, receiver: 'audit' } })).status).toBe(200)
    expect(await t.delivered()).toEqual([[B, 'unsigned']])
  })

  it('a secret goes with its address, not with its place: another address there does not get it, and an empty one removes it', async () => {
    const s = await saved()
    const { config } = await s.read()
    const [a, b] = config.receivers[0].webhook_configs
    const N = 'https://new.example.com/hook'
    const put = (first: object) => s.put({ route, receivers: [{ name: 'ops', webhook_configs: [first, { ...b, secret: '' }, { url: A }] }] })
    expect((await put({ ...a, url: N })).status, 'it says that there is a secret for the new address').toBe(422)
    expect((await put({ url: N })).status).toBe(200)
    expect(await s.delivered()).toEqual(byUrl([[N, 'unsigned'], [B, 'unsigned'], [A, 'a']]))
  })

  // The three tests on secrets below hold cases that the review of this rule found.
  it('a renamed receiver keeps its secret, wherever else the address stands; when that leaves two, the secret has to be sent', async () => {
    const both = (audit: object) => ({ route, receivers: [{ name: 'audit', webhook_configs: [{ url: A, ...audit }] }, { name: 'ops', webhook_configs: [{ url: A, secret: SECRET_A }] }] })
    const renamed = async (s: Awaited<ReturnType<typeof saved>>) => {
      const { receivers: [audit, ops] } = (await s.read()).config
      return { route: { ...route, receiver: 'on-call' }, receivers: [audit, { ...ops, name: 'on-call' }] }
    }
    const s = await saved(both({}))
    expect((await s.put(await renamed(s))).status).toBe(200)
    expect(await s.delivered()).toEqual(byUrl([[A, 'a']]))

    const t = await saved(both({ secret: SECRET_B }))
    const next = await renamed(t)
    const refused = await t.put(next)
    expect([refused.status, refused.json.problems]).toEqual([422, [{ path: 'receivers[1].webhook_configs[0].secret', message: 'several secrets are stored for this address, and nothing says which one this entry signs with', fix: 'Send the secret itself.' }]])
    expect(await t.delivered()).toEqual([[A, 'a']])
    next.receivers[1].webhook_configs[0].secret = SECRET_A
    expect((await t.put(next)).status).toBe(200)
    expect(await t.delivered()).toEqual([[A, 'a']])
  })

  it('one address twice in a receiver, each with its secret: sent back as they were, each keeps its own; one alone has to bring it', async () => {
    const s = await saved({ route, receivers: [{ name: 'ops', webhook_configs: [{ url: A, secret: SECRET_A }, { url: A, secret: SECRET_B, format: 'json' }] }] })
    const { config } = await s.read()
    expect((await s.put(config)).status).toBe(200)
    expect(await s.delivered()).toEqual(byUrl([[A, 'a'], [A, 'b']]))
    const second = config.receivers[0].webhook_configs[1]
    const alone = (w: object) => s.put({ route, receivers: [{ name: 'ops', webhook_configs: [w] }] })
    expect((await alone(second)).json.problems).toMatchObject([{ path: 'receivers[0].webhook_configs[0].secret' }])
    expect((await alone({ ...second, secret: SECRET_B })).status).toBe(200)
    expect(await s.delivered()).toEqual(byUrl([[A, 'b']]))
  })

  it('a config with more destinations or receivers than it may have is refused for that alone', () => {
    const hook = { url: 'https://hooks.example.com/new', has_secret: true }
    for (const [n, m] of [[1, 1], [17, 1], [1, 65]] as [number, number][]) {
      const receivers = Array.from({ length: m }, (_, i) => ({ name: `r${i}`, webhook_configs: Array.from({ length: n }, () => ({ ...hook })) }))
      expect([n, m, keepSecrets({ receivers }, { receivers: [] }, new Map()).errors.length]).toEqual([n, m, n === 1 && m === 1 ? 1 : 0])
    }
  })

  it('has_secret says what is stored: where it does not, the config is refused and nothing changes', async () => {
    const s = await saved()
    const { config } = await s.read()
    const [a, , c] = config.receivers[0].webhook_configs.map((x: { url: string }) => x.url)
    const entry = (w: object, receiver = 'ops') => s.put({ route: { ...route, receiver }, receivers: [{ name: receiver, webhook_configs: [w] }] })
    const [no, yes] = ['has_secret is true, but no secret is stored for this address', 'has_secret is false, but a secret is stored for this address']
    for (const [w, receiver, message] of [
      [{ url: a, has_secret: false }, 'ops', yes], [{ url: A, has_secret: false }, 'ops', yes], [{ url: a, has_secret: false }, 'on-call', yes],
      [{ url: c, has_secret: true }, 'ops', no], [{ url: C, has_secret: true }, 'on-call', no], [{ url: 'https://new.example.com/', has_secret: true }, 'ops', no],
      [{ url: a, has_secret: 'yes' }, 'ops', 'has_secret must be true or false'],
    ] as const) {
      const r = await entry(w, receiver)
      expect([r.status, r.json.problems], JSON.stringify([w, receiver])).toEqual([422, [{ path: 'receivers[0].webhook_configs[0].has_secret', message, fix: expect.any(String) }]])
    }
    expect((await s.read()).config).toEqual(config)
    // Written out in full in a receiver of another name, an address is a new destination, unless has_secret says otherwise.
    expect((await entry({ url: A, has_secret: true }, 'on-call')).status).toBe(200)
    expect(await s.delivered()).toEqual(byUrl([[A, 'a']]))
    expect((await entry({ url: A }, 'first-line')).status).toBe(200)
    expect(await s.delivered()).toEqual(byUrl([[A, 'unsigned']]))
  })

  it('moved, renamed, copied and taken out at random: what is accepted reads as it was sent, and signs with a secret stored for its address', () => {
    const marks = new Map([[A, '0000000a'], [B, '0000000b']])
    const hook = fc.record({ url: fc.constantFrom(A, B), secret: fc.constantFrom(undefined, 'one', 'two'), format: fc.constantFrom(undefined, 'json') })
    const names = ['w', 'x', 'y', 'z']
    const seen = { accepted: 0, refused: 0 }
    fc.assert(fc.property(
      fc.array(fc.array(hook, { minLength: 1, maxLength: 3 }), { minLength: 1, maxLength: 3 }),
      fc.uniqueArray(fc.tuple(fc.constantFrom(...names), fc.array(fc.nat(8), { minLength: 1, maxLength: 3 })), { selector: ([name]) => name, minLength: 1 }),
      (lists, edits) => {
        const stored = JSON.parse(JSON.stringify({ receivers: lists.map((webhook_configs, i) => ({ name: names[i], webhook_configs })) }))
        const shown = redactConfig(stored, marks) as typeof stored
        expect(keepSecrets(shown, stored, marks), 'as it was').toEqual({ config: stored, errors: [] })
        const all = shown.receivers.flatMap((r: { webhook_configs: object[] }) => r.webhook_configs)
        const sent = { receivers: edits.map(([name, picks]) => ({ name, webhook_configs: picks.map((n) => all[n % all.length]) })) }
        const { config, errors } = keepSecrets(sent, stored, marks) as { config: typeof stored; errors: unknown[] }
        if (errors.length > 0) return void seen.refused++
        seen.accepted++
        expect(redactConfig(config, marks)).toEqual(sent)
        const secrets = (c: typeof stored) => c.receivers.flatMap((r: { webhook_configs: { url: string; secret?: string }[] }) => r.webhook_configs.map((w) => `${w.url} ${w.secret}`))
        expect(secrets(stored)).toEqual(expect.arrayContaining(secrets(config)))
      }), { numRuns: 1000, seed: 112 })
    expect(Math.min(seen.accepted, seen.refused), JSON.stringify(seen)).toBeGreaterThan(100)
  })

  it('one that stands for no stored address is refused with its path, in a save and in a dry run, and nothing changes', async () => {
    const s = await saved()
    const { config } = await s.read()
    const other = (await (await saved()).read()).config
    for (const url of ['https://hooks.example.com/…', 'https://hooks.example.com/…#00000000…', other.receivers[0].webhook_configs[0].url, '…']) {
      for (const query of ['', '?dryRun=true']) {
        const r = await s.put({ route, receivers: [{ name: 'ops', webhook_configs: [{ url: B }, { url }] }] }, query)
        expect([r.status, r.json.problems], url).toEqual([422, [{ path: 'receivers[0].webhook_configs[1].url', message: 'is the shortened form viz shows, not the address itself', fix: 'Give the full address of the receiving endpoint. An address that is to stay can be sent back exactly as it was shown.' }]])
      }
    }
    expect((await s.read()).config).toEqual(config)
  })

  it('whatever a tool has made of a shown address, it is refused: the stored one and its secret stay', async () => {
    const s = await saved()
    const { config } = await s.read()
    const shown = config.receivers[0].webhook_configs[0].url as string
    const damages: ((x: string) => string)[] = [
      (x) => new URL(x).href, encodeURI, (x) => x.replaceAll('…', '?'), (x) => x.replaceAll('…', '...'), (x) => x.replaceAll('…', ''),
      (x) => x.replaceAll('…', '\u00e2\u0080\u00a6'), (x) => x.replaceAll('…', '\u00e2\u20ac\u00a6'), (x) => x.replace(/#.*/, ''), (x) => new URL(x.replace(/#.*/, '')).href, (x) => `${x} `,
    ]
    for (const damage of damages) {
      const r = await s.put({ ...config, receivers: [{ ...config.receivers[0], webhook_configs: [{ ...config.receivers[0].webhook_configs[0], url: damage(shown) }] }, config.receivers[1]] })
      expect([r.status, r.json.problems.map((p: { path: string }) => p.path)], damage(shown)).toEqual([422, ['receivers[0].webhook_configs[0].url']])
    }
    expect((await s.delivered())[0]).toEqual([A, 'a'])
  })

  it('a dry run answers what the save would, and saves nothing', async () => {
    const s = await saved()
    const { config } = await s.read()
    const next = { ...config, receivers: [...config.receivers, { name: 'more', webhook_configs: [{ url: 'https://more.example.com/' }] }] }
    const dry = await s.put(next, '?dryRun=true')
    expect([dry.status, dry.json]).toEqual([200, { dryRun: true, receivers: ['ops', 'audit', 'more', 'viz:default'], warnings: [] }])
    expect((await s.read()).config).toEqual(config)
    const bad = { ...next, route: { receiver: 'nobody' } }
    const [refusedDry, refused] = [await s.put(bad, '?dryRun=true'), await s.put(bad)]
    expect([refusedDry.status, refusedDry.text]).toEqual([422, refused.text])
  })
})

describe('a field viz does not use', () => {
  const EXTRA = {
    ...CONFIG,
    receivers: [{
      name: 'ops',
      webhook_configs: [{ url: A, secret: SECRET_A, http_config: { authorization: { credentials: 'T0K3N-in-http-config' } }, send_resolved: 'T0K3N' }],
      slack_configs: [{ api_url: SLACK, channel: { name: 'T0K3N' }, title: 'T0K3N' }],
    }],
    inhibit_rules: [{ source_match: { severity: 'page' }, target_match: { severity: 'ticket' }, comment: 'T0K3N' }],
    delivery: { proxy_url: 'http://user:T0K3N@proxy.example.com' },
  }

  it('is refused when it is saved: each with its path, and what is supported', async () => {
    const s = await saved()
    const { config } = await s.read()
    for (const query of ['', '?dryRun=true']) {
      const r = await s.put(EXTRA, query)
      expect(r.status).toBe(422)
      expect(r.json.problems.map((p: { path: string; message: string }) => [p.path, p.message])).toEqual([
        ['receivers[0].webhook_configs[0].http_config', 'viz does not use "http_config"'],
        ['receivers[0].webhook_configs[0].send_resolved', 'send_resolved must be true or false'],
        ['receivers[0].slack_configs[0].title', 'viz does not use "title"'],
        ['receivers[0].slack_configs[0].channel', 'channel must be a string'],
        ['inhibit_rules[0].comment', 'viz does not use "comment"'],
        ['delivery.proxy_url', 'viz does not use "proxy_url"'],
      ])
      expect(r.json.problems[0].fix).toBe('Remove it. Supported: url, send_resolved, max_alerts, format, secret.')
      expect(r.text).not.toContain('T0K3N')
    }
    expect((await s.read()).config).toEqual(config)
    // A name that every object knows is no field either.
    for (const name of ['constructor', 'toString', '__proto__']) {
      const r = await s.put(JSON.parse(JSON.stringify({ route, receivers: [{ name: 'ops', webhook_configs: [{ url: B, X: 1 }] }] }).replace('"X"', JSON.stringify(name))))
      expect([r.status, r.json.problems?.map((p: { path: string }) => p.path)], name).toEqual([422, [`receivers[0].webhook_configs[0].${name}`]])
    }
  })

  it('in a config stored before that, it is named without its value, takes no notification with it, and is refused when sent back', async () => {
    const tenant = newTenant('old')
    const reader = await apiKey(tenant, ALL_SCOPES)
    const stub = notifierStub(tenant)
    ok(await stub.health(tenant))
    await runInDurableObject(stub, (_i, st) => void st.storage.sql.exec(`INSERT INTO meta (tenant, k, v) VALUES (?, 'config', ?)`, tenant, JSON.stringify(EXTRA)))
    await evictDurableObject(stub)
    const labels = { alertname: 'Down' }
    ok(await stub.ingest(tenant, `${tenant}/0`, [{ fingerprint: fingerprint(labels), labels, annotations: {}, status: 'firing', startsAt: T0, endsAt: null, value: 1, at: T0, generator: { group: 'g', rule: 'r' }, expiresAt: null }]))
    await runNotifierUntil(stub, tenant, T0 + MIN)
    expect(tenantWorld(tenant).received.map((r) => r.url).sort()).toEqual([A, SLACK].sort())
    const res = await call(reader.auth, 'GET', NOTIFIER, undefined, {}, 'nothing')
    expect(res.text).not.toContain('T0K3N')
    expect(res.json.config).toEqual({
      route,
      receivers: [{ name: 'ops', webhook_configs: [{ url: expect.stringMatching(SHOWN), http_config: '…', send_resolved: '…', has_secret: true }], slack_configs: [{ api_url: expect.stringContaining('/…#'), channel: '…', title: '…' }] }],
      inhibit_rules: [{ source_match: { severity: 'page' }, target_match: { severity: 'ticket' }, comment: '…' }],
      delivery: { proxy_url: '…' },
    })
    expect((await call(reader.auth, 'PUT', NOTIFIER, res.json.config)).status).toBe(422)
    const { http_config: _h, send_resolved: _s, ...hook } = res.json.config.receivers[0].webhook_configs[0]
    expect((await call(reader.auth, 'PUT', NOTIFIER, { route, receivers: [{ name: 'ops', webhook_configs: [hook] }] })).status).toBe(200)
  })
})
