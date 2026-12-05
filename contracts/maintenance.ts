/**
 * A request for one tenant's maintenance run (compaction, retention, physical deletion, the orphan
 * sweep): the body of a message on the maintenance queue (`viz-maint`), consumed by viz-ingest
 * (`stack/src/maintain.ts`, `consumeMaintBatch`). Format `queue.maint`, version 1.
 *
 * Producers:
 *   - viz-ingest's flush consumer, after a flush that ended ok (`wrote: true`);
 *   - viz-ingest's hourly cron, for tenants whose maintenance marker is due;
 *   - viz-control (D89), after it has published a changed `retention:<tenant>` to KV, delayed by
 *     `RETENTION_APPLY_DELAY_S` so the run usually reads the new record, and naming the record's
 *     `revision` (`retentionRevision`). Without it, an idle tenant's shortened retention took
 *     effect only at the expiry date computed with the old policy (up to the old number of days
 *     later), and data past the new retention was served until then. The request is sent from its
 *     own state, not from the KV outbox's in-order drain, so a queue that is down holds back no
 *     other KV publication (review of D89, M-1).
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
  /**
   * The `revision` of the retention record this request was sent for (control, D89; review M-2).
   * `retention:<tenant>` (format `kv.settings` v1) carries `revision`, control's version of the
   * tenant's retention settings, which only grows. A consumer that reads a record with a lower
   * `revision`, or none, has read a copy older than the change: it does not run the tenant on it
   * (a stale shortened record could expire what the current policy keeps; a stale longer one would
   * leave the change waiting for the old due date), and retries the request. After
   * `RETENTION_STALE_MAX_ATTEMPTS` deliveries it gives up waiting: it logs that it did, expires
   * nothing with the copy it read (review of D89, r2-M1: a stale shorter record would delete what
   * the current policy keeps), may run the parts of maintenance that cannot remove live data, and
   * makes the tenant due again within the hour. The revision compared is that of the record the
   * expiry would use, read once (r2-m1). Absent: run on whatever is read.
   */
  retentionRevision?: number
}

export const MAINTENANCE_REQUEST_VERSION = 1

/**
 * How long viz-control delays the maintenance request it sends after publishing a changed
 * retention record. KV makes a write visible at other locations within about 60 s (training
 * knowledge; Cloudflare's KV documentation says "up to 60 seconds or more"); the run reads the
 * record wherever the queue consumer runs. The delay makes a stale read unlikely, not impossible:
 * `retentionRevision` is what tells the run it read an older copy. (A flush's or the cron's run,
 * which names no revision, can still meet a stale record and apply it, as before D89.)
 */
export const RETENTION_APPLY_DELAY_S = 120

/**
 * Deliveries of a request naming `retentionRevision` after which a consumer that still reads an
 * older record gives up waiting for it (see `retentionRevision`). With viz-maint's `max_retries` 5
 * a message is delivered at most 6 times; giving up at the 5th leaves one delivery for a failure
 * of the run itself. With the consumer's backoff (15, 30, 60, 120 s) the 5th delivery comes about
 * 225 s after the first, 345 s after the change.
 */
export const RETENTION_STALE_MAX_ATTEMPTS = 5
