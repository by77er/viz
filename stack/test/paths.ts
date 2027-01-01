/**
 * Every way a sample, span or log line gets into viz, as one table (D111's tests): the five HTTP
 * paths of senders, and the ruler's recorded samples (recording rules and `ALERTS`), which arrive over a
 * service binding (contracts/ingest.ts `RecordedSamples`). Each makes a small request of one
 * sender, so it is one batch in one shard, with the same bytes every time it is made for the same
 * sender and time: sent twice, it is stored once.
 */
import { exports } from 'cloudflare:workers'
import type { TenantStreamsRpc, RecordedSamplesRpc } from '../../contracts/ingest'
import { otlpProto, snappyCompress, writeRequest } from '../../edge/test/helpers'
import { logsProto, lokiProto, tracesProto } from '../../edge/test/otelhelpers'
import { type PoolMap, shardName, signalPool, slotFor } from '../../shard/src/pool'

export interface HttpWrite {
  path: string
  headers: Record<string, string>
  body: Uint8Array<ArrayBuffer>
}
export interface WritePath {
  name: string
  signal: 'metrics' | 'traces' | 'logs'
  /** The sender's request at `at` (Unix ms), or null for the ruler's, which is not HTTP. */
  http: ((sender: string, at: number) => HttpWrite) | null
  /** The status of a stored request. */
  ok: number
}

const PB = { 'Content-Type': 'application/x-protobuf' }
const ns = (ms: number) => BigInt(ms) * 1_000_000n
const service = (sender: string): [string, { s: string }][] => [['service.name', { s: 'reg' }], ['service.instance.id', { s: sender }]]
/** 16 or 8 bytes that depend on the sender and the time, never all zero. */
const id = (sender: string, at: number, len: number) => Uint8Array.from({ length: len }, (_, i) => 1 + ((at / 7 ** (i % 5) + sender.charCodeAt(i % sender.length) * (i + 1)) & 0x7f))

export const PATHS: WritePath[] = [
  {
    name: 'Remote Write',
    signal: 'metrics',
    ok: 204,
    http: (sender, at) => ({
      path: '/api/v1/write',
      headers: { ...PB, 'Content-Encoding': 'snappy', 'X-Prometheus-Remote-Write-Version': '0.1.0' },
      body: snappyCompress(writeRequest([{ labels: [['__name__', 'reg_up'], ['instance', sender], ['job', 'reg']], samples: [{ ts: at, value: 1 }] }])),
    }),
  },
  {
    name: 'OTLP metrics',
    signal: 'metrics',
    ok: 200,
    http: (sender, at) => ({
      path: '/v1/metrics',
      headers: PB,
      body: otlpProto({ resourceMetrics: [{
        resource: { attributes: [{ key: 'service.name', value: { stringValue: 'reg' } }, { key: 'service.instance.id', value: { stringValue: sender } }] },
        scopeMetrics: [{ metrics: [{ name: 'reg.gauge', gauge: { dataPoints: [{ timeUnixNano: String(ns(at)), asDouble: 1 }] } }] }],
      }] }),
    }),
  },
  {
    name: 'OTLP traces',
    signal: 'traces',
    ok: 200,
    http: (sender, at) => ({
      path: '/v1/traces',
      headers: PB,
      body: tracesProto([{ attrs: service(sender), scopes: [{ spans: [{ traceId: id(sender, at, 16), spanId: id(sender, at, 8), name: 'op', start: ns(at), end: ns(at) + 1_000_000n }] }] }]),
    }),
  },
  {
    name: 'OTLP logs',
    signal: 'logs',
    ok: 200,
    http: (sender, at) => ({ path: '/v1/logs', headers: PB, body: logsProto([{ attrs: service(sender), scopes: [{ logs: [{ time: ns(at), body: { s: 'otlp line' } }] }] }]) }),
  },
  {
    name: 'Loki push',
    signal: 'logs',
    ok: 204,
    http: (sender, at) => ({ path: '/loki/api/v1/push', headers: PB, body: lokiProto([{ labels: `{job="reg", instance="${sender}"}`, entries: [{ ts: ns(at), line: 'loki line' }] }]) }),
  },
  // Recording rules and `ALERTS`: the ruler's samples, as its sink writes them (ruler/src/recorded.ts).
  { name: 'recorded samples', signal: 'metrics', ok: 200, http: null },
]

/** The entrypoints as their callers' bindings reach them (`props.caller`). */
const as = <T>(entrypoint: unknown, caller: string): T => (entrypoint as (o: { props: { caller: string } }) => T)({ props: { caller } })
const ruler = (): RecordedSamplesRpc => as<RecordedSamplesRpc>((exports as unknown as Record<string, unknown>).RecordedSamples, 'viz-ruler')
export const control = (): TenantStreamsRpc => as<TenantStreamsRpc>((exports as unknown as Record<string, unknown>).TenantStreams, 'viz-control')

/**
 * What control does for a new tenant and before a changed pool map (control/src/streams.ts): its streams registered before anybody writes.
 * `pending` is no failure but "ask again", which control does too: on a busy machine the ledger's log can take longer than the four seconds of a call.
 */
export async function registerAhead(tenant: string, map: PoolMap): Promise<void> {
  for (let call = 1; ; call++) {
    const r = await control().register(tenant, map)
    if (r.status === 'registered') return
    if (r.status !== 'pending' || call === 5) throw new Error(`register ${tenant}, call ${call}: ${JSON.stringify(r)}`)
  }
}

export interface Outcome {
  status: number
  /** Whole seconds, from `Retry-After` (the ruler's refusal carries its hint in the message). */
  retryAfterS: number | null
  /** What a refusal says; empty when the request was stored. */
  text: string
}

/** One attempt of `path` for `sender`, as it is sent: no retry. */
export async function attempt(p: WritePath, tenant: string, sender: string, at: number, post: (r: HttpWrite) => Promise<Response>): Promise<Outcome> {
  if (p.http) {
    const res = await post(p.http(sender, at))
    const retry = res.headers.get('Retry-After')
    const body = new TextDecoder().decode(await res.arrayBuffer())
    return { status: res.status, retryAfterS: retry === null ? null : Number(retry), text: res.status === p.ok ? '' : body }
  }
  const samples = ['reg:recorded', 'ALERTS'].map((name) => ({ labels: { __name__: name, job: 'reg', instance: sender, ...(name === 'ALERTS' ? { alertname: 'A', alertstate: 'firing' } : {}) }, timeMs: at, value: '1' }))
  try {
    await ruler().write(tenant, [{ id: `${tenant}/0/g/r@${at}`, samples }])
    return { status: 200, retryAfterS: null, text: '' }
  } catch (e) {
    const text = e instanceof Error ? e.message : String(e)
    const hint = /retry after (\d+) ms/.exec(text)
    // What the ruler retries within the tick (contracts/ingest.ts); anything else is not a retryable refusal.
    return { status: /^(overloaded|backpressure|unavailable): /.test(text) ? 503 : 400, retryAfterS: hint ? Math.ceil(Number(hint[1]) / 1000) : null, text }
  }
}

/** The pool map of a path's shards. */
export const mapFor = (p: WritePath, map: PoolMap): PoolMap => (p.signal === 'metrics' ? map : signalPool(map, p.signal)!)

/** The shard a sender's requests go to on this path. Every path routes by job and instance. */
export const shardOfSender = (p: WritePath, map: PoolMap, tenant: string, sender: string): string => {
  const m = mapFor(p, map)
  return shardName(m, slotFor(m, tenant, `job=reg\u0000instance=${sender}`))
}

/** `n` senders whose requests on this path go to `shard`. */
export function sendersOf(p: WritePath, map: PoolMap, tenant: string, shard: string, n: number): string[] {
  const out: string[] = []
  for (let i = 0; out.length < n; i++) {
    if (shardOfSender(p, map, tenant, `s-${i}`) === shard) out.push(`s-${i}`)
    if (i > 10_000) throw new Error(`no sender of ${tenant} routes to ${shard}`)
  }
  return out
}
