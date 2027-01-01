# S23: a stage for reviewing how viz is deployed, upgraded, rolled back, watched and loaded

**Status: run on 2026-12-24 from 00:38 to 05:00 UTC and deleted.** The plan below was written before
the first deploy (00:45 UTC); what ran, the usage and the deletion follow it.

The platform review of December 2026 (`design/reviews/platform-2026-12/`) reads most areas on a shared
stage. Deploying, upgrading, rolling back, breaking and loading a deployment cannot be done on a stage
other people are using, so the operations review has one of its own. What it found is in
`design/reviews/platform-2026-12/ops.md`; this file records the resources, the cost and the deletion.

## Plan, names and worst-case cost (written before anything was deployed)

**Names.** Only names that start with `viz-ops-`:

- the stage `ops`: Workers `viz-ops-{publisher,ingest,control,query,ruler,mcp,gateway}` (only the
  gateway has a public address, on workers.dev), R2 bucket `viz-ops-lake`, KV namespace
  `viz-ops-config`, queues `viz-ops-{flush,flush-dlq,maint,maint-dlq}`, and the six rate limit
  namespace ids `deploy/resources.mjs` allocates;
- the load Worker `viz-ops-load`, one Durable Object per client. It refuses every request without its
  own key and every request after its `DEADLINE`, and has no alarm and no cron.

No custom domain, no route and no DNS record. Production and the shared review stage are not touched.

**From where.** Two commits of `main`: `c98a86f` (pull request #34, what production runs) and `bb3eb03`
(pull request #24, 2026-12-05). `engine/` is the same tree in both, so both use the engines CI built for
`c98a86f` (`VIZ_WASM_PREBUILT=1`). Pull request #24 is from before traces and logs were switched on, so
the older release gets `INGEST_SIGNALS` and `QUERY_SIGNALS` through `VIZ_STAGE_VARS`.

**What runs on it.**

1. A first deployment from a clean clone, following `deploy/README.md` to the letter.
2. An upgrade from the older release to the current one, a rollback, a roll forward, a deploy killed half
   way and its rerun, while a writer and a reader of metrics, logs and traces never stop.
3. Bootstraps: back to back, interrupted, concurrent, with wrong arguments, for an existing tenant.
4. Broken releases, one fault each, to see which of them the deploy's own checks catch.
5. Faults an operator should notice: a flush that cannot finish, dead letters, a failing rule, a tenant
   over its limits.
6. Load for 10 to 15 minutes from inside Cloudflare: 50,000 active series every 15 s, 1 MB/s of logs,
   200 spans/s, with dashboard queries running.
7. `deploy/resources.mjs destroy --stage ops`, and the account's inventory compared with the one taken
   before (2026-12-24 00:32 UTC: 38 Workers, 10 R2 buckets, 9 KV namespaces, 8 queues, 37 Durable Object
   namespaces, 17 custom domains; no `viz-ops-` name among them).

**Worst-case cost, stated before anything runs** (modelled at Workers Paid list prices, allowances
ignored): about 30 releases, under US$0.05; the load, about 15,000 writes and 10,000 queries over
15 minutes with some 60 Durable Objects awake for up to two hours, US$0.50 to US$2; everything else under
US$0.20. **Stated as US$5 worst case.** S19 (`spikes/s19-signals-on/`) is the nearest measured run: a
heavier load for longer cost US$0.80. The usage is read from the analytics API afterwards.

**Expiry.** `VIZ_STAGE_EXPIRES_AT=2026-12-24T20:00:00Z`, under 24 hours after the first deploy: the
stage's ruler stops by itself then. The load Worker's `DEADLINE` is at most two hours after it is
deployed. The stage is destroyed at the end of the run whatever happens.

**Keys** (the tenants' API keys, the load Worker's key) are generated here into files of mode 0600 in the
scratch area, never printed, and removed at the end.

## What ran (2026-12-24, UTC)

Two deployments of the stage `ops`, one after the other. The first lived from 00:39 to 03:29:

| When | What | Result |
|---|---|---|
| 00:38 to 00:49 | The older release, bb3eb03: a first deployment | Stopped at the third Worker (Cloudflare 10007); complete after a second run |
| 00:52 to 01:09 | Bootstraps: ten back to back, seven interrupted, two at once, an existing tenant, wrong arguments | OPS-22 to OPS-25 in `ops.md` |
| 00:58 to 01:28 | Traffic across the upgrade to c98a86f (01:16 to 01:18) | 8,776 writes, all acknowledged, all stored once; no wrong answer |
| 01:20 to 01:35 | A tenant over its limits; a Cloudflare token that is not valid; the flush queue paused twice | OPS-28 and OPS-31 to OPS-33 |
| 01:35 to 01:49 | Traffic across a rollback, an upgrade killed after three Workers, its rerun, a rollback to what the rerun had recorded, and an upgrade | 3,223 writes, all acknowledged, all stored once; one read refused |
| 01:49 to 02:21 | Eighteen faults and three broken releases against the deploy's own checks | OPS-F1 and OPS-F4 |
| 02:19 to 02:35 | The flush consumer throwing for ten minutes and the ruler asleep, under traffic | 4,553 writes, all acknowledged, all stored once; files written again 22 s after the repair |
| 02:38 to 02:54 | The load of a small company, below | 14,400 writes, none refused, all stored once |
| 02:55 to 03:09 | Its metrics alone with the flush queue paused, two dashboards open | First write refused 3 min 26 s after the pause. 1,268 requests acknowledged and stored once; 292 given up by the senders after five minutes of refusals |

The second was a stranger's, from a clean clone of c98a86f and as `e2e/README.md` gives it. It lived
from 03:47 to 05:00, when its deletion ended:

| When | What | Result |
|---|---|---|
| 03:47 to 03:48 | `deploy/deploy.sh --stage ops`, as written | Refused, exit 3: migrations to acknowledge |
| 03:48 to 03:51 | The same with the acknowledgements | Up after 149 s |
| 03:51 to 03:52 | Two tenants, one right after the other, from a second clone | 12 s and 11 s; the smoke test passes |
| 03:53 to 04:05 | The suite; twice the log buffers of a tenant filled with the flush queue paused | 2,287,000 lines acknowledged, all stored once |
| 04:07 to 04:22 | The same load again, from the reviewer's machine, with the flush queue paused from 04:10:50 to 04:15:50, for the CPU of each flush and merge | 41,000 refusals during the stop, every request taken in the end; 3,000,000 samples, 4,500,000 lines and 180,000 spans stored once. The longest flush took 2.4 s of CPU, the longest merge 9.8 s |
| 04:27 to 04:43 | The last hour of 50,000 series sent at once, then of another 50,000 and of 100,000 | The 11 million samples of the first and the 22 million of the last counted, all stored once; the second was not counted. Merges of up to 29.8 s of CPU, two runs ended by Cloudflare at 30 s, the next two finished the work: OPS-F18 |

## The load

`e2e/ops/load/`: 24 senders and five viewers, each its own Durable Object in a Worker of its own (`viz-ops-load`),
talking to the stage's public address. Measured on Cloudflare, 02:38:30 to 02:53:30.

| | Offered | Requests | Refused | Acknowledged after p50 / p99 / at most | Stored |
|---|---|---|---|---|---|
| Metrics | 50,000 series every 15 s | 1,800 | 0 | 138 / 378 / 741 ms | 3,000,000 samples of 3,000,000 |
| Logs | 5,000 lines, 1 MB a second | 9,000 | 0 | 65 / 194 / 520 ms | 4,500,000 lines of 4,500,000 |
| Traces | 200 spans a second | 3,600 | 0 | 56 / 97 / 577 ms | 180,000 spans of 180,000 |

Five dashboards of twelve panels over the last 15 minutes, each refreshed every 15 s:

| | Panels | Answered | p50 / p99 | Not answered |
|---|---|---|---|---|
| Metrics | 2,400 | 2,395 | 1.3 / 3.2 s | 4 timed out after 30 s, within six seconds of each other; 1 over `max_series` |
| Logs and traces | 1,200 | 100, all in the first 75 s | | 1,095 over a limit on rows, spans or bytes; 5 asked for an empty range, the script's mistake, since corrected |

A page of twelve took 2.2 s (p50) and 10.1 s (p99).

The first count of what was stored came out at an eighth: the script added up in parallel and lost additions. The
numbers above are from the corrected script (`driver.mjs verify`).

## Usage and cost

Read from Cloudflare's analytics with `spikes/s10-signals-trial/analytics.mjs` and priced at Workers Paid list prices, the
monthly allowances ignored. The first column is the load alone, the second all that the first deployment did.

| | 02:38:30 to 02:53:30 | US$ | 00:35 to 03:13 | US$ |
|---|---|---|---|---|
| Worker requests | 36,805 | 0.011 | 370,051 | 0.111 |
| Worker CPU | 899 s | 0.018 | 4,435 s | 0.089 |
| Durable Object requests | 64,081 | 0.010 | 685,777 | 0.103 |
| Durable Object duration | 1,080 GB-s | 0.014 | 4,402 GB-s | 0.055 |
| SQLite rows read | 14.9 million | 0.015 | 166.8 million | 0.167 |
| SQLite rows written | 106,873 | 0.107 | 274,368 | 0.274 |
| R2 class A and B | 1,603 and 4,415 | 0.009 | 2,983 and 11,420 | 0.018 |
| Queues and KV | | 0.002 | | 0.006 |
| **Together** | | **0.185** | | **0.82** |

So that load costs US$0.74 an hour, about US$540 for a month of it without a pause. Storage is not in it: 1.4 GB were in
the bucket at the end. The load generator's own Durable Objects cost another US$0.06.

The second deployment, read the same way for 03:47 to 04:49: 129,170 Worker requests and 1,578 s of their CPU, 141,510
Durable Object requests and 1,982 GB-s, 68.9 million rows read and 166,022 written, 10,035 R2 operations: US$0.37. (KV
operations did not show in the analytics this time; with the queues they were US$0.006 before.)

**In all US$1.25, of the US$5 stated.**

## Deletion

**The first deployment.** `load/driver.mjs down --stage ops` at 03:12 (the load Worker is no longer listed), then
`deploy/resources.mjs destroy --stage ops` from 03:12:09 to 03:29:31, exit 0: four queue consumers, seven Workers, four
queues, the KV namespace, the bucket with 2,375 objects, the ids of six rate limits. It says "leftovers: none" of every
kind.

**The account before and after it** (`spikes/s11-large-ledger/inventory.mjs`, 00:32 and 03:29): no `viz-ops-` name is left,
none of the names from before is gone, and the 17 custom domains are the same. What was added in between (33 Workers, 5
buckets, 6 KV namespaces, 16 queues) belongs to other people's stages.

**The second deployment** had no load Worker. `deploy/resources.mjs destroy --stage ops` from 04:43:58 to 05:00:31, exit 0:
the same kinds of things, 2,230 objects, "leftovers" empty of every kind.

**The account after it** (05:00): no `viz-ops-` name, and again none of the names of 00:32 is gone. What is there besides
(11 Workers, 3 buckets, 2 KV namespaces, 4 queues, one custom domain) was made by others: the stages `demo`, `review` and
`work`, and a project that is not viz.

The API keys of both deployments and the load Worker's key were removed from the reviewer's machine.

## Doing it again

The scripts are in `e2e/ops/`; each says at its top what it needs. `deploy/deploy.sh --stage <name>`, a tenant with
`deploy/bootstrap.mjs`, then `traffic.mjs` beside whatever is to be tried, `load/driver.mjs` for the load, and
`ingest-cpu.mjs` with `catch-up.mjs` for the CPU of merges. Read the usage before the stage is destroyed: afterwards
Cloudflare's analytics answered nothing for its Workers. Destroy with `load/driver.mjs down --stage <name>` first and then
`deploy/resources.mjs destroy --stage <name>`.
