/**
 * What a sender is told when the fault is viz's own (contracts/BATCH.md, "Which status"): 503 with
 * `Retry-After`, never 500. OpenTelemetry senders drop what is answered 500 and send again what is
 * answered 503, so the status decides whether the data survives.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { clearCaches } from '../src/index'
import { type PrwSeries, call, makeKey, newTenant, postWrite, snappyCompress, writeRequest } from './helpers'
import { type LogResourceM, type ResourceM, SIGNALS_ON, logsJson, logsProto, lokiProto, tracesJson, tracesProto } from './otelhelpers'

afterEach(() => {
  clearCaches()
  vi.restoreAllMocks()
})

const PROTO = 'application/x-protobuf'
const JSON_TYPE = 'application/json'
const NOW = BigInt(Date.now()) * 1_000_000n
const ids = { traceId: new Uint8Array(16).fill(1), spanId: new Uint8Array(8).fill(2) }
const span: ResourceM[] = [{ attrs: [['service.name', { s: 'checkout' }]], scopes: [{ name: 'lib', spans: [{ ...ids, name: 'op', start: NOW, end: NOW + 1n }] }] }]
const log: LogResourceM[] = [{ attrs: [['service.name', { s: 'checkout' }]], scopes: [{ logs: [{ time: NOW, body: { s: 'hello' } }] }] }]
const series: PrwSeries[] = [{ labels: [['__name__', 'up'], ['job', 'a']], samples: [{ ts: Date.now(), value: 1 }] }]
const gauge = JSON.stringify({ resourceMetrics: [{ scopeMetrics: [{ metrics: [{ name: 'm', gauge: { dataPoints: [{ timeUnixNano: String(NOW), asDouble: 1 }] } }] }] }] })

/** One good request for every ingest path and encoding: path, content type, body, content encoding. */
const REQUESTS: [string, string, BodyInit, string?][] = [
  ['/api/v1/write', PROTO, snappyCompress(writeRequest(series)), 'snappy'],
  ['/v1/metrics', JSON_TYPE, gauge],
  ['/v1/traces', PROTO, tracesProto(span)],
  ['/v1/traces', JSON_TYPE, tracesJson(span)],
  ['/v1/logs', PROTO, logsProto(log)],
  ['/v1/logs', JSON_TYPE, logsJson(log)],
  ['/loki/api/v1/push', PROTO, lokiProto([{ labels: '{app="a"}', entries: [{ ts: NOW, line: 'hello' }] }])],
  ['/loki/api/v1/push', JSON_TYPE, JSON.stringify({ streams: [{ stream: { app: 'a' }, values: [[String(NOW), 'hello']] }] })],
]

const send = (key: string, [path, type, body, encoding]: (typeof REQUESTS)[number], override: Record<string, unknown> = {}) =>
  call(path, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': type, ...(encoding ? { 'Content-Encoding': encoding } : {}) },
    body,
    env: { ...SIGNALS_ON, ...override } as never,
  })

/** What every refusal of viz's own making must be, whatever the path. */
async function expectRetryable(res: Response, what: string, path: string, type: string): Promise<string> {
  const text = await res.text()
  expect(res.status, `${what}: ${text}`).toBe(503)
  expect(Number(res.headers.get('Retry-After')), what).toBeGreaterThanOrEqual(1)
  // OTLP: the error body is a `Status` in the request's encoding.
  expect(res.headers.get('Content-Type'), what).toBe(path.startsWith('/v1/') ? type : 'text/plain; charset=utf-8')
  if (path.startsWith('/v1/') && type === JSON_TYPE) expect(typeof JSON.parse(text).message, what).toBe('string')
  return text
}

describe('a failure of viz\'s own is answered 503 with Retry-After on every ingest path', () => {
  it('the requests of this file are good ones: each is stored', async () => {
    const key = await makeKey(newTenant('fail'))
    for (const r of REQUESTS) expect([200, 204], `${r[0]} ${r[1]}`).toContain((await send(key, r)).status)
  })

  it('the key-value store does not answer: 503, and nothing of the error is echoed', async () => {
    const key = await makeKey(newTenant('fail'))
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const broken = { get: async () => { throw new Error('injected: KV GET failed for key:secret-id') } }
    for (const r of REQUESTS) {
      clearCaches()
      const what = `${r[0]} ${r[1]}`
      const text = await expectRetryable(await send(key, r, { CONFIG: broken }), what, r[0], r[1])
      expect(text, what).toContain('retry the whole request')
      expect(text, what).not.toContain('injected')
    }
    // Whoever runs viz finds what failed and where in the log, once per request.
    expect(logged).toHaveBeenCalledTimes(REQUESTS.length)
    const said = logged.mock.calls.map(([line]) => JSON.parse(String(line)) as Record<string, unknown>)
    for (const l of said) expect(l).toEqual({ event: 'edge.failed', error: 'Error', at: expect.stringMatching(/^(?:Object\.)?get@failures\.test\.ts:\d+:\d+$/) })
    // Its text can quote the request, so it is not there.
    expect(JSON.stringify(logged.mock.calls)).not.toContain('injected')
  })

  it('INGEST_LIMITS that is not JSON (a mistake in the deployment): 503', async () => {
    const key = await makeKey(newTenant('fail'))
    for (const r of REQUESTS) await expectRetryable(await send(key, r, { INGEST_LIMITS: '{"maxSamples":' }), `${r[0]} ${r[1]}`, r[0], r[1])
  })

  it('and a mistake of the sender is still a 4xx: retrying it would not help', async () => {
    const key = await makeKey(newTenant('fail'))
    expect((await postWrite(key, new Uint8Array([1, 2, 3, 4]))).status).toBe(400)
    for (const path of ['/v1/metrics', '/v1/traces', '/v1/logs']) expect((await send(key, [path, JSON_TYPE, '{'])).status, path).toBe(400)
    expect((await send(key, ['/loki/api/v1/push', JSON_TYPE, '{'])).status).toBe(400)
    expect((await send('viz_nobody_nothing', REQUESTS[0]!)).status).toBe(401)
  })
})
