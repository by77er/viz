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
import { call, env, kvGet, newTenant, stubOf } from './helpers'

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

describe('a retention change asks for the tenant\'s maintenance run (D89)', () => {
  it('the deployment binds the maintenance queue', () => {
    expect(env.MAINT_QUEUE).toBeDefined()
  })

  it('one delayed request per published change, sent after the record is in KV; none for a dry run, a refusal, an unchanged value or another section', async () => {
    const t = await newTenant()
    const q = await watch(t.tenant)
    const value = { metric_samples_days: 1, trace_days: 1, log_days: 1 }
    expect((await put(t.admin, 'retention', { value })).status).toBe(422) // shortening, not confirmed
    expect((await put(t.admin, 'retention', { value, confirmShorter: true, dryRun: true })).status).toBe(200)
    expect(q.sent).toEqual([])

    const r = await put(t.admin, 'retention', { value, confirmShorter: true })
    expect(r.status).toBe(200)
    expect(r.body.kv).toBe('published')
    expect(q.sent).toEqual([{ body: { v: MAINTENANCE_REQUEST_VERSION, tenant: t.tenant }, delaySeconds: RETENTION_APPLY_DELAY_S, recordThen: value }])
    expect(RETENTION_APPLY_DELAY_S).toBeGreaterThanOrEqual(60)

    expect((await put(t.admin, 'retention', { value })).body.outcome).toBe('unchanged')
    expect((await put(t.admin, 'limits', { value: { active_series: 1000 } })).status).toBe(200)
    expect(q.sent).toHaveLength(1)

    // A longer retention is a change as well: it is applied by a run too (nothing to expire).
    expect((await put(t.admin, 'retention', { value: { metric_samples_days: 2, trace_days: 2, log_days: 2 } })).status).toBe(200)
    expect(q.sent.map((s) => s.recordThen)).toEqual([value, { metric_samples_days: 2, trace_days: 2, log_days: 2 }])
  })

  it('a request that cannot be sent keeps the change in the outbox; the alarm publishes it again and sends', async () => {
    const t = await newTenant()
    const q = await watch(t.tenant)
    q.fail(true)
    const value = { metric_samples_days: 3, trace_days: 3, log_days: 3 }
    const r = await put(t.admin, 'retention', { value, confirmShorter: true })
    expect(r.status).toBe(200)
    expect(r.body.kv).toBe('pending')
    expect(await outbox(t.tenant)).toBe(1)
    expect(await kvGet(`retention:${t.tenant}`)).toEqual(value) // published; the request is what failed
    expect(q.sent).toEqual([])
    q.fail(false)
    expect(await runDurableObjectAlarm(stubOf(t.tenant))).toBe(true)
    expect(await outbox(t.tenant)).toBe(0)
    expect(q.sent.map((s) => [s.body, s.delaySeconds, s.recordThen])).toEqual([[{ v: 1, tenant: t.tenant }, RETENTION_APPLY_DELAY_S, value]])
  })
})
