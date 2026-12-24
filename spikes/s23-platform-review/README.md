# S23: a stage for reviewing how viz is deployed, upgraded, rolled back, watched and loaded

**Status (2026-12-24 00:45 UTC): planned. Nothing is deployed yet.** This section and the next were
written before the first deploy.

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
