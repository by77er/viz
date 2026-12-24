/**
 * The ingest Worker's service surface: what other viz Workers ask viz-ingest for over a
 * service binding, never over HTTP. (Senders use the HTTP API: Remote Write, OTLP.)
 *
 * Added 2026-11-19 (decision D45). Two entrypoints:
 *
 *   RecordedSamples.write   the ruler's recording-rule output, written to the tenant's shards
 *                           exactly as a Remote Write request would be, without an API key
 *   TenantStreams.register  the streams a tenant's senders write to, registered before they
 *                           write: control asks for them when it creates a tenant or changes its
 *                           pool map (D111; the second half of this file)
 *
 * How a caller is authenticated. Each entrypoint is a named `WorkerEntrypoint` export of the
 * ingest Worker. Only a Worker of this account whose deployed config has a service binding
 * naming it can call it; a request from the internet reaches only the default export's
 * `fetch`, and the gateway binds only the default entrypoint. The binding also carries the
 * caller's name in its `props`, which only the binding's own config sets:
 *
 *   { "binding": "SINK", "service": "viz-ingest", "entrypoint": "RecordedSamples",
 *     "props": { "caller": "viz-ruler" } }
 *
 * The entrypoint refuses (`unauthorized`) any call whose `ctx.props.caller` is not in
 * `RECORDED_SAMPLES_CALLERS` (`TenantStreams`: `TENANT_STREAMS_CALLERS`). So the binding is the
 * credential: there is no API key to store, issue, rotate or leak.
 *
 * `RecordedSamples`: where the tenant comes from. It is the explicit first argument, which only a
 * holder of that binding can supply. The caller takes it from its own binding context (a Ruler
 * object's name, which its HTTP API derived from a credential), never from a request body. The
 * entrypoint validates it against `TENANT_ID` and requires every batch id to start with `<tenant>/`
 * (`SampleBatch.id` is `<tenant>/<shard>/<group>/<rule key>@<time>`, contracts/rules.ts), so a
 * caller that mixed up tenants is refused instead of writing one tenant's samples to another.
 *
 * Results (the same promise as `Sink.write` in contracts/rules.ts, with the tenant first):
 *
 * - **Resolves** only when every sample of every batch is durably appended to the tenant's
 *   shards: what a 204 from Remote Write means.
 * - **Rejects** otherwise. Nothing is promised about what was written; sending the same batches
 *   again is safe, because a sample is identified by its series and timestamp and the write
 *   path keeps one value per (series, timestamp). The error's message starts with one of
 *   `RECORDED_SAMPLES_REFUSALS` and `: ` (only the message survives an RPC boundary reliably):
 *
 *   | Refusal | Meaning | Retry? |
 *   |---|---|---|
 *   | `unauthorized` | the binding does not name an allowed caller | no |
 *   | `invalid` | a bad tenant, a batch of another tenant, or a sample the HTTP API would reject (labels, value, timestamp outside the accept window); **nothing** was written | no |
 *   | `series_limit` | new series over the tenant's active-series limit; samples of existing series were written | no |
 *   | `too_large` | more series or samples than one request may carry; nothing was written | split |
 *   | `backpressure` | a shard's buffer is full | yes, after the hint |
 *   | `overloaded` | a shard sheds load | yes, after the hint |
 *   | `unavailable` | a shard, the pool map or a limits record cannot be reached or read (an error, an invalid record, one of a newer version), or the entrypoint failed for a reason of its own (an unexpected error) | yes |
 *
 * Every error the entrypoint itself sees is answered with one of these words (added
 * 2026-11-19, review of D52, m-8): the pool map unreadable while a shard is marked hot was
 * rejected without one before. A rejection without a word therefore comes from the platform
 * (no such entrypoint, the callee's CPU or memory limit, a lost connection), not from ingest.
 * A caller must treat any other message, and any rejection at all, as "not written".
 *
 * Values are Prometheus' text form (`RecordedSample.value`): a decimal, `+Inf` (or `Inf`),
 * `-Inf`, `NaN`. Anything else is `invalid`. Labels follow contracts/BATCH.md (a `__name__`,
 * byte limits, no NUL, UTF-8), as for Remote Write.
 *
 * Versions: 1. The arguments are `SampleBatch` as contracts/rules.ts defines it; an unknown
 * optional field is ignored (contracts/COMPATIBILITY.md §3.2). A new optional argument or field
 * is added only once every ingest release that may run reads it (callee first, §3.3).
 */

import type { SampleBatch } from './rules'

/** The named export of the ingest Worker that serves recorded samples. */
export const RECORDED_SAMPLES_ENTRYPOINT = 'RecordedSamples'

/** Callers allowed to write recorded samples: the value of `props.caller` on their binding. */
export const RECORDED_SAMPLES_CALLERS: readonly string[] = ['viz-ruler']

/** What a caller's service binding carries in `props`. */
export interface RecordedSamplesProps {
  caller: string
}

/** The first word of a rejection's message. */
export const RECORDED_SAMPLES_REFUSALS = ['unauthorized', 'invalid', 'series_limit', 'too_large', 'backpressure', 'overloaded', 'unavailable'] as const
export type RecordedSamplesRefusal = (typeof RECORDED_SAMPLES_REFUSALS)[number]

/** Refusals after which the same call may succeed. */
export const RECORDED_SAMPLES_RETRYABLE: readonly RecordedSamplesRefusal[] = ['backpressure', 'overloaded', 'unavailable']

export interface RecordedSamplesRpc {
  /** See above: resolves only when everything is durably appended; rejects with a refusal otherwise. */
  write(tenant: string, batches: SampleBatch[]): Promise<void>
}

/*
 * `TenantStreams` (D111, added 2026-12-24).
 *
 * A stream is one tenant's log in one shard. In registration mode `logged`
 * (`SHARD_REGISTRATION`, D61) a shard accepts the first write of a new stream only once the
 * tenant's ledger has LOGGED the stream's registration; until then it refuses, and the sender
 * gets one 503 with `Retry-After`. `register` has that work done ahead: viz-control calls it
 * before it hands out a new tenant's first key, and before it publishes a changed pool map
 * (`pool:<tenant>`), so that the senders' first writes find their streams registered.
 *
 *   { "binding": "STREAMS", "service": "viz-ingest", "entrypoint": "TenantStreams",
 *     "props": { "caller": "viz-control" } }
 *
 * Which streams: the tenant's slots of the map (`tenantSlots`), in the map's own pool (metrics)
 * and in the pools derived from it for spans and log records (`{pool}/traces`, `{pool}/logs`).
 * All three whether or not `INGEST_SIGNALS` enables spans and logs in this deployment, so that
 * enabling a signal later refuses no tenant registered here. The map is the caller's argument,
 * not read from KV: the caller knows it before KV does. `null` says that the tenant has no map
 * of its own, and means the shared pool as viz-ingest is configured with it (`DEFAULT_POOL`),
 * which is where edge sends that tenant's writes.
 *
 * What it answers, within `TENANT_STREAMS_WAIT_MS`:
 *
 *   | Status | Meaning |
 *   |---|---|
 *   | `registered` | every one of the `streams` streams is registered: a write to any of them is not refused for registration |
 *   | `pending` | `registered` of the `streams` streams are, so far. Each shard that was asked goes on by itself; ask again to learn when all are |
 *   | `refused` | nothing was asked of any shard: `unauthorized` (the binding names no allowed caller), `invalid` (the tenant id, or a map edge would not route with, or over `TENANT_STREAMS_MAX_SLOTS` slots for the tenant), `unavailable` (no usable `DEFAULT_POOL`) |
 *
 * A caller reads any other status, and a rejection, as "not registered": a viz-ingest release
 * from before this entrypoint rejects every call, and so does one that is down. No caller may
 * fail its own work for it, because nothing depends on the answer but the first write: a stream
 * nobody registered ahead registers itself when it is first written to, at the cost of that one
 * refusal.
 *
 * Idempotent, at any time and for any tenant: a stream that exists keeps its incarnation and its
 * rows, and one that is registered answers without writing anything. No payload is held.
 *
 * Versions: 1. A new optional argument or field is added only once every ingest release that may
 * run reads it (callee first, contracts/COMPATIBILITY.md §3.3).
 */

/** The named export of the ingest Worker that registers a tenant's streams ahead of its senders. */
export const TENANT_STREAMS_ENTRYPOINT = 'TenantStreams'

/** Callers allowed to register streams: the value of `props.caller` on their binding. */
export const TENANT_STREAMS_CALLERS: readonly string[] = ['viz-control']

/** What a caller's service binding carries in `props`. */
export interface TenantStreamsProps {
  caller: string
}

/** `register` answers within this time (ms), whatever the shards and the ledger do. A caller that waits a second longer than this has waited long enough. */
export const TENANT_STREAMS_WAIT_MS = 4_000

/** The most slots one tenant may have in a map given to `register`: the largest `spread` control accepts. Each is a stream per signal. */
export const TENANT_STREAMS_MAX_SLOTS = 64

/** A pool map as control publishes it in `pool:<tenant>` (shard/src/pool.ts `PoolMap`). */
export interface TenantPool {
  pool: string
  slots: number
  spread: number
  epoch: number
}

export type TenantStreamsRefusal = 'unauthorized' | 'invalid' | 'unavailable'

export type TenantStreamsResult =
  | { v: 1; status: 'registered'; streams: number }
  | { v: 1; status: 'pending'; streams: number; registered: number }
  | { v: 1; status: 'refused'; reason: TenantStreamsRefusal; detail: string }

export interface TenantStreamsRpc {
  /** See above. `pool`: the tenant's own map, or null when it has none (then the deployment's shared pool). */
  register(tenant: string, pool: TenantPool | null): Promise<TenantStreamsResult>
}
