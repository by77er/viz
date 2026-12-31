# Spike S27: registration before writes on a stage, and a new tenant's first writes (D111)

## Plan, names and worst-case cost (written 2026-12-24 02:19 UTC, before anything was deployed)

**Question.** Production is to refuse a stream's first write until the tenant's ledger has logged the
stream's registration (`SHARD_REGISTRATION: "logged"`, D61), and control is to have a new tenant's
streams registered before anybody can write (D111). On Cloudflare:

1. Is any first write of a new tenant refused, on any way in? How long is it from the start of creating
   a tenant to its first stored write, and to all of them stored, compared with the release production
   runs, and with the switch alone (no registration ahead)?
2. What do tenants see that wrote before the switch, while the release goes out, while it is rolled back
   and while it goes out again? Is every acknowledged write answered by a query afterwards, once?
3. What does a tenant from before the switch see on a slot it never used, from real clients (Prometheus,
   the OpenTelemetry Collector) too?
4. What does the change cost per new tenant: requests and SQLite rows written, read from Cloudflare's
   analytics, not modelled?

**The releases**, one after another on the same stage and the same storage:

| | Code | `SHARD_REGISTRATION` | What it stands for |
|---|---|---|---|
| A | `main` at `c98a86f` | not set (`lazy`) | what production runs |
| B | the branch `claude/cloudflare-observability-platform-ibaqya-registration` | `logged` | D111 |
| A again | by `release.mjs rollback` from B | not set | a rollback of D111 |
| C | `main` at `c98a86f` | `logged`, by `VIZ_STAGE_VARS` | the counterfactual: the switch, and nobody registers ahead |
| B again | the branch | `logged` | the roll-forward |

**From where.** Two exports outside the repository (`git archive`), `node_modules` linked from the
branch's worktree (no lockfile differs), both WASM engines prebuilt from the same `engine/` tree. Deployed
with `deploy/deploy.sh --stage reg` and `VIZ_SKIP_NPM_CI=1 VIZ_WASM_PREBUILT=1 VIZ_WITHOUT_APP=1
VIZ_OAUTH_WITHOUT_RATE_LIMITS=1`; otherwise every variable as production has it, traces and logs on.

**Exact names.** Only `viz-reg-*`: the stage's Workers (`viz-reg-publisher`, `-ingest`, `-control`,
`-query`, `-ruler`, `-mcp`, `-gateway`; only the gateway on workers.dev, no route, no custom domain),
their Durable Object namespaces, the bucket `viz-reg-lake`, the KV namespace `viz-reg-config`, the four
queues `viz-reg-{flush,maint}` and `-dlq`, and the probe Worker `viz-reg-probe` (`probe.mjs`: bindings to
the stage's Tenant, Shard and Ledger classes by `script_name`; no storage, no alarm, no cron; refuses
everything after its deadline). Tenants `reg-…`. Secrets: viz-reg-control's generated `OAUTH_CLIENT_KEY`,
viz-reg-probe's `PROBE_KEY`, viz-reg-gateway's one-time `VIZ_BOOTSTRAP` (deleted by `bootstrap.mjs`), and
the tenants' keys: in 0600 files in the scratch area, given to wrangler on stdin, never printed, removed
at the end. Inventory of the account before and after (`spikes/s11-large-ledger/inventory.mjs`).

**Expiry.** 2026-12-24T12:00:00Z, for `VIZ_STAGE_EXPIRES_AT` (it stops the ruler) and the probe's
`DEADLINE`. viz-reg-ingest's hourly cron runs until the stage is deleted. The stage is deleted when the
measurements are done, before then.

**Worst-case cost, modelled** (Workers Paid list prices, none of it counted against the included amounts):
about 150 tenants of six streams each, and three runs of about ten minutes with 60 senders that write every
two seconds:

| Item | Bound | US$ |
|---|---|---|
| Worker requests | 200,000 | 0.06 |
| Worker CPU | 2,000,000 CPU-ms | 0.04 |
| Durable Object requests | 400,000 | 0.06 |
| Durable Object duration | 20,000 GB-s | 0.25 |
| SQLite rows written / read | 300,000 / 5 M | 0.30 / 0.01 |
| R2 class A / class B | 15,000 / 20,000 | 0.07 / 0.01 |
| R2 storage, queues, KV | under 200 MB for ten hours; 20,000; 1,000 writes | 0.03 |
| **Total** | | **under US$1 worst case** |

**Delete.** `node deploy/resources.mjs destroy --stage reg` (its leftover check must find nothing named
`viz-reg-`), `driver.mjs probe-down`, the inventory's difference must have nothing of this stage in it, then
the keys and the generated configuration are removed from the scratch area.

## Files

| File | What it is |
|---|---|
| `probe.mjs` | The probe Worker: creates a tenant exactly as the gateway's bootstrap does (`Tenant.provision`), without a one-time Worker secret for each; reads what a shard and a ledger know of a stream. A `PROBE_KEY` header, a deadline, no storage or timer |
| `driver.mjs` | Puts the probe up and down; creates tenants and sends the first request of one sender per slot on every way in (Remote Write, OTLP metrics, traces and logs, Loki push), each sent again as the refusal says; keeps senders writing across a release and checks that a query answers every stored request once; changes a tenant's pool; wakes shards nobody has. `VIZ_TREE`, `STATE` |
| `usage.mjs` | What Cloudflare counted for the tenants of a label, by object name: requests, alarms and rows of their control objects, ledgers and the shards of their own pools |
| `clients.mjs` | Real senders: Prometheus with `remote_write` and the OpenTelemetry Collector with `otlphttp`, default retry settings, writing under names that edge routes to a chosen slot; compares what they sent with what a query answers, sample by sample for Prometheus. The binaries are given with `--bin` and never committed |

Tools reused: `spikes/s11-large-ledger/inventory.mjs` (the account's inventory),
`spikes/s10-signals-trial/analytics.mjs` (usage).

## Results

All of this was measured on Cloudflare on 2026-12-24 (times UTC) from this repository's build machine, whose
requests take 50 to 90 ms there and back. "First requests" are one of every sender: ten a tenant, on five ways
in (Remote Write, OTLP metrics, traces and logs, Loki push), two slots each, all sent together as soon as the
tenant has a key for its senders.

**In short.** No first write of a tenant that D111 registered was refused, on any way in (none of 750). The price is
1.4 s more for creating a tenant. With the switch alone every first write was refused two or three times and stored
2.4 s after it was first sent. Nobody who had written before was refused at any time: not while the release went out,
not after a rollback, not after the roll-forward; and a query answered every stored request exactly once.

B is commit `cfd77ea`, "B again" is `f53a077`. The shard was repaired afterwards (it asks a slow ledger again at a steadier
pace, its alarm no longer waits for the calls it starts, and it has 64 of them in flight): "Second run", below, has that code.

### 1. From creating a tenant to its first stored write

| Release | Tenants | First requests | Refused at first | Attempts, at most | Creating the tenant, ms (p50 / p90 / max) | From the start of that to the first stored write | To all ten stored |
|---|---|---|---|---|---|---|---|
| A: what production runs | 25 | 250 | 0 | 1 | 440 / 546 / 609 | 1,040 / 1,187 / 1,672 | 1,097 / 1,432 / 1,760 |
| B: D111 | 25 | 250 | 0 | 1 | 1,918 / 2,266 / 2,377 | 2,534 / 2,898 / 3,039 | 2,569 / 2,950 / 3,086 |
| B, made right after its promotion, 60 other senders writing | 40 | 400 | 0 | 1 | 1,872 / 2,335 / 2,589 | 2,491 / 2,917 / 3,496 | 2,521 / 2,930 / 3,698 |
| C: the switch, nobody registers ahead | 25 | 250 | 250 | 4 | 423 / 568 / 651 | 3,148 / 3,421 / 4,135 | 3,246 / 4,212 / 4,266 |
| B again, made right after its promotion, 60 other senders writing | 10 | 100 | 0 | 1 | 1,890 / 2,386 / 2,809 | 2,470 / 2,892 / 3,624 | 2,499 / 2,942 / 3,677 |

The times include making a second key through the control API (0.3 to 0.5 s), as an operator would before
configuring senders. A tenant's creation waits at most four seconds for its streams (`TENANT_STREAMS_WAIT_MS`);
the longest was 2.8 s in all. On C 237 of the 250 requests needed three attempts and 13 needed four, each a second or
so after the last, as the refusal said.

### 2. Tenants that wrote before the switch

Six tenants with ten senders each, on every way in and to every slot, one request each every two seconds, for
seven minutes around each change of release (five for A → C):

| While | Requests | Refused | Attempts, at most | Stored after, ms (p50 / p99 / max) | Answered by a query, once |
|---|---|---|---|---|---|
| A served | 12,596 | 0 | 1 | 82 / 182 / 1,074 | all |
| A → B (03:36–03:37) | 12,595 | 0 | 1 | 75 / 187 / 601 | all |
| B → A, viz-ingest first, 50 s later the rest (03:53–03:54) | 12,595 | 0 | 1 | 68 / 150 / 438 | all |
| A → C (04:10–04:12) | 8,992 | 0 | 1 | 83 / 184 / 3,344 | all |
| C → B again (04:34–04:36) | 12,589 | 0 | 1 | 70 / 175 / 653 | all |

"All": the count of metric samples and log lines per sender that `count_over_time` answers equals what was
stored, and each of about 210 traces looked up by its id was found.

- viz-control's new version was uploaded while viz-ingest still served a version without the entrypoint it is
  bound to: Cloudflare accepts that. So does it a rollback of viz-ingest alone, after which control's calls
  are rejected: five tenants made in that state took 517 ms (p50) to make and no first write was refused.

### 3. A stream nobody registered ahead

On release B, tenants made on release A:

- **A slot never used** (five tenants that had written Remote Write to one slot an hour before; the rest of
  their streams new): the 10 first requests to that slot were stored at once. The 40 others were refused, 35 once
  and 5 twice, and stored 1.5 s after they were first sent (at most 2.5).
- **Nothing ever written** (five tenants, so no ledger yet): all 50 first requests were refused twice and stored
  at the third attempt, 2.5 s after the first (at most 2.7).
- Those refusals said `Retry-After: 1`, which is too early for a tenant whose ledger is only being made. Since commit
  `f53a077` the shard says how long a registration usually takes, 2 s. On "B again" ten tenants that had never
  written: all 100 first requests were refused once and stored at the second attempt, 2.4 s after the first (at
  most 2.6).
- Streams made in the old mode stay as they are until they are written to: after the last release the shards still
  held 150 streams of label `a` that nobody had written to since, none registered, all 150 in their ledgers. Those of
  the tenants that went on writing were all registered (36 of 36).
- **Prometheus 3.17.0**, default settings, a slot never used: it logged the 503, waited the second it was told,
  sent the batch again; `samples_retried_total` 4,000, `samples_failed_total` 0, `samples_dropped_total` 0. All
  16,318 samples of its own storage were in viz, with the same values.
- **The OpenTelemetry Collector 0.167.0**, default settings, a slot never used: it retried metrics, traces and
  logs after "Throttle (1s)"; 60 of 60 requests of each signal were in viz.

### 4. A changed pool map

Two tenants were given a pool of their own and then a higher spread (`PUT /api/v1/control/settings/pool`), on
release B: 1.4 to 2.0 s a change (on release A 0.5 to 0.8 s). A little over two minutes later, when the new map was in
force at the edge, 20 and 40 first requests to the slots gained: none refused.

### 5. What it costs per new tenant

Read from Cloudflare's analytics by object name (`usage.mjs`), for the code **before** the repairs named above.

| What | Objects | Requests | Alarms | SQLite rows written |
|---|---|---|---|---|
| Creating 20 tenants on A (nobody registers ahead): control's own objects | 20 | 20 | 0 | 380 (19 each) |
| Creating 20 tenants on B: control's own objects | 20 | 20 | 0 | 380 (19 each) |
| their ledgers | 20 | 354 (18 each) | 20 | 1,800 (90 each) |
| 20 tenants given a pool of their own on B again, 120 new streams: the new shards | 120 | 282 (2.4 each) | 121 (1 each) | 3,600 (30 each) |
| 2 tenants given a pool of their own on B, 12 new streams: the new shards | 12 | 36 (3 each) | 12 (1 each) | 360 (30 each) |
| 20 new shards without any stream | 20 | 20 | 0 | 540 (27 each) |

So a stream costs a shard that exists already 3 rows, 2.4 to 3 requests and one alarm, and **a new tenant of the shared
pool 108 rows more, 32 to 36 requests and 7 alarms more**: at list prices (US$1 per million rows, US$0.15 per million
requests) US$0.00011, and US$0.00004 for eight class A operations of R2 (2 PUT and 6 LIST, counted in workerd, not
here). The shards of the shared pool serve many tenants, so their part is taken from the pools of their own.
Cloudflare counted the shards whole and sampled the ledgers (1.5 to 1). In workerd
`stack/test/gateway/cost.e2e.test.ts` counts the same creation, and finds 6 rows a stream in the shards, one for each
alarm that is set included. If Cloudflare's row figure leaves those out, that would explain its 3, and the bill would be
up to 18 rows a tenant higher than the figure above; this was not checked.

With the repairs in, the lines of the ledgers and of the new shards are in "Second run", 3. In workerd, with an R2 whose
PUT takes 0.4 s, the repaired code writes 145 rows for the six streams where the code before wrote 163, and asks
about six times a stream, because the shard now asks every 250 ms in the first second instead of doubling its pause.

### Created and deleted

Created: the resources of the stage named in the plan, on 24 December from 02:20 to 02:33 UTC, and the probe Worker.
Releases served: A from 02:32, B 03:37, A again 03:54, C 04:12, B again 04:36. 206 tenants `reg-…`, about 61,000
requests stored.

**Deleted on 24 December, 04:48 to 04:55 UTC**: the probe Worker, then everything else of the stage. Cloudflare's API
answered 429 after three minutes of deleting the bucket's objects one at a time, so a Worker `viz-reg-purge`, bound to
that bucket only, emptied it (the 4,222 objects left, in one request) and was deleted at once.
`resources.mjs leftovers --stage reg` then found nothing, and the account's inventory names no `viz-reg-` resource
that was not there before. The tenants' keys and the probe's are removed from the scratch area.

## Second run: the repaired shard, 2026-12-31

**Question.** The shard was changed after the first run: it asks a ledger again sooner, has 64 such calls in flight and not four, and
puts ledgers that do not answer last (D111; `design/reviews/d111-registration.md`, REG-1 to REG-13). On Cloudflare, with this code:

1. Is a new tenant's first write still never refused, and how long does it take to make one? (`create`, 25 tenants, as in section 1.)
2. How long until a shard that knows none of 300 tenants has all of them registered, when all come at once and none of their ledgers has
   ever run? And with four calls at once, as before? (`burst`: `ensureStream`, which is what a write does before it is taken, on a shard of the probe's own.)
3. What does a new tenant cost now? (`usage`, as in section 5, whose figures are for the code before.)

**Names, expiry, deletion**: as in the plan above (`viz-reg-*`), from an export of the branch's head; `VIZ_STAGE_EXPIRES_AT` and the probe's deadline four hours after the start.
**Worst-case cost, modelled:** 25 tenants of six streams and 600 streams of the bursts with a ledger each, one hour: about 100,000 rows written (US$0.10), 8,000 R2 writes and
lists (US$0.04), requests, CPU and duration US$0.10: **under US$0.30**; expected about US$0.10.

Everything above in this section was written before anything was deployed.

### What was measured

On Cloudflare, 2026-12-31, 16:47 to 16:50 UTC, commit `222cdf7`, driven from this repository's build machine.

**1. New tenants.** 25 tenants, 250 first requests (as in section 1 of the first run): **none refused, one attempt each**. Creating a tenant took
2,090 / 2,398 / 2,499 ms (p50 / p90 / max; B: 1,918 / 2,266 / 2,377), the first request was stored 2,688 / 3,052 / 3,450 ms after the start of that,
the last of ten 2,741 / 3,120 / 3,552 ms.

**2. A shard that knows none of its tenants**, 300 at once, every ledger running for the first time. Until the stream is registered, s:

| Calls to ledgers at once | First | Median | p90 | Last |
|---|---|---|---|---|
| 64, as it is now | 1.3 | 3.3 | 4.9 | 5.4 |
| 64, a second shard and 300 other tenants | 1.1 | 3.3 | 4.9 | 6.1 |
| 4, as it was | 1.6 | 32.5 | 58.5 | 64.8 |

The tenants were asked for by one Worker, each again a quarter of a second after it was not registered yet, and none needed more than four
questions. With stand-in ledgers in workerd the same change was from 43 s to 3 s for 1,000 tenants (D111); here a ledger's first
registration also includes its first start and its log's first write to R2.

**3. What a new tenant costs**: the same as before the repairs. Read from Cloudflare's analytics by object name (`usage.mjs --labels d,burst`, 16:45 to 16:52 UTC):

| What | Objects | Requests | Alarms | SQLite rows written |
|---|---|---|---|---|
| 25 new tenants: their ledgers (six streams each) | 25 | 518 (21 each; before 18) | 25 | 2,250 (90 each, as before) |
| the bursts: three shards, 900 new streams | 3 | 2,360 (2.6 a stream; before 2.4 to 3) | 174 (0.2 a stream; before 1) | 2,787 (3.1 a stream; before 3) |
| the bursts: 900 ledgers of one stream | 900 | 2,834 (3.1 each) | 900 | 53,880 (60 each) |

So 108 rows a tenant, as in section 5, three requests more to its ledger, and one alarm for many streams instead of one for each. Control's own objects wrote 30 rows
a tenant here, because this run also made each tenant a key for its senders. The ledgers were sampled (1.7 and 3.5), the shards nearly whole (1.5).

**4. The end-to-end suites** ran against the same stage before it was deleted (all but the web app's, which this stage did not have): 16:50 to 17:29 UTC. The results are in the pull request that switches D111 on.

### Created and deleted

Stage `reg` from `222cdf7` at 16:45 UTC and again from `0ee5b50` (the same shard, with `main` below it and its engine) at 17:20; the probe Worker; two tenants for the limits suite and one for the others beside the 25 above.
**Deleted on 31 December, 17:31 to 17:49 UTC**: the probe and the suites' sink first, then everything else with `resources.mjs destroy --stage reg` (the bucket's objects one at a time, about 2.5 a second). The account's inventory names nothing
of `viz-reg-` afterwards. Keys removed. **Cost** at list prices with no included allowance, from Cloudflare's analytics: US$0.12 without the
Durable Objects of the end-to-end suites. Of it US$0.06 is requests, CPU, R2, queues and KV from 16:45 to 17:50 UTC, and US$0.06 the objects of points 1 to 3 (60,000 rows written).
What the suites' objects used is not known: the analytics answer nothing for the objects of a deleted stage (asked at 18:16 and 18:45 UTC). **Read the usage before deleting a stage.**
The worst case stated before the run was US$0.30.
