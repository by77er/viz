# Spike S18: the write side of traces and logs at realistic ingest (D82)

## Status (2026-12-05)

- **Paused 2026-11-28** (18:45 UTC, the owner out of budget) after the code, the tests, the local
  profile, D82, the documentation and this stage run; **resumed 2026-12-04**.
- **Measured on Cloudflare:** this stage run (results below; commit `b34ca10`). No stage is left
  (destroyed 18:30 UTC 2026-11-28, inventory unchanged). Not re-run on 2026-12-04: the branch already
  stood on main's head (#10, #11's D77, #12), so merging main changed nothing, and the one change to
  behaviour since (a tenant's reclaim goes on to every tenant's when its own leaves it refused for the
  shard's budget) needs a second tenant's recorded payloads on the same shard: S18 had one tenant
  writing spans and logs, whose own reclaim already gave up every recorded payload there.
- **Done on 2026-12-04:** D77 checked with D82 (tests in `shard/test/reclaim.test.ts` and
  `edge/test/atomic.test.ts`); the mutant run, 26 of 26 killed after one test added for the one
  survivor (C4; tables in the shard, flush and compact READMEs); every affected suite and the stack's
  gateway suite re-run (the pull request's body says with what results).
- **Reviewed 2026-12-05** (`design/reviews/d82-signals-write.md`, approve with changes). For its M-3 a
  second stage run compacted a closed day (results below); the stage was deleted the same morning
  (02:39 UTC, inventory unchanged). No stage is left.
- **Re-checked 2026-12-05** (`design/reviews/d82-signals-write-r2.md`, approve with changes). For its
  N-1 a third stage run measured the 5 s floor against none (results below): about 11–14 % fewer
  spans/s and 1.25–2.5 times the 429s with the floor. The stage was deleted the same morning
  (inventory below). No stage is left.
- **Left:** queries under write pressure (the review's M-1 experiment, the read side of the floor's
  trade); the rows price on Cloudflare; logs merges on Cloudflare (open or closed day).

S10 (`spikes/s10-signals-trial/`) measured on Cloudflare that a tenant's trace buffer filled at about
2.5 requests a second of 8,200 spans, then refused everything for about 33 s; that flush messages
waited 7 to 58 s in the queue; and that a closed-day compaction run was killed at the 30 s CPU limit.
D82 (`design/DECISIONS.md`) changes the shard (recorded payloads no longer hold a tenant's room),
flush (a pipeline, a wait for the ledger's log, concurrent runs under one R2 limit) and compaction
(merges priced in CPU before they start, runs and batches bounded by a CPU budget). This spike runs
S10's load shapes against a stage with D82 and reads the same figures.

## Plan, names and worst-case cost (written before anything was deployed)

**From where.** The branch's worktree in the scratch area at the commit that adds this README,
`node_modules` linked from the shared tree where `package.json` and `package-lock.json` match. No Rust
build: `engine/` does not differ from `main` (`git diff --stat origin/main -- engine` is empty), so
the engines built for main's sources are copied in (`VIZ_WASM_PREBUILT=1`). Deployed with
`deploy/deploy.sh --stage s18` (`VIZ_SKIP_NPM_CI=1`, `VIZ_WASM_PREBUILT=1`, `VIZ_STAGE_VARS` with
`INGEST_SIGNALS=traces,logs` for viz-ingest and `QUERY_SIGNALS=traces,logs` for viz-query), so only
this worktree's `deploy/resources.json` is written (not committed).

**Exact names.** Only `viz-s18-*`: the stage's Workers (`viz-s18-publisher`, `-ingest`, `-control`,
`-query`, `-ruler`, `-mcp`, `-gateway`; only the gateway on workers.dev, no route, no custom domain,
`vis.bitcru.sh` and `viz.bitcru.sh` untouched), their Durable Object namespaces, `viz-s18-lake`,
`viz-s18-config`, the four `viz-s18-*` queues, the rate-limit ids the deploy allocates, and the load
Worker `viz-s18-load-client` (S10's `load/worker.mjs`, deployed by S10's `driver.mjs` with
`SPIKE_STAGE=s18`: a service binding to `viz-s18-gateway`, a Durable Object class `Client`, one object
per client). Tenant `s18-load`. Secrets: viz-s18-control's generated `OAUTH_CLIENT_KEY`,
viz-s18-gateway's `VIZ_BOOTSTRAP` (deleted by `bootstrap.mjs`), viz-s18-load-client's `LOAD_KEY` and
`TENANT_KEYS`: generated here, in 0600 files in the scratch area, set on wrangler's stdin, never
printed, shredded at the end. Inventory of the account before and after
(`spikes/s11-large-ledger/inventory.mjs`).

**Expiry.** `--expires` (`VIZ_STAGE_EXPIRES_AT`, and the load Worker's `DEADLINE`) at most 3 hours
after the deploy. The load Worker has no alarm or cron and refuses every request after its deadline;
the ruler stops at it; the stage is deleted at the end of the run (S10's lesson: `--expires` stops the
ruler, not the stage, so deletion is the stop).

**Load** (from inside Cloudflare, one client Durable Object each, closed loop, a 429 or 503 retried
with the same body after its `Retry-After`, at most 8 attempts, every span new: `--uniq`):

1. S10's run-1 shape: 4 clients × 12 requests of 8,200 items, OTLP traces protobuf, then OTLP logs
   protobuf, then Loki protobuf.
2. S10's paced shape: 4 clients × 15 requests of 8,200 spans, 1 s between a client's requests.
3. Sustained: 4 clients × 40 requests of 8,200 spans, closed loop (about 330,000 spans).

**What is read, and what would count.**
- Sustained spans/s per tenant before the buffer fills: accepted spans over the window, attempts
  answered 429 (S10 run 1: 132 of 165 attempts 429; paced: 99 of 149; S15, main with D77, run 1: 138
  of 171). D82 counts if the paced shape and the sustained shape are accepted without a final refusal.
- Queue lag of `viz-s18-flush` (analytics, `lagTime`; S10: 7–58 s).
- Compaction: every maintenance invocation's CPU (tail and analytics), none `exceededResources`, and
  its modelled CPU from the run's log line, to calibrate `CPU_MS_PER_MIB`.
- Flush invocations: wall and CPU (tail), isolate memory (analytics).

**Worst-case cost, modelled** (Workers Paid list prices as S10 read them, ignoring the included
allowances): at most 600 ingest requests with retries (about 3,000 attempts), 100 queries, and the
stage's own flush, compaction and publication:

| Item | Bound | US$ |
|---|---|---|
| Worker requests | 50,000 | 0.02 |
| Worker CPU | 3 M CPU-ms (3,000 ingest attempts at 0.5 s, flush and compaction 1.5 M) | 0.06 |
| Durable Object requests | 200,000 | 0.03 |
| Durable Object duration | 40,000 GB-s | 0.50 |
| SQLite rows written / read | 200,000 / 10 M | 0.20 / 0.01 |
| R2 class A / class B | 20,000 / 50,000 | 0.09 / 0.02 |
| R2 storage | 3 GB for 3 h | < 0.01 |
| Queue operations | 30,000 | 0.01 |
| KV reads / writes | 50,000 / 5,000 | 0.03 / 0.03 |
| **Total** | | **under US$1.10 worst case**; S15's similar run cost US$0.009 |

**Delete.** `driver.mjs load-down`, `deploy/resources.mjs destroy --stage s18` (its leftover check must
find nothing named `viz-s18-`), the inventory difference must be exactly nothing, then the keys, tails
and state shredded or removed from the scratch area.

## Stage run: results (measured on Cloudflare, 2026-11-28)

**What ran.** Commit `b34ca10` (this branch: D82's shard, flush and compaction changes, before the
documentation) deployed as stage `s18` at 18:02 UTC (`deploy.sh` refused a first run for the fresh
stage's five unacknowledged Durable Object migrations, as designed; the second, with
`VIZ_ACK_MIGRATIONS`, exit 0 in 73 s, smoke `/healthz` healthy), `--expires 2026-11-28T20:45:00Z`.
Engines: main's prebuilt `viz_engine.wasm` (sha256 `df0ed8117e6123c2…`) and `viz_query.wasm`.
Tenant `s18-load` bootstrapped (default pool, 2 slots per signal); `viz-s18-load-client` with up to 8
client objects. `wrangler tail viz-s18-ingest --format json` throughout (a sample: the tail drops
events under load). Windows (UTC, `phases.jsonl`): run 1 traces 18:03:52–18:04:06, logs
18:05:16–18:05:25, Loki 18:06:35–18:06:43; paced 18:06:51–18:07:19; sustained 18:07:19–18:08:14; wide
(8 clients × 30) 18:08:22–18:09:30.

**Accepted and refused** (client; closed loop unless paced; a 429 or 503 retried with the same body
after its `Retry-After`, at most 8 attempts; every span new):

| Shape | Requests | Accepted | Attempts: 2xx, 429, other | Spans accepted, window | Ack ms p50 / p90 / p99 | Before (S10 run 1 / paced on its stage; S15 on main with D77, today) |
|---|---|---|---|---|---|---|
| run 1, traces protobuf, 4 × 12 | 48 | 47 | 47, 2, **1 × 502** | 385,400 in 13.9 s (27,700/s) | 942 / 1,297 / 1,877 | S10: 33 of 48, 132 of 165 attempts 429; S15: 33 of 48, 138 of 171 |
| run 1, logs protobuf | 48 | 48 | 48, 0, 0 | 393,600 | 543 / 911 / 1,123 | S10: 40 of 48, 69 of 109; S15: 40 of 48, 64 of 104 |
| run 1, Loki protobuf | 48 | 48 | 48, 0, 0 | 393,600 | 468 / 755 / 866 | S10, S15: 48 of 48 |
| paced, traces, 4 × 15, 1 s apart | 60 | **60** | 60, **0**, 0 | 492,000 in 27.9 s | 715 / 1,127 / 1,576 | S10: 50 of 60, 99 of 149 attempts 429 |
| sustained, traces, 4 × 40 | 160 | **160** | 160, **0**, 0 | **1,312,000 in 55.5 s: 23,600 spans/s** | 1,089 / 1,589 / 1,839 | not run before (S10's buffer filled within 5.4 s) |
| wide, traces, 8 × 30 | 240 | **240** | 240, 5, 0 | **1,968,000 in 68.2 s: 28,800 spans/s** | 1,562 / 2,529 / 2,956 | not run before |

- **Measured before the floor.** These figures are of `b34ca10`, before the shard's 5 s floor
  (`reclaimMinAgeMs`) and its priced reclaim; they are not the code being merged. With the floor, the
  same tenant sustained 21,200–25,800 spans/s at 4 × 40 with 26–29 % of attempts 429, and about
  25,000 at 8 × 30 with 55 % (the third run, below).
- **Sustained spans/s per tenant before the buffer fills: about 29,000** (8 clients; two span shards,
  the default pool's 2 slots): the first 429s appear there (5 of 245 attempts, all accepted on retry).
  With 4 clients (23,600/s) none; the clients' closed loop, not the stage, was the limit there. S10's
  stage filled at about 2.5 requests/s (20,000 spans/s) and stayed refusing for about 33 s; here no
  request of the paced, sustained or wide shapes was finally refused.
- **The one 502** ("ingest did not answer; retry", run 1 traces, from the gateway) is not a refusal
  of the shard: the driver does not retry a 502, so it counts as finally refused. Its cause was not
  found in the tail sample (every sampled ingest invocation ended `ok`); analytics show 0 errors for
  the window's fetch invocations as counted (under the load clients' namespace). Not reproduced in the
  four later shapes (520 requests).

**Flush** (tail, viz-s18-ingest's `queue viz-s18-flush`, n = 110 sampled): **wall p50 2.8 s, p90 4.5 s,
max 4.9 s** (S10: p90 1.3–7 s, max 16.6 s); CPU p50 518 ms, max 2,073 ms (S10: max 2,169). **Queue lag**
of viz-s18-flush (analytics, `lagTime`, per minute): **2.8–6.3 s**, average 4.2 s over the window, no
retries (S10: 7–58 s). `addUnit` wall p50 33 ms; `loggedWatermarks` p50 83 ms, 101 calls (the wait for
the log); `recorded` p50 73 ms.

**Compaction** (tail, `queue viz-s18-maint`, n = 136 sampled, 18:04–18:20): **none killed, no
`exceededResources`** (analytics: 0 errors for 242 queue invocations); **CPU p50 6.1 s, p90 10.6 s,
max 15.7 s** (S10: runs of 8 merges at 21.0 and 28.4 s, one killed at 32 s). From each invocation's log
line (`maintenance …: merged n (modelled CPU m ms, input b bytes)`), 131 invocations that merged:
actual CPU over modelled **0.45–0.59 for most, 0.21–0.22 for two, 0.98–0.99 for three** (14.7, 10.9
and 10.85 s of CPU against about 15 and 11 s modelled); actual CPU per MiB of input mostly 335–420 ms
(spans), with outliers at 700–2,000 ms. So `CPU_MS_PER_MIB` (700 for spans and logs) is about twice the
typical cost and about right for the worst; the 15 s batch budget kept every invocation at or under
15.7 s, against the 30 s limit. Most runs ended `more` (each spent its budget) and the backlog of the
run was worked off by 18:20, about 10 minutes after the last request. Several invocations ran the same
tenant at once and did the same merges (identical modelled figures at 18:08:47–51), the later ones
answered `conflict` (D30): CPU spent, nothing wrong; see D82, "Cost". Queue invocations' isolate memory
(analytics, as reported): p50 76.5 MB, p99 147.0 MB, **max 149.6 MB**, above the documented 128 MB
without an `exceededMemory` error, as S10 saw (158.1 MiB); WASM memory max 65.9 MB. Not explained here;
flush and maintenance share the `queue` event type in analytics, so which it was is not known.

**R2** (analytics): PutObject p50 287 ms, p90 370, p99 742 (n = 1,639); GetObject p50 187, p99 542
(n = 2,471).

**Cost** (analytics API, list prices as S10 read them, ignoring allowances; measured on Cloudflare),
window 18:01–18:22 UTC, read 18:21: 1,546 Worker invocations as counted, 1,152 s of Worker CPU (most of
it compaction), 9,308 Durable Object requests, 119.7 GB-s, 27,808 SQLite rows written, 601,783 read, R2
2,408 class A and 3,121 class B, 3,082 queue operations: **US$0.068**, against the stated worst case of
US$1.10. No bill was read.

**Deleted** (18:21:59–18:30:29 UTC): `driver.mjs load-down` (viz-s18-load-client and its namespace;
"still listed: false"), `resources.mjs destroy --stage s18` (exit 0): the four queue consumers, the
seven Workers, the four queues, `viz-s18-config`, `viz-s18-lake` (1,603 objects), the six rate-limit ids
freed; its leftover check found nothing named `viz-s18-`. **Inventory** after (18:31) against before
(18:01): Workers 28 → 28, R2 buckets 7 → 7, KV namespaces 8 → 8, queues 4 → 4, Durable Object
namespaces 28 → 28, custom domains 14 → 14, nothing added or removed. The keys were shredded; the
generated stage config (it names the account's workers.dev subdomain) deleted; the tail and the
analytics reads are kept in the scratch area only.

**Not done here.** A same-day run of main on a stage of its own (the "before" figures are S10's and
S15's stages, S15 today, same driver and shapes); a closed-day compaction (the stage lived 30
minutes; its merges were open-hour level-1 merges, which are what S10's 8-merge runs were too); reads
of what was stored (the suites check that; the D62 caps refuse trace queries at this volume anyway,
S10); a multi-tenant load (fair share between tenants reclaiming each other's recorded payloads).

## Second run: a closed-day compaction (review of D82, M-3; planned 2026-12-05, before deploying)

The review found that the case D82 cites as fixed, S10's closed-day maintenance run killed at the
30 s CPU limit, was never run (the first stage lived 30 minutes, inside one UTC day). This run makes
a day close on a stage and reads the CPU of its closed-day merges against their modelled price.

**How a day is made to close.** Spans are accepted up to 24 h back (`edge/src/limits.ts`). The stage
is deployed with `MAINTENANCE={"compaction":{"closeAfterMs":108000000}}` on viz-s18-ingest (a day
closes 30 h after it ends, so 2026-12-04 is open), spans are written with start times in three hours of
2026-12-04 (20:10, 21:10 and 22:10 UTC, about 100 requests of 8,200 spans each), and the open-day
level-1 merges run as they would on a live day. Then the stage is deployed again without the variable
(the default, a day closes 2 h after it ends: 2026-12-04 is closed), one more request is written to
that day so a flush asks for maintenance, and the closed-day merges (level 1 to level 2, per hour)
run. Read: every maintenance invocation's CPU (tail and analytics), `exceededResources`, and its log
line, which now carries the input bytes and rows of every merge that ran (conflicts included) and the
levels written.

**From where.** This worktree at the commit that adds this section (D82 with the review's fixes to the
shard, flush and the batch's CPU accounting); main's prebuilt engines as before (`engine/` unchanged).
`deploy/deploy.sh --stage s18` (`VIZ_SKIP_NPM_CI=1`, `VIZ_WASM_PREBUILT=1`, `VIZ_STAGE_VARS`:
viz-ingest `INGEST_SIGNALS=traces,logs` and the `MAINTENANCE` above). The load Worker as before
(`SPIKE_STAGE=s18`), whose `traces` generator now takes `params.t0Ms`.

**Names, secrets, delete.** As the first run: only `viz-s18-*`, workers.dev only, tenant `s18-load`,
keys generated into 0600 files in the scratch area and set on stdin, inventory before and after, and
deleted with `driver.mjs load-down` and `resources.mjs destroy --stage s18` when the reading is done.
**Expiry:** `--expires` and the load Worker's deadline at most 3 hours after the deploy; the stage is
deleted at the end of the run whatever happens.

**Worst-case cost, modelled** (list prices, allowances ignored): the first run's bound, US$1.10, holds:
about 310 requests of traces with retries (against 600 there), no queries, and the stage's flush and
compaction (the closed day's merges re-read about 2.5 M spans once more: under 0.5 M CPU-ms). The
first run's measured cost was US$0.068.

## Second run: results (measured on Cloudflare, 2026-12-05)

**What ran.** Commit `e008a29` of this branch (the review's fixes to the shard, flush and the batch's
CPU accounting; merges still at the bytes price, the rows price came after, from this run) deployed as
stage `s18` at 02:12 UTC (exit 0 in 63 s), `--expires 2026-12-05T05:00:00Z`, the load Worker's
deadline the same; main's prebuilt engines. Tenant `s18-load`; `wrangler tail viz-s18-ingest` from
the deploy to 02:33 (a sample: the tail reconnected once, at the redeploy).

**Phase A, open day** (02:13:52–02:15:42): 300 trace requests of 8,200 spans with start times in
2026-12-04 hours 20, 21 and 22 (100 each, 4 clients), **300 of 300 accepted**, 59 of 359 attempts 429
and retried. The open-day merges (level 0 to 1) ran until 02:25:46: 43 merging maintenance
invocations in the tail, **all `ok`, none killed, CPU p50 11.1 s, max 14.3 s**. Actual over the
modelled (bytes) price: **up to 1.22** (a single spans step: 9,010 ms against 7,369). Per thousand
input rows: spans **46–61 ms** (about 14,200 rows a MiB), trace_index up to 11.6 ms (about 35,000 rows
a MiB). The review's hypothesis that merged inputs are denser in rows did not hold: level-1 spans
files held the same 14,200 rows a MiB.

**Phase B, the day closed** (redeployed at about 02:26 without `MAINTENANCE`, 84 s; 4 more requests to
hour 20 at 02:27:35, all accepted): 17 merging invocations 02:27:47–02:30:14, every merge level 2
(mostly one level-1 file lifted per step, some two or three), **all `ok`, none killed, CPU p50 4.6 s,
max 7.4 s**, actual over the price **0.51–0.68**, spans 28–32 ms per thousand rows. This is a closed
day of **spans and trace_index only**: S10's killed run also merged logs (its worst single merge was a
logs merge, 10.2 s), with up to 8 unpriced merges. No logs were written here, so logs (priced by bytes
only) have not been compacted on Cloudflare, open or closed day, since D82: unmeasured.

**The rows price** (`compact/src/compact.ts` `CPU_MS_PER_KROW`, set after this run: spans 65,
trace_index 12): the single-step invocations above come to 0.73–0.93 of it on the open day and
0.43–0.48 on the closed day (computed from the tail; modelled, the rows price itself has not been
deployed).

**Analytics** (02:11–02:33 UTC, measured on Cloudflare): 129 queue invocations (flush and maintenance
share the `queue` event type), **0 errors**, CPU max 14.3 s, p99 14.0 s; isolate memory max 113.8 MB;
743 fetch invocations, 0 errors. Durable Object alarms: 49 of the shard's and 35 of the ledger's
ended `clientDisconnected`, the rest (1,382) `success`; read as the redeploy resetting the objects
(not checked further). R2: 1,039 PUTs (p50 313 ms, p99 989), 925 GETs. **Cost: US$0.046** at list
prices (worker CPU US$0.013, SQLite rows written US$0.023), against the stated worst case of
US$1.10. No bill was read.

**Deleted** (02:33–02:39 UTC): the tail stopped; `driver.mjs load-down` (viz-s18-load-client,
"still listed: false"); `resources.mjs destroy --stage s18` (exit 0): the four queue consumers, the
seven Workers, the four queues, `viz-s18-config`, `viz-s18-lake` (983 objects), the six rate-limit ids
freed; its leftover check found nothing named `viz-s18-`. **Inventory** after (02:39) against before
(02:11): Workers 28 → 28, R2 buckets 7 → 7, KV namespaces 8 → 8, queues 4 → 4, Durable Object
namespaces 28 → 28, custom domains 14 → 14, nothing added or removed. The keys were shredded, the
generated stage config deleted; the tail and the analytics reads are kept in the scratch area only.

**Not done here.** Queries during write pressure (the review's M-1: how often a reader re-plans
after a reclaim; one tenant again, no query client); the rows price on Cloudflare; logs merges (no
logs were written in this run).

## Third run: the floor's counterfactual (re-check of D82, N-1; planned 2026-12-05, before deploying)

The re-check (`design/reviews/d82-signals-write-r2.md`, N-1) read the second run's client files:
59 of 359 attempts 429 at about 23,000 spans/s, where the first run, before the 5 s floor
(`reclaimMinAgeMs`), had 0 of 160 at 23,600/s. The runs differ in more than the floor (commit, a cold
stage, back-dated spans). This run compares the floor with no floor on one stage and one commit.

**Method.** The branch's head deployed as stage `s18` (`INGEST_SIGNALS=traces,logs`, no `MAINTENANCE`
override). The load Worker is deployed with `SPIKE_SHARD_BINDING=1`: a binding to viz-s18-ingest's
`Shard` class and an op that reads `stats()`/`describe()` of named shards and sets only
`reclaimMinAgeMs` (0 to 60,000) with `configure`. Spans are not back-dated (start = now). One warm-up
round (4 clients × 10 requests, floor 5 s, discarded), then the sustained shape (4 clients × 40 requests
of 8,200 spans, retries after `Retry-After` up to 8 attempts) six times in the order 5 s, 0, 0, 5 s, 5 s,
0, the floor set on the tenant's two span shards before each run, and a pause of at least 60 s (until
both shards hold no unrecorded payloads) between runs. Then each side tuned separately with a wider
shape, 8 clients × 30, once each (0, then 5 s), the side's best shape reported. Read per run: requests
accepted, attempts 429 and their scope (the answer's text), spans/s over the run (first send to last
acknowledgement), ack p50 and p99, and the shards' `reclaimedBytes` and refusal counters before and
after. Not paired with queries (the M-1 experiment): not in this run.

**Names, secrets, delete.** As before: only `viz-s18-*` (another builder may be running `viz-s17-*` at
the same time; nothing of it is touched, and the inventory difference is read for `viz-s18-` names),
workers.dev only, tenant `s18-load`, keys generated into 0600 files and set on stdin, inventory before
and after, deleted with `driver.mjs load-down` and `resources.mjs destroy --stage s18`.
**Expiry:** `--expires` and the load Worker's deadline at most 2.5 hours after the deploy.

**Worst-case cost, modelled** (list prices, allowances ignored): about 1,480 trace requests of 8,200
spans with their retries, about 2.5 times the first run's 600, whose stated worst case was US$1.10 and
measured cost US$0.068: **under US$3.00**. Amended at 05:07 UTC, before four more rounds (a second
8 × 30 pair, and a floor of 2 s at 8 × 30 and 4 × 40: about 880 requests more, 2,360 in all): **under
US$4.50**.

## Third run: results (measured on Cloudflare, 2026-12-05)

**What ran.** Commit `9e37e03` of this branch (the re-check's N-2 fix in the shard, and the load
Worker's `shards` op), deployed 04:47:56 UTC as stage `s18`, tenant `s18-load`, the default pool
`shared/c1`: the tenant's span shards are `shared/c1/traces/1` and `/5`. Spans not back-dated. The
warm-up (04:49:44–04:50:02, 4 × 10, floor 5 s: 29 of 68 attempts 429, 39 of 40 accepted) is
discarded. Between rounds a pause of 60 s; the pause did **not** reach "no unrecorded payloads" as the
plan said: the two shards held 0.5–3.6 MB unrecorded at each start (the open segments), on both
sides alike. Rounds in the order run, 04:51–05:16 UTC (the floor set with `configure` on both
shards before each; `reclaimedBytes` and refusals are the shards' counter differences):

| Round | Floor | Shape | Accepted | Attempts 429 | Spans/s (first send to last ack) | Ack p50 / p99 ms | Reclaimed | Shard refusals |
|---|---|---|---|---|---|---|---|---|
| a1 | 5 s | 4 × 40 | 160 | 58 of 218 (26.6 %) | 22,844 | 892 / 1,410 | 476 MiB | 42 `reserve`, all on `/1` |
| b1 | 0 | 4 × 40 | 160 | 30 of 190 (15.8 %) | 24,294 | 892 / 1,420 | 476 MiB | 24 |
| b2 | 0 | 4 × 40 | 160 | 28 of 188 (14.9 %) | 26,756 | 893 / 1,516 | 476 MiB | 21 |
| a2 | 5 s | 4 × 40 | 160 | 55 of 215 (25.6 %) | 25,822 | 776 / 1,278 | 478 MiB | 39 |
| a3 | 5 s | 4 × 40 | 160 | 66 of 226 (29.2 %) | 21,164 | 847 / 1,742 | 478 MiB | 50 |
| b3 | 0 | 4 × 40 | 160 | **0 of 160** | 27,253 | 1,042 / 1,856 | 476 MiB | 0 |
| bw | 0 | 8 × 30 | 240 | 172 of 412 (41.7 %) | 30,542 | 903 / 1,464 | 771 MiB | 134 |
| aw | 5 s | 8 × 30 | 239 | 291 of 530 (54.9 %) | 24,722 | 811 / 1,702 | 767 MiB | 225 |
| aw2 | 5 s | 8 × 30 | 234 | 297 of 531 (55.9 %) | 25,185 | 815 / 1,618 | 745 MiB | 235 |
| bw2 | 0 | 8 × 30 | 239 | 211 of 450 (46.9 %) | 27,249 | 866 / 1,537 | 767 MiB | 159 |
| cw1 | 2 s | 8 × 30 | 231 | 332 of 563 (59.0 %) | 23,827 | 788 / 1,508 | 738 MiB | 254 |
| cw2 | 2 s | 4 × 40 | 160 | 34 of 194 (17.5 %) | 24,577 | 973 / 1,394 | 474 MiB | 23 |

A request not accepted gave up after 8 attempts (all 429). Spans/s counts accepted spans only.

- **The floor costs write throughput, at this load.** 4 × 40: floor 5 s **21,164–25,822 spans/s,
  mean 23,300, 27 % of attempts 429** (179 of 659); floor 0 **24,294–27,253, mean 26,100, 11 %**
  (58 of 538). The spans/s ranges overlap; the 429 rates do not. 8 × 30, each side's best shape:
  floor 5 s **24,722–25,185, 55 %** (588 of 1,061; 6 and 1 requests not accepted); floor 0
  **27,249–30,542, 44 %** (383 of 862; 0 and 1 not accepted). About 11 % (4 clients) to 14 %
  (8 clients) fewer spans/s, and 1.25 to 2.5 times the 429s. Two or three rounds a side: a lead
  with a size, not a precise figure.
- **2 s is not measurably between.** cw1 (8 × 30) was the worst round of the run (59 %, 23,827/s, 9
  not accepted); cw2 (4 × 40) sat with the floor-0 rounds. One round each.
- **Every shard refusal was on `/1`**, and only for `reserve`: `/1` took 3 of every 5 appends and about
  63 % of the bytes (a1: 313 MB reclaimed on `/1`, 187 MB on `/5`), so one shard of the two is the
  limit. Why the tenant's spans split 3 : 2 was not looked into (the generator's trace ids, or the
  key's hash). The attempts 429 outnumber the shard's refusals (a1: 58 against 42): the rest came from
  the edge without reaching the shard, read as its hot-shard memory (not checked). The 429s carry no
  text, so their scope (tenant or shard) was read from the shard's counters, not from the answer.
- **The shards reclaimed the same on both sides** (474–478 MiB a 4 × 40 round, 745–771 MiB an
  8 × 30): with or without the floor, the tenant's recorded payloads were given up to make room
  through every round, so it sat at its cap.
- **Against the first run** (`b34ca10`, before the floor and before the priced, prefix-wise reclaim):
  that run's 8 × 30 had 5 of 245 attempts 429 at 28,800 spans/s; here the same shape at floor 0 had
  42–47 % at 27,200–30,500/s. So the floor is not the only difference in 429s since that run; the
  reclaim that now gives up only as much as it needs keeps the tenant at its cap, which is a lead,
  not checked. Its sustained 4 × 40 had 0 of 160; here floor 0 had 0 once in three.
- **Not measured:** the read side of the same trade (queries refused `stale_watermark` under this
  load, the M-1 experiment): no query client ran.

**Analytics** (04:48–05:17 UTC, measured on Cloudflare): Worker invocations 9,829, **0 errors**
(fetch 8,019, queue 1,808, cron 2); queue invocations CPU p50 5.4 s, p99 10.1 s, max 11.4 s, isolate
memory p99 112.6 MB; R2 5,696 PUTs (p50 325 ms, p99 768), 18,125 GETs (p50 123 ms); flush queue
average lag 6.2 s, maintenance 18.0 s, no retries. Durable Object alarms ended `clientDisconnected`
474 of 4,277 times (the shard) and 319 of 913 (the ledger), the rest `success`: there was one deploy,
before the window, so the second run's reading (a redeploy resetting the objects) does not explain
these; not explained here (alarms are retried, at least once). **Cost: US$0.47** at list prices
(Worker CPU US$0.20, SQLite rows written US$0.16, R2 class A US$0.045), against the stated worst case
of US$4.50. No bill was read.

**Deleted** (05:17–05:54 UTC): `driver.mjs load-down` (viz-s18-load-client, "still listed: false");
`resources.mjs destroy --stage s18`, whose first run was cut off by the shell's 10-minute timeout while
it deleted the bucket's objects one by one (its log was lost with it; it deletes the queue consumers,
the Workers, the queues and `viz-s18-config` before the bucket), and whose second run (exit 0) deleted
`viz-s18-lake` (4,422 objects) and freed the six rate-limit ids; its leftover check found nothing named
`viz-s18-`. **Inventory** after (05:55) against before (04:47, before the deploy): no `viz-s18-` name in
either; nothing added; the only names removed are another builder's `viz-s17-*` (8 Workers, 1 bucket,
1 KV namespace, 4 queues, 9 Durable Object namespaces), deleted by that builder in the meantime and
never named by this run's tools; everything else unchanged (custom domains 14 → 14). The keys were
shredded, the generated stage config deleted; the client results, analytics and inventories are kept
in the scratch area only.

## Files

| File | What it is |
|---|---|
| `../s10-signals-trial/driver.mjs`, `load/` | The load Worker and its driver, run with `SPIKE_STAGE=s18 SPIKE_TENANTS=s18-load` |
| `../s10-signals-trial/analytics.mjs`, `tails.mjs` | The analytics reads and the tail summaries |
| `../s11-large-ledger/inventory.mjs` | The inventory before and after |
| `flush/test/profile.prof.ts` | The local profile behind D82 (`npm run profile` in `flush/`) |
