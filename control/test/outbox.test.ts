/**
 * The way from the Tenant object's storage to KV (src/outbox.ts), against a stand-in that holds to
 * what Cloudflare documents of KV: one write a second for one name, and any more refused (429).
 */
import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test'
import { describe, expect, it } from 'vitest'
import type { Tenant } from '../src/tenant'
import { alarmNow, call, get, makeKey, newTenant, post, stubOf } from './helpers'

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms))

interface Write { name: string; value: any; sent: number; landed: number }

class Kv {
  /** What it took, in the order it landed. */
  readonly landed: Write[] = []
  readonly records = new Map<string, any>()
  /** How often a write of a name was sent, taken or not. */
  readonly sent: string[] = []
  /** The most writes under way at once: in all, and for one name. */
  most = 0
  mostOfOne = 0
  private readonly underWay = new Map<string, number>()
  private readonly last = new Map<string, number>()

  /** `takes`: the ms a write of this name needs; `refused`: it is not taken; `lost`: it is never heard of again. */
  constructor(public takes: (name: string, value: any) => number | 'refused' | 'lost' = () => 20) {}

  async on(tenant: string): Promise<this> {
    const kv = { put: (name: string, value: string) => this.write(name, JSON.parse(value)), delete: (name: string) => this.write(name, null) }
    await runInDurableObject(stubOf(tenant), (i: Tenant) => void (i.kv = kv as unknown as KVNamespace))
    return this
  }

  land(name: string, value: any, sent = Date.now()): void {
    if (value === null) this.records.delete(name)
    else this.records.set(name, value)
    this.last.set(name, Date.now())
    this.landed.push({ name, value, sent, landed: Date.now() })
  }

  private async write(name: string, value: any): Promise<void> {
    const sent = Date.now()
    this.sent.push(name)
    this.underWay.set(name, (this.underWay.get(name) ?? 0) + 1)
    this.most = Math.max(this.most, [...this.underWay.values()].reduce((a, b) => a + b, 0))
    this.mostOfOne = Math.max(this.mostOfOne, this.underWay.get(name)!)
    try {
      const takes = this.takes(name, value)
      if (takes === 'lost') await new Promise(() => {})
      await wait(takes === 'refused' ? 2 : (takes as number))
      if (takes === 'refused' || Date.now() - (this.last.get(name) ?? 0) < 1000) throw new Error('KV PUT failed: 429 Too Many Requests')
      this.land(name, value, sent)
    } finally {
      this.underWay.set(name, this.underWay.get(name)! - 1)
    }
  }
}

interface Row { seq: number; kv_key: string; value: string | null; tries: number; retry_at: number }
const waiting = (tenant: string) => runInDurableObject(stubOf(tenant), (i: Tenant) => i.all<Row>('SELECT seq, kv_key, value, tries, retry_at FROM outbox WHERE tenant = ? ORDER BY seq', tenant))
const alarmAt = (tenant: string) => runInDurableObject(stubOf(tenant), (_i, s) => s.storage.getAlarm())
/** Queue records by name, as an operation's transaction would, and leave it at that: no request writes them. */
const queue = (tenant: string, records: Record<string, unknown>, now = Date.now()) =>
  runInDurableObject(stubOf(tenant), (i: Tenant) => {
    i.transaction(() => Object.entries(records).forEach(([name, value]) => i.publish(name, value, now)))
    void i['outbox'].taken()
  })
/** Lose the object as a crash does: nothing it holds in memory, or was in the middle of, goes on. */
const crash = async (tenant: string) => {
  await runInDurableObject(stubOf(tenant), (_i, s) => s.abort('lost')).catch(() => {})
}
const emptied = async (tenant: string, ms: number) => {
  for (const until = Date.now() + ms; (await waiting(tenant)).length > 0; await wait(50)) if (Date.now() > until) throw new Error(`still waiting: ${JSON.stringify(await waiting(tenant)).slice(0, 500)}`)
}

/** A tenant with `n` keys to change and one more. */
async function keysOf(n: number) {
  const t = await newTenant('kv')
  await runInDurableObject(stubOf(t.tenant), (i: Tenant) => void (i.caps.maxKeys = 1000))
  const keys = await Promise.all(Array.from({ length: n }, () => makeKey(t.admin, ['read'])))
  return { ...t, keys, last: await makeKey(t.admin, ['read']), disable: (k: { id: string }) => post(t.admin, `/keys/${k.id}/disable`) }
}

describe('a change and the record that follows from it', () => {
  it('a transaction that is rolled back takes its own names out of the queue and leaves those that were queued before it', async () => {
    const t = await newTenant('kv')
    const names = await runInDurableObject(stubOf(t.tenant), (i: Tenant) => {
      i.transaction(() => i.publish('limits:before', 1, Date.now()))
      expect(() => i.transaction(() => {
        i.publish('limits:undone', 2, Date.now())
        throw new Error('undone')
      })).toThrow('undone')
      return i['outbox'].taken()
    })
    expect(names).toEqual(['limits:before'])
    expect((await waiting(t.tenant)).map((r) => r.kv_key)).toEqual(['limits:before'])
  })

  for (const n of [5, 20, 200]) {
    for (const how of ['one after another', 'all at once'] as const) {
      it(`${n} keys changed ${how}, then one more: each record is written once, and the last one at once`, { timeout: 60_000 }, async () => {
        const t = await keysOf(n)
        const kv = await new Kv(() => 50).on(t.tenant)
        const before = []
        for (const k of t.keys) {
          const change = t.disable(k)
          before.push(change)
          if (how === 'one after another') expect((await change).body.kv).toBe('published')
        }
        const asked = Date.now()
        const answer = await t.disable(t.last)
        const written = kv.landed.find((w) => w.name === `key:${t.last.keyId}`)
        expect(answer.body.kv).toBe('published')
        expect(written?.value).toMatchObject({ disabled: true })
        expect(written!.landed - asked).toBeLessThan(2_500) // the time of its own two writes, on a machine that does other things too

        const answers = await Promise.all(before)
        for (const r of answers) expect(r.status).toBe(200)
        await emptied(t.tenant, 5_000)
        expect(kv.sent.sort()).toEqual([...t.keys, t.last].map((k) => `key:${k.keyId}`).sort())
        expect([...kv.records.values()].every((r) => r.disabled)).toBe(true)
        expect(kv.most).toBeLessThanOrEqual(5) // of the six connections an object has
        // On a slow machine the last of 200 is not written within a request's three seconds: that answer is "pending", and the alarm looks once more.
        if (answers.some((r) => r.body.kv === 'pending')) await alarmNow(t.tenant)
        expect(await alarmAt(t.tenant)).toBeNull()
        expect(kv.sent).toHaveLength(n + 1)
      })
    }
  }

  it('a name that is changed again and again: one record waits, the newest; KV gets a few of them, in order, one at a time, and ends with the last', async () => {
    const t = await newTenant('kv')
    const kv = await new Kv(() => 40).on(t.tenant)
    const name = `limits:${t.tenant}`
    const answers = await Promise.all(
      Array.from({ length: 30 }, async (_, i) => {
        await wait(i * 40) // 1.2 s in all: some while a write is under way, some while the name waits for its next try
        const res = await call(t.admin, 'PUT', '/settings/limits', { value: { active_series: i + 1 } })
        expect((await waiting(t.tenant)).filter((r) => r.kv_key === name).length).toBeLessThanOrEqual(1)
        return res
      }),
    )
    expect(answers.map((r) => r.status)).toEqual(answers.map(() => 200))
    expect(answers.at(-1)!.body.kv).toBe('published')
    await emptied(t.tenant, 5_000)
    const values = kv.landed.map((w) => w.value.active_series as number)
    expect(values).toEqual([...values].sort((a, b) => a - b))
    expect(values.at(-1)).toBe(30)
    expect(values.length).toBeLessThanOrEqual(5)
    expect(kv.mostOfOne).toBe(1)
  })

  it('changed while a write is under way: that one and the newest are written, the ones between are not', async () => {
    const t = await newTenant('kv')
    const kv = await new Kv(() => 1_100).on(t.tenant)
    const put = (n: number) => call(t.admin, 'PUT', '/settings/limits', { value: { active_series: n } })
    const all = [put(1)]
    for (const n of [2, 3, 4]) {
      await wait(100)
      all.push(put(n))
    }
    for (const r of await Promise.all(all)) expect(r.body.kv).toBe('published')
    expect(kv.landed.map((w) => w.value.active_series)).toEqual([1, 4])
    expect(await waiting(t.tenant)).toEqual([])
  })

  it('changed while it waits for its turn: only the newest is written', async () => {
    const t = await newTenant('kv')
    const kv = await new Kv((name) => (name.startsWith('busy') ? 400 : 20)).on(t.tenant)
    await queue(t.tenant, Object.fromEntries([1, 2, 3, 4, 5].map((n) => [`busy${n}`, {}])))
    const all = runInDurableObject(stubOf(t.tenant), (i: Tenant) => i['outbox'].send([1, 2, 3, 4, 5].map((n) => `busy${n}`)))
    const put = (n: number) => call(t.admin, 'PUT', '/settings/limits', { value: { active_series: n } })
    await wait(50)
    const first = put(1)
    await wait(100)
    const second = put(2)
    for (const r of [await first, await second]) expect(r.body.kv).toBe('published')
    await all
    expect(kv.landed.filter((w) => w.name.startsWith('limits:')).map((w) => w.value.active_series)).toEqual([2])
  })

  it('a slow KV: the answer does not wait for ever and says "pending"; the write goes on, and the alarm is set to see to it', { timeout: 20_000 }, async () => {
    const t = await keysOf(0)
    const kv = await new Kv(() => 4_000).on(t.tenant)
    const asked = Date.now()
    expect((await t.disable(t.last)).body.kv).toBe('pending')
    expect(Date.now() - asked).toBeGreaterThan(2_900)
    expect(Date.now() - asked).toBeLessThan(3_600)
    expect((await alarmAt(t.tenant))! - asked).toBeGreaterThan(4_500)
    await emptied(t.tenant, 3_000)
    expect(kv.sent).toHaveLength(1)
    expect(kv.records.get(`key:${t.last.keyId}`)).toMatchObject({ disabled: true })
  })

  it('a refusal, then a slow KV: tried twice, and the answer comes in the same time', async () => {
    const t = await keysOf(0)
    const kv = new Kv()
    kv.takes = () => (kv.sent.length === 1 ? 'refused' : 4_000)
    await kv.on(t.tenant)
    const asked = Date.now()
    let turns = 0
    const count = setInterval(() => turns++, 1)
    expect((await t.disable(t.last)).body.kv).toBe('pending')
    clearInterval(count)
    expect(Date.now() - asked).toBeLessThan(3_600)
    expect(kv.sent).toHaveLength(2)
    expect(turns).toBeGreaterThan(500) // nothing else was kept from running meanwhile
    await emptied(t.tenant, 3_000)
  })
})

describe('a name that KV refuses', () => {
  it('is tried again after 1, 2, 4 … 60 seconds, delays no other name, and starts over once it was taken', { timeout: 40_000 }, async () => {
    const t = await keysOf(3)
    const name = `key:${t.last.keyId}`
    const kv = await new Kv((n) => (n === name ? 'refused' : 20)).on(t.tenant)
    const refused = t.disable(t.last)
    await wait(20)
    for (const k of t.keys) {
      const asked = Date.now()
      expect((await t.disable(k)).body.kv).toBe('published')
      expect(Date.now() - asked).toBeLessThan(500)
    }
    expect((await refused).body.kv).toBe('pending')
    expect(await waiting(t.tenant)).toMatchObject([{ kv_key: name, tries: 2 }]) // at once, and a second later
    // A dry run of a change to it leaves nothing for the next change to wait for.
    expect((await post(t.admin, `/keys/${t.last.id}/enable`, { dryRun: true })).status).toBe(200)
    expect((await post(t.admin, `/keys/${t.keys[0]!.id}/enable`)).body.kv).toBe('published')
    // An alarm for something else does not try it early.
    const sent = kv.sent.length
    await runInDurableObject(stubOf(t.tenant), (i: Tenant) => i.alarm())
    expect(kv.sent).toHaveLength(sent)

    for (const pause of [4, 8, 16, 32, 60, 60, 60]) {
      const [row] = await waiting(t.tenant)
      expect(await alarmAt(t.tenant)).toBe(row!.retry_at)
      const tried = kv.sent.length
      const now = Date.now()
      expect(await alarmNow(t.tenant)).toBe(true)
      expect(kv.sent).toHaveLength(tried + 1)
      // From the refusal, which came some time between the two readings of the clock.
      const next = (await waiting(t.tenant))[0]!.retry_at - pause * 1000
      expect(next, `${pause} s`).toBeGreaterThanOrEqual(now)
      expect(next, `${pause} s`).toBeLessThanOrEqual(Date.now())
    }

    // Another change to the same key is tried at once, and leaves nothing behind.
    kv.takes = () => 20
    expect((await post(t.admin, `/keys/${t.last.id}/enable`)).body.kv).toBe('published')
    expect(await waiting(t.tenant)).toEqual([])
    expect(await alarmAt(t.tenant)).toBeNull()
    kv.takes = (n) => (n === name ? 'refused' : 20)
    await t.disable(t.last)
    expect(await waiting(t.tenant)).toMatchObject([{ kv_key: name, tries: 2 }])
  })

  it('a removal that KV refuses waits like any other write', async () => {
    const t = await keysOf(0)
    const kv = await new Kv((_n, value) => (value === null ? 'refused' : 20)).on(t.tenant)
    const removed = call(t.admin, 'DELETE', `/keys/${t.last.id}?confirmName=${encodeURIComponent((await get(t.admin, `/keys/${t.last.id}`)).body.key.name)}`)
    await wait(600)
    expect(kv.sent).toEqual([`key:${t.last.keyId}`])
    expect((await removed).body.kv).toBe('pending')
    expect(await waiting(t.tenant)).toMatchObject([{ kv_key: `key:${t.last.keyId}`, value: null, tries: 2 }])
  })

  it('a record that KV can never take is answered as refused, and takes no place in the queue', async () => {
    const t = await newTenant('kv')
    const kv = await new Kv().on(t.tenant)
    const name = `limits:${'x'.repeat(600)}`
    await queue(t.tenant, { [name]: {}, other: {} })
    expect(await runInDurableObject(stubOf(t.tenant), (i: Tenant) => i['outbox'].send(['other', name]))).toBe('refused')
    expect(kv.sent).toEqual(['other'])
    expect(await waiting(t.tenant)).toEqual([])
  })

  it('a request that waits to try again waits longer when the alarm has tried meanwhile', async () => {
    const t = await keysOf(0)
    const kv = await new Kv(() => 'refused').on(t.tenant)
    const answer = t.disable(t.last)
    while (kv.sent.length < 1) await wait(10)
    await wait(300)
    expect(await alarmNow(t.tenant)).toBe(true)
    expect(kv.sent).toHaveLength(2)
    await wait(1_200) // past the time of the request's own second try, before the end of the pause
    expect(kv.sent).toHaveLength(2)
    expect((await answer).body.kv).toBe('pending')
  })

  it('a write that KV never answers does not hold up the alarm: it goes on to the other deadlines', { timeout: 20_000 }, async () => {
    const t = await newTenant('kv')
    await new Kv(() => 'lost').on(t.tenant)
    await queue(t.tenant, { 'key:a': { n: 1 } }, 0)
    const began = Date.now()
    await runInDurableObject(stubOf(t.tenant), (i: Tenant) => i.alarm())
    expect(Date.now() - began).toBeLessThan(12_000)
    await crash(t.tenant)
  })

  it('and when it refuses them all, the alarm tries each on its own, up to 500 at a time, and comes back at once for the rest', { timeout: 30_000 }, async () => {
    const t = await newTenant('kv')
    const kv = await new Kv(() => 'refused').on(t.tenant)
    await queue(t.tenant, Object.fromEntries(Array.from({ length: 600 }, (_, i) => [`key:k${i}`, { i }])))
    const tried = await runInDurableObject(stubOf(t.tenant), async (i: Tenant) => {
      i.run('UPDATE outbox SET retry_at = 0 WHERE tenant = ?', t.tenant)
      await i.alarm()
      return kv.sent.length
    })
    expect(tried).toBe(500)
    kv.takes = () => 1
    // The alarms that follow by themselves: the rest at once, and each refused one after a second.
    await emptied(t.tenant, 10_000)
    expect(kv.records.size).toBe(600)
    expect(await alarmAt(t.tenant)).toBeNull()
  })
})

describe('who goes first', () => {
  it('keys before settings, and among keys by turns the newest and the oldest', async () => {
    const t = await newTenant('kv')
    const kv = await new Kv(() => 60).on(t.tenant)
    const names = ['s1', 's2', 's3', 's4', 's5', 's6', 's7', 'key:1', 'key:2', 'key:3', 'key:4', 'key:5']
    await queue(t.tenant, Object.fromEntries(names.map((n) => [n, {}])))
    await runInDurableObject(stubOf(t.tenant), (i: Tenant) => {
      i.run('UPDATE outbox SET retry_at = 0 WHERE tenant = ?', t.tenant)
      return i.alarm()
    })
    expect(kv.sent).toEqual(['s1', 's2', 's3', 's4', 's5', 'key:5', 'key:1', 'key:4', 'key:2', 'key:3', 's6', 's7'])
  })
})

describe('an object that is lost', () => {
  const put = (t: { admin: string }, n: number) => call(t.admin, 'PUT', '/settings/limits', { value: { active_series: n } })
  const values = (kv: Kv) => kv.landed.map((w) => w.value.active_series)

  it('evicted with a record waiting: the next one writes the newest, and nothing older after it', async () => {
    const t = await newTenant('kv')
    const kv = await new Kv(() => 'refused').on(t.tenant)
    const first = put(t, 1)
    await wait(100)
    const second = put(t, 2)
    expect([(await first).body.kv, (await second).body.kv]).toEqual(['pending', 'pending'])
    await evictDurableObject(stubOf(t.tenant))
    kv.takes = () => 20
    await kv.on(t.tenant)
    expect(await alarmNow(t.tenant)).toBe(true)
    expect(values(kv)).toEqual([2])
    expect(await waiting(t.tenant)).toEqual([])
  })

  it('between a write and the note that it was done: the record is written again, or a newer one, never an older', { timeout: 20_000 }, async () => {
    for (const newer of [false, true]) {
      const t = await newTenant('kv')
      const kv = new Kv()
      // KV has the record; the object never hears of it.
      kv.takes = (name, value) => {
        kv.land(name, value)
        return 'lost'
      }
      await kv.on(t.tenant)
      const asked = put(t, 1).catch(() => null)
      await wait(200)
      expect(values(kv)).toEqual([1])
      await crash(t.tenant)
      await asked
      expect(await waiting(t.tenant)).toMatchObject([{ value: '{"active_series":1}' }])

      kv.takes = () => 20
      await kv.on(t.tenant)
      if (newer) expect((await put(t, 2)).body.kv).toBe('published')
      else expect(await alarmNow(t.tenant)).toBe(true)
      expect(values(kv)).toEqual(newer ? [1, 2] : [1, 1])
      expect(await waiting(t.tenant)).toEqual([])
    }
  })

  it('with a write still on its way: that one lands before the next object writes a newer one', async () => {
    const t = await newTenant('kv')
    const kv = await new Kv(() => 'lost').on(t.tenant)
    const asked = put(t, 1).catch(() => null)
    await wait(100)
    expect(kv.sent).toHaveLength(1)
    await crash(t.tenant)
    await asked
    const late = wait(600).then(() => kv.land(`limits:${t.tenant}`, { active_series: 1 }))
    kv.takes = () => 20
    await kv.on(t.tenant)
    const res = await put(t, 2)
    await late
    expect(values(kv)).toEqual([1, 2])
    expect(res.body.kv).toBe('published')
  })

  it('in the turn of a commit: the alarm of the change writes what its request did not get to', async () => {
    const t = await keysOf(0)
    const kv = await new Kv(() => 'lost').on(t.tenant)
    const asked = t.disable(t.last).catch(() => null)
    await wait(100)
    await crash(t.tenant)
    await asked
    kv.takes = () => 20
    await kv.on(t.tenant)
    const at = (await alarmAt(t.tenant))!
    expect(at - Date.now()).toBeGreaterThan(0)
    expect(at - Date.now()).toBeLessThanOrEqual(5_000)
    await emptied(t.tenant, 8_000) // by itself
    expect(kv.records.get(`key:${t.last.keyId}`)).toMatchObject({ disabled: true })
  }, 15_000)
})

describe('a queue that another release left or will read', () => {
  it('several records of one name, with no time of a next try: the newest of each is written, once', async () => {
    const t = await newTenant('kv')
    const kv = await new Kv().on(t.tenant)
    await runInDurableObject(stubOf(t.tenant), async (_i, s) => {
      // The statement of the releases before this one.
      for (let n = 1; n <= 40; n++) {
        for (const [name, value] of [[`key:k${n % 4}`, n % 8 < 4 ? { n } : null], ['revocation:x', { generation: n }], [`limits:${t.tenant}`, { active_series: n }]] as const) {
          s.storage.sql.exec('INSERT INTO outbox (tenant, kv_key, value, expiration, created_at) VALUES (?, ?, ?, ?, ?)', t.tenant, name, value === null ? null : JSON.stringify(value), null, Date.now())
        }
      }
      await s.storage.setAlarm(Date.now() + 30_000)
    })
    expect(await runDurableObjectAlarm(stubOf(t.tenant))).toBe(true)
    expect(await waiting(t.tenant)).toEqual([])
    expect(Object.fromEntries(kv.landed.map((w) => [w.name, w.value]))).toEqual({ 'key:k0': { n: 40 }, 'key:k1': null, 'key:k2': null, 'key:k3': null, 'revocation:x': { generation: 40 }, [`limits:${t.tenant}`]: { active_series: 40 } })
    expect(kv.landed).toHaveLength(6)
  })

  it('a change made while such records wait is answered and written as ever, and the alarm is due at once for them', async () => {
    const t = await keysOf(0)
    const kv = await new Kv().on(t.tenant)
    await runInDurableObject(stubOf(t.tenant), (_i, s) => void s.storage.sql.exec('INSERT INTO outbox (tenant, kv_key, value, expiration, created_at) VALUES (?, ?, ?, NULL, ?)', t.tenant, 'key:left', '{"n":1}', Date.now() - 60_000))
    const res = await t.disable(t.last)
    expect([res.status, res.body.kv]).toEqual([200, 'published'])
    await emptied(t.tenant, 5_000) // by itself
    expect(kv.records.get('key:left')).toEqual({ n: 1 })
  })

  it('what this release queues can be read and removed by the one before: in the order of the changes, one row a name', async () => {
    const t = await newTenant('kv')
    await queue(t.tenant, { 'key:a': { n: 1 }, 'key:b': { n: 1 } })
    await queue(t.tenant, { 'key:a': { n: 2 } })
    const drained = await runInDurableObject(stubOf(t.tenant), (_i, s) => {
      const out: unknown[] = []
      for (;;) {
        const row = s.storage.sql.exec('SELECT seq, kv_key, value, expiration FROM outbox WHERE tenant = ? ORDER BY seq LIMIT 1', t.tenant).toArray()[0]
        if (!row) return out
        out.push([row.kv_key, row.value])
        s.storage.sql.exec('DELETE FROM outbox WHERE tenant = ? AND seq = ?', t.tenant, row.seq)
      }
    })
    expect(drained).toEqual([['key:b', '{"n":1}'], ['key:a', '{"n":2}']])
  })
})

describe('what a change reads', () => {
  it('does not grow with the queue', { timeout: 30_000 }, async () => {
    const t = await keysOf(20)
    await new Kv().on(t.tenant)
    const read: Record<number, number> = {}
    for (const rows of [5, 500]) {
      await queue(t.tenant, Object.fromEntries(Array.from({ length: rows }, (_, n) => [`key:waits${n}`, { n }])), Date.now() + 3_600_000)
      expect(await waiting(t.tenant)).toHaveLength(rows)
      const opened: { rowsRead: number }[] = []
      let restore = () => {}
      await runInDurableObject(stubOf(t.tenant), (_i, s) => {
        const sql = s.storage.sql
        const real = sql.exec
        sql.exec = function (...a: Parameters<typeof real>) {
          const cursor = real.apply(sql, a)
          opened.push(cursor)
          return cursor
        } as typeof real
        restore = () => void (sql.exec = real)
      })
      expect((await t.disable(t.keys[rows === 5 ? 0 : 1]!)).body.kv).toBe('published')
      await runInDurableObject(stubOf(t.tenant), () => restore())
      read[rows] = opened.reduce((sum, c) => sum + c.rowsRead, 0)
    }
    console.log(`rows read for one key change: ${JSON.stringify(read)}`)
    expect(Math.abs(read[500]! - read[5]!)).toBeLessThanOrEqual(3) // a row more or less by the clock; 495 records more
    expect(read[500]).toBeLessThan(200)
  })
})
