/**
 * A request for one tenant's maintenance run (compaction, retention, physical deletion, the orphan
 * sweep): the body of a message on the maintenance queue (`viz-maint`), consumed by viz-ingest
 * (`stack/src/maintain.ts`, `consumeMaintBatch`). Format `queue.maint`, version 1.
 *
 * Producers:
 *   - viz-ingest's flush consumer, after a flush that ended ok (`wrote: true`);
 *   - viz-ingest's hourly cron, for tenants whose maintenance marker is due;
 *   - viz-control (D89), after it has published a changed `retention:<tenant>` to KV, delayed by
 *     `RETENTION_APPLY_DELAY_S` so the run reads the new record. Without it, an idle tenant's
 *     shortened retention took effect only at the expiry date computed with the old policy (up to
 *     the old number of days later), and data past the new retention was served until then.
 *
 * Conventions: `v` absent means 1. A consumer that meets another `v` retries the message and
 * never runs it on a guess (contracts/COMPATIBILITY.md §3.2). A message is a request, not a
 * command: running it twice, or late, is harmless (every maintenance job is idempotent and reads
 * what is due from the ledger and KV). The tenant id matches `TENANT_ID` (contracts/ledger.ts);
 * anything else is dead-lettered.
 */
export interface MaintenanceRequest {
  v?: number
  tenant: string
  /** Objects may have been written since the last orphan sweep (a flush ran): the sweep is needed again. */
  wrote?: boolean
}

export const MAINTENANCE_REQUEST_VERSION = 1

/**
 * How long viz-control delays the maintenance request it sends after publishing a changed
 * retention record. KV makes a write visible at other locations within about 60 s (training
 * knowledge; Cloudflare's KV documentation says "up to 60 seconds or more"); the run reads the
 * record wherever the queue consumer runs. A run that still reads the old record applies the old
 * policy, as any run just before the change would have (a flush's or the cron's run can meet the
 * same stale read; the delay makes this one unlikely to), and its marker says when it looks again.
 */
export const RETENTION_APPLY_DELAY_S = 120
