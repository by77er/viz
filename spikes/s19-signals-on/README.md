# Spike S19: what stands between traces and logs and production tenant `main`

## Status

- **Planned 2026-12-05 08:55 UTC**, before anything was deployed (this section and the next).
- **Run 08:54–09:48 UTC and deleted by 10:14 UTC** (below: what was deployed, results, cost US$0.80
  measured, deletion with the inventory). Answers: 1, explained (the same capacity, a faster
  acknowledgement; not a fault) and duplicate flush writes found (D90: a fix, measured in the fix pass
  to cost throughput at 5 s, so it ships off); 2, the routing of few senders,
  measured; 3, harmless, measured with a probe; 4, no refusal for the ledger, recent searches refused
  by size; 5, logs merges at most 0.40 of their price, now priced by rows too; 6, from code.
  Recommendation: switch on in the release after this one (D91).
- **Fix pass, run 10:56–11:44 UTC and deleted by 11:47 UTC** (the review of D90): at the production
  floor the re-read cost throughput in every alternated pair, so it ships off (D90 rewritten); every
  acknowledged span, log record and sample was found in the stored files (measured); cost at most
  US$0.33.

`INGEST_SIGNALS` and `QUERY_SIGNALS` are off in production. S18 (`spikes/s18-signals-write/`) and
the two reviews of D82 left questions that block switching them on for tenant `main`. This spike
answers them on one stage, `s19`, and with the code.

| # | Question | How it is answered here |
|---|---|---|
| 1 | Why 42–47 % of attempts got a 429 at 8 × 30 in S18's third run, even with the floor at 0 (2 % in its first run) | A counterfactual on one stage and one commit: the priced, prefix-wise reclaim (floor 0) against a shard that gives up every recorded payload as soon as it is recorded (`retainRecordedMs` 0, floor 0), which frees at least as much as any reclaim could. The shards' state sampled about once a second through each round: unrecorded, retained and granted bytes |
| 2 | Why one span shard took 63 % of the bytes | Computed from the routing code (the load's ten senders over the tenant's two slots), then measured: the same load against a tenant whose ten senders split 4 : 6 and one whose split 5 : 5 |
| 3 | What the `clientDisconnected` alarms are | `wrangler tail` of `viz-s19-ingest` through the run: each alarm event's outcome, CPU, wall time and object, matched to the same object's next alarm; and whether any work is left after the load (shards' unrecorded bytes, the ledger's outbox) |
| 4 | How often a reader is refused or re-planned under write pressure, with the 5 s floor (and at 0) | Query clients, each its own Durable Object, searching the newest seconds of the tenant being written at 8 × 30; each answer's status and `X-Viz-Plan-Attempts` |
| 5 | Logs compaction on an open and a closed day | Logs written into hours of 2026-12-04 while that day is held open (`MAINTENANCE` `closeAfterMs` 30 h), then the stage redeployed without it so the day closes; every maintenance invocation's CPU against its modelled price |
| 6 | What `main` needs | From code and configuration only (no production call) |

## Plan, names and worst-case cost (written before anything was deployed)

**From where.** The branch `claude/cloudflare-observability-platform-ibaqya-signals-on` at the commit
that adds this README, worktree in the scratch area, `node_modules` linked from the shared tree where
the lockfiles match. Both engines built from this worktree (`CARGO_BUILD_JOBS=2`, `engine/` identical
to `main`'s `712bde2`): `viz_engine.wasm` sha256 `f364d9a83f72ba69…`, `viz_query.wasm` `0a72f1d0b452df4d…`;
deployed with `VIZ_WASM_PREBUILT=1`. `deploy/deploy.sh --stage s19` with `VIZ_SKIP_NPM_CI=1`,
`VIZ_WITHOUT_APP=1`, and `VIZ_STAGE_VARS`: viz-ingest `INGEST_SIGNALS=traces,logs` and
`MAINTENANCE={"compaction":{"closeAfterMs":108000000}}` (a day closes 30 h after it ends, so
2026-12-04 is open; today's spans are open either way), viz-query `QUERY_SIGNALS=traces,logs`.
The code change this run needs (the flush consumer's options through `FLUSH`, one log line per flush
group) is in the commit before this one; production leaves `FLUSH` unset.

**Exact names.** Only `viz-s19-*`: the stage's seven Workers (only the gateway on workers.dev; no
route, no custom domain; `vis.bitcru.sh` and `viz.bitcru.sh` untouched), their Durable Object
namespaces, `viz-s19-lake`, `viz-s19-config`, the four `viz-s19-*` queues, the rate-limit ids the
deploy allocates, and the load Worker `viz-s19-load-client` (S10's `load/worker.mjs`, by S10's
`driver.mjs` with `SPIKE_STAGE=s19 SPIKE_SHARD_BINDING=1`: bindings to the stage gateway and to
viz-s19-ingest's `Shard` and `Ledger`; one Durable Object per client). Tenants `s19-load` (span
slots 0 and 2 of `shared/c1`; the load's ten senders split 4 : 6), `s19-bal` (slots 1 and 4; 5 : 5)
and `s19-logs`. Secrets: generated here into 0600 files in the scratch area, set on wrangler's
stdin, never printed, shredded at the end. Inventory of the account before and after
(`spikes/s11-large-ledger/inventory.mjs`).

**Expiry.** `VIZ_STAGE_EXPIRES_AT` and the load Worker's `DEADLINE` at most 3 hours after the deploy
(the load Worker refuses every request after it and has no alarm or cron; the ruler stops at it).
The stage is deleted at the end of the run whatever happens.

**Load** (from inside Cloudflare, one client Durable Object each, closed loop, every span new,
a 429 or 503 retried after its `Retry-After` up to 8 attempts, S18's driver and shapes):

1. Warm-up, 4 × 10, discarded.
2. Question 1: 8 × 30 on `s19-load`, alternating (a) floor 0 with the default 30 s retention and
   (b) floor 0 with `retainRecordedMs` 0, in the order a, b, b, a; shards sampled every second.
3. Questions 2 and 4: 8 × 30 at the production settings (floor 5 s, retention 30 s) on `s19-load`
   and `s19-bal`, alternating, two rounds each, with two query clients searching the tenant being
   written; then two rounds of `s19-load` at floor 0 with the same query clients.
4. Question 5: about 300 requests of 8,200 log records into three hours of 2026-12-04 (open day);
   after the open-day merges, a redeploy without `MAINTENANCE` and 4 more requests (closed day).

**What would count.** 1: if the (b) rounds still refuse about as often, the reclaim's policy is not
the cause; the samples say what holds the room at a refusal. 2: if `s19-bal` refuses less at the
same load, the split is (part of) it. 4: refusals (503 after three re-plans) and re-plans per query.
5: every logs merge's actual CPU over its modelled price, and none killed.

**Worst-case cost, modelled** (Workers Paid list prices, allowances ignored): about 3,200 requests
of 8,200 items with retries (S18's third run: 2,360 requests, worst case stated US$4.50, measured
US$0.47), about 2,000 queries, the logs compaction of about 2.5 M records twice (open, then closed
day): **under US$7.00**.

**Delete.** `driver.mjs load-down`, `deploy/resources.mjs destroy --stage s19` (its leftover check
must find nothing named `viz-s19-`), the inventory difference read for `viz-s19-` names, then the
keys and state shredded or removed from the scratch area.

## What was deployed and run

Stage `s19`, deployed 08:54 UTC from `3cb1ae0`, redeployed at 09:08 (`af849a6`, the flush re-read),
09:11 (the same with `FLUSH={"recheckAdmitted":false}`), 09:16 (without it again) and 09:46
(`a069d7c`, without `MAINTENANCE`, so 2026-12-04 closes). `VIZ_ACK_MIGRATIONS` named the five
first migrations of the fresh stage. The load Worker `viz-s19-load-client` and, for question 3, a
probe Worker `viz-s19-alarmprobe` (`alarmprobe/worker.mjs`, one Durable Object class, `DEADLINE`
11:50Z, a key in a 0600 file set on wrangler's stdin). `wrangler tail viz-s19-ingest` ran
through the run (it samples under load: what it shows is a sample). Rounds, in order, with their
times: `phases.txt` below (copied from the scratch area).

Every number below is **measured on Cloudflare** on this stage unless it says otherwise. "Closed
loop" matters for reading them: 8 clients each send the next request as soon as the last one is
acknowledged, and retry a 429 after its `Retry-After` (always 1 s here), so a 429 rate says how
far the offered load is beyond what the tenant takes, not how much is lost. Requests not accepted
after 8 attempts are counted.

## Results

### Question 1: why 42–47 % of attempts got a 429 at 8 × 30 (S18's first run: 2 %)

**The counterfactual** (one commit, `3cb1ae0`, one tenant `s19-load`, floor 0, rounds in the order
a, b, b, a; the shards sampled every 0.5 s through each round; "hot" is `/2`, which takes 60 % of
the tenant's spans):

| Round | Recorded payloads | Accepted | 429 of attempts | Spans/s | Ack p50 / p99 ms | Hot shard unrecorded p50 / max MiB | Hot shard retained p50 MiB |
|---|---|---|---|---|---|---|---|
| a1 | kept 30 s, given up as needed (as built) | 240 / 240 | 111 of 351 (31.6 %) | 25,918 | 1,418 / 2,263 | 54.9 / 63.6 | 4.4 |
| b1 | given up as soon as recorded (`retainRecordedMs` 0) | 238 / 240 | 242 of 480 (50.4 %) | 24,749 | 886 / 1,788 | 58.2 / 62.8 | 0 |
| b2 | given up as soon as recorded | 240 / 240 | 97 of 337 (28.8 %) | 35,977 | 967 / 1,915 | 54.7 / 63.5 | 0 |
| a2 | kept 30 s, as built | 237 / 240 | 275 of 512 (53.7 %) | 24,390 | 780 / 1,557 | 58.1 / 63.8 | 0 |

Every refusal was the shard's `reserve` on `/2`. With nothing recorded held at all (b), the hot
shard was refused just as often: its room was held by **unrecorded** bytes, which no reclaim can
give up (p50 55–58 MiB of the 64 MiB cap at floor 0). So the priced, prefix-wise reclaim, the lead
S18 named, is **not** the cause.

**What does differ from S18's first run is the clients' offered rate, not what the tenant took.**
S18's first run (`b34ca10`): 240 of 240 accepted, 5 of 245 attempts 429, **28,800 spans/s**, ack
p50 **1,562 ms**: 3.6 attempts a second. Here, at floor 0, eight rounds: **24,400–36,000 spans/s**
(mean about 27,600), ack p50 **769–967 ms** in seven of them (1,418 in a1, one of the two rounds with
the fewest 429s), **6.1–7.0 attempts a second** (4.6 in a1). Accepted requests a second were 3.0–4.4 here against 3.5 there:
the same capacity. Acknowledgements now come about twice as fast, so the same eight closed-loop
clients offer about twice the attempts, and the excess is refused at once (a 429 answers in 41–581 ms
p50) instead of waiting in a slower acknowledgement. The 429 rate at 8 × 30 measures that excess. Why
acknowledgements got faster between `b34ca10` and now was not isolated (that commit was not
redeployed: its shard schema is older than the stage's); D77's reserve before the append and the
reclaim no longer discarding everything at once are the candidates. **Verdict: explained, not a
fault.** A sender that honours `Retry-After` loses nothing (0–13 of 240 requests were not accepted
after 8 attempts at 1 s; a real sender's retry budget is longer).

**The ceiling itself** is the hot shard's flush: its unrecorded bytes are its inflow times the time a
segment takes from seal to `recorded`. At floor 0 the hot shard's flush invocations took 7.4–7.8 s
wall p50 and listed runs of 12–14 segments, because the queue ran three or four invocations of the
same stream at once, each reading, encoding and writing the same segments (`addUnit` answers a
replay `ok`): 1,613 of the 1,802 flush files of `/2` in round o2 already existed. The change D90 made
(`flush/README.md` item 5): a run reads the ledger's watermark again before each segment and passes
over what another run admitted meanwhile. (The fix pass, below, measured it at 5 s on the shipped
commit: it costs throughput there, so it ships off.) **The flush counterfactual** (one
commit `af849a6`, the old order by `FLUSH={"recheckAdmitted":false}`, alternated):

| Round | Flush | Floor | Accepted | 429 | Spans/s | Hot unrecorded p50 MiB | Flush invocation wall p50 | Hot shard's flush files created / existing | Segments listed |
|---|---|---|---|---|---|---|---|---|---|
| n1 | re-read | 5 s | 227 | 63.0 % | 20,747 | 29.9 | 3.4 s | 165 / 125 | |
| o1 | old | 5 s | 232 | 56.3 % | 26,046 | 22.4 | 2.3 s | 186 / 278 | |
| o2 | old | 0 | 236 | 49.2 % | 28,717 | 58.3 | 7.6 s | 189 / 1,613 | 1,137 in 87 runs |
| n2 | re-read | 0 | 237 | 51.1 % | 26,991 | 58.1 | 7.8 s | 221 / 283 | 465 |

The re-read cuts the duplicate writes (90 % of the hot shard's files already existing at floor 0, to
56 %) but **not** the 429 rate or the spans/s (within the round-to-round spread above, which is
larger than the difference). Both sides were tuned the same way (the consumer's defaults); a
`logStallMs` or `maxConcurrentRuns` sweep was not run. The duplicates were not what limited the
hot shard; one stream's flush, about 5.6 MiB/s through `/2` (its bytes given up over the round:
456 MiB in 82 s in qL1), is. Raising that needs a third span slot for the tenant (D82 (d); `spread`,
below) or a faster flush of one stream, not a different reclaim.

### Question 2: why one span shard took 63 % of the bytes

The routing key of a span batch is its resource (`job` = namespace/service, `instance`), hashed by
rendezvous over the tenant's `spread` (2) slots (`edge/src/pool.ts`). The load's ten senders
(services `svc-0`…`svc-9`, one instance each) fall 4 : 6 for `s19-load` (slots 0 and 2; S18's tenant
saw 63 % of the bytes on one shard); `s19-bal` (slots 1 and 4) was chosen because its
ten fall 5 : 5. **Computed** for real traffic: with R senders of equal volume the larger shard's share
is binomial; for R = 10 it is 60 % or more for 75 % of tenants (1 − C(10,5)/2¹⁰), for R = 200 its median is 52.5 %. A
tenant with one sender, or one sender much larger than the rest, puts all of it, or that sender's
share, on one shard: real traffic does the same as this load whenever few senders dominate.

**Measured** (floor 5 s, retention 30 s, 8 × 30, alternated, with two query clients reading the
tenant written; then one round each at floor 0):

| Round | Tenant, split | Floor | Accepted | 429 | Spans/s | Shards' unrecorded p50 / max MiB |
|---|---|---|---|---|---|---|
| qL1 | `s19-load`, 4 : 6 | 5 s | 232 | 59.3 % | 23,143 | `/0` 15.3 / 42.0, `/2` 26.7 / 62.5 |
| qB1 | `s19-bal`, 5 : 5 | 5 s | 238 | 53.9 % | 26,614 | `/1` 26.8 / 63.1, `/4` 26.8 / 63.1 |
| qB2 | `s19-bal`, 5 : 5 | 5 s | 239 | 50.5 % | 30,760 | `/1` 23.1 / 59.2, `/4` 22.1 / 63.9 |
| qL2 | `s19-load`, 4 : 6 | 5 s | 231 | 59.8 % | 22,465 | `/0` 16.8 / 42.0, `/2` 26.8 / 62.6 |
| qL0 | `s19-load`, 4 : 6 | 0 | 238 | 50.2 % | 28,527 | `/0` 22.3 / 42.0, `/2` 58.3 / 63.0 |
| qB0 | `s19-bal`, 5 : 5 | 0 | 235 | 53.5 % | 25,775 | `/1` 60.2 / 63.9, `/4` 50.1 / 63.9 |

At the production floor the even split took **15–37 % more spans/s** (26,600–30,800 against
22,500–23,100) and both of its shards reached the cap, where `s19-load`'s cooler shard never refused.
So the split is part of the ceiling, not of the 429 rate: a tenant's ceiling is set by its hotter
shard. At floor 0 the two tenants did not differ (one round each).

### Question 3: the `clientDisconnected` alarms

**On Cloudflare, a probe** (`alarmprobe/`, one object per request, eight requests): an alarm set 600 ms
ahead and then deleted, or moved, **20–50 ms before it was due** was usually still dispatched (14 of
the 18 such trials, matched by time), and that invocation ended `canceled` (what the analytics call
`clientDisconnected`): CPU 0, no log line, the handler not run (`ran` 0 for a deleted one). Deleted or
moved 60 ms or more before, nothing was dispatched; 10 ms or less before, or after the due time, the
handler had already started and ran. An alarm moved 10 ms ahead ran once, at its new time. None of the
14 was retried (no later run for the same scheduled time). Locally, workerd logs the same case as
"alarm handler canceled with requestScheduledAlarm" (seen in the stack suite's output).

**On the stage's tail** (sampled): 12 alarm events not `ok` in the first 30 minutes, 11 `canceled`
(8 of the ledger, 3 of the shard), CPU 0, wall 66–237 ms, no logs, and one `exception` ("Durable
Object reset because its code was updated", a redeploy). For **each** canceled one, the same object
had an `ok` alarm afterwards (12 of 12; p50 30 s later, the shard's `retainRecordedMs`). Both
classes move their alarm all the time: the shard's `arm()` re-sets it whenever the earliest deadline
moves by more than 250 ms (appends, seals, `recorded`), and the ledger's drain, kicked by commits,
deletes it when nothing is left (`afterDrain`) or sets it earlier (`scheduleDrain`).

**Verdict: not a fault, and no work is lost.** A `clientDisconnected` alarm is one the object itself
moved or deleted in the last tens of milliseconds before it was due; the work it stood for was done
by the request that moved it, or runs at the new time. Alarms are not retried for it, and need not
be. End state after the load (below): every shard's unrecorded bytes 0 and the ledgers' outboxes
empty.

### Question 4: queries under write pressure (M-1)

Two query clients per round, each its own Durable Object, searching the tenant being written
(`{ resource.service.name = "svc-3" }` over the 2 s ending 1 s ago, and `svc-7` over 15–20 s ago,
in a closed loop), six rounds, 2,409 queries:

| | `s19-load` (3 rounds, 1,626 queries) | `s19-bal` (3 rounds, 783) |
|---|---|---|
| 422 `max_query_fetch_bytes` (`trace_index` over the window ± `traceMarginMs`, 2 h, over 512 MiB) | 1,626 | 0 |
| 422 `max_fetch_bytes` (unflushed span batches overlapping the window, over 16 MiB) | 0 | 767 |
| 422 `max_spans` | 0 | 1 |
| 503, the 30 s timeout | 0 | 4 (plan attempts 3, 5, 11, 11) |
| 503 "ledger does not catch up" (three refusals) | 0 | **0** |
| 200 | 0 | 11 (plan attempts 1 ×8, 2 ×2, 4 ×1) |

So at these write rates a search of the newest seconds is refused before it plans, by size, almost
every time: the unflushed tail of a tenant at its cap (20–60 MiB a shard) overlaps every recent window,
because a span batch's time range starts up to a minute before it is sent; and once a tenant has
written about 15 M spans in the 4 h around the window (s19-load by 09:21: 942 MB of `trace_index` over
the passes, about 60 bytes a span), the bound is over 512 MiB. Of the 21 answers that planned at all,
**13 re-planned** at least once (`X-Viz-Plan-Attempts` 2–11) and **none** was refused for the ledger
not catching up; 4 ran out of time (30 s) re-planning and reading up to 708 MB. Floor 5 s against 0:
not distinguishable here (too few planned queries). **Modelled from this**, a tenant's trace search over
recent windows works while (a) its unflushed span bytes overlapping the window stay under 16 MiB, i.e. it
writes well below the flush's rate (a few MiB/s of spans per shard), and (b) it writes fewer than about
9 M spans in any 4 hours (512 MiB at 60 bytes a span over the passes): an average of about **600 spans/s**.

### Question 5: logs compaction, open and closed day

300 requests of 8,200 log records (2.46 M records) into 20:10–23:00 of 2026-12-04 at 09:42–09:44,
every one accepted (attempts 29–35 per 25 requests), while `closeAfterMs` (30 h) held the day open;
then the stage redeployed with the default (2 h) and 4 more requests into the same day at 09:48.

| | Invocations (tail) | Killed | Levels | CPU / modelled, max (p50) | ms per MiB, max (p50) | ms per thousand rows, max (p50) |
|---|---|---|---|---|---|---|
| open day (09:42–09:46) | 52 | 0 | 1 (2–3 merges an invocation) | 0.36 (0.21) | 255 (152) | 16.6 (10.0) |
| closed day (09:48) | 4 | 0 | 2 | 0.40 (0.27) | 287 (196) | 21.3 (14.5) |

Only invocations whose merges were all `s19-logs`' are counted (the others merged spans of the other
tenants in the same batch). The logs held 13,500–15,300 rows a MiB of input. **Verdict: the bytes
price (700 ms a MiB) holds, with a margin of 2.4 or more; logs are now priced by rows as well**,
25 ms per thousand rows (`compact/src/compact.ts`, from the closed day's 21.3 rounded up), which
changes nothing at this density and prices logs denser than about 28,000 rows a MiB above their
bytes. Spans over the whole run, for comparison (1,934 invocations sampled, all `ok`): at most 0.82 of
their price (`s19-load` p50 0.35, 313 ms a MiB, up to 53.9 ms per thousand rows). Not measured: logs
far denser than these (short lines), and a closed day of many hours (one hour here).

### Question 6: what `main` would need (from code and configuration; production was not called)

- **The switches** are deploy vars, deployment-wide: `INGEST_SIGNALS` on viz-ingest (edge, flush,
  ledger, compaction, from `stack/wrangler.jsonc`) and `QUERY_SIGNALS` on viz-query
  (`query/wrangler.jsonc`). There is no per-tenant switch; production's tenants are the owner's.
- **Its pool**: the default `shared/c1`, 8 slots, `spread` 2 (`deploy/workers.json` `shared_vars`):
  `main`'s span shards and log shards are slots **0 and 4** (computed with the routing functions,
  which give `s19-logs` 1 and 4, as observed). Proposed: keep it; raise `spread` to 4 (slots 0, 2, 4,
  7) through control's pool settings if its span rate nears a third of the measured ceiling (a raised
  spread is the safe pool change).
- **Per-tenant signal limits**: none exist (`LIMIT_KEYS` has none for signals; D85, reserved for them,
  is on another branch). What bounds `main`: the shard's 64 MiB a tenant (512 MiB a shard), edge's
  `INGEST_LIMITS` and body limits, the query limits (`maxFetchBytes` 16 MiB, `maxQueryFetchBytes`
  512 MiB, `maxSpans` 18,000, `maxLogRows` 30,000, `timeoutMs` 30 s; per tenant through `limits:<tenant>`
  or `QUERY_LIMITS`). Proposed: the defaults.
- **Retention**: `trace_days` and `log_days` in control's retention settings, 30 each when unset (the
  janitor's `DEFAULT_SIGNAL_DAYS`). Proposed: `trace_days` **7** (hintless trace by ID reads every
  `trace_index` file the tenant holds, D81), `log_days` **30**.

## Recommendation

**Signals are ready to go on for `main`, in the release after this one.** Every limit S19 found
refuses explicitly and retryably, nothing acknowledged was lost (measured in the fix pass, below:
every acknowledged span, record and sample counted in the stored files), the logs rows price is fixed
here, the duplicate flush writes are understood (D90: the re-read that stops them ships off, since it
cost throughput at 5 s), and the ceilings are stated (D91). The switch itself is not in this pull request:
the rollback floors require production to **serve** a release at the floors before a release may set
`INGEST_SIGNALS` (not known without reading production; true once this release serves), and putting the
switch into the repository's config makes five deploy tests that model a release over the 2026-11-19
production fail, correctly refused; the switch pull request updates them. The plan, the watch list and
the rollback are D91's.

## Cost and deletion

**Measured on Cloudflare** (`analytics.mjs`, 08:50–09:56 UTC, read at 09:55, the stage's scripts and
namespaces): **US$0.80 at list prices** (worst case stated: under US$7.00): Worker requests 23,581 and
11,354 s of CPU (US$0.23), Durable Object requests 158,918 and 1,870 GB-s, SQLite rows read 70.6 M
(US$0.07) and written 322,631 (US$0.32), R2 22,119 class A and 47,080 class B, queue operations 23,788,
KV 522 reads. Worker errors 0 (fetch 20,685, queue 2,891, cron 4; one fetch ended client-disconnected); Durable Object alarms: the shard 13,100 `success`,
501 `clientDisconnected`, 2 `scriptThrewException` (redeploys); the ledger 1,695 and 596. The probe
Worker (about 70 requests) is not in that window's ids; its cost is below a cent.

**Deleted, 2026-12-05 09:56–10:14 UTC.** The tails stopped; `viz-s19-alarmprobe` deleted (wrangler);
`driver.mjs load-down` (the load Worker deleted, no longer listed); `resources.mjs destroy --stage s19`.
Its first run deleted the Workers, queues and KV namespace and was cut off by the shell's 10-minute
limit while deleting the lake's objects one API call at a time (about 2,000 of them); a parallel
delete over the REST API then ran into Cloudflare's API rate limit (code 971, the account's API limit,
which other sessions share: it may have slowed them for a few minutes). The remaining 6,265 objects
were deleted through an R2 binding instead: a Worker `viz-s19-emptier` (`DEADLINE` 11:50Z, a key set on
stdin), 1,000 keys a `delete` call, one request; it was deleted at once. `destroy` again: "R2 bucket
viz-s19-lake (0 objects), rate-limit ids of 6 bindings freed", leftovers: none. **Inventory
(`spikes/s11-large-ledger/inventory.mjs`) before (08:53) and after (10:14): no `viz-s19-` name in
either the difference or the after list**; the difference is another builder's stage `s20` (8
Workers, a bucket, a KV namespace, 4 queues, 8 Durable Object namespaces), created and owned by that
session. Custom domains 14 before and after. Keys and generated stage configuration shredded or
removed from the scratch area; `deploy/resources.json` restored.

For a later stage: emptying a lake of more than a few thousand objects through `resources.mjs`'s one
REST call per object takes longer than ten minutes and spends the account's API limit; a binding's
`delete(keys[])` takes one request a thousand.

## Fix pass after the review of D90: plan and worst-case cost (written before the second deploy)

The adversarial review (`design/reviews/d90-flush-recheck.md`) asked for three measurements the
first run did not make. **M-2:** D90's re-read against the order before it, at the production floor
(5 s), on the commit that ships, at least three alternated rounds an arm. **M-3:** what the re-read
costs on a tenant that has `metric_series` files, now that it asks for a range no file can match
(`minTs` = 2^53 − 1). **M-4:** what was acknowledged against what is stored, per tenant and signal,
after flush and compaction.

**From where.** This branch at the commit that adds this section and the fixes before it; the same
worktree, engines and deploy flags as above (`VIZ_WASM_PREBUILT=1`, `VIZ_SKIP_NPM_CI=1`,
`VIZ_WITHOUT_APP=1`), `VIZ_STAGE_VARS` as above (viz-ingest `INGEST_SIGNALS=traces,logs` and the
30 h `closeAfterMs`; viz-query `QUERY_SIGNALS=traces,logs`), plus `FLUSH={"recheckAdmitted":false}`
on viz-ingest for the rounds without the re-read.

**Exact names.** Only `viz-s19-*`, as above: the stage's Workers (gateway on workers.dev only), their
Durable Object namespaces, `viz-s19-lake`, `viz-s19-config`, the `viz-s19-*` queues, the rate-limit
ids, and `viz-s19-load-client`, now also bound to `viz-s19-lake` (it reads Parquet footers; it writes
nothing there). Tenants `s19-load` (spans, the same 4 : 6 split), `s19-logs` (logs) and `s19-met`
(metrics only). Keys in 0600 files, set on stdin, shredded at the end.

**Expiry.** `VIZ_STAGE_EXPIRES_AT` and the load Worker's `DEADLINE`: 2026-12-05 13:30 UTC.

**Load and measurements** (from inside Cloudflare, one client Durable Object each, as above):

1. M-2: six rounds of 8 × 30 traces on `s19-load` at floor 5 s, retention 30 s, alternated
   A B B A A B: A is this commit as it ships (re-read on), B the same commit with
   `FLUSH={"recheckAdmitted":false}` (a redeploy between arms). Each round settles first, as above.
2. M-4: 20 requests of 8,200 log records into `s19-logs` (today), then every span and log shard of
   the two tenants sealed, flushed and left to compact; the ledger's live `spans` and `logs` files
   listed, and each file's Parquet footer read for its row count, against the clients' acknowledged
   requests times their items.
3. M-3: `s19-met` given `metric_series` files by about 150 Remote Write requests each followed by a
   seal of its two metric shards; then `plan` over the old empty range [1, 0] and the new one
   [2^53 − 1, 0], 100 calls each, alternated in blocks, timed from the load Worker, with the ledger's
   SQLite rows read from the analytics API for each block's minute.

**What would count.** M-2: if A's spans/s at 5 s is below B's by more than the spread within an arm,
the re-read costs throughput at the production setting, and D90 is made conditional or dropped. M-4:
stored rows equal to acknowledged spans and records (fewer is loss; more would be duplicates).
M-3: the new range's rows read stay flat as the tenant's series files grow; the old one's grow with them.

**Worst-case cost, modelled** (Workers Paid list prices, allowances ignored): about 1,440 trace requests
of 8,200 spans with retries (the first run: 2,360 requests and about 2,000 queries, US$0.80 measured),
20 log requests, 150 Remote Write requests and 300 seals, 400 ledger plans, a few thousand R2 range
reads, and the compaction of what that writes: **under US$4.00**.

**Delete.** `driver.mjs load-down`; the lake emptied through an R2 binding (a Worker `viz-s19-emptier`,
1,000 keys a `delete` call, a key set on stdin, `DEADLINE` 13:30Z), never a parallel REST delete;
`resources.mjs destroy --stage s19` (leftovers none); the emptier deleted; the inventory before and
after read for `viz-s19-` names; keys shredded, `deploy/resources.json` restored and the generated
stage configuration removed.

## Fix pass after the review of D90: what was run and what it found

**Deployed** 2026-12-05 10:56–10:59 UTC from `48c5e3f` (the fixes and the section above; D90's re-read
on by default in that commit), tenants bootstrapped, the load Worker up; redeployed at 11:03 and 11:19
with `FLUSH={"recheckAdmitted":false}` and at 11:13 and 11:23 without it (one redeploy waited about 4
minutes for the machine lock). **Deleted** 11:43–11:47 (below). Every number here is **measured on
Cloudflare** on this stage unless it says otherwise.

**M-2, the re-read at the production floor** (8 × 30 traces on `s19-load`, floor 5 s, retention 30 s,
A = re-read on, B = off, alternated; `w0`, 4 × 10, discarded; flush figures from a sampled tail, one
per arm):

| Round | Arm | UTC | Accepted | 429 | Spans/s | Ack p50 | Flush wall p50 | Hot shard `/2`: existing / all files | Hot unrecorded p50 / max |
|---|---|---|---|---|---|---|---|---|---|
| a1 | A | 11:01:31–11:02:58 | 233 / 240 | 52.9 % | 22,438 | 854 ms | 3.4 s | 38 / 269 | 26.9 / 58.3 MiB |
| b1 | B | 11:05:18–11:06:31 | 240 / 240 | 51.9 % | 27,244 | 795 ms | 2.6 s | 72 / 306 | 20.7 / 52.4 MiB |
| b2 | B | 11:07:18–11:08:43 | 233 / 240 | 55.3 % | 22,863 | 854 ms | 3.1 s | 98 / 328 | 22.7 / 62.8 MiB |
| a2 | A | 11:14:57–11:16:26 | 227 / 240 | 61.9 % | 21,287 | 803 ms | 3.9 s | 42 / 252 | 27.2 / 63.6 MiB |
| a3 | A | 11:17:13–11:18:37 | 234 / 240 | 48.2 % | 23,562 | 978 ms | 2.9 s | 18 / 250 | 22.7 / 51.4 MiB |
| b3 | B | 11:21:08–11:22:28 | 233 / 240 | 58.2 % | 24,359 | 770 ms | 3.2 s | 102 / 326 | 24.3 / 62.5 MiB |

A: mean 22,400 spans/s (21,300–23,600); B: 24,800 (22,900–27,200). The ranges overlap, but every
adjacent pair has A lower (−18 %, −7 %, −3 %), as did the first run's one pair at 5 s (−20 %); the 429
rate does not separate. A cut the hot shard's files that already existed from 24–31 % to 7–17 %. Every
request not accepted was refused 429 after 8 attempts; no other status. One flush run in a2 ended in an
exception, logged by class only (`exception Error`, the review's m-3), so its cause is unknown; its
message was retried and nothing was left behind (M-4 below). **Decision: the re-read ships off**
(D90, rewritten): B is the order production keeps. Not run: a conditional re-read, more rounds, a
tuning sweep of either arm.

**M-4, acknowledged against stored**, after sealing every span and log shard of the two tenants
(11:27:52) and letting flush and compaction run (counted 11:42:27; spans in 102 live files, 100 of them
compacted to level 1; logs in 2 level-1 files; every shard `sealedThrough` = `recordedThrough` =
`discardedThrough`, nothing buffered; both ledgers' outboxes empty). Stored rows read from each live
file's Parquet footer (`num_rows`) through an R2 binding, by a reader written here (checked against
pyarrow on two local files) and compared with the ledger's own row counts:

| Tenant, signal | Acknowledged (200) | Rows in live files (footers) | Ledger's rows | Refused 429 after 8 attempts |
|---|---|---|---|---|
| `s19-load`, spans (all seven rounds) | 1,436 requests, 11,775,200 spans | 11,775,200 | 11,775,200 | 44 requests (360,800 spans), none stored |
| `s19-logs`, logs | 20 requests, 164,000 records | 164,000 | 164,000 | 0 |
| `s19-met`, metric samples | 150 Remote Write requests, 600 samples | 600 (`metric_samples`) | 600 | 0 |

**Nothing acknowledged was lost, measured**, and nothing refused was stored. What a count cannot show:
a lost row and a duplicated one would cancel; distinct span ids were not counted.

**M-3, the watermark read on a tenant with metrics.** `s19-met` got 150 metric segments (150 Remote Write
requests of 4 new series, each followed by a seal), which flush and compaction turned into **3** live
`metric_series` files by 11:34: on a compacting stage the live file count stays small, so the stage could
not show the cost at the reviewer's scale (thousands of live series files; modelled). Then `plan` over
the old range [1, 0] and the new [2^53 − 1, 0], 200 calls a block, alternated, each block in minutes of
its own; the ledger namespace's SQLite rows read per minute from the analytics API: old blocks 1,421 and
1,421 rows (about 7 a call), new blocks 1,021 and 1,021 (about 5 a call), the difference 2 rows a call
with 3 live series files. Latency from the load Worker did not separate (p50 66–1,062 ms per 100 calls
in both, dominated by the stage's other work). Locally, in `flush/test/recheck.test.ts`: at most 2 rows
a call with the new range, one a series file with the old. With D90 off, this read happens once per
flush attempt, as before S19.

**Cost, measured on Cloudflare** (`analytics.mjs`, 10:56–11:47 UTC, read at about 11:50): Durable
Objects, SQLite, R2 and queues **US$0.22** (58,223 Durable Object requests, 840 GB-s, rows read 24.4 M
and written 136,078, R2 7,635 class A and 18,071 class B, queue operations 9,822); Workers, read after
the scripts were deleted so only under `__unknown__`, which also holds any other script deleted in the
window (another session's `s20` was): at most 8,877 invocations (fetch 7,664, queue 1,210 of which 8
`clientDisconnected`, cron 3, errors 0) and 5,252 s of CPU, **at most US$0.11**. Total **at most US$0.33**
(worst case stated: under US$4.00).

**Deleted, 11:43–11:47 UTC.** `driver.mjs load-down` (deleted, no longer listed); the lake emptied through a
Worker `viz-s19-emptier` bound to it (`DEADLINE` 13:30Z, a key set on stdin, the request's URL read by
curl from stdin): one request, 4,832 objects, `empty: true`; `resources.mjs destroy --stage s19`: the
Workers, queues, KV namespace and bucket (0 objects) deleted, its leftover check naming only the emptier;
the emptier deleted with wrangler; `destroy` again: leftovers none. **Inventory before (10:55) and after
(11:44): no `viz-s19-` name in either the difference or the after list**; the difference is another
session's stage `s20`, removed in the window by that session. Custom domains 14 before and after. Keys
shredded, the generated stage configuration removed, `deploy/resources.json` unchanged.

## How to read the run again

The scripts that summarised the rounds, the tails and the client results stayed in the scratch area
(not committed: they read files that no longer exist). The figures above are copied from their output.
`alarmprobe/worker.mjs` is the probe as deployed (with a `wrangler.json` naming `viz-s19-alarmprobe`,
one Durable Object class `Probe` with a SQLite migration, `DEADLINE`, and `PROBE_KEY` set on stdin);
call it with `?mode=none|delete|move|nudge&run=<n>&offsets=<ms,…>&key=…` and tail it.

`phases.txt` (UTC):

```
w0  s19-load floor 5 s, retain 30 s, 4 x 10, queries     08:56:14-08:56:45  (warm-up, discarded)
a1  s19-load floor 0, retain 30 s, 8 x 30                08:57:50-08:59:08
b1  s19-load floor 0, retain 0, 8 x 30                   08:59:40-09:01:01
b2  s19-load floor 0, retain 0, 8 x 30                   09:01:33-09:02:30
a2  s19-load floor 0, retain 30 s, 8 x 30                09:03:02-09:04:23
    redeploy af849a6 (re-read)                           09:08:17-09:09:40
n1  s19-load floor 5 s, re-read                          09:10:07-09:11:39
    redeploy af849a6 FLUSH={"recheckAdmitted":false}     09:11:55-09:13:32
o1  s19-load floor 5 s, old order                        09:13:54-09:15:09
o2  s19-load floor 0, old order                          09:15:48-09:16:57
    redeploy af849a6 (re-read)                           09:16:57-09:18:26
n2  s19-load floor 0, re-read                            09:18:47-09:20:02
qL1 s19-load floor 5 s, queries                          09:21:15-09:22:38
qB1 s19-bal floor 5 s, queries                           09:23:01-09:24:46
qB2 s19-bal floor 5 s, queries                           09:25:08-09:26:45
qL2 s19-load floor 5 s, queries                          09:27:07-09:28:33
qL0 s19-load floor 0, queries                            09:28:55-09:30:11
qB0 s19-bal floor 0, queries                             09:30:34-09:31:51
    alarm probe                                          09:24-09:26
logs 2026-12-04 hours 20, 21, 22 (open day)              09:42:43-09:44:01
    redeploy a069d7c without MAINTENANCE                 09:46:41-09:48:00
logs 2026-12-04 hour 20, 4 requests (closed day)         09:48:03-09:48:05
```

The stage ran `af849a6` for the query rounds; its flush also took `addUnit`'s answer as the watermark,
which `a069d7c` removed after the mutants showed it changed no outcome (`flush/README.md`).

