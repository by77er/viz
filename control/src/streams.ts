import { TENANT_STREAMS_WAIT_MS, type TenantPool, type TenantStreamsRpc } from '../../contracts/ingest'
import { disposeRpc } from './introspection'
import type { Tenant } from './tenant'

/**
 * A tenant's streams, registered before its senders write (D111; contracts/ingest.ts
 * `TenantStreams`).
 *
 * A shard in registration mode `logged` (D61) refuses the first write of a stream until the
 * tenant's ledger has logged its registration, and the sender gets one 503. So control asks
 * viz-ingest to register them ahead, before anybody can write to them: a new tenant's before its
 * first key is handed out (`Tenant.provision`), and those of a changed pool map before the map is
 * published (`Tenant.invoke`, `settings.put` of `pool`).
 *
 * It never fails what it is done for. The call is bounded, whatever it throws is caught, and
 * anything but `registered` (a viz-ingest that is down, or a release without the entrypoint) is
 * noted as owed, in `tenant_meta`, apart from the KV outbox: the object's one alarm asks again,
 * less and less often, and stops after `MAX_TRIES`. Nothing is lost by stopping: a stream nobody
 * registered ahead registers itself when it is first written to, at the cost of that one refusal.
 */

/** `tenant_meta` key of the note: the tenant's streams are not known to be registered. JSON `Owed`. */
const STREAMS_OWED = 'streams.owed'

interface Owed {
  /** Calls made for this map, the one that led to the note included. */
  tries: number
  /** Unix ms: when to ask again. */
  at: number
  /** The `pool` setting's version the note is for (0: no map of its own), so that a later change's note is never taken for this one. */
  version: number
}

/** The callee answers within `TENANT_STREAMS_WAIT_MS`; a call that takes longer than this has failed. */
const ASK_MS = TENANT_STREAMS_WAIT_MS + 1_000
const RETRY_MS = 2_000
const RETRY_MAX_MS = 15 * 60_000
/** Ten calls in the first half hour, then one a quarter of an hour: about three hours in all. */
const MAX_TRIES = 20

/**
 * Ask viz-ingest to register `tenant`'s streams under `pool` (null: the shared pool). True when it
 * says that all of them are, or when this deployment binds no such callee (then nothing is owed:
 * there is nobody to ask). Never throws, and answers within `ASK_MS`.
 */
export async function askForStreams(rpc: TenantStreamsRpc | undefined, tenant: string, pool: TenantPool | null): Promise<boolean> {
  if (!rpc) return true
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<null>((r) => (timer = setTimeout(() => r(null), ASK_MS)))
  try {
    const answer = await Promise.race([rpc.register(tenant, pool), late])
    const registered = answer?.status === 'registered'
    disposeRpc(answer)
    return registered
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}

/** The tenant's own pool map as its settings hold it, or null when it has none. */
function poolSetting(t: Tenant): { version: number; pool: TenantPool | null } {
  const r = t.one<{ version: number; value: string }>("SELECT version, value FROM settings WHERE tenant = ? AND section = 'pool'", t.tenant)
  return r ? { version: r.version, pool: JSON.parse(r.value) as TenantPool } : { version: 0, pool: null }
}

function owed(t: Tenant): { row: string; note: Owed } | null {
  const r = t.one<{ v: string }>('SELECT v FROM tenant_meta WHERE tenant = ? AND k = ?', t.tenant, STREAMS_OWED)
  return r ? { row: r.v, note: JSON.parse(r.v) as Owed } : null
}

/** Note that the streams of the tenant's current map are still to be registered. In the transaction that creates the tenant or stores the map. */
export function oweStreams(t: Tenant, now: number, tries = 1): void {
  const note: Owed = { tries, at: now + Math.min(RETRY_MAX_MS, RETRY_MS * 2 ** (tries - 1)), version: poolSetting(t).version }
  t.run('INSERT INTO tenant_meta (tenant, k, v) VALUES (?, ?, ?) ON CONFLICT (tenant, k) DO UPDATE SET v = excluded.v', t.tenant, STREAMS_OWED, JSON.stringify(note))
}

/** The streams of the tenant's current map are registered: nothing is owed. */
export function settleStreams(t: Tenant): void {
  t.run('DELETE FROM tenant_meta WHERE tenant = ? AND k = ?', t.tenant, STREAMS_OWED)
}

/** When the alarm is to ask again, or null. */
export const streamsDue = (t: Tenant): number | null => owed(t)?.note.at ?? null

/** The alarm's part: ask again for what is owed and due. Never throws; at most one call. */
export async function retryStreams(t: Tenant): Promise<void> {
  const due = owed(t)
  if (!due || due.note.at > Date.now()) return
  const registered = await askForStreams(t.streams, t.tenant, poolSetting(t).pool)
  // A map stored meanwhile registered its own streams, or left a note of its own.
  if (owed(t)?.row !== due.row) return
  if (registered) return settleStreams(t)
  const tries = due.note.tries + 1
  if (tries >= MAX_TRIES) {
    console.error(`control: ${t.tenant}'s streams could not be registered ahead of its senders after ${tries} calls to viz-ingest; each registers when it is first written to`)
    return settleStreams(t)
  }
  oweStreams(t, Date.now(), tries)
}
