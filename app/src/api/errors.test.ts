import { describe, expect, it } from 'vitest'
import { PromApiError } from './client'
import { busyLine, errorKind, limitName, RETRY, retryDelayMs, sentence, shouldRetry, whyNotRead } from './errors'

/** The real API's answers, as e2e/contract.cjs records them (query/src/index.ts, deploy/gateway). */
const REAL = {
  missingKey: new PromApiError('unauthorized', 'missing API key', 401),
  readless: new PromApiError('forbidden', 'API key lacks the read scope', 403),
  // Retry-After: 1 since query/ answers every `unavailable` with it (2026-11-19).
  busy: new PromApiError('unavailable', 'the query service is busy; retry', 503, 1000),
  // Not the viz API: the platform's own 503 page when a Worker fails (no envelope, no Retry-After).
  platform: new PromApiError('http', 'HTTP 503 Service Unavailable', 503),
  storage: new PromApiError('unavailable', 'a storage component did not answer; retry', 503, 1000),
  config: new PromApiError('unavailable', "the tenant's query limits: maxSamples must be a non-negative integer", 503, 30_000),
  gateway: new PromApiError('unavailable', 'query did not answer; retry', 502, 1000),
  rateLimited: new PromApiError('http', 'HTTP 429 Too Many Requests', 429, 10_000),
  timeout: new PromApiError('timeout', 'query timed out', 503),
  bytes: new PromApiError('execution', 'query exceeded limit max_query_bytes: 25002 bytes of query text, the limit is 16384', 422),
  depth: new PromApiError('execution', 'query exceeded limit max_depth: 101 levels of nesting (brackets and operators), the limit is 100', 422),
  samples: new PromApiError('execution', 'query exceeded limit max_samples: 2000001 samples loaded, the limit is 2000000', 422),
  points: new PromApiError('execution', 'query exceeded limit max_output_points: 500001 points in the result, the limit is 500000', 422),
  unsupported: new PromApiError('unsupported', 'limitk / limit_ratio aggregations', 422),
  manyToOne: new PromApiError('execution', 'found duplicate series for the match group', 422),
  parse: new PromApiError('bad_data', 'parse error: unclosed left parenthesis', 400),
  resolution: new PromApiError('bad_data', 'exceeded maximum resolution of 11000 points per timeseries. Try decreasing the query resolution (?step=XX)', 400),
  internal: new PromApiError('internal', 'internal error', 500),
  network: new PromApiError('network', 'Cannot reach the API: Failed to fetch', 0),
  notEnvelope: new PromApiError('parse', 'The response is not a Prometheus API envelope', 200),
}

describe('what an API failure means (errors.ts)', () => {
  it('sorts every answer of the real API into its kind', () => {
    const kinds = Object.fromEntries(Object.entries(REAL).map(([k, e]) => [k, errorKind(e)]))
    expect(kinds).toEqual({
      missingKey: 'auth',
      readless: 'scope',
      busy: 'busy',
      platform: 'busy',
      storage: 'busy',
      config: 'busy',
      gateway: 'busy',
      rateLimited: 'busy',
      timeout: 'timeout',
      bytes: 'limit',
      depth: 'limit',
      samples: 'limit',
      points: 'limit',
      unsupported: 'unsupported',
      manyToOne: 'query',
      parse: 'query',
      resolution: 'resolution',
      internal: 'server',
      network: 'network',
      notEnvelope: 'response',
    })
    expect(errorKind(new Error('boom'))).toBe('response')
  })

  it('asks again only when the API was busy, at most three times, and never past the stop', () => {
    const budget = 60_000
    for (const e of [REAL.busy, REAL.platform, REAL.storage, REAL.gateway, REAL.rateLimited, REAL.config]) expect(shouldRetry(e, 0, 0, budget)).toBe(true)
    for (const e of [REAL.timeout, REAL.missingKey, REAL.readless, REAL.bytes, REAL.parse, REAL.resolution, REAL.internal, REAL.network, REAL.unsupported])
      expect(shouldRetry(e, 0, 0, budget)).toBe(false)
    expect(shouldRetry(REAL.busy, RETRY.retries - 1, 0, budget)).toBe(true)
    expect(shouldRetry(REAL.busy, RETRY.retries, 0, budget)).toBe(false)
    // Retry-After 30 s, 35 s into the wait: the retry would go after the 60 s stop.
    expect(shouldRetry(REAL.config, 0, 35_000, budget)).toBe(false)
    expect(shouldRetry(REAL.config, 0, 29_000, budget)).toBe(true)
  })

  it('waits as long as Retry-After says, and 1, 2, 4 s when it says nothing', () => {
    expect(retryDelayMs(REAL.storage, 0)).toBe(1000)
    expect(retryDelayMs(REAL.config, 2)).toBe(30_000)
    expect(retryDelayMs(REAL.rateLimited, 0)).toBe(10_000)
    expect([0, 1, 2].map((n) => retryDelayMs(REAL.busy, n))).toEqual([1000, 1000, 1000])
    expect([0, 1, 2].map((n) => retryDelayMs(REAL.platform, n))).toEqual([1000, 2000, 4000])
  })

  it('the waiting line says that viz is busy and when the next try goes, without a status', () => {
    expect(busyLine(2400)).toBe('viz is busy. Trying again in 3 s.')
    expect(busyLine(1)).toBe('viz is busy. Trying again in 1 s.')
    for (const gone of [null, 0, -5]) expect(busyLine(gone)).toBe('viz is busy. Trying again.')
  })

  it('names the limit a refusal is about, and no other error\'s', () => {
    expect([REAL.bytes, REAL.depth, REAL.samples, REAL.points].map(limitName)).toEqual(['max_query_bytes', 'max_depth', 'max_samples', 'max_output_points'])
    for (const e of [REAL.parse, REAL.busy, REAL.resolution, new Error('query exceeded limit max_depth: x')]) expect(limitName(e)).toBeNull()
  })

  it('why something could not be read again fits after "Not updated for 5 min:": lower case, no full stop, never the server\'s words', () => {
    for (const [name, e] of Object.entries(REAL)) {
      const why = whyNotRead(e)
      expect(why, name).toMatch(/^(viz|the|your|something|it|this) /)
      expect(why, name).not.toMatch(/\.$|HTTP|API|\d/)
      expect(why.length, name).toBeLessThanOrEqual(36)
    }
    expect(whyNotRead(REAL.network)).toBe('viz did not answer')
    expect(whyNotRead(REAL.busy)).toBe('viz is busy')
    expect(whyNotRead(REAL.missingKey)).toBe('your key no longer works')
    expect(whyNotRead(new PromApiError('not-found', 'no such monitor', 404))).toBe('it no longer exists')
    expect(whyNotRead(new Error('Unexpected token <'))).toBe('something other than viz answered')
  })

  it('the API\'s words read as a sentence (o5)', () => {
    expect(sentence('the ruler did not answer in time; nothing was changed')).toBe('The ruler did not answer in time; nothing was changed.')
    expect(sentence('Already one.')).toBe('Already one.')
    expect(sentence('  ')).toBe('')
  })
})
