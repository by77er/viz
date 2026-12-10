# S21: the app smoke check against a stage that serves the docs (2026-12-10)

**Status: planned; nothing is deployed yet.**

## Why

The production deploy of `94529bf` (main, pull request #31) failed its smoke test and was rolled back
automatically; production stayed on `13bd537`. The docs check passed. The web app check failed with
13 problems: it took every reference in the app's document for a file of the app's build, so it expected
the build's file headers on `/index.md`, `/llms.txt`, `/docs`, `/docs/mcp`, `/openapi.json` and
`/.well-known/api-catalog` (pages and files of the public site, D98) and asked `GET /mcp` (the MCP
endpoint: 405). The unit tests ran the check against a fixture document without those links.

The fix (`deploy/smoke.mjs` `checkApp`) tells them apart by the gateway's own roots
(`contracts/site.json` and `deploy/gateway/src/api-roots.json`, through `deploy/lib/app.mjs`): a site
path must answer 200 and not with the app's document; an API path is not fetched as a file. This stage
shows the fixed check passing against a real deployment that serves both the app and the docs.

## Plan, names and worst-case cost (written 2026-12-10 04:10 UTC, before anything was deployed)

**From where.** `/home/user/viz-docs` on the branch `claude/cloudflare-observability-platform-ibaqya-docsfix`
(`origin/main` `94529bf` and the fix). Both engines built in this worktree (`CARGO_BUILD_JOBS=2`); the
web app built by `deploy.sh` in an export of its sources, `node_modules` linked (`VIZ_SKIP_NPM_CI=1`; a
stage only).

**What.** `deploy/deploy.sh --stage docsfix`, with `VIZ_STAGE_EXPIRES_AT=2026-12-10T12:00:00Z`: every
Worker as `viz-docsfix-<component>` on the account's workers subdomain, and the stage's R2 bucket, KV namespace and queues,
each named `viz-docsfix-…`. No custom domain, no route, no DNS. Then its smoke test, the web app check
included (`deploy.sh` runs it; no `SMOKE_KEY`, so the data check is skipped, as in production's run).

**Worst-case cost, stated before anything runs** (modelled, Workers Paid list rates): one release, at most
one rollback, two or three smoke runs of a few hundred requests each, a few page loads by hand; Durable
Object requests in the hundreds, KV writes under 50, R2 operations under 100, queue messages under 100;
the ruler's alarms and cron stop by themselves at the expiry. Under US$0.01 modelled; **stated as under
US$1 worst case** (S16, an app stage with four releases, measured about US$0.003).

**Expiry and deletion.** `VIZ_STAGE_EXPIRES_AT` = 2026-12-10T12:00:00Z. Deleted with
`node deploy/resources.mjs destroy --stage docsfix` as soon as the smoke test has passed, then the
account's Workers, buckets, KV namespaces and queues are listed for anything named `viz-docsfix-`, which
must be nothing. The account's workers subdomain is not written here or anywhere in the repository.
