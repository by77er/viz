# S21: the app smoke check against a stage that serves the docs (2026-12-10)

**Status (2026-12-10 04:15 UTC): done; the stage is destroyed and nothing named `viz-docsfix-` remains.** The fixed smoke test passed against the stage, the web app check included; the smoke test of `94529bf` failed against the same stage with production's 13 problems.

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
shows the fixed check passing against a real deployment that serves both the app and the docs, with one gap
found afterwards: the catalog was not checked (step 2, "After the stage").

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

## What was deployed and run

All times UTC, 2026-12-10. The release id is the branch's commit `6cc20b1` (`VIZ_RELEASE_SHA`); the web app
build is `f4cc77512c64`, the build production's failed deploy served.

1. **04:10:51 to 04:11:11, refused (exit 3).** `deploy.sh --stage docsfix` created the stage's resources (R2
   bucket `viz-docsfix-lake`, KV namespace `viz-docsfix-config`, queues `viz-docsfix-flush`, `-flush-dlq`,
   `-maint`, `-maint-dlq`, and six rate limit namespace ids for viz-docsfix-control's OAuth bindings), then
   the release refused before uploading anything: a new stage's Durable Object migrations must be
   acknowledged.
2. **04:11:27 to 04:13:14, deployed (exit 0).** The same, with `VIZ_ACK_MIGRATIONS="viz-publisher@v1
   viz-ingest@v1 viz-control@v1 viz-query@v1 viz-ruler@v2"`: seven Workers `viz-docsfix-{publisher,ingest,
   control,query,ruler,mcp,gateway}` uploaded and promoted, then `deploy.sh`'s smoke test, **passed**:
   - `/healthz` healthy after 1 attempt;
   - "the web app (build f4cc77512c64) is served as app/serve.json says: 31 requests, every file with the
     bytes the release staged": five of the six site links (`/index.md`, `/llms.txt`, `/docs`, `/docs/mcp`,
     `/openapi.json`) asked as the site's, `/mcp` not asked. **`/.well-known/api-catalog` was not checked**:
     the check tested the API roots before the site's, and the catalog lies under the API prefix `/.well-known/`
     while being an exact site path, so it was skipped without a word. The review of pull request #32 found
     this; see "After the stage" below;
   - "the docs, /llms.txt, /openapi.json and the MCP challenge answer as D98 says: 6 requests";
   - the data check skipped (no `SMOKE_KEY`), as in production's run.
3. **About 04:14, the counterfactual.** `deploy/smoke.mjs` as it is at `94529bf`, run against the same stage
   (from a copy of the tree outside git, the stage's generated manifest): **FAILED at the web app, 13
   problems**, the production log's 13 line for line, `GET /mcp: 405; the document asks for it` included.
4. **04:14:35 to 04:14:43, destroyed.** `node deploy/resources.mjs destroy --stage docsfix`: the four queue
   consumers, the seven Workers, the four queues, the KV namespace and the R2 bucket (0 objects). Its
   leftover check listed the account: Workers, R2, KV, queues, domains and Durable Object namespaces
   named `viz-docsfix-`: **none**.

**After the stage (2026-12-10, nothing redeployed).** The review of pull request #32 found that `checkApp`
skipped `/.well-known/api-catalog` (above). `checkApp` now tests the site's roots first, so an exact site path
under an API root is the site's (`/mcp/server-card` would have been skipped the same way had the document
linked it). The unit tests now show the catalog fetched (`test/app-serve.test.mjs` against the real gateway in
local workerd, `test/app-http.test.mjs`), a broken case shows a 404 from it reported, and a fifth "smoke docsfix"
mutant puts the API test back first: killed. The stage was not deployed again, so the catalog's answer on
Cloudflare through `checkApp` is not measured here; the docs check of step 2 does not fetch it either (it checks only that `/docs`'s Link header names
`rel="api-catalog"`).

**Cost.** Not read from the analytics API: the stage lived under four minutes, and a deleted Worker's rows
are kept under `__unknown__` with every other deleted script's, so its share cannot be told apart after the
fact. By the counts above (one release, two smoke runs of about 40 requests each, no load) it is far under the
modelled US$0.01, and under the stated worst case of US$1.
