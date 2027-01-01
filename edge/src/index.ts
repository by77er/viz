import { HEALTH_PATH, answerHealth } from '../../contracts/health'
import { fault, say } from '../../contracts/say'
import { authenticate, clearAuthCache } from './auth'
import { bodyKey, clearEarly, noteOutcome, refuseKnown } from './early'
import { Collector } from './batch'
import { HttpError, badRequest, tooLarge } from './errors'
import { BINDINGS } from './bindings'
import { type Limits, limitsFrom, metadataValueBytes } from './limits'
import { LogCollector, decodeLogsJson, decodeLogsProto, decodeLokiJson, decodeLokiProto } from './logs'
import { exportResponse as signalResponse } from './otel'
import { decodeOtlpJson, decodeOtlpProto, exportResponse, statusBody } from './otlp'
import { decodeRemoteWrite } from './prw'
import { type Limited, type Outcome, RATE_FIELD, type RateLimited, type RouteEnv, appendAll, clearMapCache, refuseEarly } from './route'
import { snappyDecompress } from './snappy'
import { SpanCollector, decodeTracesJson, decodeTracesProto } from './spans'
import { enabledSignals } from '../../shard/src/pool'

// For now the shard is deployed in the same script as the edge Worker.
export { Shard } from '../../shard/src/shard'
// The ruler's recorded samples, over a service binding (contracts/ingest.ts).
export { RecordedSamples } from './recorded'
// A tenant's streams, registered before its senders write, for control (contracts/ingest.ts, D111).
export { TenantStreams } from './streams'

export interface Env extends RouteEnv {
  /** JSON overriding any of `Limits` (src/limits.ts). */
  INGEST_LIMITS?: string
  /** The longest structured metadata value of a log record to store, in bytes (src/limits.ts, `metadataValueBytes`). Unset: 8,192. */
  INGEST_LOG_VALUE_BYTES?: string
  /**
   * Comma-separated signals besides metrics that this deployment accepts: `traces` enables
   * `/v1/traces`, `logs` enables `/v1/logs` and `/loki/api/v1/push`. Unset: neither (404).
   * Their batches go to the `{pool}/traces` and `{pool}/logs` shards; since stage 2 flush
   * drains those into the `spans`, `trace_index` and `logs` tables and the ledger lists them.
   * Not before the publisher reads those tables, in a deployment that has one (the publisher
   * stops a tenant at a change naming a table it does not know: edge/README.md, "Traces and
   * logs, stage 2"). Also read by flush's full sweep (`shardsFromPoolMaps`).
   */
  INGEST_SIGNALS?: string
}

/** Whether `INGEST_SIGNALS` enables a signal (shard/src/pool.ts `enabledSignals`, shared with flush). */
export const signalEnabled = (env: Env, signal: 'traces' | 'logs'): boolean => enabledSignals(env.INGEST_SIGNALS).includes(signal)

/** Drop the in-memory key and pool-map caches (tests; also harmless in production). */
export function clearCaches(): void {
  clearAuthCache()
  clearMapCache()
  clearEarly()
}

/** What a request's body variable holds once decoded, so the body itself can be collected. */
const EMPTY = new Uint8Array(0)

const text = (status: number, body: string, headers: Record<string, string> = {}): Response =>
  new Response(body, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', ...headers } })

/** The request body, refused with 413 as soon as it is known to exceed `max`. */
async function readBody(req: Request, max: number): Promise<Uint8Array> {
  const declared = Number(req.headers.get('Content-Length') ?? '')
  if (declared > max) throw tooLarge(`body of ${declared} bytes exceeds the limit of ${max}`)
  if (!req.body) return new Uint8Array(0)
  return drain(req.body, max, 'body')
}

async function drain(stream: ReadableStream<Uint8Array>, max: number, what: string): Promise<Uint8Array> {
  const reader = stream.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > max) {
      await reader.cancel().catch(() => {})
      throw tooLarge(`${what} exceeds the limit of ${max} bytes`)
    }
    chunks.push(value)
  }
  if (chunks.length === 1) return chunks[0]!
  const out = new Uint8Array(total)
  let p = 0
  for (const ch of chunks) {
    out.set(ch, p)
    p += ch.byteLength
  }
  return out
}

/** Inflate gzip with the size limit enforced while streaming, so a bomb is cut off early. */
async function gunzip(body: Uint8Array, max: number): Promise<Uint8Array> {
  const inflated = new Blob([body as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream('gzip'))
  try {
    return await drain(inflated, max, 'decompressed body')
  } catch (e) {
    if (e instanceof HttpError) throw e
    throw badRequest('malformed gzip body')
  }
}

const retryAfter = (ms: number): string => String(Math.max(1, Math.ceil(ms / 1000)))

/** What the sender is told when new series were refused: which limit, how full, how much was dropped. */
export const limitMessage = (l: Limited): string =>
  `${limitReached(l)}; ${l.series} new series with ${l.rows} samples refused; samples of series that are already active were accepted`

/** The same for OTLP, whose unit is the data point: a histogram is one point of many series, stored whole or not at all. */
export const limitMessageOtlp = (l: Limited): string =>
  `${limitReached(l)}; ${l.points} data points refused for ${l.series} new series they need; points whose series are all active were accepted`

const limitReached = (l: Limited): string =>
  `active series limit reached: the limit is ${l.limit} active series per tenant (${l.share} on each of its shards, ${l.current} active on the fullest)`

/** The longest list of refusal reasons an OTLP answer carries, in characters: each reason also says what to change. */
const OTLP_SUMMARY_MAX = 2048

/**
 * The most a rate refusal's `Retry-After` says, in seconds (D85, second re-check m-11): the shard's
 * wait is exact and can be hours after a large request at a low rate; a sender told that drops or
 * forgets what it holds, one told 15 minutes (the time a shard keeps a row) retries at a cost of
 * one refused request. The message gives the whole wait when it is longer.
 */
export const RATE_RETRY_AFTER_MAX_S = 900

/** What the sender is told when its spans or logs were refused for the tenant's ingest byte rate (D85). Nothing was stored. */
export const rateMessage = (r: RateLimited, retryAfterMs = 0): string =>
  `${r.signal === 'traces' ? 'trace' : 'log'} ingest rate limit reached: the limit is ${r.limit} bytes a second of ${r.signal === 'traces' ? 'spans' : 'log records'} per tenant ` +
  `(${RATE_FIELD[r.signal]}; ${r.share} on each of its ${r.slots} ${r.signal === 'traces' ? 'span' : 'log'} shards); nothing was stored; ` +
  (retryAfterMs > RATE_RETRY_AFTER_MAX_S * 1000 ? `the tenant is over this limit for about ${Math.ceil(retryAfterMs / 1000)} s more; ` : '') +
  'retry the whole request'

// ───────────────────────── Prometheus Remote Write ─────────────────────────

async function remoteWrite(req: Request, env: Env, limits: Limits): Promise<Response> {
  const { tenant } = await authenticate(req, env.CONFIG, 'write')

  const contentType = (req.headers.get('Content-Type') ?? '').toLowerCase()
  if (contentType.includes('io.prometheus.write.v2')) {
    return text(415, 'Remote Write 2.0 is not supported; send Remote Write 1.0 (prometheus.WriteRequest)', {
      Accept: 'application/x-protobuf',
      'Accept-Encoding': 'snappy',
    })
  }
  if (contentType !== '' && !contentType.startsWith('application/x-protobuf')) {
    return text(415, 'unsupported content type; expected application/x-protobuf', { Accept: 'application/x-protobuf', 'Accept-Encoding': 'snappy' })
  }
  const encoding = (req.headers.get('Content-Encoding') ?? 'snappy').toLowerCase()
  if (encoding !== 'snappy') return text(415, 'unsupported content encoding; expected snappy', { 'Accept-Encoding': 'snappy' })
  // Every shard this tenant may write to is shedding load: refuse before reading or decoding.
  const early = await refuseEarly(env, tenant)
  if (early) return refusal(early, (status, message, headers) => text(status, message, headers))

  const wire = await readBody(req, limits.maxBodyBytes)
  // The same body refused moments ago, and still refused by its shards: answer before decoding (D77).
  const key = await bodyKey(tenant, 'metrics', ['/api/v1/write', contentType, encoding], wire)
  const known = await refuseKnown(env, tenant, 'metrics', key)
  if (known) return refusal(known, (status, message, headers) => text(status, message, headers))
  let body = snappyDecompress(wire, limits.maxDecompressedBytes)
  const c = new Collector(limits, Date.now(), body.byteLength)
  decodeRemoteWrite(body, c)
  // The collector keeps copies: let the body go while the shards are written.
  body = EMPTY

  const outcome = await appendAll(env, tenant, c)
  noteOutcome(tenant, 'metrics', key, outcome)
  if (outcome.status !== 'ok') return refusal(outcome, (status, message, headers) => text(status, message, headers))
  const written = { 'X-Prometheus-Remote-Write-Samples-Written': String(outcome.rows) }
  // New series over the tenant's limit: 400, naming the limit and what was refused. The
  // samples of series the tenant already has are durably written. Not 429: a sender that
  // retries 429 would resend the same new series for ever and fall behind on the series it
  // has (review R-4); Remote Write senders "MUST NOT retry ... 4xx responses other than
  // 429", and invalid samples are answered 400 (prometheus.io remote write spec 1.0).
  if (outcome.limited) {
    const also = c.rejectedTotal > 0 ? `; also rejected ${c.rejectedTotal} samples (${c.rejectionSummary()})` : ''
    return text(400, `${limitMessage(outcome.limited)}; ${outcome.rows} samples written${also}`, written)
  }
  // Remote Write has no partial success: if anything was rejected the answer is 400
  // (not retried by the sender), saying what was wrong and how much was still written.
  if (c.rejectedTotal > 0) {
    return text(400, `rejected ${c.rejectedTotal} of ${c.received} samples (${c.rejectionSummary()}); ${outcome.rows} written`, written)
  }
  return new Response(null, { status: 204, headers: written })
}

// ──────────────────────────────── OTLP/HTTP ────────────────────────────────

async function otlpMetrics(req: Request, env: Env): Promise<Response> {
  const contentType = (req.headers.get('Content-Type') ?? '').split(';')[0]!.trim().toLowerCase()
  const json = contentType === 'application/json'
  const type = json ? 'application/json' : 'application/x-protobuf'
  // OTLP error bodies are a google.rpc.Status in the request's encoding.
  const fail = (status: number, message: string, headers: Record<string, string> = {}): Response =>
    new Response(statusBody(json, status, message), { status, headers: { 'Content-Type': type, ...headers } })
  try {
    const limits = limitsFrom(env.INGEST_LIMITS)
    const { tenant } = await authenticate(req, env.CONFIG, 'write')
    if (!json && contentType !== 'application/x-protobuf') {
      return text(415, 'unsupported content type; expected application/x-protobuf or application/json')
    }
    const encoding = (req.headers.get('Content-Encoding') ?? 'identity').toLowerCase()
    if (encoding !== 'identity' && encoding !== 'gzip') return fail(415, 'unsupported content encoding; expected gzip or none', { 'Accept-Encoding': 'gzip' })

    const early = await refuseEarly(env, tenant)
    if (early) return refusal(early, fail)

    let body = await readBody(req, limits.maxBodyBytes)
    const key = await bodyKey(tenant, 'metrics', ['/v1/metrics', type, encoding], body)
    const known = await refuseKnown(env, tenant, 'metrics', key)
    if (known) return refusal(known, fail)
    if (encoding === 'gzip') body = await gunzip(body, limits.maxDecompressedBytes)
    else if (body.byteLength > limits.maxDecompressedBytes) throw tooLarge(`body exceeds the limit of ${limits.maxDecompressedBytes} bytes`)

    const c = new Collector(limits, Date.now(), body.byteLength)
    if (json) decodeOtlpJson(body, c)
    else decodeOtlpProto(body, c)
    body = EMPTY

    const outcome = await appendAll(env, tenant, c)
    noteOutcome(tenant, 'metrics', key, outcome)
    if (outcome.status !== 'ok') return refusal(outcome, fail)
    // 200 means: every point not listed as rejected is durably appended.
    // Series refused for the active-series limit are a partial success too: a retry would not fix them.
    const l = outcome.limited
    const message = [c.rejectionSummary(OTLP_SUMMARY_MAX), l ? limitMessageOtlp(l) : '', c.noteSummary(OTLP_SUMMARY_MAX)].filter((x) => x !== '').join('; ')
    return new Response(exportResponse(json, c.rejectedTotal + (l?.points ?? 0), message), { status: 200, headers: { 'Content-Type': type } })
  } catch (e) {
    return failure(e, fail)
  }
}

// ─────────────────────── OTLP/HTTP traces and logs ───────────────────────

async function otlpSignal(req: Request, env: Env, signal: 'traces' | 'logs'): Promise<Response> {
  const contentType = (req.headers.get('Content-Type') ?? '').split(';')[0]!.trim().toLowerCase()
  const json = contentType === 'application/json'
  const type = json ? 'application/json' : 'application/x-protobuf'
  const fail = (status: number, message: string, headers: Record<string, string> = {}): Response =>
    new Response(statusBody(json, status, message), { status, headers: { 'Content-Type': type, ...headers } })
  try {
    const limits = limitsFrom(env.INGEST_LIMITS)
    // The tenant is the credential's; nothing in the request can name another one.
    const { tenant } = await authenticate(req, env.CONFIG, 'write')
    if (!json && contentType !== 'application/x-protobuf') {
      return text(415, 'unsupported content type; expected application/x-protobuf or application/json')
    }
    const encoding = (req.headers.get('Content-Encoding') ?? 'identity').toLowerCase()
    if (encoding !== 'identity' && encoding !== 'gzip') return fail(415, 'unsupported content encoding; expected gzip or none', { 'Accept-Encoding': 'gzip' })
    const early = await refuseEarly(env, tenant, Date.now(), signal)
    if (early) return refusal(early, fail)

    let body = await readBody(req, limits.maxBodyBytes)
    const key = await bodyKey(tenant, signal, [signal, type, encoding], body)
    const known = await refuseKnown(env, tenant, signal, key)
    if (known) return refusal(known, fail)
    if (encoding === 'gzip') body = await gunzip(body, limits.maxDecompressedBytes)
    else if (body.byteLength > limits.maxDecompressedBytes) throw tooLarge(`body exceeds the limit of ${limits.maxDecompressedBytes} bytes`)

    const now = Date.now()
    const c = signal === 'traces' ? new SpanCollector(limits, now) : new LogCollector(limits, now, metadataValueBytes(env.INGEST_LOG_VALUE_BYTES))
    if (c instanceof SpanCollector) (json ? decodeTracesJson : decodeTracesProto)(body, c)
    else (json ? decodeLogsJson : decodeLogsProto)(body, c)
    body = EMPTY

    const outcome = await appendAll(env, tenant, c, signal, (slots, max) => c.build(slots, max))
    noteOutcome(tenant, signal, key, outcome)
    if (outcome.status !== 'ok') return refusal(outcome, fail)
    // 200: every span or record not counted as rejected is durably appended. Rejected ones
    // are counted in partial_success, which senders must not retry (OTLP, "Partial Success").
    const field = signal === 'traces' ? 'rejectedSpans' : 'rejectedLogRecords'
    return new Response(signalResponse(json, c.rejectedTotal, c.rejectionSummary(), field), { status: 200, headers: { 'Content-Type': type } })
  } catch (e) {
    return failure(e, fail)
  }
}

// ─────────────────────────────── Loki push ───────────────────────────────

async function lokiPush(req: Request, env: Env, limits: Limits): Promise<Response> {
  // Tenant from the credential only: Loki's X-Scope-OrgID header is never read.
  const { tenant } = await authenticate(req, env.CONFIG, 'write')
  const contentType = (req.headers.get('Content-Type') ?? 'application/x-protobuf').split(';')[0]!.trim().toLowerCase()
  const json = contentType === 'application/json'
  if (!json && contentType !== 'application/x-protobuf') {
    return text(415, 'unsupported content type; expected application/x-protobuf (snappy) or application/json', { Accept: 'application/x-protobuf, application/json' })
  }
  const encoding = (req.headers.get('Content-Encoding') ?? (json ? 'identity' : 'snappy')).toLowerCase()
  if (json ? encoding !== 'identity' && encoding !== 'gzip' : encoding !== 'snappy') {
    return text(415, json ? 'unsupported content encoding; expected gzip or none' : 'unsupported content encoding; protobuf bodies are snappy-compressed')
  }
  const early = await refuseEarly(env, tenant, Date.now(), 'logs')
  if (early) return refusal(early, (status, message, headers) => text(status, message, headers))

  let body = await readBody(req, limits.maxBodyBytes)
  const key = await bodyKey(tenant, 'logs', ['/loki/api/v1/push', contentType, encoding], body)
  const known = await refuseKnown(env, tenant, 'logs', key)
  if (known) return refusal(known, (status, message, headers) => text(status, message, headers))
  if (!json) body = snappyDecompress(body, limits.maxDecompressedBytes)
  else if (encoding === 'gzip') body = await gunzip(body, limits.maxDecompressedBytes)
  else if (body.byteLength > limits.maxDecompressedBytes) throw tooLarge(`body exceeds the limit of ${limits.maxDecompressedBytes} bytes`)

  const c = new LogCollector(limits, Date.now(), metadataValueBytes(env.INGEST_LOG_VALUE_BYTES))
  if (json) decodeLokiJson(body, c)
  else decodeLokiProto(body, c)
  body = EMPTY
  const outcome = await appendAll(env, tenant, c, 'logs', (slots, max) => c.build(slots, max))
  noteOutcome(tenant, 'logs', key, outcome)
  if (outcome.status !== 'ok') return refusal(outcome, (status, message, headers) => text(status, message, headers))
  // Loki push has no partial success: entries a retry would not fix are refused with 400
  // (not retried by senders), naming the reasons and how many entries were written.
  if (c.rejectedTotal > 0) return text(400, `rejected ${c.rejectedTotal} of ${c.received} entries (${c.rejectionSummary()}); ${outcome.rows} written`)
  return new Response(null, { status: 204 })
}

/** Where Remote Write is taken: Prometheus's path, and the one a sender to Mimir or Cortex has in its configuration. One endpoint: nothing differs but the address. */
const REMOTE_WRITE_PATHS: ReadonlySet<string> = new Set(['/api/v1/write', '/api/v1/push'])

/** An answer in the form the path's senders read: plain text, or a `Status` for OTLP. */
type Render = (status: number, message: string, headers: Record<string, string>) => Response

/**
 * A request that was not (entirely) appended: never 2xx, always retryable with a hint. 503 when viz
 * cannot take it now, which every sender retries; 429, which Prometheus drops unless it is told
 * to retry it, only for the tenant's own rate (D116).
 */
function refusal(outcome: Exclude<Outcome, { status: 'ok' }>, render: Render): Response {
  if (outcome.status === 'backpressure') {
    if (outcome.rate) return render(429, rateMessage(outcome.rate, outcome.retryAfterMs), { 'Retry-After': retryAfter(Math.min(outcome.retryAfterMs, RATE_RETRY_AFTER_MAX_S * 1000)) })
    return render(503, 'ingest buffer is full; nothing was stored; retry the whole request', { 'Retry-After': retryAfter(outcome.retryAfterMs) })
  }
  if (outcome.status === 'overloaded') {
    if (outcome.registering) return render(503, 'a new stream is being registered; retry the whole request', { 'Retry-After': retryAfter(outcome.retryAfterMs) })
    return render(503, 'ingest shard is overloaded; retry the whole request', { 'Retry-After': retryAfter(outcome.retryAfterMs) })
  }
  return render(503, `${outcome.reason}; retry the whole request`, { 'Retry-After': retryAfter(outcome.retryAfterMs ?? 1000) })
}

/**
 * A request that failed. An error nobody foresaw (the key-value store not answering, say) is a 503
 * and not a 500: OpenTelemetry senders drop what is answered 500 (D116). The log says its
 * class and where it was thrown, not its text, which may quote the request (contracts/say.ts); nothing is echoed.
 */
function failure(e: unknown, render: Render): Response {
  if (e instanceof HttpError) return render(e.status, e.message, e.headers)
  say('edge.failed', { ...fault(e) })
  return render(503, 'ingest failed; retry the whole request', { 'Retry-After': '1' })
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const path = new URL(req.url).pathname
    try {
      if (path === HEALTH_PATH) return answerHealth(req, env, BINDINGS)
      if (path === '/v1/metrics' || REMOTE_WRITE_PATHS.has(path)) {
        if (req.method !== 'POST') return text(405, 'method not allowed', { Allow: 'POST' })
        return await (path === '/v1/metrics' ? otlpMetrics(req, env) : remoteWrite(req, env, limitsFrom(env.INGEST_LIMITS)))
      }
      const signal = path === '/v1/traces' ? 'traces' : path === '/v1/logs' || path === '/loki/api/v1/push' ? 'logs' : null
      if (signal !== null && signalEnabled(env, signal)) {
        if (req.method !== 'POST') return text(405, 'method not allowed', { Allow: 'POST' })
        return await (path === '/loki/api/v1/push' ? lokiPush(req, env, limitsFrom(env.INGEST_LIMITS)) : otlpSignal(req, env, signal))
      }
      return text(404, 'not found')
    } catch (e) {
      return failure(e, text)
    }
  },
} satisfies ExportedHandler<Env>
