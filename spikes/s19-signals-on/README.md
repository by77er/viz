# Spike S19: what stands between traces and logs and production tenant `main`

## Status

- **Planned 2026-12-05 08:55 UTC**, before anything was deployed (this section and the next).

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
