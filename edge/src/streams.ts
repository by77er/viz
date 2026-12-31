import { WorkerEntrypoint } from 'cloudflare:workers'
import {
  TENANT_STREAMS_CALLERS,
  TENANT_STREAMS_MAX_SLOTS,
  TENANT_STREAMS_WAIT_MS,
  type TenantPool,
  type TenantStreamsProps,
  type TenantStreamsRefusal,
  type TenantStreamsResult,
  type TenantStreamsRpc,
} from '../../contracts/ingest'
import { TENANT_ID } from '../../contracts/ledger'
import { DERIVED_SIGNALS, type PoolMap, shardName, signalPool, tenantSlots } from '../../shard/src/pool'
import { type RouteEnv, defaultMap, mapOf } from './route'

/**
 * A tenant's streams, registered ahead of its senders (contracts/ingest.ts `TenantStreams`, D111).
 *
 * In registration mode `logged` (D61) a shard refuses the first write of a new stream until the
 * tenant's ledger has logged the stream's registration. This does that first step without a write:
 * `Shard.ensureStream` on every shard the tenant's writes can be routed to, for metrics, spans and
 * log records, asked again until each says it is registered or the time is up. A shard that was
 * asked once goes on by itself (its alarm), so what is left when the time is up still gets done.
 *
 * It lives beside the router because it must name exactly the shards the router names: the same map
 * reader (`mapOf`), the same slots (`tenantSlots`), the same derived pools (`signalPool`).
 */

/** Calls in flight at once: all of a tenant of the shared pool, which has six streams. One with a pool of its own may have 192, and they need not all start at the same moment. */
const IN_FLIGHT = 6
/**
 * Pauses between rounds, ms; the last one repeats. The ledger logs a registration on its alarm,
 * 0.2 s after the commit, with one R2 PUT (0.17–0.4 s), and one segment holds all the streams
 * asked for together: so the second or third round usually finds them all.
 */
const PAUSES_MS = [300, 200, 200, 300, 500] as const

export type StreamsEnv = Pick<RouteEnv, 'SHARD' | 'DEFAULT_POOL'>

/** Every shard `tenant`'s writes can go to under `map`: its slots, in the metrics pool and in each signal's. A derived pool whose name is not valid is left out (edge refuses that signal's writes). */
export function streamShards(map: PoolMap, tenant: string): string[] {
  const maps = [map, ...DERIVED_SIGNALS.map((s) => signalPool(map, s)).filter((m) => m !== null)]
  const slots = tenantSlots(map, tenant)
  return maps.flatMap((m) => slots.map((slot) => shardName(m, slot)))
}

const refused = (reason: TenantStreamsRefusal, detail: string): TenantStreamsResult => ({ v: 1, status: 'refused', reason, detail })
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** Whether the shard said, within `ms`, that the stream is registered. A failure, no answer and an answer of another shape all mean that it is not known to be. */
async function registeredWithin(answer: Promise<{ registered?: unknown } | undefined>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<false>((r) => (timer = setTimeout(() => r(false), Math.max(0, ms))))
  try {
    return await Promise.race([answer.then((r) => r?.registered === true).catch(() => false), late])
  } finally {
    clearTimeout(timer)
  }
}

/** The entrypoint's work, apart from the class so that a test can give it any caller. Never throws. */
export async function registerStreams(env: StreamsEnv, caller: unknown, tenant: unknown, pool: unknown, waitMs = TENANT_STREAMS_WAIT_MS): Promise<TenantStreamsResult> {
  const deadline = Date.now() + waitMs
  if (typeof caller !== 'string' || !TENANT_STREAMS_CALLERS.includes(caller)) return refused('unauthorized', 'this service binding does not name a caller allowed to register streams')
  if (typeof tenant !== 'string' || !TENANT_ID.test(tenant)) return refused('invalid', 'tenant id must match [A-Za-z0-9_-]{1,64}')
  const map = pool === null ? defaultMap(env) : mapOf(pool)
  if (!map) return pool === null ? refused('unavailable', 'no usable DEFAULT_POOL') : refused('invalid', 'not a pool map edge routes with')
  if (tenantSlots(map, tenant).length > TENANT_STREAMS_MAX_SLOTS) return refused('invalid', `more than ${TENANT_STREAMS_MAX_SLOTS} slots for one tenant`)

  const ask = async (shard: string) => env.SHARD.get(env.SHARD.idFromName(shard)).ensureStream(tenant)
  const shards = streamShards(map, tenant)
  let waiting = shards
  for (let round = 0; ; round++) {
    const left: string[] = []
    const queue = [...waiting]
    const worker = async () => {
      for (let shard = queue.shift(); shard !== undefined; shard = queue.shift()) {
        const ms = deadline - Date.now()
        if (ms <= 0 || !(await registeredWithin(ask(shard), ms))) left.push(shard)
      }
    }
    await Promise.all(Array.from({ length: Math.min(IN_FLIGHT, waiting.length) }, worker))
    if (left.length === 0) return { v: 1, status: 'registered', streams: shards.length }
    waiting = left
    const pause = PAUSES_MS[Math.min(round, PAUSES_MS.length - 1)]!
    if (Date.now() + pause >= deadline) return { v: 1, status: 'pending', streams: shards.length, registered: shards.length - left.length }
    await sleep(pause)
  }
}

/**
 * The entrypoint (contracts/ingest.ts `TENANT_STREAMS_ENTRYPOINT`). Exported by the ingest
 * Worker's main module; reachable only through a service binding that names it.
 */
export class TenantStreams extends WorkerEntrypoint<StreamsEnv> implements TenantStreamsRpc {
  async register(tenant: string, pool: TenantPool | null): Promise<TenantStreamsResult> {
    const props = (this.ctx as { props?: Partial<TenantStreamsProps> }).props
    return registerStreams(this.env, props?.caller, tenant, pool)
  }
}
