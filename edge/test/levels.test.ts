import { afterEach, describe, expect, it, vi } from 'vitest'
import { Collector } from '../src/batch'
import { DEFAULT_LIMITS, METADATA_VALUE_BYTES } from '../src/limits'
import { LOG, LogCollector, LogReject, decodeLogsJson, decodeLogsProto } from '../src/logs'
import { Buf } from '../src/otel'
import { OtlpMapper, decodeOtlpProto } from '../src/otlp'
import { otlpProto } from './helpers'
import { cat, fixed64, ld, str as text } from './wire'
import { type Attrs, type LogResourceM, decodeLogBatch, logsJson, logsProto, rng } from './otelhelpers'

/**
 * The metadata of a resource and of a scope is checked, put in order and written once for all its records (src/logs.ts, `Level`): what a record
 * stores is the same as if each had been built by itself, and what it costs is what it brings and what is stored of it.
 */
const now = Date.now()
const TIME = BigInt(now) * 1_000_000n
const te = new TextEncoder()
const bytes = (s: string): number => te.encode(s).length
const SVC: Attrs = [['service.name', { s: 'api' }]]
const strings = (o: Record<string, string>): Attrs => Object.entries(o).map(([k, v]) => [k, { s: v }])
/** `n` attributes `<p>0`, `<p>1`, ... with a value of `len` characters. */
const many = (p: string, n: number, len = 1): Attrs => Array.from({ length: n }, (_, i) => [`${p}${i}`, { s: 'v'.repeat(len) }])

function decode(rs: LogResourceM[], json = false, max?: number): LogCollector {
  const c = new LogCollector(DEFAULT_LIMITS, now, max)
  if (json) decodeLogsJson(te.encode(logsJson(rs)), c)
  else decodeLogsProto(logsProto(rs), c)
  return c
}
const metadata = (c: LogCollector): [string, string][][] =>
  [...c.build(new Int32Array(c.nSeries), DEFAULT_LIMITS.maxBatchBytes).values()].flat().flatMap((b) => decodeLogBatch(b.make().bytes).map((x) => x.metadata))

/** What stands beside the attributes, in the order that it is added in (contracts/LOGS.md §1). */
const BESIDE = ['scope_name', 'scope_version', 'event_name', 'dropped_attributes_count', 'scope_dropped_attributes_count']

afterEach(() => vi.restoreAllMocks())

/** Work done during `f`: strings written into buffers, bytes copied into them, entries put into maps. */
function work(f: () => void): { strings: number; copied: number; entries: number } {
  const { str, bytes: copy } = Buf.prototype
  const set = Map.prototype.set
  const w = { strings: 0, copied: 0, entries: 0 }
  vi.spyOn(Buf.prototype, 'str').mockImplementation(function (this: Buf, s: string) {
    w.strings++
    return str.call(this, s)
  })
  vi.spyOn(Buf.prototype, 'bytes').mockImplementation(function (this: Buf, b: Uint8Array) {
    w.copied += b.length
    copy.call(this, b)
  })
  vi.spyOn(Map.prototype, 'set').mockImplementation(function (this: Map<unknown, unknown>, k: unknown, v: unknown) {
    w.entries++
    return set.call(this, k, v)
  })
  f()
  vi.restoreAllMocks()
  return w
}

describe('metadata of a record under its scope and resource', () => {
  it.each([['', METADATA_VALUE_BYTES.min], [', with values of up to 65,535 bytes', METADATA_VALUE_BYTES.max]])('is what the three lists make together, and what stands beside them as far as there is room, for 400 random resources%s', { timeout: 60_000 }, (_, max) => {
    const r = rng(20261231)
    const pick = (n: number): number => Math.floor(r() * n)
    const value = (): string => {
      const k = pick(max === METADATA_VALUE_BYTES.min ? 24 : 120) // one value of the longest fills a record
      if (k === 0) return ''
      if (k === 1) return 'x'.repeat(max + 1)
      if (k === 2) return '日'.repeat(Math.floor(max / 4))
      if (k === 3) return 'a\u0000b'
      if (k < 7) return 'v'.repeat(max)
      if (k < 9) return 'é'.repeat(Math.floor(max / 2))
      return 'v'.repeat(1 + pick(6))
    }
    // Few names, so that the lists meet; now and then so many that a record may not have them.
    const list = (most: number): [string, string][] => {
      const n = pick(10) === 0 ? 40 + pick(60) : pick(most)
      const names = pick(10) === 0 ? 200 : 6
      const m = new Map<string, string>()
      for (let i = 0; i < n; i++) m.set(`${'mnA_z'[pick(5)]}${pick(names)}`, value())
      if (pick(60) === 0) m.set('n'.repeat(LOG.maxNameBytes + 1), 'v')
      if (pick(12) === 0) m.set(BESIDE[pick(5)]!, value())
      return [...m]
    }
    const fits = (m: Map<string, string>): boolean => {
      const all = [...m]
      if (all.length > LOG.maxMetadata || all.some(([n, v]) => n.length > LOG.maxNameBytes || bytes(v) > max || v.includes('\u0000'))) return false
      return all.reduce((sum, [n, v]) => sum + bytes(n) + bytes(v), 0) <= LOG.maxMetadataBytes
    }
    let [stored, refused, replaced, left] = [0, 0, 0, 0]
    /** `beside`: the values of `BESIDE`, each added if no attribute has its name and the record can still be stored with it. */
    const model = (levels: [string, string][][], beside: string[] = []): [string, string][] | null => {
      let m = new Map<string, string>()
      for (const l of levels) for (const [n, v] of l) if (v !== '') m.set(n, v)
      if (!fits(m)) return null
      const own = m
      for (const [i, v] of beside.entries()) {
        if (v === '' || v === '0' || own.has(BESIDE[i]!)) continue
        const more = new Map(m).set(BESIDE[i]!, v)
        if (fits(more)) m = more
        else left++
      }
      return [...m].sort((a, b) => (a[0] < b[0] ? -1 : 1))
    }
    for (let i = 0; i < 400; i++) {
      const resource = list(12)
      const scopes = Array.from({ length: 1 + pick(3) }, () => ({ name: pick(3) ? value() : '', version: pick(3) ? '' : value(), dropped: pick(3), attrs: list(4), logs: Array.from({ length: 1 + pick(5) }, () => ({ attrs: list(8), eventName: pick(3) ? '' : value(), dropped: pick(4) ? 0 : 12 })) }))
      const input: LogResourceM[] = [{
        attrs: [...SVC, ...strings(Object.fromEntries(resource))],
        scopes: scopes.map((s) => ({ ...s, attrs: strings(Object.fromEntries(s.attrs)), logs: s.logs.map((l) => ({ ...l, time: TIME, body: { s: 'x' }, attrs: strings(Object.fromEntries(l.attrs)) })) })),
      }]
      const want = scopes.flatMap((s) => s.logs.map((l) => model([resource, s.attrs, l.attrs], [s.name, s.version, l.eventName, String(l.dropped), String(s.dropped)])))
      const kept = want.filter((x) => x !== null)
      for (const json of [false, true]) {
        const c = decode(input, json, max)
        expect(metadata(c)).toEqual(kept)
        expect(c.rejectedTotal).toBe(want.length - kept.length)
      }
      stored += kept.length
      refused += want.length - kept.length
      // Records stored although their resource and scope have a value, or a size, that no record may have.
      replaced += scopes.flatMap((s) => s.logs.map((l) => model([resource, s.attrs]) === null && model([resource, s.attrs, l.attrs]) !== null)).filter(Boolean).length
    }
    // All of it happens often enough to mean something.
    expect(left).toBeGreaterThan(max === METADATA_VALUE_BYTES.min ? 100 : 50)
    expect(stored).toBeGreaterThan(500)
    expect(refused).toBeGreaterThan(500)
    expect(replaced).toBeGreaterThan(20)
  })

  it('may have 128 entries and 64 KiB together, counted in bytes', () => {
    const c = decode([{ attrs: [...SVC, ...many('r', 100)], scopes: [{ attrs: many('s', 20), logs: [{ time: TIME, attrs: many('a', 8) }, { time: TIME, attrs: many('a', 9) }, { time: TIME, attrs: many('r', 100) }] }] }])
    expect(c.nRows).toBe(2)
    expect(c.rejectionSummary()).toBe(`1 ${LogReject.mdTooMany}`)
    // 7 names of 2 bytes with 8,192 each, and 8,178 more: 65,536 with the last name.
    const almost = many('r', 7, LOG.maxValueBytes)
    const d = decode([{ attrs: [...SVC, ...almost], scopes: [{ logs: [8176, 8177].map((n) => ({ time: TIME, attrs: [['ab', { s: 'v'.repeat(n) }]] as Attrs })) }] }])
    expect(d.nRows).toBe(1)
    const e = decode([{ attrs: [...SVC, ...almost], scopes: [{ logs: [4088, 4089].map((n) => ({ time: TIME, attrs: [['ab', { s: 'é'.repeat(n) }]] as Attrs })) }] }])
    expect(e.nRows).toBe(1)
    expect(e.rejectionSummary()).toBe(`1 ${LogReject.mdTooLarge}`)
  })

  it('a value that is replaced counts no more, for its size or for being over the limit', () => {
    const stored = (resource: Attrs, scope: Attrs, ...logs: Attrs[]): [string, string][][] =>
      metadata(decode([{ attrs: [...SVC, ...resource], scopes: [{ attrs: scope, logs: logs.map((attrs) => ({ time: TIME, attrs })) }] }]))
    // 57,358 bytes. The scope puts one byte in the place of 8,192, or the record as many as were there.
    const seven = many('r', 7, LOG.maxValueBytes)
    const long = (n: number): Attrs => strings({ xy: 'v'.repeat(LOG.maxValueBytes), z: 'v'.repeat(n) })
    expect(stored(seven, strings({ r0: 'v' }), long(8174), long(8175)).map((m) => m.length)).toEqual([9])
    const same = (n: number): Attrs => strings({ r0: 'w'.repeat(LOG.maxValueBytes), z: 'v'.repeat(n) })
    expect(stored(seven, [], same(8177), same(8178)).map((m) => m.length)).toEqual([8])
    const over = strings({ a: 'v'.repeat(LOG.maxValueBytes + 1) })
    expect(stored(over, strings({ a: 'scope' }), [], strings({ b: 'c' }))).toEqual([[['a', 'scope']], [['a', 'scope'], ['b', 'c']]])
    expect(stored(over, [], [], strings({ a: 'record' }))).toEqual([[['a', 'record']]])
    // Taken away by the scope, brought back by the scope's own, and taken away by the record.
    expect(stored(over, over, [], strings({ a: 'record' }))).toEqual([[['a', 'record']]])
  })

  it('is written once for all records, and copied into each', () => {
    const logs = Array.from({ length: 500 }, (_, i) => ({ time: TIME, body: { s: 'line' }, attrs: strings({ own: String(i) }) }))
    let c: LogCollector | undefined
    const body: LogResourceM[] = [{ attrs: [...SVC, ...many('r', 100)], scopes: [{ name: 'lib', version: '1', attrs: many('s', 10), logs }] }]
    const w = work(() => (c = decode(body)))
    expect(c!.nRows).toBe(500)
    // The line, the severity text and the record's own name and value; 110 names and values once in their level, and those of the resource in the scope's place.
    expect(w.strings).toBeLessThan(4 * 500 + 2 * 110 + 50)
    expect(w.entries).toBeLessThan(2 * 500 + 500)
    expect(metadata(c!)[499]).toHaveLength(113)
  })

  it('a level with more than a record may have is not written out for what is left of it', () => {
    const big = strings(Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`r${String(i).padStart(2, '0')}`, 'v'.repeat(60_000)])))
    const small = many('r', 20).map(([, v], i) => [`r${String(i).padStart(2, '0')}`, v] as Attrs[number])
    const scopes = Array.from({ length: 100 }, (_, i) => ({ name: `s${i}`, attrs: strings({ sc: 'x' }), logs: [{ time: TIME, body: { s: 'x' }, attrs: small.slice(1) }, { time: TIME, body: { s: 'x' }, attrs: small }] }))
    let c: LogCollector | undefined
    const w = work(() => (c = decode([{ attrs: [...SVC, ...big], scopes }], false, METADATA_VALUE_BYTES.max)))
    expect(c!.nRows).toBe(200)
    // The resource is 1.2 MB; what its first value takes is stored in every other record, and no more than that is copied.
    expect(w.copied).toBeLessThan(1_000_000)
    const [some, all] = metadata(c!)
    expect(all).toEqual([...small.map(([n]) => [n, 'v']), ['sc', 'x'], ['scope_name', 's0']])
    expect(some!.map(([n, v]) => [n, v.length])).toEqual(all!.map(([n, v], i) => [n, i === 0 ? 60_000 : v.length]))
  })

  it('a level with more than a record may have is written out once many records replace values of it', () => {
    const replaced = many('r', 9).map(([n, v]) => [n, v] as Attrs[number])
    const body: LogResourceM[] = [{ attrs: [...SVC, ...many('r', 9, 8000), ...many('s', 100)], scopes: [{ logs: Array.from({ length: 500 }, () => ({ time: TIME, body: { s: 'x' }, attrs: replaced })) }] }]
    let c: LogCollector | undefined
    const w = work(() => (c = decode(body)))
    expect(c!.nRows).toBe(500)
    // The line, the severity text and the record's nine names and values. The first record is put together by itself, and the level is written for the second.
    expect(w.strings).toBeLessThan(500 * (2 + 18) + 3 * 2 * 109)
    const all = metadata(c!)
    const want = [...replaced, ...many('s', 100)].map(([n]) => [n, 'v']).sort((a, b) => (a[0]! < b[0]! ? -1 : 1))
    expect([all[0], all[1], all[499]]).toEqual([want, want, want])
  })

  it('costs a refused record only what it brings itself', () => {
    const n = 2000
    const cases: [string, Attrs, Attrs, { time?: bigint; attrs?: Attrs }, string][] = [
      ['a resource over 64 KiB', many('r', 100, 1000), [], { time: TIME }, LogReject.mdTooLarge],
      ['a resource with a value too long', [...many('r', 100, 100), ['bad', { s: 'v'.repeat(9000) }]], [], { time: TIME }, LogReject.mdValue],
      ['a scope over 64 KiB', [], many('s', 100, 1000), { time: TIME }, LogReject.mdTooLarge],
      ['over 64 KiB with the record', many('r', 65, 1000), [], { time: TIME, attrs: many('a', 1, 900) }, LogReject.mdTooLarge],
      ['too many with the record', many('r', 128, 300), [], { time: TIME, attrs: many('a', 1) }, LogReject.mdTooMany],
      ['a record without a time', many('r', 128, 300), [], {}, LogReject.noTime],
      ['a name too long in the record', many('r', 100, 300), [], { time: TIME, attrs: [['k'.repeat(1025), { s: 'v' }]] }, LogReject.mdName],
    ]
    for (const [what, resource, scope, log, why] of cases) {
      const body = [{ attrs: [...SVC, ...resource], scopes: [{ attrs: scope, logs: Array.from({ length: n }, () => log) }] }]
      let c: LogCollector | undefined
      const w = work(() => (c = decode(body)))
      expect(c!.rejectionSummary(), what).toBe(`${n} ${why}`)
      // One for the record's attribute, one for the count of the reason; the resource's or scope's once.
      expect(w.entries, what).toBeLessThan(2 * n + 400)
      expect(w.strings, what).toBeLessThan(3 * n)
      expect(w.copied, what).toBeLessThan(70 * n)
    }
  })

  it('costs a scope only what it brings itself', () => {
    const n = 2000
    const scopes = (attrs: Attrs, time?: bigint, len = 300) => [{ attrs: [...SVC, ...many('r', 100, len)], scopes: Array.from({ length: n }, () => ({ attrs, logs: [time === undefined ? {} : { time }] })) }]
    for (const body of [scopes([]), scopes(many('s', 1))]) {
      const w = work(() => decode(body))
      expect(w.entries).toBeLessThan(6 * n)
      expect(w.copied).toBeLessThan(70 * n)
    }
    // Scopes without attributes share the resource's level: its 100 names and values are written once.
    let c: LogCollector | undefined
    const w = work(() => (c = decode(scopes([], TIME, 20))))
    expect(c!.nRows).toBe(n)
    expect(w.strings).toBeLessThan(2 * n + 300)
    // And copied once into each record: 100 entries of a name, a value of 20 bytes and their two lengths.
    expect(w.copied).toBeLessThan(1.5 * n * 100 * 27)
  })
})

describe('metrics', () => {
  it('a metric is named when a point of it is stored, and once for all its data messages of one type', () => {
    const written = vi.spyOn(OtlpMapper.prototype as unknown as { label(slot: number, name: string, value: string): void }, 'label')
    const names = () => written.mock.calls.filter(([, name]) => name === '__name__').length
    const name = 'n'.repeat(8000)
    const point = cat(fixed64(0x19, TIME), fixed64(0x21, 0n))
    const [gauge, sum, histogram] = [0x2a, 0x3a, 0x4a]
    const empty = new Uint8Array(0)
    /** One metric with these data messages, `[field, point]` each. */
    const send = (...messages: [number, Uint8Array][]) => {
      written.mockClear()
      const c = new Collector(DEFAULT_LIMITS, now)
      decodeOtlpProto(ld(0x0a, ld(0x12, ld(0x12, cat(text(0x0a, name), ...messages.map(([field, point]) => ld(field, cat(ld(0x0a, point), Uint8Array.of(0x10, 2, 0x18, 1)))))))), c)
      return { c, names: names() }
    }
    const times = (n: number, ...m: [number, Uint8Array][]) => Array.from({ length: n }, () => m).flat()
    // Without a point to store: no points at all, or points without a value or a time.
    const none = send(...times(50, [gauge, empty], [sum, empty], [histogram, empty]))
    expect([none.names, none.c.labelBytes, none.c.rejectedTotal]).toEqual([0, 0, 150])
    // A message without points has nothing to refuse either.
    const c = new Collector(DEFAULT_LIMITS, now)
    decodeOtlpProto(ld(0x0a, ld(0x12, ld(0x12, cat(text(0x0a, name), ld(0x52, empty), ld(0x3a, empty))))), c)
    expect([c.rejectionSummary(), c.rejectedTotal]).toEqual(['', 0])
    // One type after another of the same.
    const same = send(...times(50, [gauge, point]))
    expect([same.names, same.c.nRows, same.c.nSeries]).toEqual([1, 50, 1])
    // By turns: written for each, and counted for each beside the labels of its point, which are read again.
    const turns = send(...times(50, [gauge, point], [sum, point]))
    expect([turns.names, turns.c.nRows, turns.c.nSeries]).toEqual([100, 100, 2])
    expect(turns.c.labelBytes).toBeGreaterThan(100 * 2 * 8000)
    expect(same.c.labelBytes).toBeLessThan(52 * 8100)
  })
})
