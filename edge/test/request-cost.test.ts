/**
 * What one request may take of an isolate and of a shard (contracts/BATCH.md, "Decode limits"):
 * batches in memory, bytes of batches, label bytes read, comparisons in the series table. A request
 * past a limit is refused as a whole, but for histograms and summaries, which are refused one by one.
 */
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import type { PoolMap } from '../../shard/src/pool'
import type { AppendRequest, Shard } from '../../shard/src/shard'
import { type Batch, Collector, MAX_COMPARED, buildBatches } from '../src/batch'
import { clearCaches } from '../src/index'
import { DEFAULT_LIMITS, type Limits } from '../src/limits'
import { decodeOtlpJson, decodeOtlpProto } from '../src/otlp'
import { type BuildBatches, appendAll } from '../src/route'
import { decodeVZB1, made, makeKey, newTenant, otlpProto, postOtlp, postWrite, setPool, tail } from './helpers'
import { type ResourceM, postSignal, signalPool, storedBatches, tracesProto } from './otelhelpers'
import { kvs, ld, lokiReq, record, request as signalRequest, status } from './wire'

type J = Record<string, any>
const now = Date.now()
const at = (ms: number): string => `${BigInt(ms) * 1_000_000n}`
const str = (key: string, v: string): J => ({ key, value: { stringValue: v } })
const resource = (metrics: J[], attributes: J[] = []): J => ({ resource: { attributes: [str('service.name', 'svc'), ...attributes] }, scopeMetrics: [{ metrics }] })
const gauge = (points: J[], name = 'g'): J => ({ name, gauge: { dataPoints: points.map((p) => ({ timeUnixNano: at(now), asDouble: 1, ...p })) } })
const histogram = (points: J[]): J => ({ name: 'h', histogram: { aggregationTemporality: 2, dataPoints: points.map((p) => ({ timeUnixNano: at(now), count: '1', ...p })) } })
const n = (i: number): J => ({ attributes: [str('n', String(i))] })
/** A label of `bytes` bytes, in as many attributes as that takes. */
const wide = (bytes: number): J[] => Array.from({ length: Math.ceil(bytes / 8000) }, (_, i) => str(`w${i}`, 'x'.repeat(8000)))

function decode(resourceMetrics: J[], limits: Partial<Limits> = {}, json = false): Collector {
  const req = { resourceMetrics }
  const body = json ? new TextEncoder().encode(JSON.stringify(req)) : otlpProto(req)
  const c = new Collector({ ...DEFAULT_LIMITS, ...limits }, now, body.length)
  ;(json ? decodeOtlpJson : decodeOtlpProto)(body, c)
  return c
}
const plan = (c: Collector) => buildBatches(c, new Int32Array(c.nSeries), c.limits.maxBatchBytes)

async function tenant(slots = 1) {
  const t = newTenant('cost')
  const key = await makeKey(t)
  const map: PoolMap = { pool: `cost/${t}`, slots, spread: slots, epoch: 1 }
  await setPool(t, map)
  clearCaches()
  return { tenant: t, key, map }
}

async function sha(bytes: Uint8Array): Promise<string> {
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes.slice()))].map((b) => b.toString(16).padStart(2, '0')).join('')
}

describe('a request has at most six batches in memory', () => {
  it('whatever it was decoded into: 12 shards of 4 batches', async () => {
    const t = await tenant(12)
    // Labels that let no two series be in one batch.
    const c = decode(Array.from({ length: 48 }, (_, i) => resource([gauge([n(i)])], [str('service.instance.id', String(i)), ...wide(40_000)])), { maxBatchBytes: 65_536 })
    const all: Batch[] = []
    const alive = () => all.filter((b) => b.bytes.byteLength > 0).length
    let most = 0
    // Slots of our own, so that each has as many.
    const build: BuildBatches = (_, max) => new Map([...buildBatches(c, Int32Array.from({ length: c.nSeries }, (_, i) => i % 12), max)].map(([slot, list]) => [slot, list.map((p) => ({
      ...p,
      make: () => {
        const b = p.make()
        all.push(b)
        most = Math.max(most, alive())
        return b
      },
    }))]))
    let open = 0
    const seen = { open: 0, alive: 0, rows: 0, wrong: 0 }
    const append = async (req: AppendRequest) => {
      seen.open = Math.max(seen.open, ++open)
      seen.alive = Math.max(seen.alive, alive())
      if ((await sha(req.payload)) !== req.fingerprint) seen.wrong++
      await new Promise((r) => setTimeout(r, 2))
      seen.rows += decodeVZB1(req.payload).rows.length
      open--
      return { status: 'ok', incarnation: 'one', seq: 1, duplicate: false }
    }
    const SHARD = { idFromName: (name: string) => name, get: () => ({ append, reserve: async () => ({ status: 'ok', token: 'grant', expiresInMs: 5000 }), release: async () => {} }) } as unknown as DurableObjectNamespace<Shard>
    expect(await appendAll({ ...env, SHARD }, t.tenant, c, 'metrics', build)).toMatchObject({ status: 'ok', rows: 48, batches: 48 })
    expect(seen).toEqual({ open: 6, alive: 6, rows: 48, wrong: 0 })
    // One more while the fingerprints are made: the one in hand.
    expect(most).toBeLessThanOrEqual(7)
    expect(alive()).toBe(0)
  })

  it('one of no more than six batches makes each of them once', async () => {
    const t = await tenant()
    for (const [batches, expected] of [[6, 6], [7, 13]] as const) {
      const c = decode([resource([gauge(Array.from({ length: batches }, (_, i) => n(i)))], wide(40_000))], { maxBatchBytes: 65_536 })
      let times = 0
      const build: BuildBatches = (slots, max) => new Map([...buildBatches(c, slots, max)].map(([slot, list]) => [slot, list.map((p) => ({ ...p, make: () => (times++, p.make()) }))]))
      expect(await appendAll(env, t.tenant, c, 'metrics', build)).toMatchObject({ status: 'ok', rows: batches, batches })
      expect(times).toBe(expected)
    }
  })

  it('puts the points of one series together, so that its labels are in as few batches as can be', () => {
    // Four exports of 20 series, two of which fill a batch.
    const labels = wide(400_000)
    const c = decode([resource(Array.from({ length: 4 }, (_, k) => gauge(Array.from({ length: 20 }, (_, i) => ({ ...n(i), timeUnixNano: at(now - 1000 * k) })))), labels)])
    const batches = made(plan(c)).map((b) => decodeVZB1(b.bytes))
    expect(batches.map((b) => [b.series.length, b.rows.length])).toEqual(Array(10).fill([2, 8]))
    // Within a series they stay as they came: of two at one time the last is the one that is read.
    expect(batches[0]!.rows.map((r) => Number(r.ts) - now)).toEqual([0, -1000, -2000, -3000, 0, -1000, -2000, -3000])
  })
})

describe('the batches of a request take at most maxAppendBytes', () => {
  it('has its documented default', () => expect([DEFAULT_LIMITS.maxAppendBytes, DEFAULT_LIMITS.maxLabelBytes]).toEqual([48 << 20, 128 << 20]))

  it('metrics: exactly as many are taken, one byte less is a 413', () => {
    const metrics = [resource([gauge(Array.from({ length: 30 }, (_, i) => n(i)))], wide(100_000))]
    const c = decode(metrics)
    const batches = made(plan(c))
    expect(batches.length).toBeGreaterThan(2)
    const total = batches.reduce((sum, b) => sum + b.bytes.length, 0)
    expect(status(() => plan(decode(metrics, { maxAppendBytes: total })))).toBe('ok')
    expect(status(() => plan(decode(metrics, { maxAppendBytes: total - 1 })))).toBe(413)
  })

  it('every signal: 413 that says what to do, and nothing is stored', async () => {
    const t = await tenant(2)
    // Batches of a few rows, of senders on both shards; a limit that one batch fits and all do not.
    const limits = (maxAppendBytes: number) => ({ env: { INGEST_LIMITS: JSON.stringify({ maxBatchBytes: 4096, maxAppendBytes }) } })
    const services = Array.from({ length: 10 }, (_, i) => `svc-${i}`)
    const pad = 'x'.repeat(1000)
    const spans: ResourceM[] = services.map((s, i) => ({ attrs: [['service.name', { s }]], scopes: [{ name: 'lib', spans: [{ traceId: new Uint8Array(16).fill(i + 1), spanId: new Uint8Array(8).fill(i + 1), name: 'op', start: BigInt(at(now)), end: BigInt(at(now)), attrs: [['pad', { s: pad }]] }] }] }))
    const cat = (parts: Uint8Array[]) => Uint8Array.from(parts.flatMap((p) => [...p]))
    const logs = cat(services.map((s) => signalRequest(ld(0x0a, kvs('service.name', s)), record(ld(0x32, kvs('pad', pad))))))
    const sends: [string, (o: ReturnType<typeof limits>) => Promise<Response>][] = [
      ['Remote Write', (o) => postWrite(t.key, services.map((job) => ({ labels: [['__name__', 'up'], ['job', job], ['pad', pad]], samples: [{ ts: now, value: 1 }] })), o)],
      ['OTLP metrics', (o) => postOtlp(t.key, otlpProto({ resourceMetrics: services.map((s) => ({ resource: { attributes: [str('service.name', s), str('pad', pad)] }, scopeMetrics: [{ metrics: [gauge([{}])] }] })) }), 'application/x-protobuf', o)],
      ['OTLP traces', (o) => postSignal('/v1/traces', t.key, tracesProto(spans), 'application/x-protobuf', o)],
      ['OTLP logs', (o) => postSignal('/v1/logs', t.key, logs, 'application/x-protobuf', o)],
    ]
    const stored = async () => [
      (await tail(t.map, t.tenant)).length, ...(await Promise.all((['traces', 'logs'] as const).map(async (s) => [...(await storedBatches(signalPool(t.map, s), t.tenant)).values()].flat().length))),
    ]
    for (const [name, send] of sends) {
      const res = await send(limits(8192))
      expect([name, res.status]).toEqual([name, 413])
      expect(await res.text()).toContain('request makes more than 8192 bytes of batches; send smaller requests')
    }
    expect(await stored()).toEqual([0, 0, 0])
    for (const [name, send] of sends) expect([name, (await send(limits(1 << 20))).status]).toEqual([name, name === 'Remote Write' ? 204 : 200])
    const after = await stored()
    expect(after[0]).toBe(20)
    expect(Math.min(...after)).toBeGreaterThan(2)
  })

  it('Loki push: the same', async () => {
    const t = await tenant()
    const body = lokiReq('{job="a"}', Array.from({ length: 10 }, () => ld(0x12, new TextEncoder().encode('x'.repeat(1000)))))
    const { snappyCompress } = await import('./helpers')
    const res = await postSignal('/loki/api/v1/push', t.key, snappyCompress(body), 'application/x-protobuf', { env: { INGEST_LIMITS: JSON.stringify({ maxBatchBytes: 4096, maxAppendBytes: 8192 }) } })
    expect([res.status, await res.text()]).toEqual([413, expect.stringContaining('send smaller requests')])
  })
})

describe('the labels of a request are read up to maxLabelBytes', () => {
  const labels = wide(80_000)
  /** What one point under `labels` reads, and `count` of them one after another: the name of their metric is written once for all. */
  const NAME = '__name__g'.length
  const once = decode([resource([gauge([n(0)])], labels)]).labelBytes
  const reads = (count: number): number => count * (once - NAME) + NAME

  it('not for a point that has no value or no time to be stored at', () => {
    expect(once).toBeGreaterThan(80_000)
    for (const json of [false, true]) {
      const none = decode([resource([gauge([{ ...n(0), timeUnixNano: '0' }, { ...n(1), timeUnixNano: at(now + 3_600_000) }, { ...n(2), asDouble: undefined }]), histogram([{ ...n(3), timeUnixNano: '0' }, { ...n(4), bucketCounts: ['1', '2'] }])], labels)], {}, json)
      expect([none.labelBytes, none.nSeries, none.rejectedTotal]).toEqual([0, 0, 5])
    }
  })

  it('once for points that follow one another in a series, and for each that does not', () => {
    const one = decode([resource([gauge(Array.from({ length: 100 }, () => n(0)))], labels)])
    expect([one.labelBytes, one.nRows, one.nSeries]).toEqual([once, 100, 1])
    const turns = decode([resource([gauge(Array.from({ length: 100 }, (_, i) => n(i % 2)))], labels)])
    expect([turns.labelBytes, turns.nRows, turns.nSeries]).toEqual([reads(100), 100, 2])
    // Another metric is another series, and attributes that differ anywhere are.
    const other = decode([resource([gauge([n(0)]), gauge([n(0)], 'i'), gauge([{ attributes: [str('n', '0'), str('m', '0')] }, { attributes: [str('n', '0'), str('m', '1')] }, { attributes: [str('n', '0')] }])])])
    expect([other.nSeries, other.nRows]).toEqual([4, 5])
  })

  it('counts labels without a value, which are looked at and dropped', () => {
    const empty = Array.from({ length: 5000 }, (_, i) => str(`e${i}`, ''))
    expect(decode([resource([gauge([n(0), n(1), n(0)])], empty)]).labelBytes).toBeGreaterThan(3 * 5000)
  })

  it('counts what it takes to put labels in order', () => {
    // A thousand characters that two names share are read once more to tell which comes first.
    const same = 'k'.repeat(900)
    const read = (...keys: string[]) => decode([resource([gauge([{ attributes: keys.map((k) => str(k, 'v')) }])])]).labelBytes
    const apart = read(`a${same}`, `b${same}`)
    expect(read(`${same}a`, `${same}b`)).toBeGreaterThan(apart + 890)
    // Out of order: each one is compared with all that are there.
    const keys = Array.from({ length: 30 }, (_, i) => `${same}${String(i).padStart(2, '0')}`)
    expect(read(...keys.reverse()) - read(...keys.reverse())).toBeGreaterThan((29 * 28 / 2) * 900)
  })

  it('gauges and sums past it: 413 that says what to do, nothing stored', async () => {
    const t = await tenant()
    const body = otlpProto({ resourceMetrics: [resource([gauge(Array.from({ length: 10 }, (_, i) => n(i % 2)))], labels)] })
    const limits = (maxLabelBytes: number) => ({ env: { INGEST_LIMITS: JSON.stringify({ maxLabelBytes }) } })
    // Asked before each point: the tenth needs a byte more than nine have read.
    const over = await postOtlp(t.key, body, 'application/x-protobuf', limits(reads(9)))
    expect(over.status).toBe(413)
    expect(await over.text()).toContain(`request has more than ${reads(9)} bytes of labels, those of a resource counted for each of its points; send smaller requests`)
    expect(await tail(t.map, t.tenant)).toEqual([])
    expect((await postOtlp(t.key, body, 'application/x-protobuf', limits(reads(9) + 1))).status).toBe(200)
    expect((await tail(t.map, t.tenant)).length).toBe(10)
  })

  it('histograms past it are refused one by one, also in the middle of one, and the gauges are stored', () => {
    // Four series each: two buckets, no sum, and a count is three; the first is measured before.
    const metrics = [resource([histogram(Array.from({ length: 4 }, (_, i) => ({ ...n(i), bucketCounts: ['1', '0'], explicitBounds: [1] }))), gauge([n(0), n(1)])], labels)]
    const all = decode(metrics)
    expect([all.nRows, all.rejectedTotal]).toEqual([2 + 4 * 3, 0])
    let partly = 0
    for (let k = 2; k <= 18; k++) {
      const c = decode(metrics, { maxLabelBytes: k * once + 100 })
      const points = (c.nRows - 2) / 3
      expect(Number.isInteger(points)).toBe(true)
      expect(points + c.rejectedTotal).toBe(4)
      // Never more than one series' labels past it.
      expect(c.labelBytes).toBeLessThan((k + 2) * once)
      if (points < 4) expect(c.rejectionSummary()).toContain(`${4 - points} histogram or summary that did not fit the limits of one request (send fewer data points per request`)
      if (points > 0 && points < 4) partly++
    }
    expect(partly).toBeGreaterThan(5)
  })
})

describe('the series table', () => {
  const enc = new TextEncoder()
  /** Label pairs as a decoder hands them on. */
  const add = (c: Collector, labels: [string, string][]): number => {
    const parts = labels.flat().map((x) => enc.encode(x))
    const offs = new Int32Array(2 * parts.length)
    let p = 0
    parts.forEach((x, k) => {
      offs[2 * k] = p
      offs[2 * k + 1] = p += x.length
    })
    return c.addSeries(Uint8Array.from(parts.flatMap((x) => [...x])), offs, labels.length)
  }
  const numbered = (i: number): [string, string][] => [['__name__', 'm'], ['n', String(i).padStart(80, '0')]]

  it('grows by doubling, also at the limit, and is copied for no point of a series it has', () => {
    const proto = ArrayBuffer.prototype as unknown as { transfer(n?: number): ArrayBuffer }
    const real = proto.transfer
    let copies = 0
    proto.transfer = function (this: ArrayBuffer, size) {
      copies++
      return real.call(this, size)
    }
    try {
      const limits = { ...DEFAULT_LIMITS, maxDecodedBytes: 200_000, maxBatchBytes: 4096 }
      const c = new Collector(limits, now, 0)
      const bytes = 12 + 4 + 8 + 1 + 4 + 1 + 80
      const fit = Math.floor(limits.maxDecodedBytes / bytes)
      for (let i = 0; i < fit; i++) expect(add(c, numbered(i))).toBe(i)
      expect(copies).toBeLessThanOrEqual(6)
      const before = copies
      for (let i = 0; i < 1000; i++) expect(add(c, numbered(i))).toBe(i)
      expect(copies - before).toBeLessThanOrEqual(1)
      expect(status(() => add(c, numbered(fit)))).toBe(413)
      // Nor when each entry that is looked for is a little longer than the one before it.
      const longer = (i: number): [string, string][] => [['__name__', 'm'], ['n', String(i).padStart(80 + i, '0')]]
      const full = new Collector(limits, now, 0)
      let n = 0
      while (status(() => add(full, n < 200 ? longer(n) : numbered(n))) !== 413) n++
      const then = copies
      for (let i = 0; i < 200; i++) expect(add(full, longer(i))).toBe(i)
      expect(copies - then).toBeLessThanOrEqual(1)
      // What was only room is given back when the request is read, and nothing in the table changes.
      const [ids, entries] = [Array.from({ length: fit }, (_, i) => c.seriesId(i)), [0, 1, fit - 1].map((i) => c.entry(i).slice())]
      const small = new Collector(DEFAULT_LIMITS, now, 4 << 20)
      add(small, numbered(1))
      small.finish()
      expect(small.entry(0).buffer.byteLength).toBe(bytes)
      c.finish()
      expect([Array.from({ length: fit }, (_, i) => c.seriesId(i)), [0, 1, fit - 1].map((i) => c.entry(i))]).toEqual([ids, entries])
    } finally {
      proto.transfer = real
    }
  })

  // Two texts with one FNV-1a 64 hash. A name that starts with either comes before `__name__`, so the
  // series below have one series id and, with it, one place in the table.
  const twins = ['8yn0iYCKYHlIj4-BwPqk', 'GReLUrM4wMqfg9yzV3KQ'] as const
  const twin = (k: 0 | 1): [string, string][] => [[twins[k], '1'], ['__name__', 'm']]

  it('keeps two series with one id apart', () => {
    const c = new Collector(DEFAULT_LIMITS, now)
    expect([add(c, twin(0)), add(c, twin(1)), add(c, twin(0)), add(c, twin(1))]).toEqual([0, 1, 0, 1])
    expect(c.seriesId(0)).toBe(c.seriesId(1))
  })

  it('compares series that share a hash up to a limit, then the request is a 413', () => {
    const c = new Collector(DEFAULT_LIMITS, now)
    add(c, twin(0))
    add(c, twin(1))
    // Each time the later one is compared first, as far as the two are the same: id, count, a length.
    const each = 8 + 4 + 2 + 1
    const most = Math.floor((MAX_COMPARED - each) / each) // one of them was for the second
    for (let i = 0; i < most; i++) if (add(c, twin(0)) !== 0) throw new Error(`at ${i}`)
    expect(add(c, twin(1))).toBe(1) // found at once, so it costs nothing
    expect(status(() => add(c, twin(0)))).toBe(413)
  })

  it('takes 100,000 series, each twice, without coming near it', () => {
    const c = new Collector(DEFAULT_LIMITS, now, 8 << 20)
    for (let round = 0; round < 2; round++) for (let i = 0; i < 100_000; i++) if (add(c, [['__name__', 'm'], ['n', String(i)]]) !== i) throw new Error(`series ${i}`)
    expect((c as unknown as { compared: number }).compared).toBeLessThan(1000)
  }, 60_000)

  it('chooses the place of a series anew for each request', () => {
    const keys = (c: Collector) => [...(c as unknown as { byHash: Map<number, number> }).byHash.keys()]
    const [a, b] = [new Collector(DEFAULT_LIMITS, now), new Collector(DEFAULT_LIMITS, now)]
    for (const c of [a, b]) for (let i = 0; i < 20; i++) add(c, numbered(i))
    expect(keys(a)).toHaveLength(20)
    expect(keys(a).filter((k) => keys(b).includes(k))).toEqual([])
    expect(a.seriesId(7)).toBe(b.seriesId(7))
  })
})
