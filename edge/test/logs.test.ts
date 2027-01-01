import { describe, expect, it } from 'vitest'
import { slotFor } from '../../shard/src/pool'
import { LogReject, parseLabelSet } from '../src/logs'
import { DEFAULT_MAP, gzip, makeKey, newTenant, refSeriesId } from './helpers'
import {
  type Attrs,
  Gen,
  type LogM,
  type LogResourceM,
  type LokiStreamM,
  type StoredLog,
  type V,
  logsJson,
  logsProto,
  lokiProto,
  partialProto,
  plainT,
  postSignal,
  rng,
  signalPool,
  storedBatches,
  storedLogs,
  streamIdOf,
  utf8Cmp,
} from './otelhelpers'

const te = new TextEncoder()
const hex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')
const NOW = BigInt(Date.now()) * 1_000_000n
const MIN = 60_000_000_000n
const Z16 = '0'.repeat(32)
const Z8 = '0'.repeat(16)

// ───────────────────── the contract's OTLP mapping, as an oracle ─────────────────────

const LABEL_KEYS = [
  'service.name', 'service.namespace', 'deployment.environment.name', 'cloud.region', 'cloud.availability_zone', 'k8s.cluster.name',
  'k8s.namespace.name', 'k8s.container.name', 'container.name', 'k8s.replicaset.name', 'k8s.deployment.name', 'k8s.statefulset.name',
  'k8s.daemonset.name', 'k8s.cronjob.name', 'k8s.job.name',
]
const sanitize = (k: string): string => {
  const s = k.replace(/[^A-Za-z0-9_]/gu, '_')
  return /^[0-9]/.test(s) ? `_${s}` : s
}
const byName = (xs: [string, string][]): [string, string][] => xs.filter(([, v]) => v !== '').sort((a, b) => utf8Cmp(a[0], b[0]))

function leaves(path: string, v: V, out: [string, string][]): void {
  if ('l' in v) for (const [k, x] of v.l) leaves(`${path}_${k}`, x, out)
  else out.push([sanitize(path), plainT(v)])
}
function levelOf(attrs: Attrs, skipLabels: boolean): Map<string, string> {
  const ls: [string, string][] = []
  for (const [k, v] of attrs) if (!(skipLabels && LABEL_KEYS.includes(k))) leaves(k, v, ls)
  const m = new Map<string, string>()
  for (const [n, v] of ls) if (v !== '') m.set(n, m.has(n) ? `${m.get(n)};${v}` : v)
  return m
}
function labelsOf(attrs: Attrs): [string, string][] {
  const m = new Map<string, string>()
  for (const [k, v] of attrs) if (LABEL_KEYS.includes(k)) m.set(sanitize(k), plainT(v))
  if (!m.get('service_name')) m.set('service_name', 'unknown_service')
  return byName([...m])
}

function expectedOtlp(rs: LogResourceM[]): StoredLog[] {
  const out: StoredLog[] = []
  for (const r of rs) {
    const labels = labelsOf(r.attrs)
    for (const sc of r.scopes) {
      for (const x of sc.logs) {
        const md = new Map<string, string>()
        for (const l of [levelOf(r.attrs, true), levelOf(sc.attrs ?? [], false), levelOf(x.attrs ?? [], false)]) for (const [n, v] of l) md.set(n, v)
        // What stands beside the attributes: an attribute of the name wins. (These rows have room; the test of the limits is below.)
        for (const [n, v] of [['scope_name', sc.name], ['scope_version', sc.version], ['event_name', x.eventName], ['dropped_attributes_count', x.dropped], ['scope_dropped_attributes_count', sc.dropped]] as const) if (v && !md.has(n)) md.set(n, String(v))
        out.push({
          streamId: streamIdOf(labels),
          labels,
          ts: x.time ? x.time : x.observed!,
          observed: x.observed ?? 0n,
          traceId: x.traceId && x.traceId.some((b) => b !== 0) ? hex(x.traceId) : Z16,
          spanId: x.spanId && x.spanId.some((b) => b !== 0) ? hex(x.spanId) : Z8,
          flags: x.flags ?? 0,
          severity: x.severity ?? 0,
          line: x.body && !('n' in x.body) ? plainT(x.body) : '',
          severityText: x.severityText ?? '',
          metadata: byName([...md]),
        })
      }
    }
  }
  return out
}

function expectedLoki(streams: LokiStreamM[], labels: [string, string][][]): StoredLog[] {
  return streams.flatMap((s, i) =>
    s.entries.map((e) => ({
      streamId: streamIdOf(byName(labels[i]!)),
      labels: byName(labels[i]!),
      ts: e.ts,
      observed: 0n,
      traceId: Z16,
      spanId: Z8,
      flags: 0,
      severity: 0,
      line: e.line,
      severityText: '',
      metadata: byName([...levelOf((e.md ?? []).map(([n, v]) => [n, { s: v }]), false)]),
    })),
  )
}

const order = (xs: StoredLog[]): StoredLog[] =>
  [...xs].sort((a, b) => {
    const k = (x: StoredLog) => JSON.stringify([String(x.streamId), String(x.ts), x.line, x.metadata])
    return k(a) < k(b) ? -1 : k(a) > k(b) ? 1 : 0
  })

/** Text without NUL (label and metadata values may not hold one). */
const clean = (g: Gen, n = 8): string => g.text(n).replace(/\u0000/g, '')
/** Strings that end up raw in a label or metadata value lose their NUL bytes (inside JSON they are escaped). */
function noNul(v: V): V {
  if ('s' in v) return { s: v.s.replace(/\u0000/g, '') }
  if ('l' in v) return { l: v.l.map(([k, x]) => [k, noNul(x)]) }
  return v
}
const cleanValue = (g: Gen): V => noNul(g.value())

function otlpRequest(g: Gen): LogResourceM[] {
  const keys = ['service.name', 'k8s.pod.name', 'host.name', 'deployment.environment.name', 'k8s.namespace.name', 'process.pid', 'a.b', 'é']
  return Array.from({ length: 1 + g.int(3) }, () => ({
    attrs: Array.from({ length: g.int(5) }, () => [g.pick(keys), g.chance(0.7) ? { s: clean(g, 6) } : cleanValue(g)] as [string, V]),
    scopes: Array.from({ length: 1 + g.int(2) }, () => ({
      name: g.chance(0.6) ? clean(g, 9) : undefined,
      version: g.chance(0.4) ? g.pick(['1.2.3', 'v0', '']) : undefined,
      dropped: g.chance(0.3) ? g.int(3) : undefined,
      attrs: g.chance(0.4) ? ([['scope.attr', cleanValue(g)], ...(g.chance(0.2) ? [['scope.name', { s: 'an attribute' }]] : [])] as Attrs) : undefined,
      logs: Array.from({ length: 1 + g.int(6) }, (): LogM => {
        const t = NOW - BigInt(g.int(3600)) * 1_000_000_000n - BigInt(g.int(1000))
        const timeless = g.chance(0.2)
        return {
          time: timeless ? undefined : t,
          observed: timeless || g.chance(0.5) ? t + 7n : undefined,
          severity: g.int(25),
          severityText: g.chance(0.5) ? g.pick(['INFO', 'warn', 'Érreur']) : undefined,
          body: g.chance(0.85) ? (g.chance(0.7) ? { s: g.text(30) } : g.value()) : undefined,
          attrs: Array.from({ length: g.int(4) }, () => [g.pick(['http.status', 'user.id', 'a', 'a.b', 'é', '1x', 'event.name', 'scope_version']), cleanValue(g)] as [string, V]),
          eventName: g.chance(0.3) ? g.pick(['app.started', 'é', '']) : undefined,
          dropped: g.chance(0.2) ? g.int(4) : undefined,
          flags: g.chance(0.3) ? 1 : undefined,
          traceId: g.chance(0.4) ? g.id(16) : g.chance(0.2) ? new Uint8Array(16) : undefined,
          spanId: g.chance(0.4) ? g.id(8) : undefined,
        }
      }),
    })),
  }))
}

function lokiRequest(g: Gen): { streams: LokiStreamM[]; labels: [string, string][][]; json: unknown } {
  const labels: [string, string][][] = []
  const streams: LokiStreamM[] = Array.from({ length: 1 + g.int(3) }, () => {
    const ls: [string, string][] = Object.entries(
      Object.fromEntries(Array.from({ length: 1 + g.int(4) }, () => [g.pick(['job', 'instance', 'service_name', 'env', '_x', 'Zé'.replace('é', 'e')]), clean(g, 6) || 'v'])),
    )
    labels.push(ls)
    const text = `{${ls.map(([n, v]) => `${n}=${JSON.stringify(v)}`).join(', ')}}`
    return {
      labels: text,
      entries: Array.from({ length: 1 + g.int(6) }, () => ({
        ts: NOW - BigInt(g.int(3600)) * 1_000_000_000n - BigInt(g.int(999_999_999)),
        line: g.text(40),
        md: g.chance(0.5) ? Object.entries(Object.fromEntries(Array.from({ length: 1 + g.int(3) }, () => [g.pick(['trace_id', 'user', 'level', 'k_1', 'k.1', 'trace.id', '1k', 'é', '..']), clean(g, 5)]))) : undefined,
      })),
    }
  })
  const json = { streams: streams.map((s, i) => ({ stream: Object.fromEntries(labels[i]!), values: s.entries.map((e) => (e.md ? [String(e.ts), e.line, Object.fromEntries(e.md)] : [String(e.ts), e.line])) })) }
  return { streams, labels, json }
}

// ─────────────────────────────── tests ───────────────────────────────

describe('OTLP/HTTP logs and Loki push', () => {
  it('are not served unless INGEST_SIGNALS enables logs', async () => {
    const tenant = newTenant()
    const k = await makeKey(tenant)
    for (const path of ['/v1/logs', '/loki/api/v1/push']) {
      const res = await postSignal(path, k, '{}', 'application/json', { env: { INGEST_SIGNALS: 'traces' } })
      expect(res.status).toBe(404)
    }
  })

  it('maps OTLP resources, scopes and records to stream labels, metadata and columns', async () => {
    const tenant = newTenant()
    const k = await makeKey(tenant)
    const rs: LogResourceM[] = [
      {
        attrs: [
          ['service.name', { s: 'api' }], ['k8s.pod.name', { s: 'p-1' }], ['host.name', { s: 'h' }], ['service.instance.id', { s: 'i-1' }],
          ['deployment.environment.name', { s: 'prod' }], ['process.pid', { i: 42n }], ['k8s.cluster.name', { s: '' }],
        ],
        scopes: [{
          attrs: [['lib.x', { b: true }]],
          logs: [
            { time: NOW, severity: 9, severityText: 'INFO', body: { s: 'hello' }, attrs: [['http.status', { i: 200n }], ['a', { l: [['b', { i: 1n }], ['c', { l: [['d', { s: 'x' }]] }]] }], ['a.b', { s: 'y' }]], traceId: new Uint8Array(16).fill(0xab), spanId: new Uint8Array(8).fill(0xcd), flags: 1 },
            { observed: NOW + 1n, body: { l: [['z', { d: 1.5 }], ['a', { a: [{ s: 'q' }, { i: 3n }] }]] } },
            { body: { s: 'no timestamp at all' } },
          ],
        }],
      },
      { attrs: [], scopes: [{ logs: [{ time: NOW + 2n, body: { b: false } }] }] },
    ]
    const res = await postSignal('/v1/logs', k, logsProto(rs), 'application/x-protobuf')
    expect(res.status).toBe(200)
    expect(partialProto(new Uint8Array(await res.arrayBuffer()))).toEqual([1, '1 log record without a timestamp'])
    const stored = order(await storedLogs(DEFAULT_MAP, tenant))
    const api = stored.filter((s) => s.labels.some(([n, v]) => n === 'service_name' && v === 'api'))
    expect(api[0]!.labels).toEqual([['deployment_environment_name', 'prod'], ['service_name', 'api']])
    expect(api[0]!.streamId).toBe(-6885192872746987382n) // computed in Python
    const first = api.find((s) => s.line === 'hello')!
    expect(first.metadata).toEqual([['a_b', '1;y'], ['a_c_d', 'x'], ['host_name', 'h'], ['http_status', '200'], ['k8s_pod_name', 'p-1'], ['lib_x', 'true'], ['process_pid', '42'], ['service_instance_id', 'i-1']])
    expect([first.ts, first.severity, first.severityText, first.traceId, first.spanId, first.flags]).toEqual([NOW, 9, 'INFO', 'ab'.repeat(16), 'cd'.repeat(8), 1])
    const second = api.find((s) => s.ts === NOW + 1n)!
    expect([second.line, second.observed]).toEqual(['{"a":["q",3],"z":1.5}', NOW + 1n])
    const other = stored.find((s) => s.line === 'false')!
    expect(other.labels).toEqual([['service_name', 'unknown_service']])
    expect(other.streamId).toBe(-8006275101411530976n)
    expect(stored.length).toBe(3)
  })

  it('stream ids are series ids of the stream labels (BATCH.md)', async () => {
    const tenant = newTenant()
    const k = await makeKey(tenant)
    const vectors: [bigint, [string, string][]][] = [
      [6447695193390096079n, [['job', 'api'], ['service_name', 'checkout']]],
      [-8985038429467426396n, [['app', 'Zürich'], ['emoji', '🌡'], ['service_name', 'x']]],
    ]
    const json = { streams: vectors.map(([, l]) => ({ stream: Object.fromEntries([...l].reverse()), values: [[String(NOW), 'x']] })) }
    expect((await postSignal('/loki/api/v1/push', k, JSON.stringify(json), 'application/json')).status).toBe(204)
    const stored = await storedLogs(DEFAULT_MAP, tenant)
    for (const [id, l] of vectors) {
      const s = stored.find((x) => x.streamId === id)!
      expect(s.labels).toEqual(l)
      expect(refSeriesId(l)).toBe(id)
    }
  })

  it('Loki push: protobuf with snappy and JSON (also gzip) store exactly the entries; 204', async () => {
    for (let seed = 1; seed <= 12; seed++) {
      const tenant = newTenant()
      const k = await makeKey(tenant)
      const { streams, labels, json } = lokiRequest(new Gen(rng(seed)))
      const mode = seed % 3
      const body = mode === 0 ? lokiProto(streams) : mode === 1 ? JSON.stringify(json) : await gzip(te.encode(JSON.stringify(json)))
      const res = await postSignal('/loki/api/v1/push', k, body, mode === 0 ? 'application/x-protobuf' : 'application/json', { headers: mode === 2 ? { 'Content-Encoding': 'gzip' } : {} })
      expect(res.status, `seed ${seed}: ${await res.clone().text()}`).toBe(204)
      expect(order(await storedLogs(DEFAULT_MAP, tenant)), `seed ${seed}`).toEqual(order(expectedLoki(streams, labels)))
    }
  })

  it('OTLP logs round-trip random requests (property), protobuf, JSON and gzip', async () => {
    for (let seed = 200; seed < 236; seed++) {
      const tenant = newTenant()
      const k = await makeKey(tenant)
      const rs = otlpRequest(new Gen(rng(seed)))
      const mode = seed % 3
      const raw = mode === 1 ? te.encode(logsJson(rs)) : logsProto(rs)
      const res = await postSignal('/v1/logs', k, mode === 2 ? await gzip(raw) : raw, mode === 1 ? 'application/json' : 'application/x-protobuf', { headers: mode === 2 ? { 'Content-Encoding': 'gzip' } : {} })
      expect(res.status, `seed ${seed}`).toBe(200)
      const want = expectedOtlp(rs).filter((x) => x.ts !== undefined)
      expect(order(await storedLogs(DEFAULT_MAP, tenant)), `seed ${seed}`).toEqual(order(want))
    }
  })

  it('refuses each invalid OTLP record on its own, counted in partial_success', async () => {
    const tenant = newTenant()
    const k = await makeKey(tenant)
    const many = Array.from({ length: 129 }, (_, i) => [`m${i}`, { s: 'v' }] as [string, V])
    const bad: [string, LogM][] = [
      ['severity number above 24', { time: NOW, severity: 30 }],
      ['trace_id that is not 16 bytes', { time: NOW, traceId: new Uint8Array(10) }],
      ['span_id that is not 8 bytes', { time: NOW, spanId: new Uint8Array(3) }],
      ['log line over 256 KiB', { time: NOW, body: { s: 'x'.repeat(262_145) } }],
      ['older than the accept window', { time: NOW - 25n * 60n * MIN }],
      ['too far in the future', { time: NOW + 10n * MIN }],
      ['metadata value over 8,192 bytes or with a NUL byte', { time: NOW, attrs: [['k', { s: 'a\u0000b' }]] }],
      ['more than 128 structured metadata entries', { time: NOW, attrs: many }],
      ['without a timestamp', {}],
      ['attribute with an empty key', { time: NOW, attrs: [['', { s: 'v' }]] }],
      ['severity text over 1,024 bytes', { time: NOW, severityText: 's'.repeat(1025) }],
    ]
    const good: LogM[] = [{ time: NOW, body: { s: 'ok' } }, { time: NOW + 1n, body: { s: 'x'.repeat(262_144) } }]
    const rs: LogResourceM[] = [
      { attrs: [['service.name', { s: 'api' }]], scopes: [{ logs: [...good, ...bad.map((b) => b[1])] }] },
      { attrs: [['service.name', { s: 'v'.repeat(8193) }]], scopes: [{ logs: [{ time: NOW }, { time: NOW }] }] },
    ]
    for (const json of [false, true]) {
      const t = json ? newTenant() : tenant
      const kk = json ? await makeKey(t) : k
      const res = await postSignal('/v1/logs', kk, json ? logsJson(rs) : logsProto(rs), json ? 'application/json' : 'application/x-protobuf')
      expect(res.status).toBe(200)
      let rejected: number
      let message: string
      if (json) {
        const p = ((await res.json()) as { partialSuccess: { rejectedLogRecords: string; errorMessage: string } }).partialSuccess
        ;[rejected, message] = [Number(p.rejectedLogRecords), p.errorMessage]
      } else [rejected, message] = partialProto(new Uint8Array(await res.arrayBuffer()))
      expect(rejected).toBe(bad.length + 2)
      for (const [why] of bad) expect(message).toContain(why)
      expect(message).toContain('2 stream label value over 8,192 bytes')
      expect((await storedLogs(DEFAULT_MAP, t)).map((s) => s.line.length).sort()).toEqual([2, 262_144])
    }
  })

  describe('what an OTLP record has beside its attributes (contracts/LOGS.md §1)', () => {
    /** Send the request as protobuf and as JSON; the metadata stored for each line, `service_name` left out. */
    async function metadata(rs: LogResourceM[]): Promise<Map<string, [string, string][]>[]> {
      const out = []
      for (const json of [false, true]) {
        const tenant = newTenant()
        const res = await postSignal('/v1/logs', await makeKey(tenant), json ? logsJson(rs) : logsProto(rs), json ? 'application/json' : 'application/x-protobuf')
        // Whatever cannot be kept of it, no record is refused for it.
        expect([res.status, await res.text()]).toEqual([200, json ? '{}' : ''])
        out.push(new Map((await storedLogs(DEFAULT_MAP, tenant)).map((s) => [s.line, s.metadata])))
      }
      return out
    }
    const all = { name: 'com.example.shop', version: '1.2.3', dropped: 2 }

    it('is stored as metadata: the scope\'s name, version and dropped count, the event name and the record\'s dropped count', async () => {
      const rs: LogResourceM[] = [{
        attrs: [],
        scopes: [
          { ...all, attrs: [['lib.x', { s: 'y' }]], logs: [{ time: NOW, body: { s: 'full' }, eventName: 'order.placed', dropped: 3, attrs: [['k', { s: 'v' }]] }, { time: NOW, body: { s: 'scope only' } }] },
          { name: '', version: '', dropped: 0, logs: [{ time: NOW, body: { s: 'nothing' }, eventName: '', dropped: 0 }, { time: NOW, body: { s: 'event only' }, eventName: 'e' }] },
        ],
      }]
      for (const stored of await metadata(rs)) {
        expect(Object.fromEntries(stored)).toEqual({
          full: [['dropped_attributes_count', '3'], ['event_name', 'order.placed'], ['k', 'v'], ['lib_x', 'y'], ['scope_dropped_attributes_count', '2'], ['scope_name', 'com.example.shop'], ['scope_version', '1.2.3']],
          'scope only': [['lib_x', 'y'], ['scope_dropped_attributes_count', '2'], ['scope_name', 'com.example.shop'], ['scope_version', '1.2.3']],
          nothing: [],
          'event only': [['event_name', 'e']],
        })
      }
    })

    it('an attribute of the same name wins, whether it is the resource\'s, the scope\'s or the record\'s', async () => {
      const own: Attrs = [['scope.name', { s: 'mine' }], ['event_name', { s: 'also mine' }], ['dropped_attributes_count', { i: 7n }]]
      const record: LogM = { time: NOW, body: { s: 'r' }, eventName: 'field', dropped: 1 }
      const at = (level: 'resource' | 'scope' | 'record'): LogResourceM[] => [{ attrs: level === 'resource' ? own : [], scopes: [{ ...all, attrs: level === 'scope' ? own : [], logs: [{ ...record, attrs: level === 'record' ? own : [] }] }] }]
      for (const level of ['resource', 'scope', 'record'] as const) {
        for (const stored of await metadata(at(level))) {
          expect(stored.get('r'), level).toEqual([['dropped_attributes_count', '7'], ['event_name', 'also mine'], ['scope_dropped_attributes_count', '2'], ['scope_name', 'mine'], ['scope_version', '1.2.3']])
        }
      }
    })

    it('of the wrong type in JSON, it is as if it were not there', async () => {
      const record = (more: object) => ({ timeUnixNano: String(NOW), body: { stringValue: 'r' }, attributes: [{ key: 'k', value: { stringValue: 'v' } }], ...more })
      for (const wrong of [5, {}, ['x'], true, null, '1e3', -1, 2 ** 32, 1.5, '4294967296']) {
        const tenant = newTenant()
        const name = typeof wrong === 'string' ? undefined : wrong
        const body = JSON.stringify({ resourceLogs: [{ scopeLogs: [{ scope: { name, version: name, droppedAttributesCount: wrong }, logRecords: [record({ eventName: name, droppedAttributesCount: wrong })] }] }] })
        const res = await postSignal('/v1/logs', await makeKey(tenant), body, 'application/json')
        const k = wrong === 5 ? [['dropped_attributes_count', '5'], ['k', 'v'], ['scope_dropped_attributes_count', '5']] : [['k', 'v']]
        expect([res.status, await res.text(), (await storedLogs(DEFAULT_MAP, tenant)).map((s) => s.metadata)], JSON.stringify(wrong)).toEqual([200, '{}', [k]])
      }
    })

    it('never costs a record: what does not fit in the row\'s limits is left out', async () => {
      const record = (line: string, attrs: Attrs): LogM => ({ time: NOW, body: { s: line }, eventName: 'event', dropped: 5, attrs })
      const some = (n: number): Attrs => Array.from({ length: n }, (_, i) => [`a${i}`, { s: 'v' }])
      /** Nine attributes that leave `n` bytes of the row's 64 KiB, in letters of two bytes: the limits are in bytes. */
      const leaving = (n: number): Attrs => Array.from({ length: 9 }, (_, i) => [`a${i}`, { s: i < 8 ? 'é'.repeat(3999) : 'x'.repeat(65_536 - 8 * 8000 - n - 2) }])
      const rs: LogResourceM[] = [{
        attrs: [],
        scopes: [
          { ...all, logs: [record('128 entries', some(128)), record('126 entries', some(126)), ...[0, 25, 26, 43].map((n) => record(`${n} bytes left`, leaving(n)))] },
          { name: 'a\u0000b', version: 'v'.repeat(8193), logs: [record('not storable', [])] },
          { name: 'n'.repeat(8192), logs: [record('as long as a value may be', [])] },
          // 28 bytes left, of which a short value that is not ASCII takes three.
          { ...all, logs: [record('short, in bytes', [...leaving(28), ['z', { s: 'é' }]])] },
          // Room for the scope's count, though not for its name; but the record has an attribute of the count's name.
          { name: 'n'.repeat(8192), dropped: 7, logs: [{ time: NOW, body: { s: 'has the name' }, attrs: [...leaving(70), ['scope_dropped_attributes_count', { s: 'v' }]] }] },
        ],
      }]
      const names = ['scope_name', 'scope_version', 'event_name', 'dropped_attributes_count', 'scope_dropped_attributes_count']
      for (const stored of await metadata(rs)) {
        const kept = (line: string) => names.filter((n) => stored.get(line)!.some(([k]) => k === n))
        expect(stored.size).toBe(10)
        expect(stored.get('128 entries')!.length).toBe(128)
        expect(kept('128 entries')).toEqual([])
        expect(kept('126 entries')).toEqual(['scope_name', 'scope_version'])
        // With their values: scope_name 26 bytes, scope_version 18, event_name 15, the counts 25 and 31.
        expect(kept('0 bytes left')).toEqual([])
        expect(kept('25 bytes left')).toEqual(['scope_version'])
        expect(kept('short, in bytes')).toEqual(['scope_version'])
        expect(kept('26 bytes left')).toEqual(['scope_name'])
        expect(kept('43 bytes left')).toEqual(['scope_name', 'event_name'])
        expect(kept('not storable')).toEqual(['event_name', 'dropped_attributes_count'])
        expect(stored.get('has the name')!.filter(([n]) => names.includes(n))).toEqual([['scope_dropped_attributes_count', 'v']])
        expect(stored.get('as long as a value may be')!.find(([n]) => n === 'scope_name')![1].length).toBe(8192)
      }
    })
  })

  describe('one long metadata value (contracts/BATCH.md, "Longer metadata values")', () => {
    /** `n` bytes of UTF-8, not all of them ASCII: the limit is in bytes, not characters. */
    const long = (n: number): string => 'é'.repeat(100) + 'x'.repeat(n - 200)
    const at = (bytes: string | undefined): { env: Record<string, string> } => ({ env: bytes === undefined ? {} : { INGEST_LOG_VALUE_BYTES: bytes } })
    const PROTO = 'application/x-protobuf'
    const JSON_TYPE = 'application/json'
    /** The same records in every encoding a log can arrive in; `attrs`: the metadata of each, in one record per item. */
    const everyEncoding = (attrs: [string, string][][]): [string, string, string, BodyInit][] => {
      const rs: LogResourceM[] = [{ attrs: [['service.name', { s: 'api' }]], scopes: [{ logs: attrs.map((a, i) => ({ time: NOW + BigInt(i), body: { s: `r${i}` }, attrs: a.map(([k, v]) => [k, { s: v }] as [string, V]) })) }] }]
      return [
        ['OTLP protobuf', '/v1/logs', PROTO, logsProto(rs)],
        ['OTLP JSON', '/v1/logs', JSON_TYPE, logsJson(rs)],
        ['push protobuf', '/loki/api/v1/push', PROTO, lokiProto([{ labels: '{job="a"}', entries: attrs.map((a, i) => ({ ts: NOW + BigInt(i), line: `r${i}`, md: a })) }])],
        ['push JSON', '/loki/api/v1/push', JSON_TYPE, JSON.stringify({ streams: [{ stream: { job: 'a' }, values: attrs.map((a, i) => [String(NOW + BigInt(i)), `r${i}`, Object.fromEntries(a)]) }] })],
      ]
    }
    /** Send `attrs` in every encoding with the setting; what each stored, and what the answer said of the rest. */
    async function sent(attrs: [string, string][][], setting: string | undefined): Promise<{ how: string; stored: StoredLog[]; said: string }[]> {
      const out = []
      for (const [how, path, type, body] of everyEncoding(attrs)) {
        const tenant = newTenant()
        const res = await postSignal(path, await makeKey(tenant), body, type, at(setting))
        expect([200, 204, 400], how).toContain(res.status)
        out.push({ how, stored: await storedLogs(DEFAULT_MAP, tenant), said: new TextDecoder().decode(await res.arrayBuffer()) })
      }
      return out
    }

    it('is refused past 8,192 bytes while INGEST_LOG_VALUE_BYTES is not set: what every release reads', async () => {
      for (const setting of [undefined, '', '8192']) {
        for (const { how, stored, said } of await sent([[['a', long(8192)]], [['a', long(8193)]]], setting)) {
          expect(stored.map((s) => s.line), how).toEqual(['r0'])
          expect(stored[0]!.metadata[0]![1] === long(8192), how).toBe(true)
          expect(said, how).toContain('structured metadata value over 8,192 bytes')
        }
      }
    })

    it('is stored whole up to 65,535 bytes when the deployment says so; the limits beside it stay', async () => {
      const attrs: [string, string][][] = [
        [['a', long(65_535)]],
        [['a', long(8193)], ['b', long(20_000)], ['c', 'short']],
        [['a', long(65_536)]], // over the value limit, however short its name
        [['a', long(40_000)], ['b', long(30_000)]], // each is allowed, together they are over 64 KiB
        [['ab', long(65_535)]], // so is a value whose name takes the last bytes
      ]
      for (const { how, stored, said } of await sent(attrs, '65535')) {
        expect(stored.map((s) => s.line).sort(), how).toEqual(['r0', 'r1'])
        for (const s of stored) expect(s.metadata.filter(([n]) => n !== 'service_name').every(([n, v]) => attrs[Number(s.line.slice(1))]!.some(([k, x]) => k === n && x === v)), how).toBe(true)
        expect(said, how).toContain('1 structured metadata value over 65,535 bytes')
        expect(said, how).toContain('2 structured metadata over 64 KiB')
      }
      // A value between the two, and the reason names it.
      for (const { how, stored, said } of await sent([[['a', long(20_000)]], [['a', long(20_001)]]], '20000')) {
        expect(stored.map((s) => s.line), how).toEqual(['r0'])
        expect(said, how).toContain('structured metadata value over 20,000 bytes')
      }
      // A stream label is no metadata: its limit does not move.
      const res = await postSignal('/loki/api/v1/push', await makeKey(newTenant()), JSON.stringify({ streams: [{ stream: { job: long(8193) }, values: [[String(NOW), 'x']] }] }), JSON_TYPE, at('65535'))
      expect([res.status, await res.text()]).toEqual([400, expect.stringContaining('stream label value over 8,192 bytes')])
    })

    it('holds at every level, for values that are joined, and for what stands beside the attributes', async () => {
      const a = long(12_000)
      const b = long(11_000)
      const k = await makeKey(newTenant())
      const rs: LogResourceM[] = [
        { attrs: [['service.name', { s: 'api' }], ['res', { s: a }]], scopes: [{ name: b, attrs: [['sc', { s: b }]], logs: [{ time: NOW, body: { s: 'levels' }, attrs: [['x.y', { s: a }], ['x-y', { s: b }]] }] }] },
        { attrs: [['service.name', { s: 'api' }]], scopes: [{ logs: [{ time: NOW, body: { s: 'event' }, eventName: a }] }] },
      ]
      const levels = [['res', a], ['sc', b], ['scope_name', b], ['x_y', `${a};${b}`]]
      for (const [body, type] of [[logsProto(rs), PROTO], [logsJson(rs), JSON_TYPE]] as const) {
        const tenant = newTenant()
        expect((await postSignal('/v1/logs', await makeKey(tenant), body, type, at('65535'))).status).toBe(200)
        const stored = new Map((await storedLogs(DEFAULT_MAP, tenant)).map((s) => [s.line, s.metadata]))
        // Not compared as they are: a failure would print them.
        expect([JSON.stringify(stored.get('levels')) === JSON.stringify(levels), JSON.stringify(stored.get('event')) === JSON.stringify([['event_name', a]])], type).toEqual([true, true])
      }
      const md: [string, string][] = [['x.y', a], ['x-y', b]]
      for (const [body, type] of [
        [lokiProto([{ labels: '{job="a"}', entries: [{ ts: NOW, line: 'push', md }] }]), PROTO],
        [JSON.stringify({ streams: [{ stream: { job: 'a' }, values: [[String(NOW), 'push', Object.fromEntries(md)]] }] }), JSON_TYPE],
      ] as const) {
        const tenant = newTenant()
        expect((await postSignal('/loki/api/v1/push', await makeKey(tenant), body, type, at('65535'))).status).toBe(204)
        expect((await storedLogs(DEFAULT_MAP, tenant)).map((s) => JSON.stringify(s.metadata) === JSON.stringify([['x_y', `${a};${b}`]])), type).toEqual([true])
      }
      // Without the setting both records are refused or lose what is too long, as ever.
      const res = await postSignal('/v1/logs', k, logsJson(rs), JSON_TYPE)
      expect((await res.json() as { partialSuccess: { rejectedLogRecords: string } }).partialSuccess.rejectedLogRecords).toBe('1')
    })

    it('a setting that is no whole number from 8,192 to 65,535 refuses the logs (503), and only them', async () => {
      const k = await makeKey(newTenant())
      for (const setting of ['8191', '65536', '1e4', '-9000', ' 9000', '9000.5', 'many', '{}']) {
        for (const [how, path, type, body] of everyEncoding([[['a', 'b']]])) {
          const res = await postSignal(path, k, body, type, at(setting))
          expect([res.status, res.headers.get('Retry-After')], `${how} ${setting}`).toEqual([503, '30'])
        }
        expect((await postSignal('/v1/traces', k, '{"resourceSpans":[]}', JSON_TYPE, at(setting))).status, setting).toBe(200)
        expect((await postSignal('/v1/metrics', k, '{"resourceMetrics":[]}', JSON_TYPE, at(setting))).status, setting).toBe(200)
      }
    })
  })

  it('Loki push: invalid entries and streams are refused with 400, the rest written', async () => {
    const tenant = newTenant()
    const k = await makeKey(tenant)
    const json = {
      streams: [
        { stream: { job: 'ok' }, values: [[String(NOW), 'a'], ['12x', 'bad ts'], [String(NOW - 25n * 60n * MIN), 'old'], [String(NOW + 1n), 'b', { user: 'u', '': 'x' }], [String(NOW + 2n), 'x'.repeat(262_145)]] },
        { stream: { 'a.b': 'x' }, values: [[String(NOW), 'c'], [String(NOW), 'd']] },
        { stream: {}, values: [[String(NOW), 'e']] },
        { stream: { job: 'ok2' }, values: [[String(NOW), 'f', { k: 'v' }]] },
      ],
    }
    const res = await postSignal('/loki/api/v1/push', k, JSON.stringify(json), 'application/json')
    expect(res.status).toBe(400)
    const msg = await res.text()
    expect(msg).toMatch(/^rejected 7 of 9 entries \(/)
    for (const why of ['log timestamp outside 1970 to 2262, or malformed', 'older than the accept window', '1 structured metadata name empty or over 1,024 bytes', 'log line over 256 KiB', '2 stream label name breaks', '1 stream without labels']) expect(msg).toContain(why)
    expect(msg).toMatch(/; 2 written$/)
    expect((await storedLogs(DEFAULT_MAP, tenant)).map((s) => s.line).sort()).toEqual(['a', 'f'])

    // Protobuf: labels that do not parse, a repeated label name, a metadata name that is too long.
    const t2 = newTenant()
    const k2 = await makeKey(t2)
    const body = lokiProto([
      { labels: '{job="x", job="y"}', entries: [{ ts: NOW, line: 'dup label' }] },
      { labels: 'job=x', entries: [{ ts: NOW, line: 'no braces' }] },
      { labels: '{job="a\\"b\\u00e9\\x41"}', entries: [{ ts: NOW, line: 'escaped', md: [['m', '1'], ['m'.repeat(1025), '2']] }, { ts: NOW + 1n, line: 'kept', md: [['m', '1']] }] },
    ])
    const r2 = await postSignal('/loki/api/v1/push', k2, body, 'application/x-protobuf')
    expect(r2.status).toBe(400)
    const m2 = await r2.text()
    expect(m2).toContain('1 stream label name repeated')
    expect(m2).toContain('1 stream labels do not parse')
    expect(m2).toContain('1 structured metadata name empty or over 1,024 bytes')
    const stored = await storedLogs(DEFAULT_MAP, t2)
    expect(stored.map((s) => [s.line, s.labels, s.metadata])).toEqual([['kept', [['job', 'a"béA']], [['m', '1']]]])
  })

  it('Loki push: structured metadata names are made legal as attribute keys are, and only what cannot be is refused', async () => {
    const long = 'n'.repeat(1025)
    const cases: [md: [string, string][], stored: [string, string][] | string][] = [
      [[['trace.id', 'abc']], [['trace_id', 'abc']]],
      [[['a-b', '1'], ['http.route', '/x'], ['1st', 'y'], ['é', 'z'], ['..', 'w']], [['_', 'z'], ['_1st', 'y'], ['__', 'w'], ['a_b', '1'], ['http_route', '/x']]],
      [[['a.b', '1'], ['c', 'x'], ['a_b', '2'], ['a-b', '3']], [['a_b', '1;2;3'], ['c', 'x']]],
      [[['a.b', ''], ['a_b', '2'], ['', '']], [['a_b', '2']]], // an empty value is no value, whatever its name
      [[['n'.repeat(1024), 'v']], [['n'.repeat(1024), 'v']]],
      [[['', 'v']], 'structured metadata name empty or over 1,024 bytes'],
      [[[long, 'v']], 'structured metadata name empty or over 1,024 bytes'],
      [[['a.b', 'x'.repeat(5000)], ['a_b', 'y'.repeat(5000)]], 'structured metadata value over 8,192 bytes or with a NUL byte'], // the joined value has the limit
    ]
    for (const json of [false, true]) {
      const tenant = newTenant()
      const line = (i: number): string => `line ${i}`
      const body = json
        ? JSON.stringify({ streams: [{ stream: { job: 'a' }, values: cases.map(([md], i) => [String(NOW), line(i), Object.fromEntries(md)]) }] })
        : lokiProto([{ labels: '{job="a"}', entries: cases.map(([md], i) => ({ ts: NOW, line: line(i), md })) }])
      const res = await postSignal('/loki/api/v1/push', await makeKey(tenant), body, json ? 'application/json' : 'application/x-protobuf')
      expect([res.status, await res.text()]).toEqual([400, 'rejected 3 of 8 entries (2 structured metadata name empty or over 1,024 bytes; 1 structured metadata value over 8,192 bytes or with a NUL byte); 5 written'])
      const stored = new Map((await storedLogs(DEFAULT_MAP, tenant)).map((s) => [s.line, s.metadata]))
      expect(stored).toEqual(new Map(cases.flatMap(([, want], i) => (typeof want === 'string' ? [] : [[line(i), want]]))))
    }
    // The name of a stream label is not mended: it names the stream (contracts/LOGS.md §1).
    const res = await postSignal('/loki/api/v1/push', await makeKey(newTenant()), JSON.stringify({ streams: [{ stream: { 'a.b': 'x' }, values: [[String(NOW), 'x']] }] }), 'application/json')
    expect([res.status, await res.text()]).toEqual([400, 'rejected 1 of 1 entries (1 stream label name breaks [A-Za-z_][A-Za-z0-9_]* or is over 1,024 bytes); 0 written'])
  })

  it('values that meet at one name are over the limit together, though the first alone is as long as a value may be', async () => {
    const meet: [string, string][] = [['a.b', 'x'.repeat(8192)], ['a-b', 'y']]
    const key = await makeKey(newTenant())
    const rs: LogResourceM[] = [{ attrs: [['service.name', { s: 'api' }]], scopes: [{ logs: [{ time: NOW, body: { s: 'l' }, attrs: meet.map(([k, v]) => [k, { s: v }]) }] }] }]
    for (const [body, type] of [[logsProto(rs), 'application/x-protobuf'], [logsJson(rs), 'application/json']] as const) {
      const res = await postSignal('/v1/logs', key, body, type)
      expect([res.status, await res.text()], type).toEqual([200, expect.stringContaining(LogReject.mdValue)])
    }
    for (const [body, type] of [
      [lokiProto([{ labels: '{job="a"}', entries: [{ ts: NOW, line: 'l', md: meet }] }]), 'application/x-protobuf'],
      [JSON.stringify({ streams: [{ stream: { job: 'a' }, values: [[String(NOW), 'l', Object.fromEntries(meet)]] }] }), 'application/json'],
    ] as const) expect((await postSignal('/loki/api/v1/push', key, body, type)).status, type).toBe(400)
  })

  it('Loki push: an entry may have 128 metadata names, and one more refuses it', async () => {
    const md = (n: number): [string, string][] => Array.from({ length: n }, (_, i) => [`n${String(i).padStart(3, '0')}`, 'v'])
    for (const json of [false, true]) {
      const tenant = newTenant()
      const body = json
        ? JSON.stringify({ streams: [{ stream: { job: 'a' }, values: [128, 129].map((n) => [String(NOW), `${n}`, Object.fromEntries(md(n))]) }] })
        : lokiProto([{ labels: '{job="a"}', entries: [128, 129].map((n) => ({ ts: NOW, line: `${n}`, md: md(n) })) }])
      const res = await postSignal('/loki/api/v1/push', await makeKey(tenant), body, json ? 'application/json' : 'application/x-protobuf')
      expect([res.status, await res.text()]).toEqual([400, 'rejected 1 of 2 entries (1 more than 128 structured metadata entries); 1 written'])
      expect((await storedLogs(DEFAULT_MAP, tenant)).map((s) => [s.line, s.metadata])).toEqual([['128', md(128)]])
    }
  })

  it('a scope whose attribute has too long a name is refused as a whole: what else is wrong in its JSON records is not looked at', async () => {
    const tenant = newTenant()
    const scope = (key: string) => ({ scope: { attributes: [{ key, value: { stringValue: 'v' } }] }, logRecords: [{ timeUnixNano: 'x' }, { timeUnixNano: String(NOW) }] })
    const send = async (...scopeLogs: object[]) => {
      const res = await postSignal('/v1/logs', await makeKey(tenant), JSON.stringify({ resourceLogs: [{ scopeLogs }] }), 'application/json')
      return [res.status, await res.json()]
    }
    const good = { logRecords: [{ timeUnixNano: String(NOW), body: { stringValue: 'good' } }] }
    expect(await send(scope('k'.repeat(1025)), good)).toEqual([200, { partialSuccess: { rejectedLogRecords: '2', errorMessage: expect.stringContaining('name empty or over 1,024 bytes') } }])
    expect((await storedLogs(DEFAULT_MAP, tenant)).map((s) => s.line)).toEqual(['good'])
    // Under a scope that can be stored, the same record makes the body one that cannot be read.
    expect((await send(scope('k'), good))[0]).toBe(400)
  })

  it('Loki push: a push that holds nothing viz reads is refused, not acknowledged', async () => {
    const good = { stream: { job: 'a' }, values: [[String(NOW), 'x']] }
    const push = async (body: unknown, type = 'application/json') => {
      const tenant = newTenant()
      const res = await postSignal('/loki/api/v1/push', await makeKey(tenant), type === 'application/json' ? JSON.stringify(body) : (body as BodyInit), type)
      return [res.status, await res.text(), (await storedLogs(DEFAULT_MAP, tenant)).length]
    }
    for (const body of [{}, { stream: [good] }, { streams: [] }, { streams: null }, { Streams: [good] }]) expect(await push(body), JSON.stringify(body)).toEqual([400, 'no streams in the push', 0])
    expect(await push(lokiProto([]), 'application/x-protobuf')).toEqual([400, 'no streams in the push', 0])
    // Loki's older form, alone and beside a stream that is stored.
    const older = { labels: '{job="a"}', entries: [{ ts: new Date().toISOString(), line: 'x' }] }
    expect(await push({ streams: [older] })).toEqual([400, 'rejected 1 of 1 entries (1 stream without values); 0 written', 0])
    expect(await push({ streams: [older, good, { stream: { job: 'b' } }] })).toEqual([400, 'rejected 2 of 3 entries (2 stream without values); 1 written', 1])
    expect(await push({ streams: [{ stream: { job: 'a' }, values: null }, good] })).toEqual([400, 'rejected 1 of 2 entries (1 stream without values); 1 written', 1])
    // A stream with an empty list of entries says what it means.
    expect(await push({ streams: [{ stream: { job: 'a' }, values: [] }] })).toEqual([204, '', 0])
    expect(await push(lokiProto([{ labels: '{job="a"}', entries: [] }]), 'application/x-protobuf')).toEqual([204, '', 0])
  })

  it('Loki push: a label value is read as Go reads the string', () => {
    // Each value as `strconv.Unquote` gave it (go1.27.5), where that is UTF-8; it refuses the last six itself.
    const go: [string, string | null][] = [
      [String.raw`\x41\101`, 'AA'],
      [String.raw`caf\xc3\xa9`, 'café'],
      [String.raw`\303\251\xc3\251`, 'éé'],
      [String.raw`a\xe2\x82\xacb`, 'a€b'],
      [String.raw`\xf0\x9f\x98\x80`, '\u{1f600}'],
      [String.raw`é\xc3\xa9\u00e9\U000000e9`, 'éééé'],
      [String.raw`\xef\xbb\xbfx`, '\ufeffx'],
      [String.raw`\xe9`, null],
      [String.raw`\xc3x`, null],
      [String.raw`\xc3©`, null],
      [String.raw`\xed\xa0\x80`, null],
      [String.raw`\377`, null],
      [String.raw`\400`, null],
      [String.raw`\777`, null],
      [String.raw`\41`, null],
      [String.raw`\x4`, null],
      [String.raw`\ud800`, null],
      [String.raw`\q`, null],
    ]
    for (const [text, value] of go) expect([text, parseLabelSet(`{a="${text}", b="c"}`)]).toEqual([text, value === null ? null : [['a', value], ['b', 'c']]])
    // A value of more bytes than one may have is refused for its length later; here it is only known to be longer.
    const long = parseLabelSet(`{a="${String.raw`\xc3\xa9`.repeat(4096)}", b="${String.raw`\xc3\xa9`.repeat(4097)}"}`) as [string, string][]
    expect(long.map(([, v]) => v.length)).toEqual([4096, 8193])
  })

  it('Loki push: encodings and content types', async () => {
    const tenant = newTenant()
    const k = await makeKey(tenant)
    const { streams } = lokiRequest(new Gen(rng(77)))
    expect((await postSignal('/loki/api/v1/push', k, lokiProto(streams), 'application/x-protobuf', { headers: { 'Content-Encoding': 'gzip' } })).status).toBe(415)
    expect((await postSignal('/loki/api/v1/push', k, lokiProto(streams), 'text/plain')).status).toBe(415)
    expect((await postSignal('/loki/api/v1/push', k, new Uint8Array([0xff, 0xff, 0xff]), 'application/x-protobuf')).status).toBe(400)
    expect((await postSignal('/loki/api/v1/push', k, '{"streams":{}}', 'application/json')).status).toBe(400)
    expect((await postSignal('/loki/api/v1/push', k, '{"streams":[{"stream":{"a":"b"},"values":[["1"]]}]}', 'application/json')).status).toBe(400)
    expect(await storedLogs(DEFAULT_MAP, tenant)).toEqual([])
  })

  it('takes the tenant from the credential only (X-Scope-OrgID is ignored)', async () => {
    const a = newTenant('a')
    const b = newTenant('b')
    const ka = await makeKey(a)
    const json = { streams: [{ stream: { job: 'x', tenant: b, __tenant_id__: b }, values: [[String(NOW), 'line']] }] }
    expect((await postSignal('/loki/api/v1/push', ka, JSON.stringify(json), 'application/json', { headers: { 'X-Scope-OrgID': b } })).status).toBe(204)
    const rs: LogResourceM[] = [{ attrs: [['tenant', { s: b }]], scopes: [{ logs: [{ time: NOW, attrs: [['tenant', { s: b }]] }] }] }]
    expect((await postSignal('/v1/logs', ka, logsProto(rs), 'application/x-protobuf', { headers: { 'X-Scope-OrgID': b } })).status).toBe(200)
    expect((await storedLogs(DEFAULT_MAP, a)).length).toBe(2)
    expect(await storedLogs(DEFAULT_MAP, b)).toEqual([])
  })

  it('routes Loki streams by job and instance, OTLP logs by resource, to the logs pool', async () => {
    const tenant = newTenant()
    const k = await makeKey(tenant)
    const json = { streams: ['a', 'b', 'c', 'd'].map((j) => ({ stream: { job: j, instance: `${j}:1`, other: 'z' }, values: [[String(NOW), j]] })) }
    expect((await postSignal('/loki/api/v1/push', k, JSON.stringify(json), 'application/json')).status).toBe(204)
    const rs: LogResourceM[] = [{ attrs: [['service.name', { s: 'svc' }], ['service.instance.id', { s: 'i9' }]], scopes: [{ logs: [{ time: NOW, body: { s: 'otlp' } }] }] }]
    expect((await postSignal('/v1/logs', k, logsProto(rs), 'application/x-protobuf')).status).toBe(200)
    const bySlot = await storedBatches(signalPool(DEFAULT_MAP, 'logs'), tenant)
    const where = new Map<string, number>()
    const { decodeLogBatch } = await import('./otelhelpers')
    for (const [slot, batches] of bySlot) for (const b of batches) for (const r of decodeLogBatch(b)) where.set(r.line, slot)
    for (const j of ['a', 'b', 'c', 'd']) expect(where.get(j)).toBe(slotFor(DEFAULT_MAP, tenant, `job=${j}\u0000instance=${j}:1`))
    expect(where.get('otlp')).toBe(slotFor(DEFAULT_MAP, tenant, 'job=svc\u0000instance=i9'))
    expect([...(await storedBatches(DEFAULT_MAP, tenant)).values()].flat()).toEqual([])
  })

  it('routes a Loki stream with neither job nor instance by itself, so that such streams use all of a tenant\'s shards', async () => {
    const tenant = newTenant()
    const k = await makeKey(tenant)
    const streams = Array.from({ length: 24 }, (_, i): [string, string][] => [['app', `app-${i}`], ['env', 'prod']])
    const push = (some: [string, string][][], ts: bigint) => postSignal('/loki/api/v1/push', k, JSON.stringify({ streams: some.map((l) => ({ stream: Object.fromEntries(l), values: [[String(ts), l[0]![1]]] })) }), 'application/json')
    // All in one push, then each alone: where a stream goes does not depend on what else is in the push.
    expect((await push(streams, NOW)).status).toBe(204)
    for (const s of streams) expect((await push([s], NOW + 1n)).status).toBe(204)
    // One of the two labels is enough to be a sender's key.
    const half: [string, string][] = [['app', 'half'], ['instance', 'h:1']]
    expect((await push([half], NOW)).status).toBe(204)
    const { decodeLogBatch } = await import('./otelhelpers')
    const where = new Map<string, Set<number>>()
    for (const [slot, batches] of await storedBatches(signalPool(DEFAULT_MAP, 'logs'), tenant)) {
      for (const b of batches) for (const r of decodeLogBatch(b)) where.set(r.line, (where.get(r.line) ?? new Set()).add(slot))
    }
    for (const s of streams) expect(where.get(s[0]![1]), s[0]![1]).toEqual(new Set([slotFor(DEFAULT_MAP, tenant, `stream=${streamIdOf(s)}`)]))
    expect(where.get('half')).toEqual(new Set([slotFor(DEFAULT_MAP, tenant, 'job=\u0000instance=h:1')]))
    expect(new Set(streams.flatMap((s) => [...where.get(s[0]![1])!])).size).toBeGreaterThan(1)
  })
})
