import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import worker from '../src/index'
import { addUnit, expectVerified, fresh, icebergLive, liveKeys, mirror, pairUnit, publisher } from './helpers'

describe('smoke', () => {
  it('publishes a tenant and verifies', async () => {
    const { cell, tenant } = fresh()
    const a = tenant('a')
    await addUnit(a, pairUnit(cell, a, 1, 1))
    await mirror(a, cell)
    const p = publisher(cell)
    const r = await p.publish()
    expect(r.tables.metric_samples.added).toBe(1)
    expect(await icebergLive(cell, 'metric_samples')).toEqual(await liveKeys(a, 'metric_samples'))
    await expectVerified(p)
  })
})

describe('the Worker (src/index.ts)', () => {
  it('answers GET /healthz with its release, 200 when bound and 503 naming a missing binding or a setting it refuses, and nothing else', async () => {
    const get = async (path: string, e: object, method = 'GET'): Promise<Response> => worker.fetch!(new Request(`https://publisher.internal${path}`, { method }) as never, e as never)
    const bound = { PUBLISHER: env.PUBLISHER, BUCKET: env.BUCKET, VIZ_RELEASE: 'r1' }
    const ok = await get('/healthz', bound)
    expect([ok.status, await ok.json()]).toEqual([200, { v: 1, ok: true, release: 'r1', bindings: ['PUBLISHER', 'BUCKET'], missing: [], absent: [] }])
    expect((await get('/healthz', bound, 'HEAD')).status).toBe(200)
    const missing = await get('/healthz', { PUBLISHER: env.PUBLISHER })
    expect([missing.status, await missing.json()]).toEqual([503, { v: 1, ok: false, release: null, bindings: ['PUBLISHER'], missing: ['BUCKET'], absent: [] }])
    const slash = await get('/healthz', { ...bound, ICEBERG_LOCATION_PREFIX: 's3://viz-lake/' })
    expect([slash.status, await slash.json()]).toMatchObject([503, { ok: false, missing: ['ICEBERG_LOCATION_PREFIX'], says: ['publisher: ICEBERG_LOCATION_PREFIX must be a URI without a slash at its end, such as s3://viz-lake'] }])
    expect((await get('/healthz', bound, 'POST')).status).toBe(405)
    expect((await get('/', bound)).status).toBe(404)
    expect((await get('/publish', bound)).status).toBe(404)
  })
})
