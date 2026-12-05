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
the ingest cron stop by themselves then; the probe refuses everything after it). The stage is deleted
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
