/**
 * Whatever goes wrong, what a receiver believes becomes what is true (D112).
 *
 * Alerts begin and end at random. Two receivers are up, answer with an error, refuse, lose the
 * request, or take it and lose the answer, in spells of a minute to a quarter of an hour; the
 * notifier crashes at any point and is evicted; and somebody is at work on the settings, also while
 * a request is out. A receiver acts on each key once and remembers what it was last told of each
 * alert. Held for every seed:
 *   - one key never names two notifications;
 *   - nothing arrives that has not been true for minutes;
 *   - ten minutes after the faults end, a receiver believes what fires and nothing else;
 *   - then nothing waits, and nothing is left of the outage.
 */
import { evictDurableObject, runInDurableObject } from 'cloudflare:test'
import { expect, it } from 'vitest'
import type { AlertUpdateV2 as AlertUpdate, WebhookPayload } from '../contracts-proposal/rules.v2'
import { fingerprint } from '../src/util'
import { T0, tenantWorld, world, type Received, type TestNotifier } from './harness'
import { MIN, newTenant, notifierStub, ok } from './helpers'

/** Deterministic PRNG (mulberry32): a failure is reproducible from its seed. */
const prng = (seed: number) => () => {
  let t = (seed += 0x6d2b79f5)
  t = Math.imul(t ^ (t >>> 15), t | 1)
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

const ALERTS = ['Down/a', 'Down/b', 'Down/c', 'Slow/a', 'Slow/b']
const MOODS = ['up', 'up', 'error', 'refuse', 'lost before', 'lost after', 'mixed'] as const
type Mood = (typeof MOODS)[number]
const MIXED: Mood[] = ['up', 'error', 'refuse', 'lost before', 'lost after']
const FAULTS = ['flush-commit', 'flush-committed', 'sent'] as const

/** When each alert began and ended. */
class Truth {
  private changes = new Map<string, [number, 'firing' | 'resolved'][]>(ALERTS.map((name) => [name, [[-Infinity, 'resolved']]]))
  of = (name: string) => this.changes.get(name)!.at(-1)![1]
  set = (name: string, at: number, status: 'firing' | 'resolved') => void this.changes.get(name)!.push([at, status])
  firing = () => ALERTS.filter((name) => this.of(name) === 'firing')
  /** Whether it was so at any time from `from` on. */
  since = (name: string, status: string, from: number) => this.changes.get(name)!.some(([, s], i, all) => s === status && (all[i + 1]?.[0] ?? Infinity) >= from)
}

/** The same two destinations, as somebody may arrange them. The second one is not told ends, and may be left out for a while. */
function settings(all: string, noEnds: string) {
  const [first, second] = [{ url: all }, { url: noEnds, send_resolved: false }]
  const config = (name: string, webhooks: unknown[]) => ({
    route: { receiver: name, group_by: ['alertname'], group_wait: '0s', group_interval: '1m', repeat_interval: '20m' },
    receivers: [{ name, webhook_configs: webhooks }],
  })
  return [
    config('ops', [first, second]),
    config('ops', [second, first]),
    config('on-call', [first, second]),
    config('ops', [{ ...first, format: 'json' }, second]),
    config('ops', [{ ...first, max_alerts: 100 }, { ...second, secret: 'a-secret-of-sixteen-or-more' }]),
    config('ops', [first]),
  ]
}

class Receiver {
  seen = new Map<string, string>()
  believes = new Map<string, string>()
  constructor(private truth: Truth) {}
  take(r: Received) {
    const before = this.seen.get(r.key!)
    expect(before ?? r.raw, 'one key never names two notifications').toBe(r.raw)
    if (before !== undefined) return
    this.seen.set(r.key!, r.raw!)
    for (const { labels, status } of (r.body as WebhookPayload).alerts) {
      const name = `${labels.alertname}/${labels.instance}`
      expect(this.truth.since(name, status, r.at - 4 * MIN), `${name} ${status} at ${(r.at - T0) / 1000} s`).toBe(true)
      this.believes.set(name, status)
    }
  }
  firing = () => [...this.believes].filter(([, s]) => s === 'firing').map(([name]) => name).sort()
}

async function scenario(seed: number) {
  const random = prng(seed)
  const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)]!
  world.now = T0
  const tenant = newTenant('belief')
  const stub = notifierStub(tenant) as unknown as DurableObjectStub<TestNotifier>
  const notifier = notifierStub(tenant)
  const w = tenantWorld(tenant)
  const truth = new Truth()
  const hook = (name: string) => `https://${name}.example.com/hook`
  const all = new Receiver(truth)
  const noEnds = new Receiver(truth)
  const count = { taken: 0, failed: 0, unanswered: 0, crashes: 0, evictions: 0, changes: 0, meanwhile: 0 }
  const configs = settings(hook('all'), hook('no-ends'))
  ok(await notifier.setConfig(tenant, configs[0]))

  let calm = false
  const spells = new Map<string, { mood: Mood; until: number }>()
  w.respond = async (r) => {
    if (!calm && random() < 0.02) {
      count.meanwhile++
      // With a stub of the notifier's own context: the test's cannot be used there.
      ok(await notifierStub(tenant).setConfig(tenant, pick(configs)))
    }
    let spell = spells.get(r.url)
    if (!spell || spell.until <= world.now) spells.set(r.url, (spell = { mood: pick(MOODS), until: world.now + MIN * (1 + Math.floor(random() * 14)) }))
    const mood = calm ? 'up' : spell.mood === 'mixed' ? pick(MIXED) : spell.mood
    if (mood === 'up' || mood === 'lost after') (r.url === hook('all') ? all : noEnds).take(r)
    if (mood === 'up') return count.taken++, 200
    if (mood === 'error' || mood === 'refuse') return count.failed++, mood === 'error' ? 500 : 400
    count.unanswered++
    return pick(['timeout', 'network', 504] as const)
  }

  /** Every alarm that is due by then, some of them cut off by a crash or after an eviction. */
  const run = async (until: number) => {
    for (let again = 0; ; ) {
      const at = ok(await notifier.health(tenant)).alarmAtMs
      if (at === null || at > until) break
      again = at <= world.now ? again + 1 : 0
      expect(again, 'alarms in a row').toBeLessThan(40)
      world.now = Math.max(world.now, at)
      const x = calm ? 1 : random()
      if (x < 0.3) w.faults.add(`notifier:${pick(FAULTS)}`)
      else if (x < 0.4) {
        count.evictions++
        await evictDurableObject(notifier)
      }
      try {
        await runInDurableObject(stub, (inst) => inst.alarm())
      } catch (e) {
        if (!/injected crash/.test(String(e))) throw e
        count.crashes++
        await evictDurableObject(notifier)
      }
      w.faults.clear()
    }
    world.now = Math.max(world.now, until)
  }

  for (let minute = 0; minute < 90; minute++) {
    const at = T0 + minute * MIN + Math.floor(random() * 50) * 1000
    await run(at)
    if (random() < 0.08) {
      count.changes++
      ok(await notifier.setConfig(tenant, pick(configs)))
    }
    const updates = ALERTS.filter(() => random() < 0.15).map((name): AlertUpdate => {
      const [alertname, instance] = name.split('/') as [string, string]
      const labels = { alertname, instance }
      const status = truth.of(name) === 'firing' ? 'resolved' : 'firing'
      truth.set(name, at, status)
      return {
        fingerprint: fingerprint(labels), labels, annotations: {}, status, startsAt: at, endsAt: status === 'resolved' ? at : null, value: 1, at,
        generator: { group: 'g', rule: alertname, monitor: 'm_1' }, expiresAt: null,
      }
    })
    if (updates.length > 0) ok(await notifier.ingest(tenant, `${tenant}/0`, updates))
  }
  calm = true
  ok(await notifier.setConfig(tenant, pick(configs.slice(0, -1))))
  await run(T0 + 100 * MIN)
  return { truth, all, noEnds, count, health: ok(await notifier.health(tenant)), left: await runInDurableObject(stub, (_i, st) => st.storage.sql.exec(`SELECT k FROM meta WHERE k IN ('failing', 'sending')`).toArray()) }
}

it('90 minutes of outages, refusals, lost answers, crashes, evictions and changed settings, and ten calm minutes', async () => {
  const totals = { firing: 0, taken: 0, failed: 0, unanswered: 0, crashes: 0, evictions: 0, changes: 0, meanwhile: 0 }
  for (let seed = 1; seed <= 24; seed++) {
    const { truth, all, noEnds, count, health, left } = await scenario(seed)
    const firing = truth.firing()
    expect(all.firing(), `seed ${seed}`).toEqual(firing)
    // One that is told no ends knows at least everything that fires.
    expect(noEnds.firing(), `seed ${seed}`).toEqual(expect.arrayContaining(firing))
    expect(health, `seed ${seed}`).toMatchObject({ alerts: { firing: firing.length, resolved: 0 }, outboxDepth: 0, deadLetters: 0 })
    expect(left, `seed ${seed}`).toEqual([])
    totals.firing += firing.length
    for (const k of Object.keys(count) as (keyof typeof count)[]) totals[k] += count[k]
  }
  console.log(`belief: 24 seeds, ${Object.entries(totals).map(([k, v]) => `${v} ${k}`).join(', ')}`)
  expect(totals.firing).toBeGreaterThan(20)
  expect(Math.min(totals.taken, totals.failed, totals.unanswered)).toBeGreaterThan(300)
  expect(Math.min(totals.crashes, totals.evictions)).toBeGreaterThan(100)
  expect(Math.min(totals.changes, totals.meanwhile)).toBeGreaterThan(40)
}, 300_000) // 35 to 46 s alone here
