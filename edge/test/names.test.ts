import { afterEach, describe, expect, it, vi } from 'vitest'
import { Collector, buildBatches } from '../src/batch'
import { CONTRACT, DEFAULT_LIMITS } from '../src/limits'
import { LogCollector, decodeLogsJson, decodeLogsProto, decodeLokiJson, decodeLokiProto, labelName as logName, parseLabelSet } from '../src/logs'
import { OtlpMapper, decodeOtlpJson, decodeOtlpProto, labelName, metricName } from '../src/otlp'
import { snappyDecompress } from '../src/snappy'
import { SpanCollector, decodeTracesJson } from '../src/spans'
import { decodeVZB1, otlpProto } from './helpers'
import { type V, decodeSpanBatch, logsProto, lokiProto } from './otelhelpers'

/**
 * How much is built and kept of a name or a value on its way into a batch: up to its limit and at most a
 * piece more (src/text.ts), whatever its length in the request.
 */
const NAME = CONTRACT.maxLabelNameBytes
const VALUE = CONTRACT.maxLabelValueBytes
/** What one piece can add: 1,024 characters, each of up to six in JSON, and the quotes. */
const PIECE = 6 * 1024 + 2
const now = Date.now()
const ns = `${now}000000`
const te = new TextEncoder()
const json = (o: unknown) => te.encode(JSON.stringify(o))
const collector = () => new Collector(DEFAULT_LIMITS, now)
/** The scratch buffer a mapper has grown to. */
const scratch = (m: OtlpMapper) => (m as unknown as { buf: Uint8Array }).buf.length
/** The label sets a collector would store, in the order they came. */
const stored = (c: Collector) =>
  [...buildBatches(c, new Int32Array(c.nSeries), DEFAULT_LIMITS.maxBatchBytes).values()].flat().flatMap((b) => decodeVZB1(b.make().bytes).series.map((s) => Object.fromEntries(s.labels)))
const NO_SCOPE = () => ({ name: '', version: '', schemaUrl: '', attrs: [] })
/** Two attributes of a point, each a name of its own. */
const PLAIN = Array.from({ length: 2 }, (_, i) => [`plain${i}`, 'v'] as const)

afterEach(() => vi.restoreAllMocks())

/** The characters `JSON.stringify` wrote during `f`. */
function written(f: () => void): number {
  const real = JSON.stringify
  let n = 0
  const spy = vi.spyOn(JSON, 'stringify').mockImplementation(((v: unknown) => {
    const s = real(v)
    n += s?.length ?? 0
    return s
  }) as typeof JSON.stringify)
  f()
  spy.mockRestore()
  return n
}

/** The strings put into any Map during `f`: total length of the keys, longest key, longest value. */
function mapped(f: () => void): { keys: number; key: number; value: number } {
  const real = Map.prototype.set
  const seen = { keys: 0, key: 0, value: 0 }
  const spy = vi.spyOn(Map.prototype, 'set').mockImplementation(function (this: Map<unknown, unknown>, k: unknown, v: unknown) {
    if (typeof k === 'string') {
      seen.keys += k.length
      if (k.length > seen.key) seen.key = k.length
    }
    if (typeof v === 'string' && v.length > seen.value) seen.value = v.length
    return real.call(this, k, v)
  })
  f()
  spy.mockRestore()
  return seen
}

describe('metrics: names and values on their way into a series', () => {
  it('attributes that become one label are written once, joined', () => {
    const c = collector()
    const m = new OtlpMapper(c)
    m.resourceAttrs([['service.name', 'api'], ['zone', 'z']], false)
    m.scope(NO_SCOPE(), false, 0)
    m.metric('up', '', 'gauge', 1)
    // 900 keys that become `a_b`, `zone` over the resource's: 1,800 and 2 characters of values.
    const same = Array.from({ length: 900 }, (_, i) => [`a${'.'.repeat(1 + (i % 9))}b`, 'x'] as const)
    m.point([...same, ['zone', 'y'], ['zone', 'w'], ...PLAIN], now, 0, 1)
    expect(c.nRows).toBe(1)
    expect(scratch(m)).toBe(1 << 14)
    m.point([['zone', 'p'], ...PLAIN], now, 0, 1)
    m.point(PLAIN, now, 0, 1)
    expect(c.nRows).toBe(3)
    expect(stored(c)).toEqual([
      { __name__: 'up', a_b: Array(900).fill('x').join(';'), job: 'api', plain0: 'v', plain1: 'v', zone: 'y;w' },
      { __name__: 'up', job: 'api', plain0: 'v', plain1: 'v', zone: 'p' },
      { __name__: 'up', job: 'api', plain0: 'v', plain1: 'v', zone: 'z' },
    ])
  })

  it('a name and a value are written up to one character over their limits', () => {
    const c = collector()
    const m = new OtlpMapper(c)
    m.resourceAttrs([['service.name', 's'.repeat(1 << 20)], ['r'.repeat(1 << 20), 'v']], false)
    m.scope(NO_SCOPE(), false, 0)
    m.metric('m'.repeat(1 << 20), 'u'.repeat(1 << 20), 'sum', 1, 2, true)
    m.point([['k'.repeat(1 << 20), 'v'], ['v', 'w'.repeat(1 << 20)], ['r'.repeat(1 << 20), 'x'.repeat(1 << 20)]], now, 0, 1)
    expect(c.nRows).toBe(0)
    expect(c.rejectedTotal).toBe(1)
    // At most eight texts of 8,193 characters, three bytes reserved for each, doubled when it grows.
    expect(scratch(m)).toBeLessThanOrEqual(2 * 8 * 3 * (VALUE + 1))
  })

  it('values at their limits are stored, one over is refused', () => {
    const c = collector()
    const m = new OtlpMapper(c)
    m.resourceAttrs([['service.name', 'api']], false)
    m.scope(NO_SCOPE(), false, 0)
    m.metric('up', '', 'gauge', 1)
    m.point([['n'.repeat(NAME), 'v'.repeat(VALUE)]], now, 0, 1)
    expect(c.nRows).toBe(1)
    m.point([['n'.repeat(NAME + 1), 'v']], now, 0, 1)
    m.point([['a', 'v'.repeat(VALUE + 1)]], now, 0, 1)
    m.metric('m'.repeat(VALUE + 1), '', 'gauge', 1)
    m.point([], now, 0, 1)
    m.metric('m'.repeat(VALUE - 1), 's', 'gauge', 1)
    m.point([], now, 0, 1)
    // At the limit with its `_total`, which is taken off and put back.
    m.metric(`${'m'.repeat(VALUE - 6)}_total`, '', 'sum', 1, 2, true)
    m.point([], now, 0, 1)
    expect(c.rejectionSummary()).toBe('1 label name too long; 3 label value too long')
    expect(c.nRows).toBe(2)
  })

  it('a point stops at one label more than a series may have', () => {
    const c = collector()
    const m = new OtlpMapper(c)
    m.resourceAttrs([['service.name', 'api']], false)
    m.scope(NO_SCOPE(), false, 0)
    m.metric('up', '', 'gauge', 1)
    m.point(Array.from({ length: 5000 }, (_, i) => [`k${i}`, 'v'.repeat(1000)] as const), now, 0, 1)
    expect(c.rejectionSummary()).toBe('1 too many labels on one series')
    expect(scratch(m)).toBeLessThan(1 << 20)
  })

  it('a point of as many labels as a series may have is read to its end', () => {
    const c = collector()
    const m = new OtlpMapper(c)
    m.resourceAttrs([], false)
    m.scope(NO_SCOPE(), false, 0)
    m.metric('up', '', 'gauge', 1)
    const most = Array.from({ length: CONTRACT.maxLabelsPerSeries - 1 }, (_, i) => [`k${i}`, 'v'] as const)
    // Labels without a value are not stored and do not count.
    m.point([...most, ['empty', ''], ['none', ''], ['k0', 'w']], now, 0, 1)
    expect(c.nRows).toBe(1)
    expect(stored(c)[0]!.k0).toBe('v;w')
    m.point([...most, ['one.more', 'v']], now, 0, 1)
    expect(c.rejectionSummary()).toBe('1 too many labels on one series')
  })

  it("a resource stops at a batch's size, and its points are refused", () => {
    const c = collector()
    const m = new OtlpMapper(c)
    m.resourceAttrs(Array.from({ length: 1000 }, (_, i) => [`k${i}`, 'v'.repeat(VALUE)] as const), false)
    m.scope(NO_SCOPE(), false, 0)
    expect(m.metric('up', '', 'gauge', 3)).toBe(false)
    expect(c.rejectionSummary()).toBe('3 label set too large to fit one batch')
    expect(scratch(m)).toBe(1 << 14)
    // The next resource starts afresh.
    m.resourceAttrs([['service.name', 'api'], ...Array.from({ length: 1000 }, () => ['one', 'v'.repeat(VALUE)] as const)], false)
    m.scope(NO_SCOPE(), false, 0)
    expect(m.metric('up', '', 'gauge', 1)).toBe(true)
    // Almost a batch is stored.
    m.resourceAttrs(Array.from({ length: 120 }, (_, i) => [`k${i}`, 'v'.repeat(VALUE)] as const), false)
    m.scope(NO_SCOPE(), false, 0)
    expect(m.metric('up', '', 'gauge', 1)).toBe(true)
    m.metric('up', '', 'gauge', 1)
    m.point([], now, 0, 1)
    expect(c.rejectedTotal).toBe(3)
    expect(c.nRows).toBe(1)
  })

  it("a scope stops at a batch's size, and only its histograms are refused", () => {
    const c = collector()
    const m = new OtlpMapper(c)
    m.resourceAttrs([['service.name', 'api']], true)
    const wide = () => ({ ...NO_SCOPE(), attrs: Array.from({ length: 1000 }, (_, i) => [`k${i}`, 'v'.repeat(VALUE)] as const) as [string, unknown][] })
    m.scope(wide(), true, 0)
    expect(m.metric('took', 's', 'histogram', 2, 2)).toBe(false)
    expect(c.rejectionSummary()).toBe('2 label set too large to fit one batch')
    expect(scratch(m)).toBe(1 << 14)
    m.scope(wide(), false, 0)
    expect(m.metric('up', '', 'gauge', 1)).toBe(true)
    m.scope({ ...NO_SCOPE(), name: 'lib' }, true, 0)
    expect(m.metric('took', 's', 'histogram', 1, 2)).toBe(true)
  })

  it("a histogram's attributes that become one label are written once, joined in the order of their keys", () => {
    const c = collector()
    const m = new OtlpMapper(c)
    m.resourceAttrs([['service.name', 'api'], ['zone', 'z']], true)
    m.scope({ ...NO_SCOPE(), attrs: Array.from({ length: 900 }, () => ['a.b', 'x'] as [string, unknown]) }, true, 0)
    m.metric('took', '', 'histogram', 1, 2)
    m.distribution.reset()
    m.distribution.tsMs = now
    m.distribution.bucket(1, 0)
    m.distribution.countLo = 1
    m.distributionPoint([...Array.from({ length: 900 }, (_, i) => [`a${'.'.repeat(1 + (i % 9))}b`, String(i % 9)] as [string, unknown]), ['zone', 'y']])
    expect(c.rejectionSummary()).toBe('')
    expect(scratch(m)).toBe(1 << 14)
    const of = stored(c)
    expect(of.map((l) => l.__name__)).toEqual(['took_bucket', 'took_count'])
    // `a.b` sorts after `a..b`, and that after `a...b`.
    for (const l of of) expect(l).toMatchObject({ zone: 'y', otel_scope_a_b: Array(900).fill('x').join(';'), a_b: Array.from({ length: 900 }, (_, i) => String(8 - Math.floor(i / 100))).join(';') })
  })

  it('a histogram whose name, scope or values are long is refused with little written', () => {
    const c = collector()
    const m = new OtlpMapper(c)
    const long = 'n'.repeat(1 << 20)
    m.resourceAttrs([], true)
    m.scope({ name: long, version: long, schemaUrl: long, attrs: [[long, long]] }, true, 0)
    m.metric(long, long, 'histogram', 1, 2)
    m.distribution.reset()
    m.distribution.tsMs = now
    m.distributionPoint([[long, long], ['otel_scope_name', long]])
    expect(c.nRows).toBe(0)
    expect(c.rejectedTotal).toBe(1)
    expect(scratch(m)).toBeLessThanOrEqual(2 * 12 * 3 * (VALUE + 8))
  })

  it('a value inside a list is written as JSON up to the limit', () => {
    const list = (n: number, x: string) => ({ arrayValue: { values: Array.from({ length: n }, () => ({ stringValue: x })) } })
    const body = (value: object) => json({ resourceMetrics: [{ scopeMetrics: [{ metrics: [{ name: 'up', gauge: { dataPoints: [{ timeUnixNano: ns, asInt: '1', attributes: [{ key: 'a', value }] }] } }] }] }] })
    const c = collector()
    decodeOtlpJson(body(list(1, 'v'.repeat(VALUE - 4))), c)
    expect(c.nRows).toBe(1)
    decodeOtlpJson(body(list(1, 'v'.repeat(VALUE - 3))), c)
    expect(c.rejectionSummary()).toBe('1 label value too long')
    const long = body(list(4, '\u0001'.repeat(300_000)))
    expect(written(() => decodeOtlpJson(long, c))).toBeLessThanOrEqual(VALUE + PIECE)
    expect(c.rejectionSummary()).toBe('2 label value too long')
  })

  it('keys are remembered from one request to the next only when they are short', () => {
    const seen = mapped(() => {
      for (let i = 0; i < 50; i++) labelName(`${i}.${'k'.repeat(5000)}`)
      labelName('a.short.key')
    })
    expect(seen.key).toBeLessThanOrEqual(128)
    expect(labelName('a.short.key')).toBe('a_short_key')
    expect(labelName(`9${'.'.repeat(5000)}x`)).toBe('key_9_x')
  })

  it('at most 4,096 short keys are remembered, and each is still named by itself', () => {
    const real = Map.prototype.set
    let largest = 0
    const spy = vi.spyOn(Map.prototype, 'set').mockImplementation(function (this: Map<unknown, unknown>, k: unknown, v: unknown) {
      const r = real.call(this, k, v)
      if (this.size > largest) largest = this.size
      return r
    })
    const names = Array.from({ length: 5000 }, (_, i) => labelName(`many.${i}`))
    spy.mockRestore()
    expect(names).toEqual(Array.from({ length: 5000 }, (_, i) => `many_${i}`))
    expect(largest).toBe(4096)
  })

  it('a metric after one of the same name has its own unit and kind', () => {
    const c = collector()
    const m = new OtlpMapper(c)
    m.resourceAttrs([], false)
    m.scope(NO_SCOPE(), false, 0)
    const sent = [['work', 's', false], ['work', 'By', false], ['work', 'By', true], ['work', 'By', true], ['work', '', true], ['work', '', false], ['rest', '', false]] as const
    // The same by type alone: a sum that may fall, and one that may not.
    m.metric('kind', '', 'sum', 1, 2, false)
    m.point([], now, 0, 1)
    m.metric('kind', '', 'sum', 1, 2, true)
    m.point([], now, 0, 1)
    for (const [name, unit, counter] of sent) {
      m.metric(name, unit, counter ? 'sum' : 'gauge', 1, 2, counter)
      m.point([], now, 0, 1)
    }
    expect(c.nRows).toBe(9)
    expect(stored(c).map((l) => l.__name__)).toEqual(['kind', 'kind_total', 'work_seconds', 'work_bytes', 'work_bytes_total', 'work_total', 'work', 'rest'])
  })

  it('the name of a metric is behind the labels of its own scope and resource', () => {
    const c = collector()
    const m = new OtlpMapper(c)
    const send = () => {
      m.metric('work', '', 'gauge', 1)
      m.point([['p', '1']], now, 0, 1)
    }
    m.resourceAttrs([['service.name', 'a']], true)
    m.scope(NO_SCOPE(), true, 0)
    send()
    // The same scope again, of a resource with one label more, and then with two of its own.
    m.resourceAttrs([['service.name', 'a'], ['zone', 'z']], true)
    m.scope(NO_SCOPE(), true, 0)
    send()
    m.scope({ ...NO_SCOPE(), name: 'lib', version: '2' }, true, 0)
    send()
    m.scope(NO_SCOPE(), true, 0)
    send()
    const own = { __name__: 'work', job: 'a', p: '1' }
    expect(c.nRows).toBe(4)
    expect(stored(c)).toEqual([own, { ...own, zone: 'z' }, { ...own, zone: 'z', otel_scope_name: 'lib', otel_scope_version: '2' }])
  })

  it('bytes become base64, whole up to the limit of a value', () => {
    const c = collector()
    const send = (n: number) => {
      const b = Uint8Array.from({ length: n }, (_, i) => (i * 31) & 255)
      const text = btoa(String.fromCharCode(...b))
      decodeOtlpProto(otlpProto({ resourceMetrics: [{ scopeMetrics: [{ metrics: [{ name: 'up', gauge: { dataPoints: [{ timeUnixNano: ns, asInt: '1', attributes: [{ key: 'a', value: { bytesValue: text } }] }] } }] }] }] }), c)
      return text
    }
    // 6,144 bytes are 8,192 characters, the most that a value may have.
    const texts = [send(5000), send(6144)]
    expect(stored(c).map((l) => l.a)).toEqual(texts)
    send(6145)
    send(20_000)
    expect(c.rejectionSummary()).toBe('2 label value too long')
  })

  it('names are built up to their limit', () => {
    const long = 'k'.repeat(1 << 20)
    expect(labelName(long).length).toBeLessThanOrEqual(NAME + 1024)
    expect(logName(long).length).toBeLessThanOrEqual(NAME + 1024)
    expect(metricName(long, long, true).length).toBeLessThanOrEqual(2 * (VALUE + 16 + 1024) + 8)
    // Runs of other characters become one `_`, over the end of a piece too.
    expect(metricName(`a${'-'.repeat(1 << 20)}b`, '', false)).toBe('a_b')
    expect(labelName(`${'-'.repeat(1024)}${'🌡'.repeat(1024)}`)).toBe('_')
  })

  it('a unit loses its annotations in one pass', () => {
    expect(metricName('a', '{x}s{y}', false)).toBe('a_seconds')
    expect(metricName('a', '{{x}s', false)).toBe('a_seconds')
    expect(metricName('a', 's{', false)).toBe('a_s')
    expect(metricName('a', '}s{x}{', false)).toBe('a_s')
    // Without a closing brace behind them, opening ones are not searched for it.
    let searched = 0
    const real = String.prototype.replace
    vi.spyOn(String.prototype, 'replace').mockImplementation(function (this: string, a: unknown, b: unknown) {
      if (this.includes('{') && a instanceof RegExp && a.source.startsWith('\\{')) searched = Math.max(searched, this.length)
      return real.call(this, a as RegExp, b as never)
    } as typeof real)
    const name = metricName('a', `{x}s${'{'.repeat(5000)}`, false)
    vi.restoreAllMocks()
    expect(name).toBe('a_s')
    expect(searched).toBe(3)
  })

  it('UTF-8 is checked without making a string of each name and value', () => {
    const decode = vi.spyOn(TextDecoder.prototype, 'decode')
    const c = collector()
    const m = new OtlpMapper(c)
    m.resourceAttrs([['service.name', 'api']], false)
    m.scope(NO_SCOPE(), false, 0)
    m.metric('up', '', 'gauge', 1)
    decode.mockClear()
    m.point(Array.from({ length: 20 }, (_, i) => [`k${i}`, 'é'] as const), now, 0, 1)
    expect(c.nRows).toBe(1)
    // The two of the routing key, once per sender.
    expect(decode.mock.calls.length).toBeLessThanOrEqual(2)
  })
})

describe('logs and traces: names and values on their way into a row', () => {
  const nested: V = { a: Array.from({ length: 4 }, () => ({ s: '\u0001'.repeat(300_000) })) }
  const record = (attrs: [string, V][], body: V = { s: 'x' }) => ({ time: BigInt(ns), body, attrs })
  const logs = (r: object, resource: [string, V][] = [['service.name', { s: 'api' }]]) =>
    logsProto([{ attrs: resource, scopes: [{ logs: [r] }] }] as unknown as Parameters<typeof logsProto>[0])

  it('a line, a metadata value and a stream label made of a list stop at their limits', () => {
    for (const [body, limit, why] of [
      [logs(record([], nested)), 262_144, 'line'],
      [logs(record([['a', nested]])), VALUE, 'structured metadata value'],
      [logs(record([]), [['service.name', nested]]), VALUE, 'label value'],
    ] as const) {
      const c = new LogCollector(DEFAULT_LIMITS, now)
      // The stream label is also the start of the routing key, up to an attribute's 65,536.
      const routed = why === 'label value' ? 65_536 + PIECE : 0
      expect(written(() => decodeLogsProto(body, c)), why).toBeLessThanOrEqual(limit + PIECE + routed)
      expect(c.nRows, why).toBe(0)
      expect(c.rejectionSummary()).toContain(why)
    }
  })

  it('metadata from a list of many keys is named up to the limit of a name, and of their number', () => {
    const leaves = (n: number): V => ({ l: Array.from({ length: n }, (_, i) => [`k${i}`, { s: 'v' }] as [string, V]) })
    const c = new LogCollector(DEFAULT_LIMITS, now)
    const long = mapped(() => decodeLogsProto(logs(record([['p'.repeat(50_000), leaves(100)]])), c))
    expect(long.keys).toBeLessThan(120 * 2 * NAME)
    expect(c.rejectionSummary()).toContain('structured metadata name')
    const d = new LogCollector(DEFAULT_LIMITS, now)
    const many = mapped(() => decodeLogsProto(logs(record([['p', leaves(5000)]])), d))
    expect(many.keys).toBeLessThan(4000)
    expect(d.rejectionSummary()).toContain('more than 128 structured metadata entries')
  })

  it('a metadata value is measured in bytes', () => {
    const c = new LogCollector(DEFAULT_LIMITS, now)
    decodeLogsProto(logs(record([['a', { s: '日'.repeat(2730) }]])), c)
    expect(c.nRows).toBe(1)
    decodeLogsProto(logs(record([['a', { s: '日'.repeat(2731) }]])), c)
    expect(c.nRows).toBe(1)
    expect(c.rejectionSummary()).toContain('structured metadata value')
  })

  it('values joined under one metadata name stop at the limit', () => {
    const c = new LogCollector(DEFAULT_LIMITS, now)
    const seen = mapped(() => decodeLogsProto(logs(record(Array.from({ length: 900 }, (_, i) => [`a${'.-_'[i % 3]}b`, { s: 'v'.repeat(1000) }]))), c))
    expect(seen.value).toBeLessThanOrEqual(VALUE + 1 + 1000)
    expect(c.rejectionSummary()).toContain('structured metadata value')
  })

  it('attributes of a span, an event, a link and a scope made of a list stop at their limits', () => {
    const v = { arrayValue: { values: Array.from({ length: 8 }, () => ({ stringValue: '\u0001'.repeat(100_000) })) } }
    const attributes = [{ key: 'a', value: v }]
    const span = { traceId: '1'.repeat(32), spanId: '1'.repeat(16), name: 's', startTimeUnixNano: ns, endTimeUnixNano: ns }
    const send = (scope: object, s: object) => {
      const c = new SpanCollector(DEFAULT_LIMITS, now)
      const body = json({ resourceSpans: [{ resource: { attributes: [] }, scopeSpans: [{ scope, spans: [{ ...span, ...s }] }] }] })
      const n = written(() => decodeTracesJson(body, c))
      expect(c.nRows).toBe(0)
      return n
    }
    for (const [scope, s] of [
      [{}, { attributes }],
      [{}, { events: [{ timeUnixNano: ns, name: 'e', attributes }] }],
      [{}, { links: [{ traceId: '2'.repeat(32), spanId: '2'.repeat(16), attributes }] }],
      [{ attributes }, {}],
    ] as const) expect(send(scope, s)).toBeLessThanOrEqual(65_536 + 2 * PIECE)
  })

  it('the attributes of an event, a link and a scope are stored whole, over the limit of one value together', () => {
    const attributes = ['a', 'b'].map((key) => ({ key, value: { stringValue: key.repeat(50_000) } }))
    const whole = JSON.stringify(attributes)
    const c = new SpanCollector(DEFAULT_LIMITS, now)
    const span = { traceId: '1'.repeat(32), spanId: '1'.repeat(16), name: 's', startTimeUnixNano: ns, endTimeUnixNano: ns }
    const s = { ...span, events: [{ timeUnixNano: ns, name: 'e', attributes }], links: [{ traceId: '2'.repeat(32), spanId: '2'.repeat(16), attributes }] }
    decodeTracesJson(json({ resourceSpans: [{ resource: { attributes: [] }, scopeSpans: [{ scope: { attributes }, spans: [s] }] }] }), c)
    expect(c.rejectionSummary()).toBe('')
    const [got] = [...c.build(new Int32Array(c.nSeries), DEFAULT_LIMITS.maxBatchBytes).values()].flat().flatMap((b) => decodeSpanBatch(b.make().bytes))
    expect(got!.events[0]!.attrs === whole).toBe(true)
    expect(got!.links[0]!.attrs === whole).toBe(true)
    expect(got!.scopeAttrs === whole).toBe(true)
  })

  it('a label string is read to its end, its value kept up to the limit', () => {
    const got = parseLabelSet(`{a="${'\\n'.repeat(500_000)}", b="${'x'.repeat(VALUE)}", c="\\n${'x'.repeat(500_000)}"}`) as [string, string][]
    expect(got.map(([n]) => n)).toEqual(['a', 'b', 'c'])
    expect(got[2]![1].length).toBe(VALUE + 1)
    expect(got[0]![1].length).toBe(VALUE + 1)
    expect(got[1]![1].length).toBe(VALUE)
    expect(parseLabelSet(`{a="${'x'.repeat(20_000)}`)).toBe(null)
    expect(parseLabelSet(`{a="${'x'.repeat(20_000)}\\q"}`)).toBe(null)
    const c = new LogCollector(DEFAULT_LIMITS, now)
    decodeLokiProto(snappyDecompress(lokiProto([{ labels: `{a="${'\\n'.repeat(9000)}"}`, entries: [{ ts: BigInt(ns), line: 'x' }] }]), 1 << 20), c)
    expect(c.rejectionSummary()).toContain('label value')
  })

  it('an error names a long label by its start', () => {
    const c = new LogCollector(DEFAULT_LIMITS, now)
    const name = 'n'.repeat(100_000)
    for (const stream of [{ stream: { [name]: 1 }, values: [] }, { stream: { a: 'b' }, values: [[ns, 'x', { [name]: 1 }]] }]) {
      let message = ''
      try {
        decodeLokiJson(json({ streams: [stream] }), c)
      } catch (e) {
        message = (e as Error).message
      }
      expect(message).toContain('is not a string')
      expect(message.length).toBeLessThan(400)
    }
  })

  it('ordinary records are stored', () => {
    const c = new LogCollector(DEFAULT_LIMITS, now)
    decodeLogsJson(json({ resourceLogs: [{ resource: { attributes: [{ key: 'service.name', value: { stringValue: 'api' } }] }, scopeLogs: [{ logRecords: [{ timeUnixNano: ns, body: { stringValue: 'x' } }] }] }] }), c)
    expect(c.nRows).toBe(1)
  })
})
