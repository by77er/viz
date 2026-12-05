/**
 * D89: a retention change is applied within minutes, not at the expiry date computed with the old
 * policy. After publishing a changed `retention:<tenant>` to KV, the tenant's object asks for the
 * tenant's maintenance run on the maintenance queue (contracts/maintenance.ts), delayed by
 * `RETENTION_APPLY_DELAY_S` so that the run reads the record just published. S20 found, on a stage,
 * an idle tenant's data past a confirmed shorter retention still served by every read path.
 */
import { runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test'
import { describe, expect, it } from 'vitest'
import { MAINTENANCE_REQUEST_VERSION, type MaintenanceRequest, RETENTION_APPLY_DELAY_S } from '../../contracts/maintenance'
import type { Tenant } from '../src/tenant'
import { call, env, kvGet, makeKey, newTenant, post, stubOf } from './helpers'

const put = (key: string, section: string, body: unknown) => call(key, 'PUT', `/settings/${section}`, body)
interface Sent {
  body: MaintenanceRequest
  delaySeconds: number | undefined
  /** The retention record in KV when the request was sent: the run must find the new one. */
  recordThen: unknown
}

/** A stand-in queue in the tenant's object: records each send, or fails while `failing`. */
async function watch(tenant: string): Promise<{ sent: Sent[]; fail(on: boolean): void }> {
  const sent: Sent[] = []
  let failing = false
  const q = {
    send: async (body: MaintenanceRequest, opts?: QueueSendOptions) => {
      if (failing) throw new Error('queue down')
      sent.push({ body, delaySeconds: opts?.delaySeconds, recordThen: await kvGet(`retention:${tenant}`) })
    },
    sendBatch: async () => {
      throw new Error('not used')
    },
  } as unknown as Queue<MaintenanceRequest>
  await runInDurableObject(stubOf(tenant), (i: Tenant) => void (i.maint = q))
  return { sent, fail: (on) => void (failing = on) }
}
const outbox = (tenant: string) => runInDurableObject(stubOf(tenant), (_i, s) => s.storage.sql.exec('SELECT COUNT(*) AS n FROM outbox').one().n as number)
const owed = (tenant: string) => runInDurableObject(stubOf(tenant), (_i, s) => (s.storage.sql.exec("SELECT v FROM tenant_meta WHERE k = 'maint.owed'").toArray()[0]?.v as string | undefined) ?? null)
const request = (tenant: string, revision: number): MaintenanceRequest => ({ v: MAINTENANCE_REQUEST_VERSION, tenant, retentionRevision: revision })

describe('a retention change asks for the tenant\'s maintenance run (D89)', () => {
  it('the deployment binds the maintenance queue', () => {
    expect(env.MAINT_QUEUE).toBeDefined()
  })

  it('one delayed request per published change, naming the record\'s revision, sent after the record is in KV; none for a dry run, a refusal, an unchanged value or another section', async () => {
    const t = await newTenant()
    const q = await watch(t.tenant)
    const value = { metric_samples_days: 1, trace_days: 1, log_days: 1 }
    expect((await put(t.admin, 'retention', { value })).status).toBe(422) // shortening, not confirmed
    expect((await put(t.admin, 'retention', { value, confirmShorter: true, dryRun: true })).status).toBe(200)
    expect(q.sent).toEqual([])

    const r = await put(t.admin, 'retention', { value, confirmShorter: true })
    expect(r.status).toBe(200)
    expect(r.body.kv).toBe('published')
    expect(r.body.version).toBe(1)
    expect(q.sent).toEqual([{ body: request(t.tenant, 1), delaySeconds: RETENTION_APPLY_DELAY_S, recordThen: { ...value, revision: 1 } }])
    expect(RETENTION_APPLY_DELAY_S).toBeGreaterThanOrEqual(60)
    expect(await owed(t.tenant)).toBeNull()

    expect((await put(t.admin, 'retention', { value })).body.outcome).toBe('unchanged')
    expect((await put(t.admin, 'limits', { value: { active_series: 1000 } })).status).toBe(200)
    expect(q.sent).toHaveLength(1)

    // A longer retention is a change as well: it is applied by a run too (nothing to expire).
    expect((await put(t.admin, 'retention', { value: { metric_samples_days: 2, trace_days: 2, log_days: 2 } })).status).toBe(200)
    expect(q.sent.map((s) => [s.body, s.recordThen])).toEqual([
      [request(t.tenant, 1), { ...value, revision: 1 }],
      [request(t.tenant, 2), { metric_samples_days: 2, trace_days: 2, log_days: 2, revision: 2 }],
    ])
  })

  it('every change sends, at any length and for any one field: 30 → 90 days, 90 → 45 confirmed, trace_days alone (review m-2)', async () => {
    const t = await newTenant()
    const q = await watch(t.tenant)
    const v90 = { metric_samples_days: 90, trace_days: 90, log_days: 90 }
    expect((await put(t.admin, 'retention', { value: v90 })).status).toBe(200)
    const v45 = { metric_samples_days: 45, trace_days: 45, log_days: 45 }
    expect((await put(t.admin, 'retention', { value: v45 })).status).toBe(422)
    expect((await put(t.admin, 'retention', { value: v45, confirmShorter: true })).status).toBe(200)
    const traces = { ...v45, trace_days: 40 }
    expect((await put(t.admin, 'retention', { value: traces, confirmShorter: true })).status).toBe(200)
    expect(q.sent.map((s) => [s.body, s.recordThen])).toEqual([
      [request(t.tenant, 1), { ...v90, revision: 1 }],
      [request(t.tenant, 2), { ...v45, revision: 2 }],
      [request(t.tenant, 3), { ...traces, revision: 3 }],
    ])
  })

  it('a request that cannot be sent holds back nothing: the record is published, the request stays owed, and the alarm sends it (review M-1)', async () => {
    const t = await newTenant()
    const q = await watch(t.tenant)
    q.fail(true)
    const value = { metric_samples_days: 3, trace_days: 3, log_days: 3 }
    const r = await put(t.admin, 'retention', { value, confirmShorter: true })
    expect(r.status).toBe(200)
    expect(r.body.kv).toBe('published') // "kv" says whether KV was written, nothing else
    expect(await outbox(t.tenant)).toBe(0)
    expect(await kvGet(`retention:${t.tenant}`)).toEqual({ ...value, revision: 1 })
    expect(await owed(t.tenant)).toBe('1')
    expect(q.sent).toEqual([])
    // Still down at the next alarm: still owed, and the alarm stays.
    expect(await runDurableObjectAlarm(stubOf(t.tenant))).toBe(true)
    expect(await owed(t.tenant)).toBe('1')
    // A second change while the queue is down: one request, for the newest revision.
    const value2 = { metric_samples_days: 2, trace_days: 2, log_days: 2 }
    expect((await put(t.admin, 'retention', { value: value2, confirmShorter: true })).body.kv).toBe('published')
    expect(await owed(t.tenant)).toBe('2')
    q.fail(false)
    expect(await runDurableObjectAlarm(stubOf(t.tenant))).toBe(true)
    expect(await owed(t.tenant)).toBeNull()
    expect(q.sent.map((s) => [s.body, s.delaySeconds, s.recordThen])).toEqual([[request(t.tenant, 2), RETENTION_APPLY_DELAY_S, { ...value2, revision: 2 }]])
  })

  it('while the queue is down, a key disabled after a retention change reaches KV at once (review M-1: the reviewer\'s case)', async () => {
    const t = await newTenant()
    const q = await watch(t.tenant)
    const k = await makeKey(t.admin, ['admin'])
    expect((await kvGet(`key:${k.keyId}`)).disabled).toBe(false)
    q.fail(true)
    expect((await put(t.admin, 'retention', { value: { metric_samples_days: 60, trace_days: 60, log_days: 60 } })).status).toBe(200)
    const d = await post(t.admin, `/keys/${k.id}/disable`)
    expect(d.status).toBe(200)
    expect(d.body.kv).toBe('published')
    expect((await kvGet(`key:${k.keyId}`)).disabled).toBe(true)
    expect(await outbox(t.tenant)).toBe(0)
    expect(await owed(t.tenant)).toBe('1') // only the request waits
    expect(q.sent).toEqual([])
  })
})
