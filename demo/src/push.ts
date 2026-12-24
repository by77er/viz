/**
 * Sends minutes of the shop's telemetry to a viz deployment through its public API, with an
 * ingest key (scope `write`): metrics by Remote Write, spans and log records by OTLP/HTTP JSON
 * (gzip). Shared by the feeder Worker (one minute, every minute) and the backfill script.
 */
import { metricsBetween } from './metrics.ts'
import { minuteSignals } from './otlp.ts'
import { remoteWriteBody } from './prw.ts'
import { MINUTE } from './schedule.ts'

export type Fetch = (input: string, init: RequestInit) => Promise<Response>

export interface PushResult {
  signal: 'metrics' | 'traces' | 'logs'
  from: number
  to: number
  status: number
  /** Samples, spans or log records sent. */
  items: number
  bytes: number
  /** The first 200 characters of a refusal's body (never a header: no key can be in it). */
  detail?: string
}

async function gzip(text: string): Promise<Uint8Array> {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

async function send(fetchFn: Fetch, url: string, key: string, body: Uint8Array, headers: Record<string, string>): Promise<{ status: number; detail?: string }> {
  try {
    const res = await fetchFn(url, { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'User-Agent': 'viz-demo-feeder/1', ...headers }, body: body as Uint8Array<ArrayBuffer> })
    // A refusal says why; an OTLP 200 may carry a partial success (rejected spans or records).
    const answer = res.status === 204 ? (await res.body?.cancel(), '') : await res.text()
    const text = res.status >= 300 || /rejected/i.test(answer) ? answer.slice(0, 200) : undefined
    return { status: res.status, ...(text ? { detail: text } : {}) }
  } catch (e) {
    return { status: 0, detail: e instanceof Error ? e.message.slice(0, 200) : 'fetch failed' }
  }
}

/**
 * Metrics for [from, to) in one Remote Write request per `chunkMinutes` (default: the whole
 * range), and spans and log records for each minute in one request each per signal.
 * `signals` chooses what to send (the backfill sends spans and logs for longer than metrics,
 * whose accept window is an hour).
 */
export async function push(opts: {
  base: string
  key: string
  seed: number
  from: number
  to: number
  signals?: ('metrics' | 'traces' | 'logs')[]
  chunkMinutes?: number
  fetch?: Fetch
}): Promise<PushResult[]> {
  const { base, key, seed, from, to } = opts
  const signals = opts.signals ?? ['metrics', 'traces', 'logs']
  const fetchFn = opts.fetch ?? ((u, i) => fetch(u, i))
  const out: PushResult[] = []
  if (signals.includes('metrics')) {
    const step = (opts.chunkMinutes ?? (to - from) / MINUTE) * MINUTE
    for (let a = from; a < to; a += step) {
      const b = Math.min(to, a + step)
      const series = metricsBetween(seed, a, b)
      const body = remoteWriteBody(series)
      const r = await send(fetchFn, `${base}/api/v1/write`, key, body, { 'Content-Type': 'application/x-protobuf', 'Content-Encoding': 'snappy', 'X-Prometheus-Remote-Write-Version': '0.1.0' })
      out.push({ signal: 'metrics', from: a, to: b, items: series.reduce((n, s) => n + s.samples.length, 0), bytes: body.length, ...r })
    }
  }
  for (let minute = from; minute < to; minute += MINUTE) {
    if (!signals.includes('traces') && !signals.includes('logs')) break
    const s = minuteSignals(seed, minute)
    for (const signal of ['traces', 'logs'] as const) {
      if (!signals.includes(signal)) continue
      const body = await gzip(JSON.stringify(signal === 'traces' ? s.traces : s.logs))
      const r = await send(fetchFn, `${base}/v1/${signal}`, key, body, { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' })
      out.push({ signal, from: minute, to: minute + MINUTE, items: signal === 'traces' ? s.visits.reduce((n, v) => n + v.spans.length, 0) : s.lines.length, bytes: body.length, ...r })
    }
  }
  return out
}

/** A status the ingest path counts as written: 204 (Remote Write) or 200 (OTLP). */
export const accepted = (r: PushResult) => r.status === 204 || r.status === 200
