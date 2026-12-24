# S25: the bootstrap's wait, and the steps of the end-to-end workflow, on a stage

**Status (2026-12-24 01:26 UTC): planned. Nothing is deployed yet.** This section and the next were
written before the first deploy.

## Why

Two things of D109's change can only be seen on Cloudflare:

- **The bootstrap's wait and its clean-up.** `deploy/bootstrap.mjs` asks again while a location has not taken
  up the version with its one-time secret, for up to 90 s, and deletes the secret when it is stopped
  (`deploy/README.md`, "Bootstrap"). Ten tenants made one after another show how long the wait really is and
  whether the bound is enough; Ctrl-C at three points shows the clean-up against the real API.
- **`.github/workflows/e2e.yml` cannot run before it is on `main`.** Its steps are `deploy/e2e.sh`, so
  the script is run by hand: once step by step, as the workflow does, and once whole (`all`),
  interrupted while the suites run, which must still delete everything.

## Plan, names and worst-case cost (written before anything was deployed)

**Names.** Only names that start with `viz-ci-`: the stage `ci` as `deploy/deploy.sh --stage ci` makes it
(Workers `viz-ci-{publisher,ingest,control,query,ruler,mcp,gateway}`, only the gateway with a public
address, on workers.dev; R2 bucket `viz-ci-lake`; KV namespace `viz-ci-config`; queues
`viz-ci-{flush,flush-dlq,maint,maint-dlq}`; six rate limit namespace ids) and the webhook receiver
`viz-ci-sink`. No custom domain, no route, no DNS record. `deploy/resources.mjs list --stage ci` said at
01:18 UTC that none of them exists.

**From where.** A clean checkout of this branch, with `e2e/` and the receiver as they stand on the
branch `…-e2e`. The engines are the ones CI built for `c98a86f` (`VIZ_WASM_PREBUILT=1`); `engine/` is
the same tree.

**Worst-case cost, stated before anything runs** (modelled at Workers Paid list prices, allowances
ignored): two deploys, under US$0.02; about 20 bootstraps, each two Worker versions and a handful of
requests; the suites as they stand, a few thousand requests from one client; the stage awake for up to
three hours, about US$0.10 of Durable Object time if a dozen objects never slept. **Stated as US$1
worst case.**

**Expiry.** `deploy/e2e.sh` sets `VIZ_STAGE_EXPIRES_AT` three hours after each deploy: the ruler and the
receiver stop by themselves then. The stage is deleted at the end of each run, and checked to be gone.

**Keys** are generated into files of mode 0600 in the scratch area, never printed, and removed at the end.
