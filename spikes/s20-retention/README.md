# Spike S20: retention and physical deletion on a stage

## Plan, names and worst-case cost (written 2026-12-05 08:58 UTC, before anything was deployed)

**Question.** Does data past its retention stop being returned by PromQL, Tempo and Loki, leave the
Iceberg tables an external reader sees, and get physically deleted from R2 after the publisher
releases it and the grace periods end, for every signal; is nothing still referenced deleted; do
the alarms and queue runs behind it stop by themselves, cost nothing for an idle tenant and stay
under the 30 s CPU limit?

**From where.** The branch `claude/cloudflare-observability-platform-ibaqya-retention` (main
`712bde2` plus D89), both engines built in the worktree from its sources, `node_modules` linked from
the shared checkout where `package.json` and `package-lock.json` match. Deployed with
`deploy/deploy.sh --stage s20` (`VIZ_SKIP_NPM_CI=1`, `VIZ_WASM_PREBUILT=1`, `VIZ_WITHOUT_APP=1`,
`VIZ_OAUTH_WITHOUT_RATE_LIMITS=1`) and these stage variables (`VIZ_STAGE_VARS`):

| Worker | Variable | Value | Why |
|---|---|---|---|
| viz-s20-ingest | `INGEST_SIGNALS` | `traces,logs` | spans and logs are written |
| viz-s20-ingest | `INGEST_LIMITS` | accept window 4 days back for samples, spans and records | so data can be **back-dated** three days (the honest way to have data older than the 1-day minimum retention without waiting days: the deployment's own accept-window knob, `edge/src/limits.ts`; production accepts 1 h of samples and 24 h of spans and records) |
| viz-s20-ingest | `MAINTENANCE` | `deleteGraceMs` 120 s, `orphanGraceMs` 300 s, `orphanEveryMs` 60 s, `publicationRecheckMs` 300 s | the janitor's graces, shortened from 1 h, 24 h, a day and 6 h so a run is seen within the stage's life (`stack/src/index.ts`, the variable exists for this) |
| viz-s20-query | `QUERY_SIGNALS` | `traces,logs` | Tempo and Loki answer |

and the publisher's own settings, set once over its existing `configure` RPC through the probe
Worker: `snapshotWindowMs` 240 s (24 h), `deleteGraceMs` 180 s (1 h), `orphanGraceMs` 180 s (1 h).
Retention itself is **not** shortened below what control allows: the tenant starts on the default
(30 days) and is shortened through control to its minimum, 1 day, for every signal.

**Exact names.** Only `viz-s20-*`: the stage's Workers (`viz-s20-publisher`, `-ingest`, `-control`,
`-query`, `-ruler`, `-mcp`, `-gateway`; only the gateway on workers.dev, no route, no custom domain),
their Durable Object namespaces, `viz-s20-lake`, `viz-s20-config`, the four `viz-s20-*` queues, and the
probe Worker `viz-s20-probe` (`probe.mjs`: bindings to the stage's Publisher and Ledger classes by
`script_name` and a producer of `viz-s20-maint`; no storage, no alarm, no cron, a deadline). Tenant
`s20-ret`. Secrets: viz-s20-gateway's `VIZ_BOOTSTRAP` (deleted by `bootstrap.mjs`), viz-s20-control's
generated `OAUTH_CLIENT_KEY`, viz-s20-probe's `PROBE_KEY`: generated here, in 0600 files in the
scratch area, set on wrangler's stdin, never printed, removed at the end. Stage `s19` (another
builder's) is not touched. Inventory of the account before and after
(`spikes/s11-large-ledger/inventory.mjs`).

**Expiry.** `VIZ_STAGE_EXPIRES_AT` and the probe's `DEADLINE`: 2026-12-05T13:00:00Z (the ruler and
the ingest cron stop by themselves then; the probe refuses everything after it). *Correction, written
after deploying:* `VIZ_STAGE_EXPIRES_AT` stops only the ruler (`deploy/deploy.sh`); viz-s20-ingest's
hourly cron runs until the stage is deleted. It costs one invocation an hour that finds nothing due
(S10's finding that a stage's timers outlive its expiry still stands); the stage was deleted at the
end of the measurement, well before the expiry. The stage is deleted
when the measurements are done, before then (`deploy/resources.mjs destroy --stage s20`, then
`driver.mjs probe-down`).

**Worst-case cost, modelled** (Workers Paid list prices as S10 read them, ignoring the included
allowances): a few hundred requests, a handful of flushes, maintenance runs and publishes, over at
most four hours:

| Item | Bound | US$ |
|---|---|---|
| Worker requests | 20,000 | 0.01 |
| Worker CPU | 500,000 CPU-ms | 0.01 |
| Durable Object requests | 50,000 | 0.01 |
| Durable Object duration | 10,000 GB-s | 0.13 |
| SQLite rows written / read | 100,000 / 1 M | 0.10 / < 0.01 |
| R2 class A / class B | 10,000 / 20,000 | 0.05 / 0.01 |
| R2 storage | under 100 MB for 4 h | < 0.01 |
| Queue operations | 10,000 | < 0.01 |
| KV reads / writes | 20,000 / 2,000 | 0.01 / 0.01 |
| **Total** | | **under US$0.40 worst case** |

**Delete.** `resources.mjs destroy --stage s20` (its leftover check must find nothing named
`viz-s20-`), `driver.mjs probe-down`, the inventory difference must be exactly nothing, then the keys
and the generated stage config removed from the scratch area.

## Files

| File | What it is |
|---|---|
| `probe.mjs` | The probe Worker: the publisher's `configure`, `status`, `safeToDelete`, `verify`; the ledger's `plan`, watermarks and tombstones for one tenant; a maintenance request on `viz-s20-maint`. A `PROBE_KEY` header, a deadline, no storage or timer |
| `driver.mjs` | Puts the probe up and down; writes a batch of metrics (Remote Write), spans (OTLP JSON) and logs (OTLP JSON) dated now or `--days-back` days ago; queries it through the gateway with PromQL, Tempo (by id and search) and Loki; changes retention through control (`--confirm`, `--dry-run`); lists, writes and copies the bucket. `VIZ_TREE`, `STATE`, `SPIKE_TENANT` |
| `readback.py` | The independent reader: PyIceberg 0.12.0 plans every retained snapshot of the five tables from a copy of the bucket, DuckDB 2.0.0 counts the current snapshot's rows from the Parquet files; any file a retained snapshot names that is not in R2 is a failure. `pip`-installed at test time, never committed; run with `python3 -I` |

Tools reused: `spikes/s11-large-ledger/inventory.mjs` (the account's inventory),
`spikes/s10-signals-trial/analytics.mjs` (usage) and `tails.mjs` (per-invocation CPU from
`wrangler tail`).

## Results (2026-12-05; every time UTC; measured on Cloudflare unless marked)

**Deployed.** 08:57 from `a8cd6a5` (stack's per-signal due time, D89 (1), included; control's
request not yet written), and again at 09:20 from `79330ec` (control's request after a retention
change, D89 (2)), each with the variables above; the probe Worker after the first deploy. Tenants `s20-ret`
(the whole cycle, with the bug found and worked around by hand) and `s20-idle` (the fix, nothing
triggered by hand). `wrangler tail` on viz-s20-ingest and viz-s20-publisher throughout.

**Back-dating.** Each batch writes the same shape twice: "old", timestamps three days back
(2026-12-02), accepted because the stage's accept window is four days, and "new", timestamps a
minute back. Per batch and age: 9 samples of 3 series, one trace of 3 spans, 3 log lines. Retention
starts at the default (30 days) and is shortened through control to its minimum, one day, for
every signal: 2026-12-02 is then past retention and 2026-12-05 is not. The minimum was not lowered.

### s20-ret: the whole cycle

| Time | What | Evidence (`STATE/results/`) |
|---|---|---|
| 08:58 | Batch r1 written. Both ages answered: PromQL 9 samples, Tempo trace by id 3 spans, Tempo search 1 trace, Loki 3 lines (from the shard tails) | `query-r1-*-08-58-*` |
| 09:08 | Flushed; the closed day 2026-12-02 merged to level 2 at once (5 files: samples, series, spans, trace_index, logs) | tail |
| 09:10:21–26 | Publisher commit v1 of each table | readback 1: every table has rows of 2026-12-02 and 2026-12-05, PyIceberg and DuckDB agree, 0 failures (`readback-1-before.json`) |
| 09:11:34–36 | Orphans written on purpose: a flush-file-shaped object under metric_samples and one under logs (stream ids the ledger never admitted), a stray `s20-stray.txt` under logs, and `s20-orphan-m0.avro` in the logs table's metadata | `r2list-…09-17-55` |
| 09:11:40 | PUT retention `{1,1,1}` without confirmation: **422 `confirmation-required`**, `shortened: [metric_samples_days, log_days, trace_days]`, "30 → 1" for each | `retention-…09-11-40` |
| 09:11:41 | The same with `dryRun`: 200, `dryRun: true`, nothing stored | `retention-…09-11-41` |
| 09:11:47 | With `confirmShorter`: 200, `kv: "published"` | `retention-…09-11-47` |
| 09:11:49, 09:12:57 | **Old data still answered** by all four queries: nothing ran the tenant (the bug D89 (2) fixes) | `query-r1-old-…09-11-49`, `…09-12-57` |
| 09:12:57 | A maintenance request sent by hand through the probe. The run: `expired 5, waiting 10 (for publication 5)` | tail |
| 09:13:08 | Old: PromQL 0 samples, Tempo by id **404** "trace not found", search 0 traces, Loki 0 lines. New: all present | `query-r1-*-09-13-*` |
| 09:13:22–28 | Commit v2 | readback 2: the current snapshot of every table holds only 2026-12-05 rows; the retained snapshot v1 still names the five 2026-12-02 files, all still in R2 (0 missing) (`readback-2-expired.json`) |
| 09:18 | Run: `deleted 5` (the level-0 inputs of the 09:08 merge, never published), `waiting 5 (for publication 5)`: the five expired files held, v1 names them. `orphans deleted 2`: both flush-file orphans gone (orphan grace 300 s). `s20-stray.txt` kept (a name the janitor does not know is never deleted) | tail; `r2list-…09-18-13` |
| by 09:18:29 | `s20-orphan-m0.avro` gone from the logs table's metadata. The publisher's sweep, grace 180 s; most likely its alarm at 09:16:30, three minutes after the 09:13:22 commit's sweep first saw it. The sweep's own log line was not captured; the listing is the evidence | `r2list-…09-18-29` |
| 09:18:21 | Batch r2 (new only), to make a later commit; flushed 09:28; committed about 09:30, which expired v1 (older than the 4-minute window, two newer snapshots kept) | tail |
| 09:45:52 | `safeToDelete(s20-ret)` releases the five 2026-12-02 files (and four merged level-0 inputs of 2026-12-05) | `safeToDelete-ret-0947.json`, `r2list-…09-45-52` (the five still in R2) |
| 09:47:48 | Readback 3: no retained snapshot names any s20-ret file of 2026-12-02; 0 missing | `readback-3-released.json` |
| 10:07:43 | **The hourly cron, nothing by hand**: the marker (due 09:30:29) was listed and the run (one `viz-s20-maint` invocation for both tenants, CPU 14 ms, wall 3,027 ms) `deleted 9, waiting 0`; next due 2026-12-06T02:00 | tail |
| 10:08:30 | **No s20-ret object of 2026-12-02 left in R2**; `s20-stray.txt` still there | `r2list-…10-08-30` |
| 10:09 | Readback 4: every file a retained snapshot names is in R2 (0 missing); the current snapshot holds 2026-12-05 rows only | `readback-4-ret-deleted.json` |

### s20-idle: a retention change applied by itself (D89 (2)), and a file still referenced kept

| Time | What | Evidence (`state-idle/results/` unless marked) |
|---|---|---|
| 09:20:56 | Batch i1, both ages; flushed and merged 09:31 (the 2026-12-02 files at level 2), committed (v4) about 09:33:12 | tail |
| 09:33:13 | Old answered: PromQL 9 samples, Tempo 3 spans, search 1, Loki 3 lines | `query-i1-old-…09-33-13` |
| 09:33:17 | PUT retention `{1,1,1}` confirmed, through control from `79330ec`. **No request by hand from here on** | `retention-…09-33-17` |
| 09:35:21.8 | A `viz-s20-maint` queue invocation (CPU 13 ms, wall 1,976 ms), 124 s after the PUT: `expired 5, waiting 14 (for publication 9)`. Attributed to control's request by its timing (120 s plus the batch timeout): the tail does not show the message, but no flush ran between 09:31:03 and 10:19 and the cron runs at minute 7 | tail |
| about 09:36:32 | Commit v5: the idle tenant's 2026-12-02 files out of the current snapshot | readback 3 (`state/results/`) |
| 09:45:22 | Old: PromQL 0, Tempo by id 404, search 0, Loki 0. New (09:45:25): 9 samples, 3 spans, 1 trace, 3 lines | `query-i1-*-09-45-*` |
| 09:45:52 | **A file still referenced is not released**: `safeToDelete(s20-idle)` lists nine level-0 merge inputs and **none** of the five 2026-12-02 level-2 files, which v4, a retained snapshot, still names | `state/results/safeToDelete-idle-0947.json`, readback 3 |
| 10:07:43 | The same cron's run: `deleted 9` (the released inputs), **`waiting 5 (for publication 5)`** | tail |
| 10:08:30 | The five files are still in R2 | `state/results/r2list-…10-08-30` |
| 10:09 | Readback 4: v4 names them, 0 missing | `state/results/readback-4-ret-deleted.json` |
| 10:09:18 | Batch i2 (new only), to make a later commit; flushed 10:19:19; commit v6 at 10:21:25, which expired v4 (two newer snapshots kept, v4 older than the window) | tail |
| 10:25:00 | `safeToDelete(s20-idle)` now releases the five 2026-12-02 files (publisher grace 180 s after v6) | `state/results/safeToDelete-idle-1025.json` |
| 10:25:03 | A maintenance request by hand (the marker was due 10:12:44; the cron would have run it at 11:07): `deleted 9, waiting 0`; next due 2026-12-06T02:00 | tail |
| 10:25:14 | **No object of 2026-12-02 left in R2 for either tenant**; only `s20-stray.txt` of the orphans | `state/results/r2list-…10-25-14` |
| 10:26 | Readback 5: v5 and v6 retained, neither names a file of 2026-12-02, every file they name is in R2, PyIceberg and DuckDB agree (36 samples, 12 series rows, 12 spans, 4 trace_index rows, 12 log lines, all 2026-12-05) | `state/results/readback-5-idle-deleted.json` |

### Alarms, queue runs, idle cost and CPU

- **Ledger alarms off.** At 10:26, after both tenants' last runs, both Ledgers' `logStatus` gave
  `alarmAt: null`, nothing pending (`watermarks-*-1026.json`). The publisher's last alarms ran at
  10:27:11 and 10:27:27 (the sweep after the last commit), then none (tail).
- **The idle window, 10:28 to 11:10, read per minute from the analytics API** (measured on
  Cloudflare, `analytics-idle-by-minute.json`). viz-s20-ingest ran once, the hourly cron at 11:07
  (3.4 ms CPU). That cron called `pendingTenants` on 4 Shard objects: each shard keeps a
  `flush-pending:` marker in KV from its first seal until the cron's sweep finds it empty, so the
  first cron after activity wakes the shards that sealed. There were no queue messages, no Ledger
  or Publisher invocation and no R2 operation. After that cron the stage's KV held no
  `flush-pending:` key, and both `maint:` markers were due 2026-12-06T02:00 with `sweep: false`
  (`kv-keys-1111.json`). The next cron would therefore have made one KV list and woken nothing: this
  is inferred from the code and that KV state, not observed (the stage was deleted before 12:07).
  The other activity in the window was the stage's ruler, its own 15-minute cron with 16
  `RulerIndex` calls each, unrelated to retention; it stops at the stage's expiry.
- **CPU** (measured on Cloudflare, 08:50 to 11:10). The longest Worker invocation was 98.7 ms (a
  viz-s20-ingest maintenance batch); the longest Durable Object invocation in the tails was 51 ms (a
  publisher alarm that committed). The analytics API counted 0 `exceededCpuErrors` and 0
  `exceededMemoryErrors` in every namespace. All of it is far under 30 s, but the data were tiny:
  this says nothing about a purge of thousands of keys.
- **Not explained.** The analytics API counted two publisher alarms and two ledger alarms ending
  `clientDisconnected`. The publisher's two show in its tail as `canceled` (0 ms CPU, about 70 ms
  wall) at 09:13:30 and 09:36:43, 7 s after a commit's alarm. The ledger's times were not read. In
  each case the next alarm ran normally and no result was missing. This was not investigated.

### What was verified only locally, and what had never run on Cloudflare

Before S20 (from the components' READMEs): retention of spans and logs, control's confirmation of a
shortening, the release of a removed file after the snapshot naming it expires, the physical
deletion behind it, the janitor's orphan sweep and the publisher's metadata sweep had run only in
local workerd. On Cloudflare only Trial 3 had touched it: the gate held 8 objects with the snapshot
naming them retained, and their release was not waited for. S20 ran all of these on Cloudflare,
for metrics, spans with trace_index, and logs.

Still only local after S20:

- **The per-signal due time at a midnight** (D89 (1)): an idle tenant reaching the midnight at which
  its oldest span or log day passes retention needs days; `stack/test/retention-due.test.ts` only.
- **A purge of thousands of keys** (`janitor/README.md`: 5.5 s per 1,000, modelled).
- **A refused or unreadable retention field** (the ledger's refusal, a malformed record): local tests.
- **A cell with no later commit**: the files its newest commit removed are kept until one comes
  (`stack/README.md`, "Not implemented"); S20 made the later commit with a write.
- **Rollup tiers**: not built at all, so there is nothing to verify (`metric_5m_days`,
  `metric_1h_days` stored by control and read by nothing; DESIGN §5.1).

### Cost and deletion

**Usage, measured on Cloudflare** (analytics API, window 2026-12-05 08:50 to 11:10 UTC, read at
11:10:04; `analytics-total.json`): 190 Worker requests, 1,907 CPU-ms; 956 Durable Object requests,
18.0 GB-s; SQLite 14,994 rows read and 2,726 written; R2 418 class A and 843 class B operations;
121 queue operations; KV 106 reads and 61 writes, deletes and lists. **At list prices, ignoring
the included allowances: US$0.0058**, against the US$0.40 worst case stated before deploying. The
largest items were SQLite rows written (US$0.0027) and R2 class A (US$0.0019). The destroy itself
(11:11 to 11:12) is outside the window.

**Deleted** at 11:11 to 11:12. The first `deploy/resources.mjs destroy --stage s20` deleted the
Workers and two queues, then stopped: `viz-s20-maint` was still bound by the probe Worker. After
`driver.mjs probe-down` (deleted, no longer listed), a second `destroy` removed `viz-s20-maint`, its
dead-letter queue, `viz-s20-config` and `viz-s20-lake` (121 objects, `s20-stray.txt` among them), and
freed the 6 rate-limit ids. Its leftover check found nothing named `viz-s20-`.

**Inventory** (`inventory.mjs`, names only). Before, 08:55: 35 Workers, 8 buckets, 9 KV namespaces,
8 queues, 36 Durable Object namespaces, 14 custom domains. After, 11:12: the same, except
`viz-s19-load-client` (a Worker and its Durable Object namespace), which stage s19, another
builder's, created during this window; it was not touched. No `viz-s20-` name is left.
`deploy/resources.json` is back as committed. The `wrangler tail` processes were stopped before the
destroy. The keys, the probe key, the generated stage config and the bucket copies were removed from
the scratch area.
