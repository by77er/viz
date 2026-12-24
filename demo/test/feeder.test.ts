import { createScheduledController, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { afterEach, describe, expect, it, vi } from 'vitest'
import feeder, { expired, tick, type Env } from '../src/feeder.ts'
import { MINUTE } from '../src/schedule.ts'

const DEADLINE = '2026-12-16T00:00:00Z'
const deadline = Date.parse(DEADLINE)
const base: Env = { VIZ_URL: 'https://viz-test.invalid', EXPIRES_AT: DEADLINE, INGEST_KEY: 'viz_dummydummydummy_dummydummydummydummydummydummydummydummyd' }

function recorder() {
  const calls: { url: string; init: RequestInit }[] = []
  const fetchFn = async (url: string, init: RequestInit) => {
    calls.push({ url, init })
    return new Response(url.endsWith('/api/v1/write') ? null : '{}', { status: url.endsWith('/api/v1/write') ? 204 : 200 })
  }
  return { calls, fetchFn }
}

afterEach(() => vi.restoreAllMocks())

describe('the deadline', () => {
  it('expired: at and after the deadline, and fails closed on a missing or unreadable one', () => {
    expect(expired(deadline - 1, DEADLINE)).toBe(false)
    expect(expired(deadline, DEADLINE)).toBe(true)
    expect(expired(deadline + 1, DEADLINE)).toBe(true)
    expect(expired(0, '')).toBe(true)
    expect(expired(0, 'soon')).toBe(true)
    expect(expired(0, undefined)).toBe(true)
  })

  it('before the deadline a tick sends the minute just ended: metrics, traces, logs', async () => {
    const { calls, fetchFn } = recorder()
    const now = Date.UTC(2026, 11, 9, 17, 26, 3)
    const out = await tick(base, now, fetchFn, () => now)
    expect(out.sent).toBe(true)
    if (out.sent) expect(out.minute).toBe(Date.UTC(2026, 11, 9, 17, 25))
    expect(calls.map((c) => new URL(c.url).pathname)).toEqual(['/api/v1/write', '/v1/traces', '/v1/logs'])
    for (const c of calls) expect(new Headers(c.init.headers).get('Authorization')).toBe(`Bearer ${base.INGEST_KEY}`)
  })

  it('at or after the deadline a tick sends nothing at all', async () => {
    for (const now of [deadline, deadline + 1, deadline + 7 * 24 * 3600_000]) {
      const { calls, fetchFn } = recorder()
      const out = await tick(base, now, fetchFn, () => now)
      expect(out).toEqual({ sent: false, reason: 'expired' })
      expect(calls).toHaveLength(0)
    }
  })

  it('the last minute before the deadline is sent; nothing is ever timestamped at or after it', async () => {
    const { calls, fetchFn } = recorder()
    const now = deadline - 1
    const out = await tick(base, now, fetchFn, () => now)
    // now is 23:59:59.999: the minute 23:58 is sent; the minute 23:59 would end at the deadline and is sent by no later tick.
    expect(out.sent).toBe(true)
    if (out.sent) expect(out.minute + MINUTE).toBeLessThanOrEqual(deadline)
    if (out.sent) expect(out.minute).toBe(deadline - 2 * MINUTE)
    expect(calls.length).toBe(3)
  })

  it('a tick that crosses the deadline stops sending at it', async () => {
    const { calls, fetchFn } = recorder()
    let clock = deadline - 5_000
    const out = await tick(base, clock, fetchFn, () => {
      const c = clock
      clock += 4_000 // each request takes four seconds
      return c
    })
    expect(out.sent).toBe(true)
    // The first two checks are before the deadline; the third is after it and sends nothing.
    expect(calls).toHaveLength(2)
    if (out.sent) expect(out.results.map((r) => r.status)).toEqual([204, 200, 499])
  })

  it('without the key, or with a URL that is not an https origin, nothing is sent', async () => {
    const { calls, fetchFn } = recorder()
    const now = Date.UTC(2026, 11, 9, 17, 26)
    expect(await tick({ ...base, INGEST_KEY: undefined }, now, fetchFn)).toEqual({ sent: false, reason: 'no-key' })
    expect(await tick({ ...base, VIZ_URL: 'http://example.invalid' }, now, fetchFn)).toEqual({ sent: false, reason: 'no-url' })
    expect(await tick({ ...base, VIZ_URL: 'https://example.invalid/path' }, now, fetchFn)).toEqual({ sent: false, reason: 'no-url' })
    expect(calls).toHaveLength(0)
  })
})

describe('the Worker', () => {
  it('its cron, past the deadline, makes no request', async () => {
    const spy = vi.spyOn(globalThis, 'fetch')
    const ctrl = createScheduledController({ scheduledTime: Date.UTC(2026, 11, 17, 0, 0), cron: '* * * * *' })
    const ctx = createExecutionContext()
    await feeder.scheduled(ctrl, { ...env, INGEST_KEY: base.INGEST_KEY, EXPIRES_AT: DEADLINE }, ctx)
    await waitOnExecutionContext(ctx)
    expect(spy).not.toHaveBeenCalled()
  })

  it('its cron before the deadline sends three requests through fetch', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => new Response(String(input).endsWith('/write') ? null : '{}', { status: String(input).endsWith('/write') ? 204 : 200 }))
    // The test's own clock decides the guard; set the deadline far ahead of it.
    const ctrl = createScheduledController({ scheduledTime: Date.UTC(2026, 11, 9, 17, 26), cron: '* * * * *' })
    const ctx = createExecutionContext()
    await feeder.scheduled(ctrl, { ...env, INGEST_KEY: base.INGEST_KEY, EXPIRES_AT: '2999-01-01T00:00:00Z' }, ctx)
    await waitOnExecutionContext(ctx)
    expect(spy).toHaveBeenCalledTimes(3)
  })

  it('answers every request 404, before and after the deadline', async () => {
    const res = await feeder.fetch(new Request('https://feeder.invalid/') as Parameters<typeof feeder.fetch>[0], env, createExecutionContext())
    expect(res.status).toBe(404)
  })
})
