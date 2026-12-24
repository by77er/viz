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
| `driver.mjs` | Puts the probe up and down; creates tenants and sends the first request of one sender per slot on every way in (Remote Write, OTLP metrics, traces and logs, Loki push), each sent again as the refusal says; keeps senders writing across a release and checks that a query answers every stored request once; changes a tenant's pool. `VIZ_TREE`, `STATE` |
| `clients.mjs` | Real senders: Prometheus with `remote_write` and the OpenTelemetry Collector with `otlphttp`, default retry settings, writing under names that edge routes to a chosen slot; compares what they sent with what a query answers, sample by sample for Prometheus. The binaries are given with `--bin` and never committed |

Tools reused: `spikes/s11-large-ledger/inventory.mjs` (the account's inventory),
`spikes/s10-signals-trial/analytics.mjs` (usage).

## Results

Nothing deployed yet.
