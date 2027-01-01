/**
 * What the ledger says of itself (contracts/say.ts; design/DECISIONS.md D113): a failure that lasts is
 * one line when it starts, one when it changes and one when it is over, however often it is met and
 * however often the object is evicted meanwhile; and a stream incarnation whose shard lost its storage
 * is one line and one field in the change log.
 */
import { evictDurableObject, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { expect, describe, it, onTestFinished } from 'vitest'
import { listen } from '../../contracts/test/listen'
import { Ledger } from '../src/ledger'
import { INC, S, T0, breakR2, everything, failure, file, heal, loggedOf, loseStorage, open, pair, readLog, tenantName, unit, type Stub } from './helpers'

/** What is said of `tenant` from here on: the lines of an event, or all of them. */
function hearing(tenant: string) {
  const { lines, stop } = listen()
  onTestFinished(stop)
  return (event?: string) => lines.filter((l) => l.tenant === tenant && (!event || l.event === event))
}
const alarms = async (l: Stub, n: number) => {
  for (let i = 0; i < n; i++) await runDurableObjectAlarm(l)
}
interface Knobs { stateMaxBytes: number; checkpointEvery: number; checkpointByLogBytes: boolean; checkpointOneObjectBytes: number; checkpointRetryAt: number }
const set = (l: Stub, knobs: Partial<Knobs>) => runInDurableObject(l, (i: Ledger) => void Object.assign(i, knobs))
/** Lines there must be by now of writes that fail: none before the third in a row. (On a slow machine the object's own alarm has tried as well.) */
const due = async (l: Stub, count: 'failures' | 'checkpointFailures') => ((await runInDurableObject(l, (i: Ledger) => (i as unknown as Record<string, number>)[count]!)) < 3 ? 0 : 1)

describe('a failure of the ledger that lasts', () => {
  it('nothing is said of one that works, starts from its log again aside', async () => {
    const { tenant, l } = open(tenantName('quiet'))
    const said = hearing(tenant)
    await set(l, { checkpointEvery: 1 })
    await l.registerStream({ shard: S, incarnation: INC })
    await l.registerStream({ shard: S, incarnation: INC })
    await l.addUnit(pair(1, 1))
    await l.addUnit(pair(1, 1))
    await l.drain()
    await evictDurableObject(l)
    await l.addUnit(pair(2, 2))
    await alarms(l, 2)
    expect(await loggedOf(l)).toBe(2)
    expect(said()).toEqual([])
    // Its storage lost, everything logged comes back: a line, and no error of its own after it.
    await loseStorage(l)
    await everything(l)
    expect(said()).toMatchObject([{ event: 'ledger.restarted', level: 'error', from: 'segments', version: 3, files: 4, streams: 1 }])
  })

  it('its log cannot be written: said at the third failure in a row, once over evictions, and when it is written again', async () => {
    const { tenant, l } = open(tenantName('unwritten'))
    await l.addUnit(pair(1, 1))
    await l.drain()
    const said = hearing(tenant)
    await breakR2(l)
    await l.addUnit(pair(2, 2))
    await alarms(l, 2)
    expect(said()).toHaveLength(await due(l, 'failures'))
    await alarms(l, 3)
    expect(said()).toMatchObject([{ event: 'ledger.log', level: 'error', state: 'starts', error: 'Error' }])
    // The words of the failure are not viz's own.
    expect(said()[0]).not.toHaveProperty('text')
    await evictDurableObject(l)
    await breakR2(l)
    await alarms(l, 4)
    expect(said()).toHaveLength(1)
    await heal(l)
    await alarms(l, 2)
    expect(await loggedOf(l)).toBe(2)
    expect(said().slice(1)).toEqual([{ event: 'ledger.log', level: 'log', state: 'over', since: said()[0]!.since, tenant }])
  })

  it('its log cannot go on: said at once, with what is wrong; another fault is a change; an operator\'s restart ends it', async () => {
    const { tenant, l } = open(tenantName('stuck'))
    await l.addUnit(pair(1, 1))
    await l.drain()
    for (const n of [2, 3, 4]) await l.addUnit(pair(n, n))
    const said = hearing(tenant)
    const skip = () => runInDurableObject(l, (_i, st) => void st.storage.sql.exec(`DELETE FROM outbox WHERE version = (SELECT MIN(version) FROM outbox)`))
    await skip()
    await alarms(l, 3)
    expect(said()).toMatchObject([{ event: 'ledger.log', level: 'error', state: 'starts', error: 'LogDiscontinuity', text: expect.stringMatching(/outbox starts at version 4, the log ends at 2; operator/) }])
    await skip()
    await alarms(l, 2)
    expect(said().slice(1)).toMatchObject([{ event: 'ledger.log', state: 'changes', since: said()[0]!.since, text: expect.stringMatching(/outbox starts at version 5, the log ends at 2/) }])
    expect((await runInDurableObject(l, (i: Ledger) => i.restartFromSqlite())).from).toBe('sqlite')
    expect(said().slice(2).map((x) => [x.event, x.state ?? x.from])).toEqual([['ledger.log', 'over'], ['ledger.restarted', 'sqlite']])
  })

  it('it cannot start', async () => {
    const tenant = tenantName('unstarted')
    const said = hearing(tenant)
    const proto = Ledger.prototype as unknown as { latestIncarnation(this: Ledger): Promise<number | null> }
    const real = proto.latestIncarnation
    proto.latestIncarnation = async () => { throw new Error('injected: R2 list failed') }
    const { l } = open(tenant)
    try {
      for (let i = 0; i < 2; i++) {
        expect(await failure(l, (x) => x.plan({ table: 'metric_samples', minTs: 0, maxTs: 1 }))).toMatch(/ledger_unavailable/)
        await alarms(l, 2)
        await evictDurableObject(l)
      }
    } finally {
      proto.latestIncarnation = real
    }
    expect(said()).toMatchObject([{ event: 'ledger.start', level: 'error', state: 'starts', error: 'Error' }])
    await everything(l)
    // A new tenant's first start is no restart.
    expect(said().slice(1)).toEqual([{ event: 'ledger.start', level: 'log', state: 'over', since: said()[0]!.since, tenant }])
  })

  it.each([['in one object, said at once: it is tried again after the next change only', 1e12, 0], ['in parts, said at the third failure: the alarm tries again', -1, 2]])('its checkpoints cannot be written: %s', async (_how, checkpointOneObjectBytes, quiet) => {
    const { tenant, l } = open(tenantName('unchecked'))
    await set(l, { checkpointEvery: 1, checkpointByLogBytes: false, checkpointOneObjectBytes })
    await breakR2(l, (key) => key.includes('/ckpt-'))
    const said = hearing(tenant)
    let n = 0
    const tries = async (times: number) => {
      for (let i = 0; i < times; i++) {
        if (n === 0 || checkpointOneObjectBytes > 0) await l.addUnit(pair(++n, n))
        await set(l, { checkpointRetryAt: 0 })
        await alarms(l, 1)
      }
    }
    await tries(quiet)
    expect(said()).toHaveLength(await due(l, 'checkpointFailures'))
    await tries(3)
    expect(said()).toMatchObject([{ event: 'ledger.checkpoint', level: 'error', state: 'starts', error: 'Error', version: 2 }])
    await heal(l)
    await tries(3)
    expect(said().slice(1)).toEqual([{ event: 'ledger.checkpoint', level: 'log', state: 'over', since: said()[0]!.since, tenant }])
  })

  it('it is full: until a unit fits with room to spare, not by turns with every one that fits', async () => {
    const { tenant, l } = open(tenantName('fullsaid'))
    await set(l, { stateMaxBytes: 4_000 })
    const said = hearing(tenant)
    const of = (n: number, bytes: number) => unit(n, n, [file(`u${n}`, { index: 'i'.repeat(bytes) })])
    expect(await l.addUnit(of(1, 2_000))).toMatchObject({ status: 'ok' })
    expect(said()).toEqual([])
    for (let i = 0; i < 2; i++) expect(await l.addUnit(of(2, 2_000))).toMatchObject({ status: 'full' })
    expect(said()).toMatchObject([{ event: 'ledger.full', level: 'error', state: 'starts', limitBytes: 4_000, stateBytes: expect.any(Number) }])
    // One that just fits leaves it full in all but name.
    const { stateBytes } = await l.logStatus()
    const overhead = stateBytes - 2_000
    expect(await l.addUnit(of(2, 4_000 - stateBytes - overhead - 20))).toMatchObject({ status: 'ok' })
    await evictDurableObject(l)
    await set(l, { stateMaxBytes: 4_000 })
    expect(await l.addUnit(of(3, 2_000))).toMatchObject({ status: 'full' })
    expect(said()).toHaveLength(1)
    await l.replace({ remove: (await everything(l)).files.map((f) => f.key), add: [file('merged', { level: 1 })] })
    expect(await l.addUnit(of(3, 100))).toMatchObject({ status: 'ok' })
    expect(said().slice(1)).toEqual([{ event: 'ledger.full', level: 'log', state: 'over', since: said()[0]!.since, tenant }])
  })
})

describe('a shard that lost its storage', () => {
  it('its incarnation is declared lost once: in the change log and in a line, with how far it had come', async () => {
    const { tenant, l } = open(tenantName('lost'))
    const said = hearing(tenant)
    await l.registerStream({ shard: S, incarnation: INC })
    await l.addUnit(unit(1, 4, [file('a', { minTs: T0, maxTs: T0 + 60_000 }), file('b', { minTs: T0, maxTs: T0 + 90_000, table: 'metric_series' })]))
    // Rows of an earlier time do not move it back; nor does an eviction forget it.
    await l.addUnit(unit(5, 9, [file('c', { minTs: T0 - 60_000, maxTs: T0 })]))
    await evictDurableObject(l)
    const before = Date.now()
    for (let i = 0; i < 2; i++) await l.registerStream({ shard: S, incarnation: INC + 1000 })
    expect(said()).toMatchObject([{ event: 'stream.lost', level: 'error', tenant, shard: S, incarnation: INC, next: INC + 1000, seq: 9, through: new Date(T0 + 90_000).toISOString() }])
    expect(Date.parse(said()[0]!.until as string)).toBeGreaterThanOrEqual(before)
    // The next one had written nothing yet that reached files.
    await l.registerStream({ shard: S, incarnation: INC + 2000 })
    expect(said().slice(1)).toMatchObject([{ event: 'stream.lost', incarnation: INC + 1000, seq: 0, through: null }])
    const registered = (await readLog(tenant, l)).filter((c) => c.kind === 'register_stream')
    expect(registered.map((c) => c.lost)).toEqual([undefined, { incarnation: INC, seq: 9, through: T0 + 90_000 }, { incarnation: INC + 1000, seq: 0, through: null }])
    expect(registered[1]!.at).toBeGreaterThanOrEqual(before)
    // Another shard's first incarnation replaces nothing.
    await l.registerStream({ shard: 'pool/1', incarnation: INC })
    expect(said()).toHaveLength(2)
  })

  it('a ledger that started again from its log knows how far the units it replayed came, and says so when it does not', async () => {
    const { tenant, l } = open(tenantName('lostlater'))
    /** Everything it knows, read again from what it logged. */
    const again = async () => {
      await l.drain()
      await loseStorage(l)
      await everything(l)
    }
    const said = hearing(tenant)
    await l.addUnit(unit(1, 1, [file('a', { maxTs: T0 + 5_000 })]))
    await again()
    await l.registerStream({ shard: S, incarnation: INC + 1 })
    expect(said('stream.lost')).toMatchObject([{ incarnation: INC, seq: 1, through: new Date(T0 + 5_000).toISOString() }])
    // Its successor wrote nothing: what the lost one had written is not its own.
    await again()
    await l.registerStream({ shard: S, incarnation: INC + 2 })
    expect(said('stream.lost').slice(1)).toMatchObject([{ incarnation: INC + 1, seq: 0, through: null }])
    await l.addUnit(unit(1, 1, [file('b', { maxTs: T0 + 9_000 })], S, INC + 2))
    await l.drain()
    // From SQLite the state goes into a new base, which has no such time.
    await runInDurableObject(l, (i: Ledger) => i.restartFromSqlite())
    await again()
    await l.registerStream({ shard: S, incarnation: INC + 3 })
    expect(said('stream.lost').slice(2)).toMatchObject([{ incarnation: INC + 2, seq: 1, through: null }])
    // A unit, and the incarnation that replaced its writer, replayed one after the other: the time is not the successor's.
    await l.addUnit(unit(1, 1, [file('c', { maxTs: T0 + 12_000 })], S, INC + 3))
    await l.registerStream({ shard: S, incarnation: INC + 4 })
    await again()
    await l.registerStream({ shard: S, incarnation: INC + 5 })
    expect(said('stream.lost').slice(3)).toMatchObject([{ incarnation: INC + 3, through: new Date(T0 + 12_000).toISOString() }, { incarnation: INC + 4, seq: 0, through: null }])
  })
})
