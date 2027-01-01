# Deploy

How viz gets from a commit on `main` to `viz.bitcru.sh` (and `vis.bitcru.sh`, kept for data senders during a transition: "Hostnames", D75), and back again. **`RUNNING.md`** beside this file is for
whoever runs a viz: what to do when something is wrong, and how to put one up in an account of your own.

This directory holds
the deploy tooling, the public gateway Worker, and the record of the trial on Cloudflare. It
changes no component: everything it needs from one is under "Needed changes".

| File | What it does |
|---|---|
| `workers.json` | Which Workers exist, in dependency order (callees first), which are deployed, and why the others are not. Deployment-wide settings: domain, observability sampling, Durable Object code-update mode, resource names, shared vars |
| `configure.mjs` | Generates each Worker's production (or staged) wrangler config into `generated/` from the component's own `wrangler.jsonc`; D70's gate on viz-control's rate limits, `OAUTH_PUBLIC`, and no `placement` on viz-control and viz-mcp ("Rate limits in front of OAuth") |
| `resources.mjs` | Creates the R2 bucket, KV namespace and queues (idempotent), and gives viz-control's Rate Limiting bindings namespace ids of their own (reads the account's bindings; creates nothing); `destroy --stage` deletes a stage and frees its ids |
| `release.mjs` | Upload every Worker, then promote callees first; the migration gate; release records (with schema and format versions, rollback floors, and whether the release is forward-only); rollback of a record (or `--only` some of its Workers, the others judged as they serve), refused across a forward-only release, under a format version a restored Worker does not read, below a rollback floor, or across the OAuth key's creation or rotation; `plan`; `passed` (after a smoke test: this release is what a later deploy goes back to) |
| `lib/r2-batch.mjs` | Deletes up to 1,000 R2 objects with one call of the S3 API; used by `resources.mjs destroy` |
| `lib/good.mjs` | The last good release (D120): the record in the deployment's own R2 bucket of the versions that last passed a smoke test or were put back by a rollback, and what a deploy that fails goes back to ("What a deploy goes back to") |
| `lib/losses.mjs`, `test/losses.test.mjs` | What a release takes away from a Worker that serves: bindings, settings, crons, queue consumers ("What a release takes away") |
| `lib/drawn.mjs`, `test/drawn.test.mjs` | Opens the built start page in Chrome where the app is built, before anything is deployed, and refuses a build that draws nothing or whose scripts throw |
| `lib/formats.mjs` | Reads each Worker's format versions (written and read) from its components' `FORMATS` maps and read lists, for the manifest, the `VIZ_FORMATS` var of each version, and the rollback check (D69) |
| `lib/floors.mjs` | Rollback floors a switch raises (`INGEST_SIGNALS`; `OAUTH_PUBLIC`): which Workers, how each is judged (schema version or a `VIZ_FLOORS` stamp), and the deploy and rollback refusals, or a forward-only mark where a rule says so (D64, D69) |
| `lib/secrets.mjs` | Worker secrets the deploy generates (viz-control's `OAUTH_CLIENT_KEY`): put on the release's upload only where missing, value on wrangler's stdin, replaced only when asked, never on another run's upload, never on a viz-control without its rate limits (D70); rollbacks across its creation or rotation refused ("Worker secrets the deploy generates") |
| `lib/domains.mjs` | The custom domains a release gives the gateway, checked against the account's before anything is uploaded: never detach one it holds, never take another Worker's, exactly the manifest's (D75, "Hostnames") |
| `lib/schemas.mjs` | Reads every Durable Object class's `SchemaSpec` from the component sources (esbuild, no Worker run) for the manifest, the `VIZ_SCHEMAS` var of each version, and the rollback check |
| `app.mjs`, `lib/app.mjs` | The web app (D74, "The web app"): reads `app/serve.json` (the specification of how the build is served; anything in it this code does not know, or that lies in the API's part of the path space, is refused). `app.mjs handover` builds the app in an export of its sources outside the checkout, where no credential is, and writes the build with a description (`dist/`, `build.json`); `app.mjs build --from` takes that as data, verifies it against the checkout, stages what wrangler uploads (the build's files and a generated `_headers`, never `index.html`), writes the stamp `generated/<target>/app.json`, keeps the earlier builds' files a page already open may ask for, and says why a build may not be released ("Who can read the Cloudflare token") |
| `deploy.sh` | The whole deploy: WASM, `npm ci` (no install scripts, no credentials in their environment), the web app's build taken over or made without credentials, resources, configure, release, smoke test, the record of a release that passed, automatic rollback. `--install-only`: the installs alone, for a step without secrets |
| `smoke.mjs` | `/healthz` until the release just promoted answers; in production the hosts (viz the issuer; vis serves a data path and 308s OAuth and the web app's documents, D75; `/mcp` and its metadata on each host name that host's resource and the one issuer, D102); then the web app as `app/serve.json` says it is served (where the release serves one; every file of the version compared byte for byte with what was staged), and a real Remote Write and a query that must return it within 60 s; each check runs whatever the others found. Then the public docs (D98): `/docs`, its Markdown, `/llms.txt`, `/openapi.json` and the unauthenticated MCP challenge, and the page a browser gets at `/oauth/authorize`: its script opens `/connect` and its policy allows that script (D107) (`--no-docs` after a rollback). Writes `generated/<target>/smoke.json` |
| `gateway/src/api-roots.json` | The API's part of the path space (`/api/`, `/v1/`, `/loki/`, `/oauth/`, `/.well-known/`, `/mcp`, `/healthz`): the gateway routes nothing outside it and serves no document inside it, and `lib/app.mjs` reads the same file to refuse a `serve.json` that puts a file there |
| `records/app-stage-evidence.json`, `scripts/app-stage-evidence.mjs` | The record that a stage went before the first production release with the web app, and the script that writes a stage's entry from what its deploy left in `generated/` ("A stage before production"). The file does not exist until a stage has been deployed |
| `bootstrap.mjs` | A tenant's owner key (D83: signs in to the web app and manages keys), through a one-time token |
| `load.mjs` | Steady write and read load with a cutover report (used by the trial) |
| `gateway/` | `viz-gateway`, the Worker on `viz.bitcru.sh` and `vis.bitcru.sh` (D75), and its tests |
| `gateway/src/health.ts` | The public `GET /healthz`: every Worker behind the gateway asked for its health (`contracts/health.ts`), what it found kept for a few seconds per isolate ("Health") |
| `gateway/src/site.ts`, `gateway/test/site.test.ts` | The public docs and discovery files (D98): `docs/site.json` served by path with its headers, the Markdown answer to `Accept: text/markdown`, the origin of a stage; held to `contracts/site.json` (see "The public docs") |
| `stage/` | The one shim a staged deployment needs (queue names, see "Needed changes" 1) |
| `trial/` | Trial 2: `sink/index.ts`, a webhook receiver Worker for a stage, and `trial2.mjs`, which drives a stage end to end (monitors, alerting, MCP) and reports. Trial 3: `probe/index.ts`, a stand-in for the ruler's `SINK` binding |
| `ci/matrix.mjs` | Which components CI checks in this checkout, and what each of them needs for it |
| `ci/component.mjs` | The same for one component on your machine: `node deploy/ci/component.mjs <component>` installs what its tests need, builds the engines if they are not there, and runs the type check, the tests and the further checks that CI runs. `--setup` stops after the first part, `--print` only says what it would do (`test/component.test.mjs`) |
| `ci/front-page.mjs` | Tries the front page: each command of README.md's "Run it on your machine" as it is printed, then what the page promises of them. `.github/workflows/front-page.yml` runs it on an empty machine: when a pull request changes the page or what its commands run, and on Mondays |
| `ci/browsers.mjs`, `ci/browsers/` | The suites that need a browser: the jobs, what each runs and reads, which a pull request's files start, and running one by hand; and the lockfile that pins Playwright for them ("In a browser", D109) |
| `ci/passed.mjs` | The verdict of the check "CI passed": every job that had something to do ran and passed |
| `ci/mutants-check.cjs` | What a mutation harness's `--check` does: each mutant's text still occurs in its file, once; nothing is run or written. `test/mutants-check.test.mjs` runs it for every harness in the repository. It also runs each harness in a copy where no test can start: a harness must first show that the tests pass without a mutant, and otherwise say so and exit with 2, because a run whose tests could not start proves nothing |
| `e2e.sh` | The end-to-end suites on a stage made for the run and deleted after it ("End to end, on a stage") |
| `ci/app-build.mjs` | CI, in `app/` after the export build (`app.mjs handover --release ci-export`): the build read by `app/serve.json`'s rules as the deploy reads it |
| `scripts/mutants-app.mjs` | Mutation check of the web app's path from sources to a release (`lib/app.mjs`, `app.mjs`, its use in `configure.mjs`, `release.mjs`, `smoke.mjs`, `deploy.sh`, the CI matrix, the deploy workflow's job boundary; run on a copy of the whole tracked tree; `--check` lists mutants that no longer apply and changes nothing). The Worker's part is in `gateway/scripts/mutants.mjs` |
| `test/app.test.mjs`, `test/app-http.test.mjs`, `test/app-serve.test.mjs`, `gateway/test/app.test.ts`, `test/fixtures/app-build/` | The web app: the build pipeline, the handover and the release gate against the fake account; how a kept file is fetched and what the smoke test asks and compares, against a small server that misbehaves in one chosen way (the real `fetch`); the gateway with the staged build in local workerd (`wrangler dev --local`), requests sent raw; the Worker's part under vitest. All read `app/serve.json` itself. The fixture is a seven-file build laid out as the app's |
| `scripts/mutants-release.mjs` | Mutation check of the schema, format and floor rules in `release.mjs`, `configure.mjs`, `lib/schemas.mjs`, `lib/formats.mjs`, `lib/floors.mjs`, of the class-binding allowlist and viz-mcp's bindings, of the workflow's main-only gate, of D70's gate in `configure.mjs`, of the rate-limit ids in `resources.mjs`, of phase 2's retry of a version or a Worker Cloudflare does not find yet, and of what a deploy goes back to (`lib/good.mjs`, `deploy.sh`) (run on a copy; a mutant may name the test files that hold it) |
| `scripts/mutants-ci.mjs` | Mutation check of the browser jobs' choice and running, "CI passed", `e2e.sh`, and the rules the workflow files keep (run on a copy) |
| `scripts/mutants-bootstrap.mjs` | Mutation check of `bootstrap.mjs`, `lib/owner.mjs` and `lib/keyfile.mjs`: the hand-over of the keys, the wait, a run stopped by a signal (run on a copy) |
| `test/bootstrap-turns.test.mjs` | Two bootstraps of one gateway at once: the second waits; and what is left of a run that is stopped |
| `lib/checks.mjs`, `test/checks.test.mjs`, `test/fake-viz.mjs`, `scripts/mutants-smoke.mjs` | What the smoke test asks with a key ("What the smoke test checks"), its tests against a small viz that is broken in one way after another, and the mutation check |
| `scripts/mutants-secrets.mjs` | Mutation check of the generated secrets (`lib/secrets.mjs`, its use in `release.mjs`, stdin in `lib/wrangler.mjs`, the API timeout in `lib/cf.mjs`, D70's gate on the key; run on a copy) |
| `test/fake-wrangler.mjs` | A stand-in for wrangler that the end-to-end tests (`secrets`, `release-checks`, `review-d69`, `workflow`, `oauth-gate`, `upgrade-production`) run as a real child process (`VIZ_WRANGLER_BIN`, tests only), with `test/fake-account.mjs` answering the Cloudflare API from the same state (versions show their vars, secrets and Rate Limiting bindings) |
| `test/upgrade-production.test.mjs`, `test/fixtures/production-fb77292.json` | The first release this tool makes over production as deployed on 2026-11-19 from fb77292 ("The first release over the 2026-11-19 production"), run on the release before the signals switch; the switch release over it refused by the floors, and after a release at the floors, allowed ("The signals switch (D91)"); the fixture holds the vars fb77292's own configure.mjs generates for production |
| `test/oauth-gate.test.mjs`, `test/resources.test.mjs` | D70's gate on the key and the oauth-public floor, end to end; the rate-limit id allocation |
| `test/good.test.mjs` | What a deploy goes back to: after a deploy that was stopped at each point, with and without a record of the last good release, through the real `release.mjs` over the fake account, and `deploy.sh` run whole; a first deployment that Cloudflare answers 10007 |
| `test/health.test.mjs` | What each Worker looks for when asked for its health, held to the bindings its config names; the health contract's functions |
| `records/<sha>.formats.json`, `scripts/record-formats.mjs` | The format versions a release from before format records writes and reads, made from its own sources (`git archive`) by this tree's `lib/formats.mjs`; release.mjs uses one wherever a record or version of that release declares none. Today: fb77292 (review of D69, round 2, M2-1) |
| `resources.json` | KV namespace ids by title (not secret; rewritten by `resources.mjs`) |
| `generated/` | Build output: configs, manifests, release records. Git-ignored |

## How a push to main becomes a deployment

```
push to main
  └─ .github/workflows/deploy.yml   (concurrency group deploy-production; one run at a time)
       ├─ checks: ci.yml, the jobs a pull request runs but for the browser suites, which ran for the
       │    pull request (D109); builds both WASM engines once. No secret
       ├─ app-build (no secret, no environment): app.mjs handover = the web app built in an export
       │    of this commit's sources outside the checkout (npm ci and `npm run build` there), read by
       │    app/serve.json's rules, uploaded as artifact app-build-<sha>: dist/ and build.json
       └─ deploy (GitHub environment "production"; no secret in the job's env, see "Who can read
          the Cloudflare token"):
            0. refuse any ref but main (an older commit's own tooling never runs: "Rollback")
            1. download the WASM modules the checks built and tested, and the web app's build, the
               latter outside the checkout
            2. deploy.sh --install-only    npm ci --ignore-scripts (deploy/, stack/, control/,
                                            query/, ruler/, mcp/), in a step without secrets
            3. acknowledgements: dispatch input + "Migration:" and "Drops:" trailers of every commit
               since the release serving now (read from the version tag on Cloudflare)   [token]
            4. deploy/deploy.sh                                                     [token]
                 app.mjs build --from       the handed-over build, taken as data: verified against
                                            this checkout (the sources' hash, serve.json, every
                                            file's SHA-256) and staged for viz-gateway; no npm, no
                                            code of app/ runs here. A build that is refused stops
                                            here, before anything on Cloudflare is changed
                 resources.mjs ensure       R2 viz-lake, KV viz-config, queues viz-flush, viz-maint,
                                            viz-flush-dlq, viz-maint-dlq; viz-control's six Rate Limiting
                                            namespace ids (the account's bindings read, nothing created)
                 configure.mjs              generated/production/*.jsonc + manifest.json; refuses a
                                            viz-control without its rate limits (D70), a web app
                                            build that is missing, stale or altered (D74), and a
                                            LIMIT_CEILINGS its readers cannot use (D85: parsed by
                                            contracts/limits.mjs, as control and edge parse it)
                 smoke.mjs before           with a key: does it work, and which checks of the
                                            data fail already ("What works before the deploy")
                 release.mjs deploy         plan → refuse unacknowledged migrations and losses
                                            ("What a release takes away"), again a web
                                            app build that is not this release's, and the first
                                            release with the web app when no stage is recorded to
                                            have gone before it (exit 3)
                                            phase 1: upload every Worker (serves nothing); viz-control's
                                                     OAUTH_CLIENT_KEY put on its upload if missing
                                            phase 2: promote viz-publisher, viz-ingest, viz-query,
                                                     viz-control, viz-ruler, viz-mcp, viz-gateway
                 smoke.mjs                  /healthz until the new release answers in every Worker; the
                                            web app as app/serve.json says it is served, every file
                                            byte for byte; with the key in SMOKE_KEY, whether
                                            data is kept, stored and answered ("What the smoke test
                                            checks"). All of them run, whatever one finds
                 on smoke failure           back to the last good release and fail; where nothing may be
                                            put back (a migration, a forward-only release), or only
                                            what had failed before fails, or no_automatic_rollback
                                            was set: fail, and say so
            5. upload the release record, and the web app's stamp (app.json: every file of the
               build with its SHA-256), as artifact release-<sha> (90 days) and print the record
               in the job summary
```

A manual run (`workflow_dispatch`) does the same with an `acknowledge_migrations` input, or,
with `rollback_to: <sha>`, restores the release recorded for that commit instead. Either only on
`main`: a run on any other ref is refused before checkout (D69; review of D69, M-2).
`no_automatic_rollback` leaves the new release where it is when its smoke test fails ("What works
before the deploy"). Two more inputs are the web app's: `app_drop_kept_files` (keep no file of earlier builds in this release:
how a known-bad build's files stop being served, "Update in place") and
`app_without_stage_evidence` (the owner's reason to make the first production release with the
app although no stage is recorded to have gone before it, "A stage before production").

## Topology and routes

```
        viz.bitcru.sh (canonical) + vis.bitcru.sh (alias, D75): Workers custom domains of viz-gateway;
                                   │       no DNS record is created by hand
                              viz-gateway  ── routes by host, then by path, adds x-viz-route; serves the web app on viz (D74)
     ┌───────────────┬─────────────┼──────────────┬─────────────────┬──────────────┬──────────────────────┐
  INGEST           QUERY         CONTROL          RULER             MCP          TENANT (DO, by script_name)
     │               │             │                │                 │          only for /api/v1/bootstrap
 viz-ingest      viz-query    viz-control       viz-ruler          viz-mcp
 edge, Shard,    Leaf DOs;    Tenant DO         Ruler, Notifier,   stateless; QUERY, CONTROL,
 Ledger, Flush,  SHARD and    (keys,            RulerIndex DOs;    RULER service bindings,
 4 consumers,    LEDGER from  dashboards,       QUERY, SINK and    each call with the caller's
 hourly cron,    viz-ingest   settings);        INGEST service     own key; OAUTH: control's
 RecordedSamples              OAuthIntrospection bindings; TENANT  OAuthIntrospection
 and                          entrypoint;       (control's         entrypoint (no DO binding)
 TenantStreams                STREAMS: ingest's Tenant) by script_name;
 entrypoints                  TenantStreams (D111);
                              QUERY: viz-query (D139)
     │ PUBLISHER (DO, by script_name): nudged by    cron */15
     │ maintenance runs, asked before deletion
 viz-publisher: Publisher DO, one per cell (Iceberg metadata in viz-lake); no route, no cron
     └──── R2 viz-lake, KV viz-config (ingest, query, control, ruler and mcp read it), queues ────┘
```

| Path | Goes to | Notes |
|---|---|---|
| `POST /api/v1/write` | viz-ingest | Remote Write 1.0 |
| `POST /v1/metrics` | viz-ingest | OTLP/HTTP metrics |
| `POST /api/v1/push` | viz-ingest | the same as `/api/v1/write`, at the path that senders to Mimir and Cortex have in their configuration (grafana.com/docs/mimir/latest/references/http-api/, "Remote write"; served since 2027-01-01, D116) |
| `/api/v1/query`, `/query_range`, `/labels`, `/series`, `/metadata`, `/api/v1/label/*`, `/api/v1/status/*` | viz-query | |
| `/api/v1/plan` (exactly) | viz-query | what a query would read, without running it (added 2026-11-19; the ruler and mcp reach it through their own `QUERY` bindings) |
| `POST /v1/traces`, `POST /v1/logs` (exactly) | viz-ingest | OTLP/HTTP traces and logs, the OTLP default paths (opentelemetry.io/docs/specs/otlp/, "OTLP/HTTP Request", read 2026-11-19). edge serves them only while `INGEST_SIGNALS` names the signal, else 404 (added 2026-11-19, stage 3 of traces and logs) |
| `POST /loki/api/v1/push` (exactly) | viz-ingest | Loki push (grafana.com/docs/loki/latest/reference/loki-http-api/, read 2026-11-19); edge serves it only while `INGEST_SIGNALS` names `logs` |
| Tempo: `/api/traces/<id>`, `/api/v2/traces/<id>`, `/api/search`, `/api/search/tags`, `/api/v2/search/tags`, `/api/search/tag/<tag>/values`, `/api/v2/search/tag/<tag>/values`, `/api/metrics/query_range`, `/api/metrics/query`, `/api/echo` | viz-query | the paths of the "Query" section of grafana.com/docs/tempo/latest/api_docs/ (read 2026-11-19) that viz-query serves (`query/src/sigroutes.ts`); exact paths, a path parameter is one non-empty segment. viz-query answers them only while `QUERY_SIGNALS` names `traces`, else 404. `GET /api/echo` ("Returns status code 200 and body `echo` when the query frontend is up"), the check a Grafana Tempo data source may make, answers `echo` behind the key like every path (D62; query review m-4; routed 2026-11-26). Tempo's `POST /api/v2/traces/diff` has the shape of a trace id and reaches viz-query, which does not serve it (an invalid id) |
| Loki: `/loki/api/v1/query`, `/query_range`, `/labels`, `/label/<name>/values`, `/series` | viz-query | the query paths of grafana.com/docs/loki/latest/reference/loki-http-api/ that viz-query serves; only while `QUERY_SIGNALS` names `logs`, else 404. Every other `/loki/…` path (tail, index stats and volume, patterns, detected fields, rules, delete, format_query, status), Loki's `/otlp/v1/logs`, the deprecated `/api/prom/…` and Tempo's `/api/status/buildinfo`, `/api/overrides` are 404 at the gateway |
| `/api/v1/control`, `/api/v1/control/*` | viz-control | |
| `GET /api/v1/rules`, `GET /api/v1/alerts`, `/api/v1/monitors`, `/api/v1/monitors/*` | viz-ruler | Prometheus' rule and alert reads, and the monitors API (monitors, groups, rule files, backtest, detectors, notifier config, silences): `ruler/src/http.ts` `ROUTES`. `/api/v2/alerts` (Alertmanager ingestion) is not served |
| `/mcp` (exactly), `/api/v1/agent`, `/api/v1/agent/*` | viz-mcp | MCP over Streamable HTTP, and the same tools as JSON. `/mcp/` and `/mcp/x` are 404 at the gateway |
| `/.well-known/oauth-protected-resource`, `/.well-known/oauth-protected-resource/mcp` (exactly) | viz-mcp | OAuth protected resource metadata of `/mcp` (RFC 9728, D44) |
| `/.well-known/oauth-authorization-server`, `/oauth/register`, `/oauth/authorize`, `/oauth/token`, `/oauth/revoke` (exactly) | viz-control | The OAuth authorization server for MCP clients (D44; methods in `control/README.md`). `/oauth/register` answers 503 and is not advertised while viz-control has no `OAUTH_CLIENT_KEY`, which the deploy generates ("Worker secrets the deploy generates"), and only on a viz-control with its six Rate Limiting bindings ("Rate limits in front of OAuth"). `configure.mjs` sets `PUBLIC_URL` for viz-control (the issuer), viz-mcp (the resource's origin) and the gateway, and `APP_URL` for viz-mcp, from the deployment's one origin (production: `https://` + `workers.json` `domain`; a stage: its gateway's workers.dev URL), overriding a component that disagrees (with a warning in production), so they cannot differ. Served on viz only: on vis these paths are a 308 ("Hostnames") |
| `GET /healthz` | the gateway | asks every Worker behind it through its service binding; 200 `healthy`, or 503 when one does not answer or lacks a binding it cannot work without; names each such Worker, and one that serves another release ("Health") |
| `POST /api/v1/bootstrap` | the gateway | exists only while the one-time secret is set ("Bootstrap") |
| `GET`, `HEAD` a `documents` path of `app/serve.json`, exactly (2026-12-24: `/`, `/explore`, `/dashboards`, `/monitors`, `/help`, `/settings`, `/connect`) | the gateway | the web app's document, from the gateway's `VIZ_APP` variable, with the document headers of `app/serve.json` (the Content-Security-Policy, `Cache-Control: no-cache`, `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Cross-Origin-Opener-Policy`), an `ETag`, and `x-viz-route: app`; 304 to a revalidation that names the tag. Any other method: the 404 below ("The web app") |
| `GET`, `HEAD` `/assets/<file>`, `/favicon.svg`, where the file is in this version's build | Cloudflare, **not the Worker** | viz-gateway's static assets, by exact path: `Cache-Control: public, max-age=31536000, immutable` and `nosniff` for a hashed asset, a day for the icon, the content type `app/serve.json` names for the extension. No `x-viz-route`. Another method: 405 from Cloudflare, no body |
| anything else | the gateway | 404, JSON listing the entry points, `Cache-Control: no-store`. Also an unknown API path opened in a browser, a hashed asset this version does not hold, `/index.html`, `/explore/`: never the document |

The gateway is transparent: the incoming `Request` is handed to the backend as it arrived
(method, URL with query string, headers, body stream) and the backend's `Response` comes back
with its status, status text and every header, body streamed, plus `X-Content-Type-Options: nosniff` and `x-viz-route:
ingest|query|control|ruler|mcp|health|bootstrap|gateway|redirect`. A backend that throws becomes a retryable
502 with `Retry-After: 1`.

### Health

`GET /healthz` needs no key. The gateway asks viz-ingest, viz-query, viz-control, viz-ruler, viz-mcp and viz-publisher
for `/healthz` through its service bindings (none of theirs is public) and answers in JSON (`contracts/health.ts`):

| Field | What it says |
|---|---|
| `status` | `healthy` (HTTP 200), or `unhealthy` (HTTP 503): a Worker does not answer within 5 s, or lacks a binding it cannot work without, or has a setting it refuses. A reader takes any other word by the HTTP status |
| `release` | The release of the gateway that answered |
| `backends.<name>` | `ok`, `status`, `ms`; what the Worker says of itself: its `release`, `missing` (bindings it cannot work without, and settings it refuses, by name), `absent` (bindings it runs without). Null where it does not say, as a release from before this did not |
| `notes` | One sentence for each Worker that does not answer, lacks a binding or serves another release than the gateway. Another release alone is no fault: it is so during every deploy, and after a rollback of some Workers |
| `checkedMsAgo` | How old the answer is: an isolate keeps what it found for 5 s and asks once however many callers wait, so that a stranger who asks in a loop does not make seven requests of each |

It names Workers by role, bindings by the names the source has, and a release by its commit; no bucket, queue, namespace, address or
value of a setting. What a Worker keeps for whoever may read its own answer (viz-control's rate limits and its OAuth key: set or absent)
is not passed on. **It says that the Workers answer and have what they need, not that data flows**: a queue that delivers
nothing, or a cron that never fires, leaves it `healthy`. That is what the smoke test is for.

### Schemes (D137)

viz is served over https. In production the zone redirects plain http before the gateway is asked (seen on 2026-12-24 for
`/`, `/docs` and `/healthz`; that setting is the zone's, not this repository's). Where nothing does so, on a stage's
workers.dev name for example, the gateway answers plain http itself, on every host but a loopback one:

| Over plain http | Answer |
|---|---|
| A path of the API (`gateway/src/api-roots.json`), a method other than GET and HEAD, or a request with `Authorization` | 403, `errorType` `https_required`, with the https address; no backend is asked. With a credential, the message says to replace it |
| Any other GET or HEAD (a page) | 308 to the same address over https, `no-store`, also with a `Cookie`: viz sets none |
| `localhost`, `127.0.0.1`, `[::1]` | served as over https: `wrangler dev` and `app/real` run the gateway there. A development machine reached by another name or address needs https |

An alias host names the canonical host's address in both. Every https answer of the gateway on the canonical host carries
`Strict-Transport-Security: max-age=86400`: one day to begin with, to be raised once it has been in production without
trouble. Not on an alias host, not on a workers.dev name, and without `includeSubDomains` and `preload` (the zone holds sites
that are not viz's). The static files that Cloudflare serves before the Worker runs (`/assets/…`) do not carry it; the
document that names them does.

## What the smoke test checks

What the table below says of data, control, agents and rules is asked only where the smoke test has a key ("The key of the smoke test").

`smoke.mjs` runs after every deploy and after every rollback, over the public address, and by hand at any time: `node
deploy/smoke.mjs`, with `--stage <name>` for a stage. First it waits until `/healthz` answers 200 and the gateway and every
Worker behind it serve the release just promoted. Then the hosts, the web app and the docs are checked one after another, and
beside them all the checks that need the key at once, each for a minute or a minute and a half at most. Every result is reported,
and one failure fails the deploy.

| Check | What must be so |
|---|---|
| `metrics` | nine samples sent by Remote Write come back from PromQL, those and no others |
| `logs` | three records sent by OTLP come back from LogQL, line for line |
| `traces` | a trace of three spans sent by OTLP comes back whole by its id, and TraceQL finds it and only it |
| `storage` | 4,500 log lines (4.5 MB, about a tenth of that on the wire) are flushed to R2, listed by the ledger and read back from the file, all of them (`X-Viz-Files-Read`). An ingest shard answers reads of what it holds itself, so without this a viz that never stores anything passes |
| `control` | `whoami` knows the key and its scopes |
| `agents` | the tool `query` of `/mcp` computes what it is asked |
| `rules` | the tenant's rules are evaluated within a minute and a half of the question. With a key that may write rules: a recording rule made for this run is evaluated, and its result comes back as a sample |
| the web app, the hosts, the docs | they are served as "The web app (D74)", "Hostnames (D75)" and "The public docs (D98)" say; these three need no key |

### The key of the smoke test

`SMOKE_KEY` is an API key of any tenant, with the scopes `write`, `read` and `monitors:read`: `bootstrap.mjs --smoke-key-file` makes
one ("One-time setup"). A tenant of its own is best, since every deploy leaves some megabytes in it until its retention removes
them. For production it is the secret `SMOKE_KEY` of the GitHub environment `production`:

```
gh secret set SMOKE_KEY --env production --repo <owner>/<repository> < ./smoke.key
```

For a deploy from a shell it is the variable `SMOKE_KEY`: `SMOKE_KEY="$(cat ./smoke.key)" deploy/deploy.sh …`. The
file is read by the shell, so the key is in no command line that a process listing shows. The key is never printed, nor is its tenant.

- **Without it nothing of the table above is checked** but the web app, the hosts and the docs: a release that stores nothing
  passes. The smoke test then passes on the rest and says so: as a warning in its log, in the deploy's summary, on GitHub as an
  annotation of the run, and in `smoke.json`. The warning names the checks that were not made and how to set the key.
- `rules` asks when the tenant's watchdog was last evaluated. A tenant in which no rule was ever saved has none, and the check is
  then "not checked". With the scope `monitors:write` besides, the check saves a recording rule of its own (`viz-deploy-…`), waits
  for its result and deletes it, which works in any tenant. Give that scope only to a key of a tenant kept for this.

### What works before the deploy

A deploy with a key runs the checks of the data twice: before it uploads anything, against the release that serves, and after
(`smoke.mjs before`; D120). A viz that works answers the first in seconds; one in trouble in up to a minute and a half.

- **A key that this viz does not accept, or that lacks `write` or `read`, is asked again after the deploy.** If it works by then, the checks
  are made. If not, it is treated as no key, with the same warning: an expired key puts no release back. A key that worked before the
  deploy and does not after it is a fault of the release.
- **A key that is refused before and after, where what served had not passed either, ends the deploy with exit 1**: either the key is at fault,
  or both releases are, for example the same broken one deployed twice. The new release stays and is not recorded as the last good one.
- **A check that had already failed does not put the release that served back**: that release fails it too, and this one may be its
  repair, which needs longer to take effect than the smoke test waits. This holds only where what served is what the deploy would go
  back to. Over the broken half of a stopped deploy, or a release that never passed, it goes back to the last good release as always. When nothing else fails, the new release stays, the
  deploy fails, and its summary names the checks, and the command that puts the other release back all the same. A check that fails
  only since the deploy, or the web app, the hosts or the docs, rolls back as always.
- **`VIZ_NO_ROLLBACK=1`, in the workflow the input `no_automatic_rollback`**, leaves the release where it is whatever its smoke test
  finds. A promotion that fails half-way still puts back what it had promoted.

A release that stays this way is not recorded as the last good one. The next deploy that passes is, the same commit deployed again too. Until a
deploy passes, the next one that fails, also one that a push to `main` starts, puts the last good release back. Merge nothing until what failed
works, or start the workflow by hand with `no_automatic_rollback`.

**After a rollback** (`--after-rollback`, which `deploy.sh` and the workflow use) it expects the releases that `rollback.json`
says were put back, and leaves out what compares with this checkout's manifest or asks for what an older release may not have:
the hosts, the web app and the docs. With a key, the data path is checked after every rollback.

## Hostnames (D75)

`viz.bitcru.sh` is the address. `vis.bitcru.sh`, the address until D75, stays attached to
viz-gateway for a transition that ends only on the owner's word; removing it is a change of its own.
The gateway decides by host (`gateway/src/index.ts`, `PUBLIC_URL` and `VIZ_HOST_ALIASES` from
`configure.mjs`):

| Host | Path | Answer |
|---|---|---|
| `viz.bitcru.sh` | everything | as in the table above |
| `vis.bitcru.sh` | the data paths: ingest (`/api/v1/write`, `/api/v1/push`, `/v1/metrics`, `/v1/traces`, `/v1/logs`, `/loki/api/v1/push`), every viz-query path above (Prometheus, Tempo, Loki), and `/api/v1/rules`, `/api/v1/alerts`; since D102 also `/mcp`, `/.well-known/oauth-protected-resource/mcp` and `/.well-known/oauth-protected-resource` | served exactly as on viz, **no redirect** (a Remote Write sender may not follow one on POST, and most clients drop `Authorization` when a redirect changes host), with `Deprecation: @1795824000` (RFC 9745 §2.1: 2026-11-28T00:00:00Z, when vis was deprecated) and `Link: <https://viz.bitcru.sh<path>>; rel="successor-version"` added (a backend's own `Link` is kept) |
| `vis.bitcru.sh` | everything else that reaches the Worker: the authorization server (`/oauth/*`, `/.well-known/oauth-authorization-server`), `/api/v1/agent…`, `/api/v1/control…`, `/api/v1/monitors…`, `/api/v1/bootstrap`, `/healthz`, the web app's documents (`/`, `/explore`, …), a hashed asset this version does not hold, any other path | **308** to the same path and query on viz (method and body kept; never 301/302, which may turn POST into GET), `Cache-Control: no-store` (a rollback to a release before D75 serves vis again), `x-viz-route: redirect`, no backend asked. The authorization server is never answered under vis: one issuer |
| `vis.bitcru.sh` | a file of this version's build (`/assets/<hashed>`, `/favicon.svg`) | answered by Cloudflare's asset layer before the Worker runs, 200 with the file's headers, as on viz ("The app on vis.bitcru.sh", below) |
| any other host | everything | as on viz (only the custom domains reach the production gateway; a stage is reached on workers.dev) |

**What this means.** Data senders and data sources on vis keep working; API keys are not bound to a
host. A script calling control, monitors or the agent API on vis gets a 308 and, as most clients drop
`Authorization` across hosts, a 401 at viz: it must change its base URL. **An MCP client given
`https://vis.bitcru.sh/mcp` connects there since D102**: viz-mcp, reached on vis, is the resource
`https://vis.bitcru.sh/mcp` (its 401 and metadata name it; `VIZ_HOST_ALIASES` reaches viz-mcp and
viz-control as well as the gateway, `configure.mjs` filling it in every Worker that declares it),
the authorization server at viz issues tokens for it, and those tokens are good on vis only
(`mcp/test/clients.test.ts`, both official SDKs). Between D75 and D102 such clients had to reconnect at
`https://viz.bitcru.sh/mcp`, since discovery that started at vis ended at metadata naming viz, which
RFC 9728 §3.3 tells a client to reject. A grant approved for `https://vis.bitcru.sh/mcp` since D102
is good on vis and only there: its refresh token refreshes, and its access token
is `inactive` (`audience`) at viz's `/mcp`. One approved before D75, when vis was the origin, stays
refused (`ALIAS_GRANTS_NOT_BEFORE_MS`, `contracts/oauth.ts`). The rule D75 introduced still holds for any resource the
deployment no longer serves: `resource=` naming it is `invalid_target`, its access tokens are
`inactive`, its refresh tokens and codes `invalid_grant` (`control/test/moved.test.ts`, with an
origin that is no alias; `control/test/alias.test.ts`; `gateway/test/hosts.test.ts`). D75 and D102
have the alternatives and the rest.

**How the tooling holds both, and no other.** `configure.mjs` gives production's gateway one
`routes` list, `domain` first, then each `domain_aliases` host, all `custom_domain: true`, and no
other Worker any route; a stage none. `wrangler triggers deploy` (after each promotion) and
`wrangler deploy` (a new or migrating Worker) send that list in one `PUT …/domains/records` with
`override_scope: true`: the Worker's set of custom domains **becomes** the list, so a host left out
is detached; and run without a terminal (the workflow) they also send `override_existing_origin` and
`override_existing_dns_record`, so a listed host that is another Worker's custom domain, or has a DNS
record already, is taken over (wrangler 4.164.0, `publishCustomDomains` in `wrangler-dist/cli.js`,
read here). So before anything is uploaded (and in `release.mjs plan`) the account's custom domains
are read (`GET /workers/domains`, as `resources.mjs` reads them) and `lib/domains.mjs` refuses a
production release whose gateway config would detach a host the gateway holds now, would take a host
another Worker holds, differs from the manifest's hosts, or has a zone route; and any route on
another Worker or in a stage. A rollback restores versions only (`versions deploy --name`) and never
applies triggers, so it changes no hostname. `resources.mjs destroy` is for stages only and deletes
only the custom domains of the stage's own Workers.

**Not checked by the tooling: a DNS record that already exists for `viz.bitcru.sh`.** It would be
replaced without a question (`override_existing_dns_record`). The token is not known to read the
zone's DNS records, so the owner checks the zone before the first deploy of this change (dashboard:
bitcru.sh → DNS → Records, no record named `viz`).

**Stages** are unaffected (workers.dev only, no custom domain); their `PUBLIC_URL` (issuer, resource)
and `APP_URL` are their gateway's workers.dev URL (finding S13-1, `spikes/s13-upgrade-trial/`). The
account's workers.dev subdomain is read from the API when `configure.mjs --stage` runs (as `smoke.mjs`
reads it), or taken from `VIZ_WORKERS_SUBDOMAIN`; it is never written into the repository. With
`--ids-optional` and neither, a placeholder stands in (such a manifest is never deployed).

**After the first production deploy of D75**, `smoke.mjs` checks, retrying until the health timeout:
`https://viz.bitcru.sh/.well-known/oauth-authorization-server` is 200 with issuer
`https://viz.bitcru.sh`; `POST https://vis.bitcru.sh/api/v1/write` (no credential) is answered by
ingest (`x-viz-route: ingest`, a 401), not redirected, with `Deprecation` and the successor `Link`;
`GET https://vis.bitcru.sh/.well-known/oauth-authorization-server` is a 308 to the same path on viz;
and, where the release serves the web app, `GET https://vis.bitcru.sh<document>` for every document of
`app/serve.json` and for a hashed asset no build has is a 308 to the same path on viz, not kept.
Then what an MCP client does first, on viz and on vis (D102, D103): `POST /mcp` (`initialize`, no
credential) is a 401 whose challenge names that host's own
`/.well-known/oauth-protected-resource/mcp` and the scopes; that document is 200, names
`https://<that host>/mcp` as the resource and `https://viz.bitcru.sh` as its only authorization
server; `/.well-known/oauth-protected-resource` is the 404 that names it; and vis serves all three
itself, with `Deprecation` and the successor `Link`. A redirect of any of them on vis is a failure: it
is what ended a client's sign-in there between D75 and D102.
A failed check fails the smoke test (the web app's and the data checks still run and are reported), which rolls the release back as any failed smoke test does. The
smoke test after a rollback skips these checks (`--no-hosts`): the release restored may predate D75 or D102.

### The app on vis.bitcru.sh (D75 with D74)

The web app is served on `viz.bitcru.sh` only. Its page calls the API on its own origin with the key
it holds per origin (`sessionStorage`), and on vis every call that is not a data path would itself be
a 308 that drops `Authorization`, so a page on vis could not work; one issuer, one origin. So on vis:

| What | Who answers | Answer |
|---|---|---|
| a document (`GET`/`HEAD` of a `documents` path of `app/serve.json`, any query) | the Worker | **308** to the same path and query on viz, `no-store`, `x-viz-route: redirect`; never the page, never a 304 (also for an `If-None-Match` naming the document's tag), no policy |
| a path that is the app's but not a file of this version (a missing hashed asset, `/index.html`, `/explore/`) | the Worker | **308** to viz, where it is the JSON 404 |
| a file of this version's build (`/assets/<hashed>`, `/favicon.svg`) | **Cloudflare's asset layer, before the Worker runs** | 200 with the file's headers, exactly as on viz |
| aliases configured but unreadable | the Worker | 500 for a document on a host that may be an alias, never the page; viz still serves it |

**Why the files are answered on vis, and why that is accepted.** With `run_worker_first: false`
(D74 point 1) Cloudflare answers a path that is a file of the version before the Worker is invoked,
on every hostname routed to the Worker; `run_worker_first` takes path patterns, not hosts, and an
asset-first request carries no host rule (read: Cloudflare's Static Assets routing documentation,
2026-11-26; **observed** in local workerd, wrangler 4.164.0: `test/app-serve.test.mjs`, "D75 with D74,
on the alias host", a request with `Host: vis.bitcru.sh` for a file of the build is 200 without the
Worker, a document and a missing asset are the Worker's 308). Accepted because: the files are public
and content-hashed, the same bytes viz serves; no page on vis asks for them, since every document there
redirects and the page's references are relative, so they load from viz; serving them is free (D74,
"Cost of it"); and they are no data path left on vis to hide traffic that should move (a request for
one shows in vis's analytics like any other). What was weighed: `run_worker_first: true` so that the
Worker can redirect them too (D74 (a)): every asset of every page load on viz becomes a billed Worker
request and waits for an invocation, to redirect requests no page makes; a zone redirect rule for
`vis.bitcru.sh/assets/*`: zone configuration outside this tooling (D75 (f)); serving the app on vis
as well: two origins, with the API calls on vis redirected. **Would change if** the analytics for vis
show requests for `/assets/` (then the zone rule, or the transition's end), or `run_worker_first` gains
a host condition.

**What checks it.** `gateway/test/app.test.ts`, "the app on an alias host" (vitest: every document by
GET, HEAD and POST with and without a query, a revalidation, a missing asset, `/index.html`, `/explore/`
and the icon reaching the Worker, a browser following the redirect, the canonical host and a stage's
host serving the page, no aliases, unreadable aliases); `test/app-serve.test.mjs` (the asset layer and
the Worker together in local workerd); `test/smoke.test.mjs` (the production smoke test's host checks
with the app, and `smoke()` itself); `test/domains.test.mjs`, the last test (the hostnames and the
first release's stage evidence are two gates). A stage cannot show the alias at all (it has no custom
domain): the first production deploy's smoke test is where vis is first seen serving this.

**Ending the transition** (a separate change, on the owner's word or when analytics show no traffic
to vis for the agreed days): remove the entry from `domain_aliases` and change `lib/domains.mjs` to
allow that one detachment; the next production deploy detaches vis.

**Six connections.** Spike S1 (`spikes/s1-fanout-r2/README.md`, measured on Cloudflare,
2026-11-18) found that the six-connection limit applies to R2 binding reads and that a callee
reached through a service binding spends from its caller's budget: 96 R2 reads through 96
service-bound callees took the same ~720 ms as six-at-a-time from one invocation, while
Durable Object leaves had their own budgets (96 reads in 312 ms). The spike measured a Worker
bound to *itself*; a callee that is a different script was "expected to share the budget too;
not tested". So viz-ingest, viz-query and viz-control, called through the gateway, share the
gateway request's six. (viz-control plans the queries of a dashboard that is written at viz-query,
three at a time, D139: what is over six waits.) That is acceptable here because none of them fans out from the
Worker itself: an ingest request makes one `Shard.append` per slot the tenant's rows land on
(a tenant spreads over `spread` = 2 slots, so 1 to 2 calls), and the query Worker reads R2
only through `Leaf` Durable Objects (its coordinator "never touches R2"), each of which has
its own six. The only way to hit the shared limit is a request with more than six
simultaneous subrequests from the Worker, which neither path makes.

The two Workers added later are different. **viz-ruler** is called through the gateway only
for its API (one or a few Durable Object calls per request), but its rule ticks run in `Ruler`
Durable Objects, each with its own six, and call viz-query through a service binding, which
then spends from the Ruler object's six; one query can itself open several connections (the
ledger, then shards and leaves in parallel). So the ruler lets **one engine call per Ruler
object be in flight at a time** (`ruler/src/engine.ts`, decision D39), and its webhooks go out
from the `Notifier`, another object. **viz-mcp** behind the gateway shares the gateway
request's six with everything it calls: `read_dashboard` runs up to six queries at once
(`MCP_LIMITS.maxParallel`), and their own fan-out then queues inside the platform rather than
failing (the measured behaviour of spike S1 is waiting, not errors). Not measured for mcp; see
"Known risks".

## Releases: upload, then promote

What Cloudflare documents, and what the pipeline does about it. Read on 2026-11-18.

| Platform fact | Source | What the pipeline does |
|---|---|---|
| A version is code + bindings + compatibility settings; a deployment says which version(s) serve. `wrangler deploy` creates a version and deploys it at 100%; the two steps can be decoupled. Storage state (KV, R2, Durable Objects) is not versioned | [Versions & deployments](https://developers.cloudflare.com/workers/configuration/versions-and-deployments/) | Phase 1 `wrangler versions upload --tag <sha>` for every Worker; nothing serves it. Phase 2 `wrangler versions deploy <id>@100%` in order |
| Two Workers joined by a service binding "may be at different points in their own gradual deployment"; overrides do not work for RPC | [Gradual deployments](https://developers.cloudflare.com/workers/configuration/versions-and-deployments/gradual-deployments/), [Version overrides](https://developers.cloudflare.com/workers/versions-and-deployments/version-overrides/) | Promote callees before callers (viz-ingest, viz-control, viz-query, viz-gateway) so a caller never runs ahead of what it calls; roll back in the reverse order. Both directions of skew still happen while a deployment propagates, so every RPC and format must work across one release (`contracts/COMPATIBILITY.md` §1, §3) |
| Each Durable Object is assigned one version per deployment, "will not change until you create a new deployment", and "will only be reset when it is assigned a different version" | [Gradual deployments with Durable Objects](https://developers.cloudflare.com/workers/versions-and-deployments/gradual-deployments/with-durable-objects/) | Deploy at 100%, never a percentage split: every object moves once per release |
| An active object adopts new code when it hibernates or when `max_delay` expires (default `deferred`, 300 s); `immediate` resets it at once; the reset affects in-memory state only and callers see "Durable Object reset because its code was updated." | [Durable Objects code updates](https://developers.cloudflare.com/durable-objects/deployments/durable-objects-code-updates/), [Troubleshooting](https://developers.cloudflare.com/durable-objects/observability/troubleshooting/) | `--durable-objects-code-update-mode "deferred 30s"` (workers.json): in-flight requests get up to 30 s, and the old code stops serving within about half a minute instead of five minutes. What a caller sees at that reset is not documented beyond the message, so it was measured: objects moved 29.7 to 29.9 s after their Worker, and at 20 requests a second no caller saw an error (trial) |
| Versions that change a Durable Object class's lifecycle (the `migrations` array or `exports`) "cannot be uploaded"; apply them with `wrangler deploy`; migrations "are atomic operations and cannot be gradually deployed" | [With Durable Objects](https://developers.cloudflare.com/workers/versions-and-deployments/gradual-deployments/with-durable-objects/#durable-object-class-lifecycle-changes), [Migrations (legacy)](https://developers.cloudflare.com/durable-objects/reference/durable-object-class-migrations-legacy/) | A Worker whose config adds a migration (or that does not exist yet) is only bundled in phase 1 and goes out with `wrangler deploy` at its turn in phase 2 |
| Rollback cannot go "to any version prior to the one that included" a class lifecycle change; rollback is blocked when a binding's resource no longer exists; "errors could occur" if data structures changed | [Rollbacks](https://developers.cloudflare.com/workers/configuration/versions-and-deployments/rollbacks/), [With Durable Objects](https://developers.cloudflare.com/workers/versions-and-deployments/gradual-deployments/with-durable-objects/) | `release.mjs rollback` refuses when any Worker's migration tag in force differs from the recorded one |
| Only the 100 most recent versions can be deployed or rolled back to | [Rollbacks](https://developers.cloudflare.com/workers/configuration/versions-and-deployments/rollbacks/) | The rollback checks the version still exists and says so if it does not |
| The script list carries `migration_tag`, "the tag of the Durable Object migration that was most recently applied" | [API: list scripts](https://developers.cloudflare.com/api/resources/workers/subresources/scripts/methods/list/) | How the pipeline learns the migration in force |
| Version affinity (`Cloudflare-Workers-Version-Key`) only holds "while the deployment configuration stays the same" and needs a zone route for header rules | [Version affinity](https://developers.cloudflare.com/workers/versions-and-deployments/gradual-deployments/version-affinity/) | Not used: no split deployments, nothing to stick to |
| Routes, custom domains, crons and queue consumers are not part of a version | wrangler 4.164.0: `versions upload` prints "Changes to triggers (routes, custom domains, cron schedules, etc) must be applied with the command wrangler triggers deploy"; its source shows `triggers deploy` also updates workers.dev and queue consumers. Wrangler calls `triggers deploy` "an experimental command" | After each `versions deploy`, `wrangler triggers deploy` with the same config. A rollback restores versions (code, bindings, vars), not triggers |
| A pending run in a concurrency group is replaced by a newer one ("at most one … pending") | [GitHub: control concurrency](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency) | The newest commit is the one deployed after a running deploy |

Not documented, so measured in the trial below: what an ingest client and a query client see
while the write path's Durable Objects move to a new version under load, and whether any
acknowledged sample is lost across it.

Every release sets `VIZ_RELEASE=<sha>` in every Worker's vars, so every Worker gets a new
version and every Durable Object moves to it, even when a Worker's code did not change. This
keeps "which release is serving" a single answer (also shown by `/healthz`), and it means the
cutover the trial measures happens on every deploy.

### Phase 2: a version not found yet

**Measured on Cloudflare, 2026-12-10** (the production deploy of `5538e83`, its job log): `wrangler
versions upload` of viz-ingest reported version `1a65edb8-…` (created 05:04:34.09Z). At 05:04:58Z
`wrangler versions deploy` of it listed the version under "Fetching versions", then failed on GET
`/workers/scripts/viz-ingest/versions/1a65edb8-…` with "The requested Worker version could not be
found" `[code: 100146]`, about 24.7 s after the version was created: the version list showed it and
a read of it by id did not (read-after-write, as S9 saw for 2 of 16 reads; "Worker secrets the deploy
generates"). The release then rolled back the one Worker it had promoted (viz-publisher) and
production stayed on the previous release (`3baaeee`), as "When a deploy fails" says for phase 2.

Since then, phase 2 deploys a version this run made (an upload, or the keyed version of a generated
secret) through `deployFresh` in `release.mjs`, within one freshness budget (`freshBudget()`,
`VIZ_FRESH_READ_MS`, 60 s in `deploy.sh` and 10 s where `release.mjs` runs alone, D106; the same helper
the secret steps use): it reads the version
until the API shows it, then runs `versions deploy`; on 100146 (and on no other error) it reads the
deployment, takes the version already at 100% as done (the failed attempt took effect; nothing is
deployed again), and otherwise deploys again with backoff from 250 ms, doubling, each retry logged,
until the budget is spent. A 100146 past the budget fails the release as before, and what was
promoted is put back. A rollback (`versions deploy --name` of a recorded version) is not retried.
**Not known**: how long such a version stays unreadable. One incident is all there is, and the read
still failed 24.7 s after the upload; 60 s is chosen above it, and whether that is enough is not
measured. If it recurs, raise `VIZ_FRESH_READ_MS` in the deploy job
(`.github/workflows/deploy.yml`) further and record what the log shows.

### Phase 2: a Worker not found yet

A Worker that does not exist yet goes out with `wrangler deploy`, which makes it, uploads its version and then asks
Cloudflare for the Worker to set its routes, crons and queues. **Measured on Cloudflare**: that last question can be
answered "This Worker does not exist on your account" `[code: 10007]`, seconds after the Worker was made. It was in each
of the three trials that deployed to an empty stage: once at the gateway (Trial 2), at four Workers one after another
(2026-11-19, `spikes/s10-signals-trial/`), and at viz-control 54 s into a first deployment (2026-12-24).

`deployNew` in `release.mjs` then runs the whole `wrangler deploy` again (the version is there, its routes, crons and queue
consumers may not be), with backoff, within the same freshness budget as above, counted from the first such answer.
`deploy.sh` sets that budget to 60 s wherever it runs. Only for a Worker that did not exist when the run began, and only on
that code: for a Worker that was there before, the answer means it is gone. Past the budget the deploy stops and says to
**run the same command again**: Workers that were made are then found, and the run goes on from them. The same is said when
100146 outlasts the budget, since nothing is wrong with the release in either case.

## Worker secrets the deploy generates

One today: **`OAUTH_CLIENT_KEY` on viz-control**, the HMAC-SHA-256 key that signs the OAuth client
registrations of MCP clients (`control/src/oauth.ts`, D44). Without it (or with fewer than 32
characters) `/oauth/register` answers 503 and is not advertised. Replacing it invalidates every
registered client: they register again; grants and tokens are unaffected. Decision D53.

What Cloudflare and wrangler do, read 2026-11-19 (wrangler is read in the pinned 4.164.0, whose
licence is MIT OR Apache-2.0):

| Fact | Source | What the deploy does |
|---|---|---|
| "`wrangler secret put` creates a new version of the Worker and deploys it immediately." "If using gradual deployments, instead use the `wrangler versions secret put` command": it "will only create a new version of the Worker, that can then be deployed using `wrangler versions deploy`" | [Secrets](https://developers.cloudflare.com/workers/configuration/secrets/); [Wrangler commands](https://developers.cloudflare.com/workers/wrangler/commands/workers/) ("This action creates a new version of the Worker and deploys it immediately") | `versions secret put`, never `secret put`: nothing is deployed outside phase 2 |
| `versions secret put` patches the **newest** version (`PATCH …/versions/latest` with the secret in `env`), tags it with `--tag` and `--message`, reads the value from stdin when stdin is not a terminal, and fails (10222) on a Worker with no version | wrangler source, `src/versions/secrets/put.ts` and `index.ts` | Runs right after viz-control's upload, once the newest version is checked to be that upload and to carry this run's `VIZ_DEPLOY_RUN`; the new version must then list the secret and carry this release's `VIZ_RELEASE` and this run's `VIZ_DEPLOY_RUN` (below); it is tagged with the release |
| `secret put` is refused (10214, 10215) while the newest version is not the deployed one, "to prevent accidental deployment when using Worker versions and secrets together"; on a Worker that does not exist it creates one whose code is `export default { fetch() {} }`, answering yes by itself in CI | wrangler source, `src/secret/index.ts` | Not used here. (`bootstrap.mjs` uses it on the gateway, which exists by then) |
| "secrets are never deleted by deployments"; wrangler uploads with `keep_bindings: ["secret_text", "secret_key"]`, which the API calls "binding types to keep from previous_upload"; an `inherit` binding's version "Defaults to "latest"" | [Wrangler commands](https://developers.cloudflare.com/workers/wrangler/commands/workers/); [API: upload a version](https://developers.cloudflare.com/api/resources/workers/subresources/scripts/subresources/versions/methods/create/); wrangler source. **Measured on Cloudflare, 2026-11-19, S9**: an upload inherits the **newest** version's secrets, whatever made it, not the deployed version's | Once made, the key rides along on every later version and the deploy only checks it is there |
| The API lists "the names of secrets bound to a Worker script" (from which version is not said); a version's `resources.bindings` list secrets by name and type | [API: list secrets](https://developers.cloudflare.com/api/resources/workers/subresources/scripts/subresources/secrets/methods/list/); the version API. **Measured, S9**: the list names the **newest** version's secrets, not the serving one's | Presence is judged by name only, on versions: the one to be promoted, and, for the refusal below, the serving ones and every one newer. The secret list is not read (it adds nothing to that scan) |
| A version read straight after it is created is sometimes not there yet | **Measured, S9**: 2 of 16 such reads failed, a 404 and a version without the secret just put, both on a Worker about a minute old; later reads saw it after 193–368 ms | The upload (or the version just deployed) and the keyed version are read again, backing off from 250 ms, for up to `VIZ_FRESH_READ_MS` (60 s in `deploy.sh`, D106) |
| The rollback documentation says nothing about secrets. wrangler's `rollback` handles an API error 10220 ("The following secrets have changed") by asking and retrying with `force`; `versions deploy`, which `release.mjs` rolls back with, has no `force` | [Rollbacks](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/); wrangler source, `src/versions/rollback/index.ts`; `wrangler versions deploy --help`. **Measured, S9**: a rollback to a version **without** the key is allowed and serves without it until the next deploy; one to a version whose value **differs** (across a rotation) is refused with 10220 | Both refused by `release.mjs rollback` before any Worker moves ("Rollbacks across the key", below) |

**The step.** `versions secret put` on the version this release just made, only when that version
does not carry the key:

- **viz-control uploaded in phase 1** (every release once it exists): after its `versions
  upload`, the key goes on that upload, and phase 2 promotes the keyed version in viz-control's
  turn instead of the upload. Nothing serves early, nothing but this release's code is promoted,
  a failure stops the release before phase 2 with the previous release untouched, and
  `previous.json`, the release record and any rollback name versions exactly as they served.
- **viz-control deployed with `wrangler deploy` in phase 2** (new, as on the **first production
  deploy**, or applying a Durable Object migration): there is no version to put it on before, so
  it goes on the version just deployed, and the keyed version is deployed (`versions deploy`, the
  same code-update mode) before the next Worker. On the first deploy that is before the gateway
  exists, so no request reaches viz-control without the key; a failure there stops the release
  before the gateway.

**Never over one that exists.** If viz-control has the key now (a version serving now, or a
version newer than every serving one; a serving version that cannot be read stops the release) but
the version to be promoted does not carry it, the release is **refused, exit 3, before anything is promoted**, naming where it was
seen: a new value would invalidate every registered client, and since the credential tag (D44,
review M-2) every code and token too. The upload is read again, within the freshness budget (60 s, D106), until the
key it inherited shows, not only until the upload exists (review of D69, m-7: S9 saw a fresh
version shown for a read without a secret it carried). A version newer than the serving one is what
a rollback across the release that created the key leaves behind (review of D53, m-9): before, an
upload that then did not inherit the key was given a new one silently. **What lifts this refusal**
(review of D69, m-6): neither a rollback nor deploying again. The refused upload is now the newest
version, a rollback does not change which version is newest, and the next upload inherits from it,
so every later release is refused the same way. The exit the tool offers is replacing the key on
purpose (`VIZ_ROTATE_SECRETS=OAUTH_CLIENT_KEY`), which invalidates every registered client; one
that would keep the key, an upload that inherits the secret from the keyed version by id, is not
verified ("Known risks"). Reading the newer versions costs one list call and one read per newer
version (none normally; up to the 100 Cloudflare keeps). A put is also refused when the newest
version is not this release's upload (it would build on code that is not this release).

Why not the alternatives (D53): `wrangler secret put` before phase 1 deploys the serving code plus
the key outside any release record, is refused whenever an undeployed version is newest, and
creates a placeholder Worker on the first deploy; after phase 2 it is a second deployment (the
Tenant objects move twice, and the new release serves for a while without the key);
`--secrets-file` needs the value in a file; by hand, it is forgotten and the symptom is a quiet
503. **Would change if** control verifies under two keys (then rotation can overlap and be automatic,
and a rollback across one stops breaking clients); wrangler takes secrets on stdin for `versions
upload` (then code and key in one version); or `versions deploy` takes `force` (D53).

**Another run of the same release** (review of D53, m-11; D69). Every version a run uploads or
deploys carries `VIZ_DEPLOY_RUN`, a UUID made for that run (`--var`; prefixed with the GitHub run id
in CI), and the record names it (`run`). `versions secret put` patches whatever version is newest
when Cloudflare applies it, and the keyed version keeps that version's vars, so: before the put, the
newest version must be this run's upload and carry this run's mark (else exit 3, nothing put); after
it, the keyed version must carry this run's mark, or the key went on another run's upload (one that
uploaded between the check and the put) and nothing is promoted (exit 3). The tag and message cannot
do this: the put overwrites both. What it cannot do: stop the key from **landing** on the other
run's version (the PATCH has no condition). That version is never promoted by either run (the other
promotes its own upload, or refuses because its upload is no longer the newest), but as the newest
version it is what the next upload inherits from: if the refused run was rotating, that next upload
carries the rotated key and its record says `kept` ("Known risks").

**Rollbacks across the key** (measured on Cloudflare, 2026-11-19, spike S9; D53, D69).
`release.mjs rollback` reads the restored version of viz-control and every version newer than it,
and refuses, exit 3, before any Worker moves:

- **across the release that created the key** (the restored version lacks it, a newer one carries
  it): Cloudflare allows that rollback, and the restored version serves **without** the key until
  the next deploy: `/oauth/register` 503, no `registration_endpoint`, every registered client 400
  "not registered" at `/oauth/authorize`, and (from control's code, not measured) its codes and
  tokens refused. Done anyway with `--accept-secret-loss OAUTH_CLIENT_KEY`; the next deploy brings the
  key back (uploads inherit the newest version's). deploy.sh's automatic rollback never passes it.
- **across a rotation** (a newer version was made by the deploy's put of the key, read from its
  message `…; OAUTH_CLIENT_KEY rotated|created`): Cloudflare refuses that rollback (10220) and
  `versions deploy` cannot force it; before this check the tool rolled the callers back first and
  then failed at viz-control (exit 1, a mixed deployment no record names). Refused always. Fix
  forward; or restore the other Workers only (`release.mjs rollback --record … --only
  viz-publisher,viz-ingest,…`): viz-control keeps serving, a callee newer than its callers, and
  that rollback is judged like any other, with viz-control **as it serves** (review of D69, M-1):
  refused when a format version viz-control wrote or writes is one the restored Workers do not read
  (format versions, below), or when it leaves a Worker below a rollback floor. A forced rollback
  through the API would serve the old key only until the next release took the rotated one back
  while its record says `kept` (measured): `kept` compares names, not values.

A failed promotion (phase 2) leaves a viz-control whose key the release created or rotated on that
version, and puts back only the others.

**Plan.** `release.mjs plan`, and the plan `deploy` prints first, have one line per generated
secret: `secret OAUTH_CLIENT_KEY on viz-control: not set; would be created on the version uploaded
in phase 1, before anything is promoted (32 random bytes, handed to wrangler on stdin)`, or `set
(…); kept`, or `REPLACED as asked`. The plan creates nothing: it runs no wrangler command and only
reads the API. Its JSON line carries `secrets: [{worker, name, action}]`.

**Rotation, by hand only.** No deploy replaces the key by itself. To replace it on purpose (it
leaked, say), name it in a deploy, from a clean checkout of the commit to deploy (normally
`main`), with the two Cloudflare variables set:

```
VIZ_ROTATE_SECRETS=OAUTH_CLIENT_KEY deploy/deploy.sh
node deploy/release.mjs deploy --rotate-secret OAUTH_CLIENT_KEY      # the same, after configure.mjs
node deploy/release.mjs plan --rotate-secret OAUTH_CLIENT_KEY        # what it would do; changes nothing
```

The new key goes on that release's upload exactly as a first one would, the record says
`rotated`, and every registered client must register again. A failed smoke test does **not**
roll back: the rollback across the rotation is refused before anything moves (Cloudflare would
refuse it with 10220, measured in S9), so the rotated release keeps serving and the job fails. A name the deploy does not generate is
refused, exit 3, before anything is uploaded. The workflow has no input for this yet ("Needed
changes").

**Never shown.** The value exists in the deploy process's memory and in the pipe to wrangler's
stdin. It is not on a command line, in an environment variable, in a log (wrangler's output for
the put is not relayed, and is scrubbed before it can appear in an error), in a file, or in the
release record, which says `secrets: [{ worker, name, action, versionId }]`. **Wrangler's own
debug log**: wrangler 4.164.0 writes every log level, request bodies included, to a file under
`~/.config/.wrangler/logs/` (or `WRANGLER_LOG_PATH`) unless `WRANGLER_WRITE_LOGS` is false, and
redacts bodies only while `WRANGLER_LOG_SANITIZE` is true (its default); with sanitising off in
the deploy's environment the review of D53 (m-10) found the key's PATCH body in that file with
the real wrangler. `lib/wrangler.mjs` therefore runs every wrangler command that gets something on
stdin (this put, and `bootstrap.mjs`'s `secret put`) with `WRANGLER_LOG_SANITIZE=true` and
`WRANGLER_WRITE_LOGS=false` (`SECRET_RUN_ENV`), whatever the environment says; other commands keep
the environment's settings.

## Rate limits in front of OAuth (D70)

viz-control serves OAuth publicly only behind D70's first layer: six Cloudflare Rate Limiting
bindings (`control/README.md`, "Rate limits in front of OAuth (D70)"; the review of D70, M-2, found
"required before public exposure" enforced nowhere; done here 2026-11-26). `control/wrangler.jsonc`
declares them with placeholder ids; the limits are **modelled, not measured on real traffic**:

| Binding | Limit / 60 s, per Cloudflare location |
|---|---|
| `OAUTH_RL_SOURCE` | 120 |
| `OAUTH_RL_SOURCE_48` | 1,200 |
| `OAUTH_RL_CREDENTIAL` | 5 |
| `OAUTH_RL_TENANT` | 6,000 |
| `OAUTH_RL_BEARER` | 1,200 |
| `OAUTH_RL_BEARER_TENANT` | 30,000 |

`workers.json` gives viz-control an `oauth` block: the binding names and the period are read from
control's own source (`control/src/ratelimit.ts` `LIMITERS` and `RATE_PERIOD_S`, evaluated as schemas
are), so the deploy follows control if it adds one.

**What each check refuses** (all before anything is uploaded):

| Where | Refused |
|---|---|
| `configure.mjs`, any deployment | a `ratelimits` entry whose name is not in `LIMITERS`; one bound twice; a key other than `name`, `namespace_id`, `simple`; a limit that is not a positive integer; a period other than 60 (the Worker's `Retry-After` assumes it; the platform also allows 10); a missing id (`resources.mjs` not run) unless `--ids-optional`; a placeholder that survives; an id outside viz's range; two bindings of one deployment with one id; `ratelimits` on a Worker with no `oauth` block |
| `configure.mjs`, production | a viz-control without all six, naming the missing ones (exit 1: `deploy.sh` stops before the release); `--oauth-without-rate-limits` and `--oauth-public` (stage flags) |
| `configure.mjs`, a stage | the same, unless configured `--oauth-without-rate-limits` (`VIZ_OAUTH_WITHOUT_RATE_LIMITS=1` for `deploy.sh`): the bindings are dropped, and the manifest and release record say `oauthWithoutRateLimits: true` |
| `configure.mjs` | `placement` on viz-control or viz-mcp (`no_placement` in `workers.json`: per-location budgets assume each request is counted where it arrives; review of D70, m-8); `OAUTH_PUBLIC` set by a component config or `VIZ_STAGE_VARS`; `FLUSH` in a production config (`STAGE_ONLY_VARS`: a stage's measurement knob, review of D90 m-4) |
| `release.mjs deploy` and `plan` (exit 3) | a manifest configured `--ids-optional` (its ids are placeholders); creating or rotating `OAUTH_CLIENT_KEY` on a viz-control whose generated config lacks any of the bindings its manifest records as required, each with period 60, a positive limit and an allocated id, or binds one id twice, or whose manifest records no gate at all; a stage passes only when its manifest and viz-control both say `--oauth-without-rate-limits` |
| `lib/secrets.mjs` at the put | the same check again, just before `versions secret put` (defence in depth; a `SecretRefused`) |

A key that is already there is **kept** whatever the gate says (nothing is put): the gate decides
whether OAuth is turned on, and configure has already refused a production config without the
bindings.

**Namespace ids** (`resources.mjs ensure`, every deploy). A `namespace_id` "uniquely defines this rate
limiting namespace within your Cloudflare account" (the binding page, read 2026-11-19), and the
account holds unrelated Workers. Nothing is created on Cloudflare: a namespace exists only as bindings
name it. So:

1. **Read the account, read only.** List the scripts, and for each its deployment's serving versions
   and its newest version, and collect every binding of type `ratelimit` (`namespace_id`). One script
   list, then a deployment read, a version list and one to three version reads per script, four
   scripts at a time: about 110 GET calls for the 28 scripts the account had on 2026-11-26. The
   `ratelimit` type and `namespace_id` field are wrangler's upload shape (training knowledge): **not
   read from Cloudflare's version API**; the fakes assume it (the stage trial that settles it is
   prepared, not run). What cannot be read no longer stops every deploy (review of D69, round 2,
   m2-1), but **no id is ever taken that cannot be proven free**:
   - an id that is there but cannot be a decimal number (`"abc"`) can equal no viz id: ignored,
     with a WARNING line;
   - anything else (no id, a field this does not know, a binding type that names a rate limit in
     another shape, a script whose versions cannot be read): **in doubt**. Then only ids this
     deployment's own viz-control already binds are kept (they are in use already; nothing new is
     taken), with a WARNING; an id only recorded in `resources.json` is not kept, and any new id is
     refused, naming the script (exit 1 at `resources.mjs`, before configure). So an odd binding of an
     unrelated script refuses only a deployment's first allocation (a new stage; production's first
     release) until that script is fixed or gone;
   - viz-control's own binding unreadable (the shape risk on viz's side, review M2-2) is not a doubt:
     its ids come from `resources.json`, else the same deterministic pick, with a WARNING, so a
     fix-forward deploy is not stopped.
2. **Keep** the id this deployment's own viz-control already binds under that name (its serving
   version, else its newest), else the one recorded in `resources.json`, unless another script binds
   it: an id seen on a script whose name does not start with `viz-` is **refused** (logged, a new one
   taken, the counters reset), and so is one another viz deployment (production, another stage, a
   spike) binds or has recorded.
3. **Otherwise allocate** from viz's range, `workers.json` `resources.ratelimit_ids` (7000–7999): the
   lowest free id at or after a start that the deployed name picks (FNV-1a), wrapping. Allocation is
   deterministic for one account state, so a CI checkout, whose `resources.json` starts empty, gets
   the same ids every run; two stages allocated at once from different checkouts rarely pick alike.
4. Record them in `resources.json` `ratelimit_namespaces` under `<deployed worker>/<binding>`
   (`viz-control/OAUTH_RL_SOURCE`, `viz-trial-control/OAUTH_RL_SOURCE`). `destroy --stage` removes
   the stage's entries: nothing to delete on Cloudflare.

**`OAUTH_PUBLIC`.** Every production viz-control config that passes the gate gets the plain var
`OAUTH_PUBLIC=1`; a stage only with `--oauth-public` (`VIZ_OAUTH_PUBLIC=1`), which needs the bindings.
It is the switch of the rollback floor `oauth-public` ("Rollback floors"). The record's `oauth` says,
for viz-control, the bindings' ids, whether a stage left them out as asked, and whether `OAUTH_PUBLIC`
is set.

The gateway forwards each request unchanged (`forward` passes `req`), so `CF-Connecting-IP` reaches
viz-control, and it reads no `x-real-ip`: nothing changed there. Optional and by hand, outside the
deploy: a WAF rate-limiting rule on `viz.bitcru.sh` (vis only redirects them since D75) for the four `/oauth/` paths, above the Worker's
source limit, that leaves Cloudflare's Workers address alone (`control/README.md`).

## The web app (D74)

`viz.bitcru.sh` (and a stage's gateway) serves the web app, `app/`, a single-page app whose build
is `index.html`, hashed files under `assets/` and an icon. **`app/serve.json` is the
specification** of how that build is served: which paths are documents, the asset prefix, the
other files, the headers of each kind, the content type per extension. `app/e2e/prod.cjs` is the
app's reference server for it. The gateway serves by exactly those rules, with two stated
differences from the reference server, both for a path that is a file of the build: a method
other than GET or HEAD is answered 405 with no body by Cloudflare, where the reference answers its
JSON 404, and a `Range` request gets the whole file with 200. Nothing here edits `app/` or
`design-system/`. Decision and alternatives: `design/DECISIONS.md` D74. On `vis.bitcru.sh`, the old
address, the app is not served: its documents are a 308 to viz ("The app on vis.bitcru.sh").

| Path | Answered by | With |
|---|---|---|
| a `documents` path of serve.json, exactly, GET or HEAD | the Worker | 200, the document of this version's build (from its `VIZ_APP` variable), exactly the `headers.document` of serve.json (a document of `keepsOpener` without `Cross-Origin-Opener-Policy`, and otherwise the same: D107), plus `ETag` and `x-viz-route: app`; 304 when `If-None-Match` names the tag |
| a file of this version's build under `assetsPrefix` | Cloudflare (static assets), no Worker invocation | 200, `headers.asset` and the extension's `contentTypes` entry, from the generated `_headers`; Cloudflare adds `ETag` |
| a `files` path that is in the build (`/favicon.svg`) | Cloudflare, no Worker invocation | 200, `headers.file` and its content type |
| any API path `routeOf` knows | the Worker, as before, **first** | forwarded unchanged; a document path can never be one (`parseApp` refuses a `VIZ_APP` that names one, or any path in the API's part of the path space, `gateway/src/api-roots.json`: `/api/`, `/v1/`, `/loki/`, `/oauth/`, `/.well-known/`, `/mcp`, `/healthz`). Nor can a static file sit in front of one: the asset layer answers a path that is a file before the Worker runs, so `readServe` refuses an asset prefix, file or document under those roots, reading the same file the gateway routes by |
| everything else: an unknown API path (also when a browser navigates to it), a hashed asset this version does not hold, `/index.html`, `/explore/`, `/Explore`, `/_headers`, a POST to a document | the Worker | the gateway's JSON 404, `Cache-Control: no-store`: never the document, never kept |

**How it is put together.**

- `deploy/app.mjs handover` makes the build and nothing else. It runs where no credential is (the
  workflow's `app-build` job; from `deploy.sh`, a process whose environment has none), and refuses
  to start beside one:
  1. lists the sources: what git tracks or does not ignore under `app/`, `design-system/`,
     `dashboard/src` and `contracts/` (`workers.json` `app.needs`; `dashboard/src` since 2026-11-27, when the app's
     dashboards views began to import the `viz.dashboard/v1` model by relative path: the export
     did not hold it, and the build failed there while it passed in the checkout, which is what
     an export is for) and `contracts/` (since D139 the app's mock reads a request with two of its files, and since D107 the
     approval page reads its OAuth contract), less what `workers.json` says no build reads (`not_built_from`: review
     images, screenshots, the end-to-end tests and their measurements, design fixtures and
     flows); hashes paths and contents. A link is never a source. `test/app.test.mjs` fails when
     something that the build compiles imports from a place that is not listed. For production with a release that is a commit, git must
     be able to read the checkout, at that commit, with those sources unchanged: where it cannot
     (no work tree, a checkout owned by another user) nothing is built, rather than whatever the
     directory holds;
  2. exports them to a new directory under the system's temporary directory, **outside the
     checkout**, and builds there: `npm ci` in `design-system/` and `app/`, then the app's own
     `npm run build` (its `prebuild` generates the design system's `dist/`; then `tsc --noEmit &&
     vite build`). Never in `app/` itself, and never under the repository: a build there rewrites
     generated files under whoever is working in it, can pick up ignored files no fresh checkout
     has, and resolves modules and tool configuration by walking up into `deploy/node_modules`, so
     that a dependency missing from the app's lockfile would build here and nowhere else. The
     export is removed afterwards. `VIZ_SKIP_NPM_CI=1` links the checkout's `node_modules` instead
     of installing; the result says `install: "linked"`, and production refuses that for a
     release that is a commit;
  3. reads `dist/` by serve.json's rules and refuses what they do not cover: a file that is neither
     `index.html`, under the prefix, nor listed; an extension without a content type; a link; a
     document that asks for a file the build does not hold or for another origin, or has a
     reference that is not double-quoted (it could not be checked); an inline script;
  4. writes `<out>/dist/` and `<out>/build.json`: the release, the sources' hash and commit, how
     the dependencies were installed, serve.json's hash, and every file with its SHA-256.
- `deploy/app.mjs build --from <out>` (run by `deploy.sh` before anything else touches
  Cloudflare) takes that build **as data**; it runs no `npm` and no code of `app/` or
  `design-system/`:
  1. lists and hashes the sources of its own checkout, as above (git and SHA-256 of file bytes;
     nothing of the app is executed for it), with the same demands for production;
  2. verifies the handed-over build (`readHandover`): its description is of this release, of
     sources with **this checkout's hash**, of this checkout's serve.json, and for production of
     this commit, clean, listed by git, installed from the lockfiles; `dist/` reads by serve.json's
     rules and is, file by file, what the description names (paths, sizes, SHA-256, the document,
     the build hash). Anything else is refused with every reason, and nothing is staged;
  3. keeps the earlier builds' files ("Update in place"); this is the step that reads Cloudflare;
  4. stages `deploy/generated/<target>/app/` (the build's files and `_headers`; **not**
     `index.html`) and writes `deploy/generated/<target>/app.json`: release, target, how the
     build came (`via`) and how it was installed, source hash and commit, build hash, every file
     with its SHA-256, the two variables, the serving fingerprint.
- `deploy/app.mjs build` with neither `--from` nor `--dist` does both parts in one process, for a
  stage by hand (`via: "export"`). `--dist <dir>` (a stage only) stages a bare `dist/` that
  nothing ties to the sources (`via: "prebuilt"`).
- `configure.mjs` gives the Worker that declares `app` in `workers.json` (viz-gateway, and no
  other): `assets: { directory: "app", html_handling: "none", not_found_handling: "none",
  run_worker_first: false }` (no binding: the Worker never reads a file), `VIZ_APP` (the
  document, its headers, the document paths, the build, an entity tag) and `VIZ_APP_FILES` (every
  file of the version with its SHA-256, and the kept ones with their age). Only configure sets
  these: a component config with `assets`, or a `VIZ_APP` from a component or `VIZ_STAGE_VARS`, is
  refused.
- `release.mjs` uploads the gateway's version with that config (`wrangler versions upload`, or
  `wrangler deploy` for a new Worker), so the build, the document and the code are one version:
  promoted together, rolled back together.

**"The build" is the bytes and the rules.** The build hash (in `VIZ_APP`, `VIZ_APP_FILES`, the
record, the plan's "the same build") covers `index.html`, every file, and serve.json's rules as a
browser can tell them apart: the documents, the prefix, the files, all three header blocks and
the content types (not the comment). The document's `ETag` is a hash of its bytes and of the
document's headers. So a release that only tightens the policy is another build with another
tag: a revalidation gets 200 with the new headers, not a 304 a browser may not take them from
(review of D74, m-3; Chromium's handling of headers on a 304 is training knowledge, not checked).
A headers-only release also ages the kept files by one build, as any change of build does.

### Who can read the Cloudflare token

The app's build runs third-party code: `npm ci` runs the install scripts of 158 packages
(`app/package-lock.json`; 5 more in `design-system/`), and `npm run build` runs Vite and its
plugins. **Removing a variable from a child's environment is not isolation**: a process running
as the same user can read an ancestor's environment (the review of D74, M-1, did so with a dummy
value three processes up), and can rewrite files a later step runs. What separates that code from
the token is therefore not `buildEnv`, but where it runs:

| Where | What runs third-party code there | What it can reach |
|---|---|---|
| The workflow, job `app-build` | the app's and the design system's `npm ci` (with install scripts, as `npm ci` runs them by default; whether the app would build without them was not tried, and here it does not matter) and `npm run build` | **no secret**: the job names none, has no `environment` (the Cloudflare secrets are the `production` environment's, "One-time setup"), and its checkout leaves no token on disk (`persist-credentials: false`). The workflow's own token for that job is read-only on contents. It can produce any build: see "what is trusted" below |
| The workflow, job `deploy`, the step `deploy.sh --install-only` | `npm ci --ignore-scripts` in `deploy/` and the deployed components: no package's script runs; files are unpacked | no secret in the step's environment, and none in the job's (`env` is set per step). But the unpacked files stay: **a locked dependency could carry a file that a later, token-holding step loads** (`wrangler` and what it imports run with the token, by design; so do esbuild and workerd, which wrangler starts) |
| The workflow, job `deploy`, the steps `Acknowledgements` and `deploy/deploy.sh` | viz's own scripts and `wrangler` | the token and the account id; `SMOKE_KEY` in the second. These steps run no `npm` and no code of `app/` or `design-system/`: the build arrives as an artifact, outside the checkout, and is read, hashed and copied |
| The workflow, job `rollback` | `npm ci --ignore-scripts` in `deploy/` (no secret); then `release.mjs rollback` and `smoke.mjs` (`SMOKE_KEY` only) | as for `deploy` |
| `deploy.sh` on a person's machine (a stage, or production by hand) | the installs and `app.mjs handover`, each started with every credential removed from its environment by name (`CLOUDFLARE_*`, `CF_API*`, `WRANGLER_*`, `SMOKE_KEY`, and any name with TOKEN, SECRET, PASSWORD, CREDENTIAL or KEY) | **weaker**: the same user, the same machine, and `deploy.sh` and the shell above it hold the token in their environment. The scrub keeps a credential out of the build's own environment and logs; it does not stop code that goes looking. That is the trust a local deploy places in the locked dependencies; production should come from the workflow |

What is trusted, plainly:

- **The locked dependencies of the app decide what the page is.** The handover is verified
  against the build's own description and the checkout's source hash: that shows the deploy job
  holds the intact output of the job that says it built this commit's sources. It does not show
  that the output is what those sources mean; a malicious build dependency could ship any
  script to the browser. The boundary protects the Cloudflare token and the deploy tooling, not
  the page.
- **The locked dependencies of `deploy/` and the deployed components are trusted with the
  token**, because `wrangler` runs with it and bundles their code. `--ignore-scripts` removes
  the install-time scripts, not that trust.
- **GitHub's separation of jobs** (a fresh runner per job, environment secrets given only to
  jobs that name the environment) is training knowledge and GitHub's documentation, not
  something a test here can show. `test/workflow.test.mjs` holds the workflow text to the
  shape above: no job with a secret in its `env`, no installing or building step with one, the
  build job with none at all and no environment, the deploy job building nothing.
- Installing without scripts works for `deploy/` (wrangler 4.164.0, workerd and esbuild start;
  their binaries come from optional dependencies) and for the deployed components; measured from
  a fresh export, "How it was verified".

**What is refused, and where.** All before anything is uploaded.

| Where | Refused |
|---|---|
| `app.mjs handover` (exit 1; `deploy.sh` and the `app-build` job stop) | a deploy credential in its environment; the build command fails; `dist/` is not a build serve.json covers; production with a release that is a commit while git cannot read the checkout, the checkout is at another commit, or its app sources differ from it; a linked install (`VIZ_SKIP_NPM_CI`) for such a release; a temporary directory inside the checkout; an `--out` directory that holds something else; serve.json with a rule `lib/app.mjs` does not know, an asset prefix, file or document in the API's part of the path space, a document without a Content-Security-Policy or one a cache may keep, a header that is not one line, a path that is not plain |
| `app.mjs build --from` (exit 1; `deploy.sh` stops) | the same demands on its own checkout; a handed-over build that is of another release, of other sources than this checkout holds, of another serve.json, or (production, a commit) says another commit, changed sources, sources git did not list or a linked install; a file of `dist/` whose bytes are not the description's, one the description does not name, one it names that is missing; another document; a link; no `build.json`. `--dist` (a bare build) for production |
| `configure.mjs` (exit 1) | no stamp for this release (`app.json` missing: the app was not built); a stamp of another release or target (left in `generated/` by another run: stale); sources or serve.json changed since the build (stale); a stamp that names another directory than the one uploaded; the staged directory is not what was stamped (a file altered, added or gone); a production stamp that is `prebuilt` (nothing ties it to the sources: `export` and `handover` are taken, because their stamps carry the hash of the sources they were made from and it is compared with the checkout's again); for production with a commit: git cannot read the checkout, sources git did not list, a linked install; `--without-app` for production. With `--ids-optional` (a manifest that is never deployed) a missing build is left out instead, and the manifest says `notBuilt` |
| `release.mjs deploy` and `plan` (exit 3) | every stamp problem above, checked again; a manifest whose viz-gateway says nothing of a build (configure forgot, or was not run); `withoutApp` for production, or for a stage not configured so; a generated config whose `assets` is not exactly the staged directory served asset-first by exact path, or whose `VIZ_APP` or `VIZ_APP_FILES` is not the stamp's; a manifest configured with another build than the staged one; **the first production release with the app when no stage is recorded to have gone before it** ("A stage before production") |
| the Worker, at run time | a `VIZ_APP` without a policy, with a document a cache may keep, with a header over two lines, without an entity tag, or naming as a document an API path or any path under the API's roots: no page is served at all (the 404), and the gateway logs it |

A stage may go without the app: `VIZ_WITHOUT_APP=1 deploy/deploy.sh --stage S` (configure
`--without-app`); the manifest and the release record say `withoutApp`. A stage may also be given
a build made elsewhere (`app.mjs build --stage S --dist <dir>`); its stamp says `prebuilt` and the
plan prints `PREBUILT`.

**"Handed in" for production** (D74, point 3, after its review). Before, production refused
every build it had not made in the same process. Now the rule is about what ties a build to the
release, not about which process made it: production takes a build only with a stamp whose
source hash is the hash of this checkout's sources at the release's commit (computed here, by git
and SHA-256 of file bytes, running nothing of the app), and, when it was handed over, whose every
file has the SHA-256 its description names. `prebuilt`, which has no such description, stays
refused.

**What Cloudflare does, and how each fact is known.** "Read" is Cloudflare's documentation on
2026-11-26; "observed" is `wrangler dev --local` (wrangler 4.164.0, miniflare's asset router and
asset worker) on this machine the same day, which is what `test/app-serve.test.mjs` runs; "not
verified" has neither and waits for a deploy to a stage, where `smoke.mjs` checks it.

| Fact | Known how | What depends on it |
|---|---|---|
| "A Worker version includes your code, configuration, and static assets"; "Each asset request uses the files from the selected version"; the binding "does not search other versions' assets" | read: [Version skew and static assets](https://developers.cloudflare.com/workers/versions-and-deployments/version-skew/), [Configuration and Bindings](https://developers.cloudflare.com/workers/static-assets/binding/) | the document and the files of a release are one version; a rollback restores both; "Update in place" |
| By default a path that matches an asset is served "without invoking Worker code"; "If no asset matches, Cloudflare invokes that version's `fetch()` handler … A missing asset does not automatically produce a `404`" | read: [Static Assets](https://developers.cloudflare.com/workers/static-assets/), [Worker script](https://developers.cloudflare.com/workers/static-assets/routing/worker-script/); observed | assets cost no Worker request; a missing asset gets the gateway's own 404 |
| `html_handling: "none"`: only the exact path of a file is served, no redirect, no `index.html` for `/` | read: [HTML handling](https://developers.cloudflare.com/workers/static-assets/routing/advanced/html-handling/); observed | `/assets/`, `/assets`, `/explore/` reach the Worker |
| `not_found_handling` defaults to `"none"`; with `"single-page-application"` a browser navigating to an API path "will be served an HTML file" | read: [wrangler configuration](https://developers.cloudflare.com/workers/wrangler/configuration/#assets), [Single Page Application](https://developers.cloudflare.com/workers/static-assets/routing/single-page-application/) | why it is `"none"`, set explicitly and checked by `release.mjs` |
| With `run_worker_first: ["/*", "!/assets/*"]`, a path under `/assets/` that is **no file** is answered by the asset layer, not the Worker: an empty 404 **carrying the `_headers` of the path** (`Cache-Control: public, max-age=31536000, immutable`) | **observed** (the documentation says such paths "follow the default asset-first routing behavior") | why the Worker is not "first except under /assets/": D74 (b). `scripts/mutants-app.mjs` has this configuration as a mutant |
| `_headers` in the asset directory is parsed, not served; its rules apply to asset responses and "override what Cloudflare ordinarily sends"; a header set twice for one path is joined with a comma; 100 rules, 2,000 characters a line; "not applied to responses generated by your Worker code" | read: [Headers](https://developers.cloudflare.com/workers/static-assets/headers/), [Limits](https://developers.cloudflare.com/workers/platform/limits/#static-assets); observed (`Content-Type` is replaced, `/_headers` is a 404) | the asset headers and content types; one header per path in the generated file; the document's headers come from the Worker |
| Default asset headers: `Cache-Control: public, max-age=0, must-revalidate`, `ETag`, and a content type "based on its extension" at upload | read: Headers | why `_headers` sets the caching and every content type itself |
| A method other than GET or HEAD on a path that is a file: 405, no body, **carrying the path's `_headers`** (`Cache-Control: public, max-age=31536000, immutable` on a 405 for `POST` and `OPTIONS`). A `Range` request: 200 with the whole file | observed (405, and its headers: review of D74, n-1); read: [Billing and Limitations](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/) (Range) | the two differences from `app/e2e/prod.cjs` stated above. Harmless here: a 405 is not a response a cache reuses for a GET, and it exists only for a path that is a file |
| A path that names a file another way (`/assets//x.js`, `/assets/x%2ejs`, `/assets/%2e%2e/assets/x.js`): 307 to the file's one path, or the file; `/assets/..%2f…`, `%5c`, `%00`, another case: no file, so the Worker's 404. **The 307 carries the asset headers too** (`immutable`), and its `Location` is always a file of the build | observed (the headers on the redirect: review of D74, n-1) | nothing but the build's files is in the directory, so nothing else can be reached, and no redirect leaves the origin. This is the same mechanism as the cacheable 404 that made D74 reject (b): the asset layer attaches a path's `_headers` to whatever it answers itself. It answers a 404 itself only in (b)'s configuration |
| The Worker compares a path as the URL parser gives it, dot segments already removed: `/assets/..`, `/favicon.svg/..` and `/api/v1/%2e%2e/%2e%2e/explore` are `/` and `/explore`, the document with its policy; `/assets/../api/v1/query` is the API's, as before D74 | observed (review of D74, n-2) | "exactly" in the table above means after that parsing; `/explore/`, `/Explore`, `/%65xplore` are still not documents |
| "Requests to static assets are free and unlimited"; with Workers Caching enabled, cached asset responses are billed as requests | read: [Pricing](https://developers.cloudflare.com/workers/platform/pricing/), Billing and Limitations | the cost in D74; Workers Caching is not enabled |
| 20,000 files per version (free; 100,000 paid), 25 MiB per file; a variable holds 5 KB | read: Limits | `lib/app.mjs` refuses a file over 25 MiB and a `VIZ_APP` over 4,500 bytes; `VIZ_APP_FILES` drops kept files to fit |
| `wrangler versions upload` and `wrangler deploy` take the config's `assets` (and an `--assets` option) | read: [wrangler commands](https://developers.cloudflare.com/workers/wrangler/commands/workers/#versions-upload); observed with `--dry-run` for both ("Read 9 files from the assets directory") | phase 1 uploads the gateway's version with its assets; nothing serves until phase 2 |
| Deployment changes "take up to a few seconds to reach every location"; until then HTML and its assets "can use different versions, even when you deploy to 100% of traffic" | read: Version skew | "Update in place": the seconds after a promotion |
| Versions are "kept for 30 days" unless among the 100 most recent or deployed | read: [Versions and deployments](https://developers.cloudflare.com/workers/versions-and-deployments/#version-retention) | a rollback target's assets exist as long as the version does (this README's "Cloudflare keeps 100" elsewhere predates the 30-day rule) |
| That an **uploaded, real** version serves the files with these headers, that Cloudflare's edge in front of the Worker normalises paths as the local run does, that automatic compression leaves `ETag` and `Content-Type` as tested, that the zone adds nothing to the document, that a rollback serves the older version's files | **not verified** | `smoke.mjs` checks the first three and the document's bytes on every deploy; the rollback is in "What a first deploy to a stage should check" |

### Update in place

What a browser tab opened before a deploy sees afterwards, and during it. The build splits code
(measured here, 2026-11-26: `index-….js` 455.5 kB, loaded by the document; `PromqlEditor-….js`
449.7 kB, loaded when the editor is first shown; `theme-….js`; one stylesheet; two fonts, the
mono one fetched when first drawn), so a page can ask for a file long after it loaded. Two builds
of one commit (a8f3230: CI's commands in a fresh export, and `app.mjs build` in its own export of
that export) gave the same seven file names and the same build hash, and the build already in
`app/dist` of the shared tree had the same seven names (measured here, three builds): a release
that does not change the app changes no file name. Not shown: that a build on a GitHub runner
gives the same names as one here.

| A page… | asks for… | and gets |
|---|---|---|
| opened before a release, everything it needs already loaded | only the API | the API of the new release: one release of skew, which every API keeps (`contracts/COMPATIBILITY.md`) |
| opened before a release, then shows the editor for the first time | the old build's chunk, from the new version | **the chunk**: the new version keeps the files of the three builds before it that it no longer has (`keep_builds`), byte for byte, with the same headers |
| opened more than three app-changing releases ago, or more than 30 days before the latest release (`keep_days`) | a chunk no version holds any more | the JSON 404, `no-store` (never the document, never kept by the browser). The app must tell the person to reload ("Needed changes in app/") |
| reloaded, or opened anew | the document | the current one: `no-cache` makes the browser ask every time; its hashed files follow |
| loaded from a location already on the new version, in the seconds while the deployment spreads | a new chunk, from a location still on the old version | the JSON 404, `no-store`, from the old version (it cannot hold the new build's files). Nothing the gateway alone can prevent; a reload after those seconds works, and nothing was cached. Cloudflare's own remedy is two deployments per release (the files first, the document later), not done here (D74, "would change if") |
| opened under a release that is then rolled back | the newer build's chunk, from the older version | the JSON 404 (the older version never had it); the rollback's log says so |

How the files are kept: `app.mjs build` reads the serving gateway version's `VIZ_APP_FILES`
(Cloudflare's API, read only), takes the files the serving build had and the new one has not
(age 1) and those it had itself kept (age + 1 when the build changed), drops what is older than
`keep_builds`, fetches each from the deployment's own URL and keeps it only if its SHA-256 is the
recorded one. Only a path under the asset prefix with a plain name and a known content type is
ever fetched, whatever the variable says. A file that cannot be had (the serving version does not
hold it, as after a rollback to a version from before the app; the network; other bytes) is
dropped, logged as a WARNING and listed in the stamp and the record (`dropped`); it never fails a
release. Kept files that would not fit `VIZ_APP_FILES` (a 5 kB variable) are dropped oldest
first. A kept path that needs a directory where the new build has a file is dropped and named
too.

**Two bounds, and the operator's switch** (review of D74, m-6).
- *By builds*: a kept file leaves after `keep_builds` (3) later builds.
- *By time*: each kept file carries the day it stopped being a current build's, and leaves
  `keep_days` (30) after it, whatever the count of builds since. This is judged at each release,
  also one that does not change the app; it is not a timer, so a file can outlive the bound by
  the time until the next release. A day a serving version names that is in the future, or is
  no day, counts as today.
- *Now*: `VIZ_APP_NO_CARRY=1`, or the workflow's `app_drop_kept_files` input, keeps nothing in
  this release. **This is how a known-bad build's files stop being served** after the bad build
  was reverted: without it they stay at their addresses, `immutable`, until one of the two bounds
  above. Pages opened before that release then get the 404 for a chunk they have not loaded. A
  gateway rollback to an older version brings back that version's kept files and their days.

**A build of more than about 50 files loses "Update in place", loudly** (m-5). When the build's
own file list does not fit `VIZ_APP_FILES` (4,500 bytes; the largest list that fits is 52 files
with 35-character paths, measured by the review; today: 7 files, 658 bytes), the version names
none of its files, so the next release can keep nothing of it. `app.mjs` logs a WARNING that says
what is lost and when, the stamp, the manifest and the release record say `filesNamed: false`
(`filesVar` in the stamp, with the sizes), `release.mjs plan`, `deploy.sh`'s summary and the job
summary repeat it, and the kept files that had to go are listed under `dropped` with that reason.
D74's "would change if" names the limit.

**Rolling viz-gateway back alone** (`release.mjs rollback --record … --only viz-gateway`, or the
workflow's `rollback_only`). Allowed like any gateway rollback: it writes no recorded format and
has no schema, floor or generated secret, and nothing was added to or taken from D69's checks.
Its version's assets and variables come back with it:

- **to a version from before D74** (5255b39's, what production served before the first release with
  the app, or fb77292's or 375e9ba's: no assets, no `VIZ_APP`; 5255b39's keeps D75's host rules, the
  two older ones serve everything on both hostnames with issuer vis, D75): every page
  and asset path answers the JSON 404 until a release with the app serves again; the API routes
  that version knew work as they did (**routes added since, such as `/api/echo`, are its 404**:
  the gateway comes back whole, not only without the page, while the backends stay on the new
  release. The smoke test's hint after a failed app check says this where it suggests the
  rollback).
  Pages already open keep working against the API until they load another chunk or are reloaded.
  `release.mjs` prints `NOTE: viz-gateway goes back to a version WITHOUT the web app …` and the
  rollback record says `app: [{ worker, build: null }]`. The next release keeps no earlier
  files (the serving version names none);
- **to a release from before the approval page** (D107) while viz-control stays on the new one: a browser that a client opens is sent to
  `/connect`, which that gateway answers with a 404, so nobody can approve a connection there. The text form still works
  (`curl` on the address the client opened, or `&viz_text=1` at its end), as do the approval by the API and every connection that exists.
  Roll viz-control back with it, or say so to whoever connects clients;
- **to an earlier release with the app**: that build's document and files serve again; the log
  names both builds; a page of the newer build gets 404 for a chunk it has not loaded.

The app is in the last Worker promoted and the first rolled back, so as a caller of the API it
never runs ahead of a whole release. It can after a partial rollback of a callee (`--only
viz-query`): the app then calls an older API (below).

### Needed changes in app/

Nothing here edits `app/`; these are what the app must do for the behaviour above to be complete.

1. **A chunk that fails to load is "viz was updated", not a crash.** A dynamic import, a
   stylesheet or a font can get the JSON 404 (a page older than three builds, the seconds of a
   promotion, a rollback). Wanted: catch a failed dynamic import (the rejected `import()`, and
   Vite's `vite:preloadError` event, which is training knowledge here, not checked against
   Vite 8), say that a new version is there and offer a reload, once
   (a guard in `sessionStorage` against a reload loop), keeping the query in the address.
2. **Notice a new build before a chunk is missing.** `HEAD /` answers the document's `ETag`
   (and 304 to `If-None-Match`): the app can remember the tag it was loaded with and compare now
   and then (on focus, or before a lazy import), then offer the reload at a quiet moment.
3. **The entry script itself can be the 404** in those seconds; then no code of the app runs.
   The document's first script (`theme-….js`, which rarely changes) could listen for a failed
   script or stylesheet load and reload once after a second. An inline script cannot do it: the
   policy forbids one.
4. **Tolerate the API of the release before.** After a partial rollback, or while a promotion
   spreads, the app can be one release ahead of a Worker it calls: a new route must be treated as
   optional for one release (a 404 from it is "not available yet"), as `COMPATIBILITY.md` §4 asks
   of every client.
5. **What the app stores in the browser** (the key and the identity in `sessionStorage`, the
   theme in `localStorage`, anything later) and the addresses people share (`/explore?q=…`) are
   formats that cross releases in both directions (a reload after a deploy reads what the older
   app stored in the tab; a rollback serves an older app over newer stored values). They
   are recorded nowhere here; the app should version what it stores and ignore what it does not
   know.
6. **`app/serve.json` is read strictly.** A new key, a new kind of header block, a document path
   with a trailing slash, a file without a content type for its extension, a build output that
   serve.json does not cover (a source map, an image under another directory): each fails
   `deploy/` (its tests, CI's `app-build.mjs`, the release) until `deploy/lib/app.mjs` serves by
   it. Add to serve.json and to `deploy/` together.
7. **The document must fit a variable.** `index.html` is 921 bytes today and `VIZ_APP` 1,623
   (with five document paths; measured 2026-11-27);
   `VIZ_APP` is refused above 4,500 bytes (so about 3.6 kB of document). Inlining styles or data into
   `index.html` would hit it; D74 says what then.
8. **Dependencies for a browser are not in `package.json`.** `e2e/` needs Playwright, which no
   lockfile here installs, so CI cannot run the end-to-end suites, `e2e/prod.cjs` (the check of
   the app under the policy) among them.

### A stage before production

Everything the serving rests on was seen in local workerd and read in documentation. When D74 was
written the first production release with the app was also to be forward-only (it was to go out
with #9, over fb77292: "The first release over the 2026-11-19 production"); it now goes over 5255b39,
which already carries the `oauth-public` floor, so a failed check there rolls the release back like
any failed smoke test, and a rollback restores a gateway without the app. The rule stays: Cloudflare's
answers are seen first on a stage, not by production's users. The review of D74 (M-2) found that "a
stage first" was a sentence only. It is now a refusal:

- **The rule.** `release.mjs deploy` and `plan`, for production, when the viz-gateway serving
  now has no web app (read from the account: this is "the first release that carries the app",
  also after a rollback to a version without it), refuse the release (exit 3, before anything is
  uploaded) unless `deploy/records/app-stage-evidence.json` holds a **complete entry for this
  release's serving code**.
- **An entry** names a stage, the release deployed to it and when, a smoke test that passed with
  the app checked, the five by-hand checks 6 to 10 below each with `"result": "pass"` and a note
  of what was seen, and who vouches for it (`by`).
- **"This release's serving code"** is a fingerprint (`lib/app.mjs` `servingFingerprint`, in the
  stamp and the record): a hash over the gateway's source (`gateway/src/`), the asset
  configuration, the generated `_headers` (so the asset headers and content types), the
  document's headers, and wrangler's version. The build's content and the list of document paths
  are not part of it. If any of those change between the stage and the merge, the entry no
  longer counts and the stage is deployed again.
- **How to make one**: `deploy/deploy.sh --stage <name>` (its smoke test checks 1 to 5); then
  `node deploy/scripts/app-stage-evidence.mjs --stage <name> --by "<who>"`, which reads
  `generated/stage-<name>/release.json` and `smoke.json`, refuses a stage that went without the
  app or whose smoke test did not pass with the app checked, and writes the entry with the
  by-hand checks **empty**; make checks 6 to 10, fill them in, commit the file with the change,
  delete the stage (`resources.mjs destroy --stage <name>`).
- **The override.** The owner may instead give a reason:
  `VIZ_APP_WITHOUT_STAGE_EVIDENCE="<reason>"` for `deploy.sh` and `release.mjs`, or the
  workflow's `app_without_stage_evidence` input on a manual run. It is logged as a WARNING and
  written into the release record (`appStage.override`) and the job summary.
- **After the first release** nothing is asked: the serving gateway has an app.

**What this is and is not.** The entry is a person's committed, reviewable statement, bound to
the code by a hash; the tool checks its shape and its fingerprint, and nothing can prove from
inside the repository that the stage existed. It is not theatre for one reason: the default is
now a refusal. Until a stage's entry is committed, **merging to main does not deploy the app by
itself**: the push's deploy is refused at the plan with this reason, production keeps serving what
it serves, and the owner either commits the evidence or dispatches the workflow with the override.
The pull request that brings D74 to `main` is to carry the entry of a stage run made before it
merges. Why not on every change of the serving code: that
would ask for a stage on every new API route; D74's "would change if" says when to widen it.

### What a first deploy to a stage should check

Nothing of this change has been deployed. `deploy/deploy.sh --stage <name>` runs all of it; its
smoke test fails the deploy if any of 1 to 5 is not so (and, since the review, if any file of
the version, a lazy chunk or a kept file included, is not byte for byte what was staged):

1. every document path: 200, exactly serve.json's document headers (for a document of
   `keepsOpener`, without `Cross-Origin-Opener-Policy`: its presence fails the deploy), the released
   document's bytes (so: no zone feature rewrote the page);
2. every file the document asks for: 200, `immutable` and `nosniff`, the content type by
   extension; `/favicon.svg` with its day;
3. a hashed asset that does not exist, `/index.html`, `/explore/`: the JSON 404, `no-store`;
4. an unknown API path with a browser's navigation headers: the JSON 404, not a page;
5. POST to a document: the 404; POST to an asset: not 200.

By hand, once, since the smoke test cannot: (6) the Workers requests and asset requests of the
stage's gateway for a known number of page loads, from Cloudflare's analytics API (assets must
not count as Worker requests: the cost in D74 is modelled until then); (7) a second release that
changes a chunk: the first build's chunk still answers 200 from the new version, and the release
record lists it under `kept`; (8) `release.mjs rollback --only` of the gateway to the first
release: its document and chunk names serve again; and to a version from before the app
(`--without-app` first, then with): the 404s, and the next release's `carry` says why nothing was
kept; (9) raw paths with dot segments and encoded separators against the deployed stage
(`curl --path-as-is`): never a page, never anything but a file of the build; (10) the response
headers of a 304 from Cloudflare for an asset and for the document through the edge's
compression (the tag may come back weak, `W/"…"`, which the Worker accepts).

## The public docs (D98)

viz-gateway serves the documentation and the files agents use to find the MCP server, with no key: `/docs` and its pages,
each as Markdown at its path plus `.md`, `/index.md`, `/llms.txt`, `/robots.txt`, `/sitemap.xml`, `/openapi.json`,
`/docs/mcp/tools.json`, `/mcp/server-card` and `/.well-known/api-catalog`. What is in them, and how they are generated and
checked, is `docs/README.md`.

- **Where they come from.** `docs/build.mjs` writes `docs/site.json`, committed; the gateway imports it (`gateway/src/site.ts`),
  so the docs ship with the gateway's version and come back with its rollback. Nothing is uploaded apart from the Worker and
  nothing new is created on the account. The bundle grows by about 1 MB (250 KB gzipped).
- **Which paths.** `contracts/site.json` lists the site's prefixes and exact paths, and the path answered by negotiation (`/`
  to `/index.md`). The gateway answers a site path only when `routeOf` routes it nowhere: an API route always wins, and
  `gateway/test/site.test.ts` fails if a site path becomes routed. `app/serve.json` may not name a document, a file or an
  assets prefix there (`lib/app.mjs`, as for the API's roots); its `"links"` lists the site and API paths the app's document
  may point at (`<link>` elements, the `<noscript>`), and `readBuild` refuses any other reference that is not a file of the build.
- **Headers.** Per kind, in `site.ts`: pages with their own CSP (`script-src 'self'`, no inline anything,
  `frame-ancestors 'none'`), `no-referrer`, `X-Frame-Options: DENY`, five minutes of cache; every other file with
  `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'; sandbox` and `X-Frame-Options: DENY` (a browser renders
  the sitemap's XML as a document); machine files (Markdown, `llms.txt`, OpenAPI, `tools.json`, the server card, the API
  catalog) with `Access-Control-Allow-Origin: *`; hashed assets immutable. Strong ETags and 304; GET and HEAD only (405), and
  `OPTIONS` on a machine file is a CORS preflight answered 204 with `Access-Control-Allow-Methods: GET, HEAD` and
  `-Headers: Content-Type, If-None-Match, Accept` (the server card's spec tells clients to revalidate with `If-None-Match`,
  which is not safelisted). A trailing slash is a 308. `Link` headers on every page, every Markdown twin and the app's
  document (`app/serve.json`, `headers.document`).
- **Negotiation.** `/` and `/docs/*` answer `Accept: text/markdown` (when it is preferred over `text/html` by q-value) with the
  Markdown twin and `Vary: Accept`; `/` keeps serving the app's document to browsers, with `Vary: Accept` too. An answer chosen
  by `Accept` is `Cache-Control: private, max-age=300`; the `.md` paths, which do not vary, are public.
- **No shared cache in front (a constraint, D98 security review S6).** Correct answers depend on `Vary: Accept` being honoured,
  and Cloudflare's cache is said to ignore `Vary` values other than `Accept-Encoding` (training knowledge, not verified). Today
  nothing stores the gateway's answers: a Worker's own responses on a custom domain are not cached by the zone. A "cache
  everything" Cache Rule for the zone, or a CDN placed in front, would serve the Markdown to browsers or the HTML to agents.
  Do not add one for the gateway's hostnames; `private` on the negotiated answers is the defence if someone does.
- **A missing page.** Under `/docs/`, a GET or HEAD for a path that is not a page, from a client that prefers `text/html`, gets
  404 with a generated page (the contents, "No page at this address", the asked path escaped, and the nearest page if one is
  close), `no-store`, `Vary: Accept`. Every other client, and every other path, gets the gateway's JSON 404 as before.
- **The origin.** The bodies name `https://viz.bitcru.sh`; a gateway whose `PUBLIC_URL` differs (a stage) replaces it in every
  text body and recomputes the ETag, so a stage's `llms.txt` names the stage's own `/mcp`. Such a gateway is not the canonical
  site: its robots.txt is `User-agent: *` / `Disallow: /`, every site answer and every page of the app carries
  `X-Robots-Tag: noindex` (`crawlerHeaders`; the app's pages since 2027-01-01, mutant `site P6`), and `rel="canonical"` and the twin's canonical `Link` still name `https://viz.bitcru.sh`. On `vis.bitcru.sh` the site's paths are
  a 308 to viz, as the app's documents are (D75).
- **The smoke test** checks them after every deploy (step 5 of `smoke.mjs`); `--no-docs` skips them after a rollback, which may
  restore a release from before D98 (the workflow's rollback and `deploy.sh`'s automatic rollback both pass it).
- **robots.txt on production carries a block the zone prepends.** Measured on Cloudflare (production, 2026-12-10, before this
  change was deployed): `GET https://viz.bitcru.sh/robots.txt` answered 1,248 bytes of Cloudflare's "content signals" comment
  preamble and nothing of ours (`x-viz-route: gateway`, `no-store`). The zone appears to prepend a managed comment block to
  whatever the origin answers (a managed robots.txt or AI-crawler setting); which setting does it is **not verified**. Lines
  starting with `#` are comments in robots.txt (RFC 9309), so our file keeps its meaning after such a block:
  `gateway/test/site.test.ts` parses the file with a comment preamble in front and requires the same fields, the first one
  `User-agent: *`. Nothing here, and nothing in `smoke.mjs`, requires the body to start with our first line; the smoke test does
  not read robots.txt at all. If a zone setting ever replaces the file rather than prefixing it, `Sitemap:` and the `/mcp` and
  `/api/` disallows are lost; check the deployed file after the first release with D98.
- **The mutation harnesses** (`gateway/scripts/mutants.mjs`, `scripts/mutants-app.mjs`, `../docs/scripts/mutants.mjs`) are
  checked by `test/mutants-check.test.mjs` in the deploy suite: each one's `--check` must report every mutant as applying, so a
  change that moves an anchor fails here rather than at the next review (D98 security review S1).
- **Not checked here:** whether Cloudflare's AI-crawler settings are on for the zone, and whether Markdown-for-Agents is.
  Nothing here was deployed: no stage ran this.

## Class bindings across Workers (`binds_classes`)

A Durable Object binding to another Worker's class (by `script_name`) can call every method of
every object of that class, for any tenant. `configure.mjs` deploys one only where
`workers.json` lists it under the binding Worker's `binds_classes` as `<worker>:<class>`, with
why (review of D44, M-1). Today: viz-ingest → viz-publisher's `Publisher`, viz-query →
viz-ingest's `Shard` and `Ledger`, viz-ruler and viz-gateway → viz-control's `Tenant`. viz-mcp has
none: it binds viz-control's `OAuthIntrospection` entrypoint (`OAUTH`, with `props: { caller:
"viz-mcp" }`), which answers one question. viz-control has none either: to have a tenant's streams
registered it binds viz-ingest's `TenantStreams` entrypoint (`STREAMS`, `props: { caller:
"viz-control" }`; D111), not the shards' class. A Worker that needs one answer from another binds a
named entrypoint that gives that answer; the existing entrypoint check makes sure the callee
exports it before the caller is deployed.

## Durable Object migrations

Detection: for each Worker, the newest `migrations` tag in its generated config is compared
with the `migration_tag` Cloudflare reports for the deployed script. A difference is a
migration; a deployed tag missing from the config is an error (a config may not drop an
applied migration).

A release that applies a migration deploys only if it is acknowledged, by name and tag:

- a commit trailer `Migration: viz-ingest@v2` on any commit between the release serving now
  and the pushed commit (all of them are read, so a push whose own run was replaced still
  counts), or
- the `acknowledge_migrations` input of a manual run: `viz-ingest@v2 viz-query@v2`.

Otherwise `release.mjs` stops before uploading or promoting anything, lists each migration
and the exact trailer it needs, and the job fails with exit code 3. Names are always the
production names (`viz-ingest@v2`), also for a stage. Per `contracts/COMPATIBILITY.md` §7, a
release that changes a class's lifecycle should contain nothing else.

**The first production deploy is such a release**: viz-publisher, viz-ingest, viz-control and
viz-query go from no migration to `v1`, and viz-ruler from none to `v2` (its config has two
steps, `v1` `Ruler` and `Notifier`, `v2` `RulerIndex`; the gate compares the newest tag, and
`wrangler deploy` applies both). viz-ingest only *binds* the publisher's class (by
`script_name`), which is no migration of its own. viz-mcp and viz-gateway have no Durable Object
class. Start it by hand: Actions → Deploy → Run workflow on `main`, with
`acknowledge_migrations` = **`viz-publisher@v1 viz-ingest@v1 viz-control@v1 viz-query@v1
viz-ruler@v2`** (or put the five trailers on the merge commit). Measured in Trial 3: without them
the release is refused, exit 3, before anything is uploaded, and the refusal lists exactly
these five (Trial 2 measured the four before viz-publisher was deployed).

## What a release takes away

A binding that a configuration no longer names is no error to wrangler or to Cloudflare: the version without it is
uploaded and promoted, and the code finds out at the first request that needs it. A cron or a queue consumer is worse
hidden: wrangler changes neither where a configuration does not mention it (read in wrangler 4.164.0, `triggersDeploy`
and `updateQueueConsumers`), so everything goes on working here, and only a viz deployed from nothing would lack it.

So `release.mjs plan` and `deploy` compare each Worker's generated configuration with what serves now (`lib/losses.mjs`):
the bindings and settings of the serving version, from Cloudflare's version API, and the Worker's crons and queue
consumers. Whatever serves now and is not named by the release, or points somewhere else (another bucket, queue,
KV namespace, Worker or class), is listed and refused, exit 3, before anything is uploaded, until it is
acknowledged by name:

- a commit trailer `Drops: viz-ingest/OLD_QUEUE`, `Drops: viz-ingest/cron` or `Drops: viz-ingest/queue:viz-flush`, read
  from the same commits as `Migration:`, or
- the same words in the `acknowledge_migrations` input, or in `VIZ_ACK_MIGRATIONS` for a stage. Production names, also for
  a stage.

What it leaves to other checks: custom domains ("Hostnames"), secrets ("Worker secrets the deploy generates"), and a
Worker that a release stops deploying altogether (it stays, and goes on serving). A setting whose value changes is no
loss, nor is a `VIZ_…` stamp, which the deploy writes itself. A cron or a consumer that was acknowledged is still there after
the deploy: the message says how to take it away, and it is asked about again until that is done.

## Release record

`generated/<target>/release.json` (also `release-<sha>.json`), and in CI the artifact
`release-<sha>` plus the job summary:

```json
{ "kind": "release", "release": "<git sha>", "target": "production", "previousRelease": "<sha>",
  "migrations": [{ "worker": "viz-ingest", "from": "v1", "to": "v2" }],
  "schemas": { "ledger.Ledger": { "worker": "viz-ingest", "latest": 3, "compat": 2, "by": "2: the change log in segments …" }, "…": "…" },
  "forwardOnly": true,
  "forwardOnlyBecause": [{ "worker": "viz-ingest", "kind": "schema", "component": "ledger.Ledger", "previousKnows": 1,
    "latest": 3, "compat": 2, "migrations": [{ "version": 2, "readableFrom": 2, "name": "…" }, "…"], "why": "…" }],
  "formats": { "viz-ruler": { "store.anomaly-state": { "writes": 1, "reads": [1, 2] }, "…": "…" }, "viz-ingest": { "r2.dead-letters": { "writes": 2, "reads": [1, 2] }, "kv.settings": { "writes": null, "reads": [1] }, "…": "…" }, "viz-gateway": {}, "…": "…" },
  "formatsComplete": true,
  "floors": [{ "name": "signal-data", "writer": "viz-ingest", "var": "INGEST_SIGNALS", "value": null, "on": false,
    "workers": [{ "worker": "viz-publisher", "atFloor": true, "servingAtFloor": true }, "…"] },
    { "name": "oauth-public", "writer": "viz-control", "var": "OAUTH_PUBLIC", "value": "1", "on": true,
    "workers": [{ "worker": "viz-control", "atFloor": true, "servingAtFloor": true }] },
    { "name": "registration-before-writes", "writer": "viz-ingest", "var": "SHARD_REGISTRATION", "value": "logged", "on": true,
    "workers": [{ "worker": "viz-ingest", "atFloor": true, "servingAtFloor": true }] }],
  "via": { "viz-ingest": "deploy", "viz-control": "versions", "...": "..." },
  "secrets": [{ "worker": "viz-control", "name": "OAUTH_CLIENT_KEY", "action": "kept", "versionId": "…" }],
  "run": "<the VIZ_DEPLOY_RUN of every version this run uploaded>",
  "oauth": [{ "worker": "viz-control", "ratelimits": { "OAUTH_RL_SOURCE": "7594", "…": "…" }, "withoutRateLimits": false, "public": true }],
  "oauthWithoutRateLimits": false,
  "app": [{ "worker": "viz-gateway", "build": "<sha256 over the build's files>", "document": { "sha256": "…", "bytes": 921, "etag": "\"…\"" }, "files": 7, "bytes": 1092684,
    "kept": [{ "path": "/assets/index-….js", "age": 1 }], "dropped": [], "via": "export",
    "sources": { "hash": "…", "commit": "<sha>", "dirty": false, "files": 164 }, "carry": { "from": "https://viz.bitcru.sh", "servingBuild": "…", "wanted": 2 } }],
  "withoutApp": false,
  "workers": [{ "name": "viz-ingest", "versionId": "…", "migrationTag": "v2", "release": "<sha>" }, "…"] }
```

`app` (D74): the web app's build each app Worker was released with, or `{ worker, withoutApp: true }`
for a stage configured `--without-app`; `previous.json` has `app: [{ worker, build }]` for what
served before (empty when it served no app), and a rollback's record the build, or `null`, each
restored version serves ("The web app"). Since the review of D74 an entry also says how the build
came (`via`: `export`, `handover` or `prebuilt`; `handover`: when it was built and from which
source hash), how its dependencies were installed (`install`: `ci` or `linked`), whether the
version names its own files (`filesNamed`), and its serving fingerprint (`serving`). `appStage`:
for the first production release with the app, `{ first, fingerprint, evidence: { stage, release,
deployedAt, by } }` or `{ first, fingerprint, override: "<the owner's reason>" }`; `null` otherwise
("A stage before production").

**Schema versions and forward-only releases** (contracts/COMPATIBILITY.md §6; design/DECISIONS.md
D46; added 2026-11-19). `deploy/workers.json` declares, for every Durable Object class a Worker defines,
its `SchemaSpec` (`"schemas": {"Ledger": "ledger/src/ledger.ts#LEDGER_SCHEMA"}`) or why it keeps
no storage (`"unversioned"`: query's `Leaf`); `configure.mjs` refuses a class declared neither
way, and a test checks that each declared spec is the one its class opens storage with.
`lib/schemas.mjs` reads the specs from the sources (esbuild bundles just them, tree-shaken, and
a Node `vm` evaluates the bundle with the platform modules stubbed; contracts/schema.ts's own
`schemaRelease` and `checkSpec` run on them). Each class's `{latest, compat}` goes into the
manifest, the release record, and **every version's `VIZ_SCHEMAS` var**, so Cloudflare itself
keeps what each version knows for as long as it keeps the version.

- **Forward-only.** At deploy, for each class: `compat` (its highest `readableFrom`) above the
  `latest` that the version serving now declares is forward-only, and the record lists each
  such migration and why. A serving version that declares nothing (from before this) is taken
  to know version 1 (COMPATIBILITY.md §6, Bootstrapping). A Durable Object migration tag change
  on an existing Worker is listed too (`kind: lifecycle`). The ledger's migration 2 (the segment
  log, `readableFrom` 2) makes the first release that carries it forward-only for any
  deployment that ran an older ledger. `deploy.sh` does not roll a forward-only release back
  automatically; it fails and says to fix forward.
- **Rollback refusal.** `release.mjs rollback` (and `rollback_to` in the workflow) lists, for
  each Worker with versioned classes in the target record, every version Cloudflare keeps that
  is newer than the target's, reads each one's `VIZ_SCHEMAS`, and refuses, changing nothing,
  when any of them ran a class at `{latest, compat}` that the target cannot open (`canOpen`,
  contracts/schema.ts). The message names the component, the release and version that ran it,
  and the migration that raised `compat`. Judging every version since the target, not only the
  one serving now, is what COMPATIBILITY.md asks ("the newest release that ever ran since T"):
  A → B (additive) → C (`readableFrom` 2) → back to B → back to A is refused at the second step
  although B, serving then, is additive. A target record without schema versions, or a newer
  version that declares none, is refused too (never guessed).

**Format versions** (contracts/COMPATIBILITY.md §6; D69; review of D60, m-13; review of D69, M-1).
`workers.json` says, for **every** deployed Worker and **completely**, what its code writes and
reads: the `FORMATS` maps of its components (`"writes": ["ruler/src/schema.ts#FORMATS"]`), their read
lists (`"reads": ["janitor/src/formats.ts#READS"]`; `"reads_of": { "store.anomaly-state":
"ruler/src/schema.ts#ANOMALY_STATE_READS" }`, which also takes a reader's one-version constant such
as `edge/src/auth.ts#KEY_RECORD_VERSION` or `contracts/control.ts#CONTROL_SERVICE_VERSION`), and
the formats its code reads with no version of its own (`"reads_v1": { "kv.pool":
"edge/src/route.ts: …" }`, read as version 1 only, with where; "Needed changes in components" lists them). A
Worker that reads none says so (`"formats": {}`, the gateway); configure refuses a deployed Worker
without a `formats` block. A format a Worker does not list, it does not read. `lib/formats.mjs` reads
them from the sources as schemas are read, into the manifest, the record (`formatsComplete: true`)
and **every version's `VIZ_FORMATS` var** (`complete: true`, also when empty). Declared today
(read from the sources on 2026-11-19): viz-publisher (5 written), viz-ingest (flush, compact, janitor
and stack: 7 written, among them `r2.dead-letters` at 2, read at 1 and 2; and 4 of control's read
only: `kv.settings`, `kv.key`, `kv.pool`, the API key), viz-control (15 written), viz-query (4 read:
`kv.key`, `kv.pool`, `kv.settings`, the API key), viz-ruler (14 written, `store.anomaly-state` at the
gate `ANOMALY_STATE_WRITE`, 1 now, read at 1 and 2; 4 read: `kv.key`, the API key and control's two
RPC answers), viz-mcp (4 read: `kv.key`, the API key, `rpc.oauth`, `credential.oauth`), viz-gateway
(none). Two tests hold the declarations to the
code: a `FORMATS` map in a deployed component that is not declared fails one; the other bundles each
Worker's main as wrangler does (esbuild's list of inputs) and fails if its sources read one of
control's KV records (`` `key:${…}` ``, `pool:`, `limits:`/`retention:`), parse the
API key or an OAuth credential, or call control's RPCs, without the Worker declaring that format. Rules:

- A Worker reads a format it writes at the version it writes, unless a read list says more; two read
  lists for one format intersect; a Worker that writes a version it does not read is refused at
  configure (§3.3 applied to the release itself). The publisher's `read.…` entries name formats the
  ledger writes, which no writer declares: not recorded.
- **What a release reads** of a format is what every Worker of it that reads the format reads, per
  Worker: a Worker that **declares nothing** (a version without `VIZ_FORMATS`, a record without its
  entry) is taken to read **version 1 of every format** (§3.1 "absent means 1"); a declaration from
  before they were complete (D69's: a var without `complete`, a record without `formatsComplete`),
  version 1 of every format it does not list; a complete one, exactly what it lists.
- **Forward-only** (kind `format`) when this release writes a version that not every Worker serving
  now reads, any Worker the deploy asked about (this release's and the others of `workers.json`),
  not only those declaring the format (review of D69, M-1 (c)). deploy.sh does not roll it back
  automatically, and a failed promotion does not put back a Worker it is forward-only for.
- **Rollback refusal**, judged against what the Workers the rollback **restores** read (their record
  entries; a record entry of a Worker left out is no reader):
  - any version newer than the target's, of a restored Worker that writes formats, wrote a version
    they do not read: the ruler's gate on, then a rollback below the release with the version 2
    reader, is refused, also after a rollback to that reader (everything that ran since the target
    is judged);
  - **a Worker the record leaves out** (a record without it, or `--only`) keeps serving, so what it
    wrote and writes stays under the restored ones (review of D69, M-1): every version Cloudflare
    keeps of each such Worker that writes formats is judged, those newer than its version in the
    record when the record names one (`--only` keeps it), all of them otherwise, and its serving
    version always. Before this, a record without viz-control (the way round the rotation refusal
    this README offered) put viz-ingest's janitor back to a `kv.settings` reader of version 1 while
    viz-control kept writing 2 (reproduced, RV-1);
  - a version that declares no formats, of a Worker that writes them, is refused as unknown. A
    Worker that writes none (viz-query, viz-mcp, viz-gateway) is judged only as a reader.
- **Old records** (no `formats`), a record's Worker without an entry, and formats an incomplete
  declaration does not list, are taken to read **version 1 only** (§6 Bootstrapping): the side that
  refuses more. **Except a release with a formats record** (`deploy/records/<sha>.formats.json`,
  made by `scripts/record-formats.mjs` from that commit's own sources: its `FORMATS` maps, `READS`
  lists and version constants, read through this tree's declarations): its record, and every version
  that declares nothing but carries its `VIZ_RELEASE` (or tag), read what the file says. Today one,
  fb77292, what production first served (review of D69, round 2, M2-1). What it costs today: viz-ingest writes `r2.dead-letters` 2, so the first release with
  format records over a deployment without them is forward-only, and a rollback to a record from
  before them across a viz-ingest upload is refused (tested). The same holds once more for this
  change: over a deployment whose viz-query, viz-mcp and viz-gateway versions declare nothing (all
  from before it), the first release with complete declarations is forward-only, and a rollback to a
  record from before it across a viz-ingest upload is refused. Nothing is in production, so only
  stages pay it.

**Rollback floors** (D64, D69; review of traces and logs, M-4; review of D69). `workers.json`
`rollback_floors`: once a version of viz-ingest whose `INGEST_SIGNALS` names anything has existed
(any name: a value edge does not know counts too; a JSON var counts, and so does a **secret** of that
name, whose value cannot be read: review of D69, m-2), span and log data may be in the deployment
whatever the switch says later, and each of these must stay at its floor. "Has existed" is read from
the versions Cloudflare keeps, the 100 newest of viz-ingest: once the switch-on version ages out of
them, it is no longer seen ("Known risks", m-1):

| Worker | Floor | Judged by | What an older one does with the data |
|---|---|---|---|
| viz-publisher | D64 | `publisher.Publisher` schema ≥ 4 (VIZ_SCHEMAS; pinned against the frozen releases `publisher/test/n1` (3, metric tables only) and `test/d64` (4, reads the three); D67's migration 5 is additive) | stops every tenant whose log names a span or log table, metrics included (stuck, not lost) |
| viz-query | D62 | `VIZ_FLOORS` stamp, given by configure only when `query/src/shards.ts` exports `checkSignal` and `signalOfShard` | reads every shard a plan names; a metrics read with no series filter (`{__name__=~"…"}`, cardinality, `/api/v1/status/tsdb`) is handed span and log batches whole and fails (M-4, reproduced by the reviewer) |
| viz-ingest | D63 | `VIZ_FLOORS` stamp, when `janitor/src/janitor.ts#DEFAULT_SIGNAL_DAYS` and `contracts/ledger.ts#TRACE_TABLES`, `#LOG_TABLES` exist | stalls span and log flush (`invalid_unit`, `encodeSegment` throwing on a span batch) and their retention (M-4, from the code) |

Refused, exit 3, before anything is uploaded or moved:

- a release that **sets the switch** unless each of the three is at its floor **in this release and
  as it serves now**. "Every release a rollback could reach" is read as: the serving release (what
  deploy.sh's automatic rollback and phase 2's restore put back without asking) and this one; every
  older release is reached only through `release.mjs rollback`, which refuses a Worker below its
  floor from the moment this release's viz-ingest is uploaded (an uploaded version counts, as for
  schemas). Requiring every version Cloudflare keeps to be at the floor would hold the switch off
  for about 100 releases. A floor Worker this release does not deploy (`deploy: false`, or left out
  of the manifest) is judged **as it serves**: it would read what the switch lets in (review of D69,
  m-3; before, it was not judged at all). One that does not exist in the deployment has no floor
  there. This applies to **every** release with the switch on, not only the one that turns it on;
- a release with one of its own Workers **below its floor while any viz-ingest version Cloudflare
  keeps set the switch** (redeploying older code; turning the switch off leaves the data). The
  history is read (one list, then reads until one with the switch) only when a Worker is below its
  floor, never normally;
- a release while viz-ingest's serving or newest version carries `INGEST_SIGNALS` **as a secret**
  (`wrangler secret put` is a natural way to turn it on without a commit): every upload inherits the
  newest version's secrets, so the switch would be on whatever the release's config says, and its
  value cannot be read. Remove the secret and set the switch as a var in a release. Checking costs
  one list and a read or two per deploy (review of D69, m-2);
- a **rollback**, of the whole release or of any Workers a record names (the others are judged as
  they serve, also one put below its floor by hand), that would leave one below its floor while any
  kept viz-ingest version set the switch.

**One floor Worker off its floor, with the switch on** (review of D69, m-8): since every release
with the switch on judges the serving floor Workers, a viz-query (say) left below its floor as it
serves (a gradual deployment started by hand, a `wrangler rollback`, the dashboard) refuses every
release, each push to main included. The way out keeps the switch on: restore that Worker alone, from
a record in which it is at its floor: the workflow with `rollback_to` and `rollback_only: viz-query`,
or `node deploy/release.mjs rollback --record <release.json> --only viz-query` (judged like any
rollback; the others keep what serves), or deploy a stamped
version of it at 100% by hand (`wrangler versions deploy <version>@100% --name viz-query`). Turning
the switch off in a release is not needed. **Never rename a rule** in `workers.json`: every version
is stamped with the rule's name, so a renamed rule finds every serving version below its floor and
refuses the same way; add a rule instead.

Allowed: every rollback that keeps each at its floor, among them to the release just before the
switch (the switch goes off, the data stays readable) and viz-publisher from D67 to D64. The record's
`floors` says what each floor saw. A stamp needs a release with this check to have served before the
switch can go on (fail closed: an unstamped version is below the floor).

**The review's m-5 (of traces and logs): D64 must ship as its own release for the D67 → D64 rollback to exist.** The floor is "schema 4
or later", whatever served. The tool cannot make D64 ship alone: it deploys the commit it is given,
and D64 and D67 are on the same branch now. If they reach a deployment in one release, no publisher
at exactly 4 ever serves there, the oldest publisher a rollback can reach once the switch is on is
the first with D67, and the D67 → D64 rollback that `publisher/test/signals.test.ts` shows does not
exist there; nothing is lost by that. To have it, deploy a commit with D64 and without D67 first.

**The rule `log-metadata-values`** (D116; the readers came with #69, and the release after it set the switch in production).
`INGEST_LOG_VALUE_BYTES` on viz-ingest is the longest structured metadata value of a log record that
edge stores. Unset it is 8,192 bytes, what every release reads; over that, edge writes batches that a
decoder from before D116 refuses whole (`contracts/BATCH.md`, "Longer metadata values"):

| Worker | Floor | Judged by | What an older one does with the data |
|---|---|---|---|
| viz-query | D116 | `VIZ_FLOORS` stamp, given by configure only when `query/src/shards.ts` exports `LOG_METADATA_VALUE_BYTES` | fails every log query that reads the tail of a shard holding such a batch, until the shard has been flushed |
| viz-ingest | D116 | `VIZ_FLOORS` stamp, when `flush/src/formats.ts` exports `LOG_METADATA_VALUE_BYTES` | cannot encode the segment: it and everything of that tenant's shard after it wait (stuck, not lost) |

Judged as `signal-data` is. So it took two releases: the one that brought the rule stamped both Workers,
and the next set the var (`"INGEST_LOG_VALUE_BYTES": "65535"` in `stack/wrangler.jsonc`). A release
that does both at once is refused, because the Workers it replaces are not stamped, and they are what
a failed promotion would put back. A viz that goes from a release before #69 straight to this one meets
that refusal: deploy #69 first. Once the var has been on, a rollback goes no further back than #69, also
after the var is taken out, because a shard may still hold such a value. **Never rename the rule.**

**The second rule, `oauth-public`** (D69, point 6; second review of D70, m-3; added 2026-11-26).
Once OAuth is public, rolling viz-control back to `3cbabb8` or earlier (PR #8, what production first
served, among them) would mint credentials without an expiry the Worker can see and bring B-1 back;
to a release with D70's second round but not its third, R3-B1. The switch is `OAUTH_PUBLIC` on
viz-control, which configure sets on every production viz-control ("Rate limits in front of OAuth").
viz-control is both the writer and the one floor Worker:

| Worker | Floor | Judged by | What an older one does |
|---|---|---|---|
| viz-control | D70, third round | `VIZ_FLOORS` stamp, given by configure only when `contracts/oauth.ts` exports `CREDENTIAL_LAYOUT` and `DEAD_INACTIVE_REASONS`, `control/src/deadlist.ts` `recordDead` and `control/src/ratelimit.ts` `LISTED` | mints credentials the Worker can never refuse as expired (B-1), lets one dead credential spend a tenant's fuse after a limiter fault (R2-M1) or a stock of refresh tokens trip it for 30 days (R2-M2), or lets a thief stop reuse detection (R3-B1) |

It is judged as `signal-data` is, with one difference (`"serving_below_floor": "forward-only"` on the
rule): a release that sets `OAUTH_PUBLIC` while the viz-control **it replaces** serves below the floor
is not refused but goes out **forward-only** for viz-control (kind `floor` in `forwardOnlyBecause`):
`deploy.sh` does not roll it back automatically, and a failed promotion does not put that viz-control
back. Refusing, as `signal-data` does, would strand production: configure sets the switch on every
production release, so the "release it at its floor without the switch first" remedy does not exist,
and production's viz-control, deployed on 2026-11-19 by fb77292's tooling, is unstamped ("The first
release over the 2026-11-19 production"). From the moment this release's viz-control is uploaded,
`release.mjs rollback` refuses that older viz-control as any rollback below a floor. Everything else is
as for `signal-data`: once a kept viz-control version had the switch, a release or a rollback that
leaves viz-control below its floor is refused (exit 3), and so is a release while `OAUTH_PUBLIC` is a
secret on viz-control. **Never rename the rule.**

**The third rule, `registration-before-writes`** (D111, 2026-12-24). With `SHARD_REGISTRATION` set, a
shard refuses the first writes of a stream its tenant's ledger has not logged, and edge must answer the
sender 503 with `Retry-After`. Edge and the shards are one Worker, so one release always fits itself;
during a promotion or a rollback they are not one version (Durable Objects take new code up to 30 s
late), and an older edge then asks shards that still refuse. viz-ingest is both the writer and the one
floor Worker:

| Worker | Floor | Judged by | What an older one does |
|---|---|---|---|
| viz-ingest | D61 | `shard.Shard` schema ≥ 3 (VIZ_SCHEMAS). The first commit of `main` whose edge answers 503 is `375e9ba` (2026-11-28), which brought the shard's migration 3; every `main` commit before it has schema 1, and none had 2 | answers the refusal 429, which Prometheus does not retry by default: it drops those samples |

Judged as `signal-data` is: refused, not forward-only, when the viz-ingest being replaced serves below
the floor. Any non-empty value counts as on, `lazy` included: the check does not read what the value
means, and the floor has served since November, so neither value holds a release back. **Never rename
the rule.**

`previous.json` is the same shape, written before phase 1: what an automatic rollback restores ("What a deploy goes
back to"). Its `from` says where it was read (`serving`: what serves now; `last-good`: the record in R2), `good` when that
release passed its smoke test (null: nothing says it did), `rollback` whether it can be put back and why not, `absent` the
Workers this release brings, which a rollback leaves. `release.json` repeats it in short as `rollback`
(`{possible, why, to, from, passed}`), for `deploy.sh`. A deploy that stops writes `failed.json`: where, whether running the
same command again is the remedy, and what serves now, in a sentence. Every version is also tagged with the release SHA on
Cloudflare (`workers/tag`), which is how a later deploy finds the release serving now.

## Rollback

**By hand**: Actions → Deploy → Run workflow on `main`, `rollback_to` = the full SHA of a commit
whose deploy run succeeded (and `rollback_only`, to restore only some of its Workers). The job
downloads that run's release record and runs `release.mjs rollback`: every Worker back to its recorded version id, callers first (viz-gateway,
viz-query, viz-control, viz-ingest), then the smoke test. Locally:
`node deploy/release.mjs rollback --record <release.json> [--stage S] [--only viz-query,…]`;
`--only` restores just the Workers it names (production or deployed names; an unknown one is
refused), and every other Worker keeps what serves now and is judged as it serves, exactly as for a
record with fewer Workers. Run a local rollback only while no deploy runs: CI serialises its own runs
in `deploy-production`, but a laptop is outside that group, and the checks and the restore are not
atomic against a deploy that turns `INGEST_SIGNALS` on in between ("Known risks", m-4).

It refuses, changing nothing (exit 3), when a recorded version no longer exists (Cloudflare keeps
100), when any Worker's Durable Object migration tag in force differs from the recorded one, when
storage a newer version wrote cannot be opened by the target (schema versions, above), when a
format version that a newer version of a restored Worker wrote, or that a Worker it leaves serving
wrote or writes, cannot be read by the Workers it restores (format versions, above), when it would
leave a Worker below its rollback floor after `INGEST_SIGNALS` was on (above), or when it crosses
the creation (unless `--accept-secret-loss OAUTH_CLIENT_KEY`) or a rotation of viz-control's OAuth
key ("Rollbacks across the key").
Cloudflare refuses the same thing itself (measured in the trial: `versions deploy` of a
pre-migration version answers code 10210, "the version depends on Durable Object migration
"v1", but the current deployment is using migration "v2""); the tool's check says why before
anything is attempted, and also covers Workers rolled back as a set.
**Migrations are forward-only**: once a release has applied migration `v2` to a class,
Cloudflare will not run code from before it on that class's objects, and their storage may
already be in the new shape; no version from before the migration can serve again. A bad
release that applied a migration is repaired by a new commit (fix forward), never by a
rollback. `contracts/COMPATIBILITY.md` §6 extends this to schema versions inside SQLite, which
this tool checks too (above), and to wire formats, which it checks since D69 (above).

**Automatically**: when the smoke test fails after a deploy that applied no migration and is
not forward-only, `deploy.sh` restores `previous.json` (through `release.mjs rollback`, so every
refusal above applies), runs the smoke test on what it restored, and fails the job naming the release that serves. When the
release applied a migration, or is forward-only for a schema or a format, or no whole earlier release is known, it does not
roll back; it fails with an error naming the reason and the instruction to fix forward. The plan says which of the two it
will be **before anything is uploaded**.

### What a deploy goes back to

What serves when a deploy starts is not always a release: one that was stopped while it promoted leaves some Workers on the
new release and the rest on the old one, and one that was stopped after its last promotion leaves a release nobody checked
(D120). So a deploy that passes its smoke test leaves a record of its versions, `deploy/last-good.json` in the deployment's
own R2 bucket (`viz-lake`; `viz-<stage>-lake`), read and written through Cloudflare's API with the token every deploy has.
A rollback records what it put back in the same place. The workflow, a laptop and a stage all read it there.

| What serves when the deploy starts | What it goes back to if it fails |
|---|---|
| The release in the record | That release: what serves now |
| Workers of different releases, or a Worker with two versions | The release in the record: every Worker, not only those this run promoted. Without a record: nothing, and the plan says so |
| One whole release that the record does not name | The release in the record; if that cannot be put back, what serves now. Without a record: what serves now, "not known to have passed" |
| Nothing (a first deployment) | Nothing |

Before the deploy starts, the versions it would go back to are looked up and judged by the same rules as any rollback
(migrations, schemas, formats, floors, generated secrets), over what has run since. What is refused is said in the plan,
with "NO AUTOMATIC ROLLBACK" and the reason, and as a warning in the workflow's run. `release.mjs status` shows what
serves, by Worker, and the release in the record.

A rollback of some Workers only leaves a mix, and is recorded as that, by the release of each Worker; the record says that it passed
only when every Worker serves the versions that did.

Each Worker that is put back is tried four times, with pauses of 7 s in all, or 42 s in `deploy.sh` (they are parts of `VIZ_FRESH_READ_MS`). Where neither release may be restored, a promotion that fails
still puts the Workers it had promoted back to what they served, if that was one whole release.

A record that cannot be read or written never fails a deploy: it goes on as it would without one, and says so, for one that could not
be written with the command that records it (`release.mjs passed`). `--skip-smoke`
records nothing. **In the first deploy after this was added there is no record yet**, so a deploy stopped before it is still
taken for the previous release where every Worker carries one release, and for nothing where they do not.

**Older code, without a record** (the record's artifact expired after 90 days, or its versions
aged out of the 100 Cloudflare keeps): restore the code in a **new commit on main** (`git revert`,
or check out the components' directories from the older commit) and let it deploy. Main's tooling
then builds new versions of the old code and judges them like any release: the migration gate
(refused if the old config lacks a migration that is now applied), the rollback floors (a viz-query
from before D62 is refused once `INGEST_SIGNALS` has been on; and configure refuses a floor's
evidence the old code does not have, until `workers.json` says otherwise in the same commit), the
format versions and the OAuth key. **Never run the Deploy workflow on an older commit, or that
commit's `deploy.sh`** (review of D69, M-2): either runs that commit's own tooling, and a commit from
before D69 judges none of these (the review deployed a viz-query from before D62 over span and log
data that way, with `b322599`'s tooling). The workflow refuses any ref but main as the first step of
both jobs that hold the Cloudflare credentials; an older commit's own workflow has no such step,
which is why the `production` environment allows deployments from main only ("One-time setup").
`deploy.sh` run by hand from an older checkout cannot be stopped from here: do not.

A rollback restores versions: code, bindings and vars, and the secrets each version carries (a
version from before viz-control's generated key has none, which is why such a rollback is refused
unless accepted). It does not restore routes, crons or queue consumers (not versioned), nor data.
For viz-gateway a version also holds the **web app** it was released with (its static assets, and
the document in `VIZ_APP`), so a rollback of the gateway brings back that build, or none: nothing
is refused for it, and the log says which ("The web app", "Rolling viz-gateway back alone").

## When a deploy fails

| Where | What is left serving | What to do |
|---|---|---|
| Refused (exit 3): unacknowledged migration | the previous release, untouched | add the trailer or the dispatch input, if the migration is intended |
| Refused (exit 3): a rollback floor, the switch about to go on (`INGEST_SIGNALS` set while a floor Worker in this release, or serving, is below its floor) | the previous release, untouched | release the Workers at their floors without the switch first, let them serve, then set it ("Rollback floors") |
| Refused (exit 3): a rollback floor with the switch already on in the serving release (a floor Worker off its floor as it serves: a gradual deployment or a `wrangler rollback` by hand) | the previous release, untouched; every later release is refused the same way | restore that Worker alone: the workflow with `rollback_to` and `rollback_only: viz-query`, or `release.mjs rollback --record <a record where it is at its floor> --only viz-query` ("Rollback floors", m-8); turning the switch off is not needed |
| Refused (exit 3): a floor Worker of this release below its floor after the switch was on, or `INGEST_SIGNALS` (or `OAUTH_PUBLIC`) a secret on its writer | the previous release, untouched | deploy that Worker at or above its floor; remove the secret and set the switch as a var |
| The `app-build` job failed, or `app.mjs handover` (exit 1): the app does not build (its typecheck, Vite), its build holds something `app/serve.json` does not cover, or production is asked to release a commit the checkout is not at or git cannot read | the previous release, untouched; the deploy job never started (or `deploy.sh` stopped before touching Cloudflare) | fix the app, or serve.json and `deploy/lib/app.mjs` together ("The web app") |
| `app.mjs build --from` refused the handed-over build (exit 1, before resources, configure and the release): not this release's, not this checkout's sources, or a file that is not what its description names | the previous release, untouched; nothing on Cloudflare was changed | run the workflow again (a new run builds anew); never repair an artifact by hand |
| Refused (exit 3) or configure failed (exit 1): the web app's build is missing, of another release, stale against the sources or serve.json, or not what was staged | the previous release, untouched | run the deploy again from a clean checkout; never edit `deploy/generated/` |
| Refused (exit 3): "the first production release that carries the web app … no stage is recorded to have gone before it" | the previous release, untouched; nothing was uploaded | deploy to a stage, make its checks, commit its entry; or the owner dispatches the workflow with `app_without_stage_evidence` and a reason ("A stage before production") |
| Smoke test, "FAILED at the web app": a document or a file is not served as serve.json says, or a file's bytes are not the ones staged | as for any failed smoke test: the previous release restored automatically, unless the release is forward-only or applied a migration; then the new release keeps serving, API included | read the listed problems, and the line after them: the data check ran too and says whether writes and reads work. Where the whole release cannot go back, the gateway alone can: `rollback_to` with `rollback_only: viz-gateway`, or `release.mjs rollback --record <previous.json> --only viz-gateway`. **That brings the previous gateway back whole**: every route it gained since answers 404 again, not only the page ("Rolling viz-gateway back alone") |
| configure.mjs failed (exit 1, before the release): a viz-control without its six rate limits, a bad limit, period or id, `placement` on viz-control or viz-mcp, `OAUTH_PUBLIC` set by a component | the previous release, untouched | fix `control/wrangler.jsonc` (or the component); for a missing id run `resources.mjs ensure` ("Rate limits in front of OAuth") |
| Refused (exit 3): the key would be created or rotated on a viz-control without its rate limits, or the manifest was configured `--ids-optional` | the previous release, untouched | configure again without `--ids-optional`, after `resources.mjs ensure`; a stage that is to run without the rate limits: `--oauth-without-rate-limits` |
| Stopped (exit 1) before anything changed: a serving viz-control version could not be read, so whether its key is set is unknown | the previous release, untouched | deploy again (S9 saw such reads fail for a moment) |
| Phase 1 (upload) | the previous release, untouched (uploaded versions serve nothing) | fix the build |
| Phase 1, generated secret: refused (exit 3: set now but missing from the upload after the re-read within the freshness budget (60 s), the newest version is not this run's upload, or the key went on another run's upload) or the put failed (exit 1, also when the new version did not show within that budget) | the previous release, untouched | read the reason; another run: let it finish, then deploy again. "Set but missing" is not lifted by a rollback or a new deploy: only by rotating, which invalidates every registered client ("Known risks"); never rotate to make it pass unless that is accepted ("Worker secrets the deploy generates") |
| Phase 2, a new (or migrating) viz-control's key could not be put, or one of the three key refusals above on it (exit 1, not 3: logged "REFUSED in phase 2, after promotion began") | the Workers before it promoted; viz-control serving its `wrangler deploy` version without the key (`/oauth/register` 503); nothing after it promoted; with a migration applied, nothing rolled back | deploy again: the next release puts the key on its upload, or inherits it from the newest version |
| Phase 2, before any migration was applied | Workers promoted so far are put back automatically, with the one it failed at if its new version serves already (its triggers are applied after that), except one the release is forward-only for (then nothing is put back) and a viz-control whose key the release created or rotated (it stays). Where what served before was not a release that passed, every Worker is put back to the last one that did | read the wrangler error in the log |
| Phase 2, Cloudflare still answered 100146 ("version could not be found") for a version this run made, or 10007 ("This Worker does not exist on your account") for a Worker it made, after the freshness budget ("Phase 2: a version not found yet", "a Worker not found yet") | as for phase 2 before or after a migration (on a first deployment: the Workers made so far) | run the same command again; the last line of the log says so. If it recurs, raise `VIZ_FRESH_READ_MS` above 60 s |
| Phase 2, after a migration was applied | a mix; nothing is rolled back | fix forward |
| The run was killed (a cancelled job, a closed laptop) in phase 2 or during the smoke test | whatever had been promoted: often a mix of two releases, or a release nobody checked | run the deploy again, of the same commit or a repaired one. It sees that the Workers do not carry one release and, should it fail, puts the last good release back whole ("What a deploy goes back to"). To go back at once: the workflow with `rollback_to`, or `release.mjs rollback --record` with that release's record |
| Smoke test, no migration | the last good release, restored automatically | the job fails; read the smoke output |
| Smoke test, and only checks that the release it would go back to had failed before the deploy; or `no_automatic_rollback` was set | the new release | wait until what failed works, then deploy the same commit again, which records it when it passes. Until a deploy passes, the next one that fails, also one that a push to `main` starts, puts the last good release back. Merge nothing until what failed works, or start the workflow by hand with `no_automatic_rollback`. Or put the release before it back with the command in the summary ("What works before the deploy") |
| Smoke test passed on the rest, but `SMOKE_KEY` was refused before the deploy and after it, and what served had not passed either | the new release, not recorded as the last good one | find out which it is: try the key by hand (`whoami`), or make a new one. If the key was at fault, set one that works and deploy the same commit again. If the release refuses good keys, put the last good one back with the command in the summary |
| Cloudflare could not be read after the last promotion | the new release | nothing: the record says what this run promoted, the log warns, and the smoke test decides |
| Smoke test, with migration, or forward-only, or with no whole earlier release known | the new release | fix forward |

## Concurrency

The whole Deploy workflow is in concurrency group `deploy-production` with
`cancel-in-progress: false`: a running deploy is never cancelled. GitHub keeps at most one
run pending in a group and a newer one replaces it, so pushes that arrive during a deploy
collapse into one run of the newest commit, which then deploys with its own checks. A
manual rollback queued behind a running deploy can likewise be replaced by a later push; if
that happens, dispatch it again.

## One-time setup (the owner)

0. **Rate limits need no Cloudflare resource, only ids.** viz-control's six Rate Limiting bindings
   (D70) take namespace ids that `resources.mjs ensure` allocates from 7000–7999 on every deploy,
   after reading which ids the account's scripts bind (read only; "Rate limits in front of OAuth").
   Nothing is created and there is nothing to set by hand; reading other scripts' versions needs no
   permission beyond Workers Scripts edit (training knowledge: edit includes read; not checked on
   the account). The only resource-like choice is the range, in
   `workers.json` `resources.ratelimit_ids`; if a script that is not viz's ever binds an id in it, the
   next deploy moves viz off it (logged).
1. **Before this tree is merged to main**, set the `production` environment's rule below (main only,
   with the two Cloudflare secrets as its own): main's workflow until then (fb77292's) has no
   main-only step (review of D69, round 2, m2-4).
   **Repository secrets** (Settings → Secrets and variables → Actions):
   `CLOUDFLARE_API_TOKEN` (Workers Scripts edit, Workers R2 Storage edit, Workers KV edit,
   Queues edit, and Workers custom domains on the bitcru.sh zone; no DNS permission is
   needed) and `CLOUDFLARE_ACCOUNT_ID`. The workflow uses the GitHub environment
   `production`, which GitHub creates on first use; add protection rules to it if a person
   should approve each deploy.
   **Required: the `production` environment deploys from `main` only** (Settings → Environments →
   production → Deployment branches and tags → Selected branches: `main`), and the two Cloudflare
   secrets are that environment's secrets rather than the repository's. The workflow's own first
   step refuses any other ref, but an older commit's workflow has no such step: without the rule, a
   run of the Deploy workflow on an older branch would get the credentials and run that commit's
   tooling, which may predate the release-safety checks (D69; review of D69, M-2). Nothing in the
   repository can check this setting.
2. **First deploy**: run the Deploy workflow on `main` with `acknowledge_migrations` =
   `viz-publisher@v1 viz-ingest@v1 viz-control@v1 viz-query@v1 viz-ruler@v2` (see above). It
   creates `viz-lake`, `viz-config` and the four queues, deploys the seven Workers and attaches
   the custom domains of `workers.json` (`viz.bitcru.sh`, and `vis.bitcru.sh` while D75's transition lasts). It also generates viz-control's `OAUTH_CLIENT_KEY` right after viz-control's
   first `wrangler deploy` ("Worker secrets the deploy generates"); nothing to set by hand.
   Without `SMOKE_KEY` the smoke test does not check whether data flows, and says so (step 4).
3. **First tenant**, from a machine with the two Cloudflare variables set and `npm ci` done
   in `deploy/`:
   ```
   node deploy/configure.mjs --ids-optional > /dev/null     # the manifest names the gateway
   node deploy/bootstrap.mjs --tenant <tenant-id>            # prints the owner key once
   ```
   The key to keep is the tenant's **owner key** (D83): `admin`, `read`, `dashboards:read`,
   `monitors:read` and `monitors:ack`. It signs in to the web app, whose Settings page manages
   the tenant's keys, and it manages the tenant through `/api/v1/control/…`; it cannot send data
   (edge requires `write` literally). Bootstrap first prints the tenant's first key (`admin` only,
   as `Tenant.provision` makes it) the moment it exists, then the owner key the moment it exists,
   then deletes the first key: the last key printed is the one to keep, and the log ends by naming
   it. Prefer `--key-file ./owner.key`: the file (new, mode 0600, never a link) holds the first key
   and then the owner key, and nothing is printed. What could not be done is said in the log
   (`lib/owner.mjs`). To also make a data key: add `--smoke-key-file ./smoke.key` (a key named
   `smoke` with the scopes `write`, `read` and `monitors:read`, written to a new 0600 file, never printed); other
   keys are made in Settings or with `POST /api/v1/control/keys`. If the run is interrupted, do
   not rerun it blind ("The owner key of a tenant is lost" in `RUNNING.md`): a rerun answers 409 for a tenant that has keys; the keys are in the key
   file or the terminal of the interrupted run ("Known risks").
4. **`SMOKE_KEY`**: store the key of `--smoke-key-file` as the secret `SMOKE_KEY` of the environment `production` and delete the
   file ("The key of the smoke test"). Until then every deploy ends with a warning that nobody checked whether data flows.

### Bootstrap, and why it holds no long-lived secret

`bootstrap.mjs` generates a 32-byte token on the operator's machine and sets the gateway
secret `VIZ_BOOTSTRAP` = `{tenant, tokenSha256, expiresAt: now + 10 min}` with `wrangler
secret put`, value on stdin. It calls `POST /api/v1/bootstrap` with the token as a bearer
credential; the gateway compares SHA-256 digests in constant time and calls
`Tenant.provision(tenant)` on viz-control's Tenant object, which refuses a tenant that
already has a key (409). `provision` first has the tenant's streams registered, so that no first
write is refused (D111): that takes 1.4 s, and up to five while the tenant's ledger cannot write its
log; the tenant is made either way. The tenant is part of the secret, never of the request: a body or a
query string is refused (400), as control refuses a tenant in a request. If that object's
storage belongs to a newer release (a rollback across a forward-only control release,
`contracts/COMPATIBILITY.md` §2.4), `provision` refuses with `schema_too_new` and the route
answers a retryable 503 with `Retry-After: 30`, having created nothing. The script then
deletes the secret, whatever happened before, and checks that it is gone from the Worker's
settings; where the gateway runs without it, the path is the ordinary 404. The token never appears
on a command line or in a log, and only its hash is stored. A version created while the secret
existed would carry it, but the gateway refuses the token 10 minutes after it was made regardless.

**Neither setting the secret nor deleting it takes effect at once.** Each makes a new version of the
gateway, and a location goes on running the version it has until it takes up the new one. The longest
such lag seen is about 34 s (measured on Cloudflare, `spikes/s25-ci-stage/README.md`; no bound is
documented), so count on a minute.

- *After the deletion*, a location that has not caught up still compares a token with the deleted
  secret's hash. So the deletion is not what makes the token good for one key: `provision` is, which
  refuses a tenant that has one (409). The token itself is only ever in the memory of the run that
  made it.
- *After the setting*, a run can be answered 404 (no secret there yet) or, when another run ended just
  before it, 401 (that location still compares with the earlier run's hash). Neither creates anything:
  the token is compared before the tenant is looked at. Both are asked again, every 3 s for up to 90 s,
  and the log says once why it waits, so tenants can be made one after another.

A real mismatch is not hidden by that. Only the gateway's own 401 is asked again (`x-viz-route:
bootstrap`; a 401 from something in front of it ends the run at once), a refusal of any other kind ends
it at once, and a 401 that lasts 90 s fails the run with how often each answer came and what can cause
it: another bootstrap of the same gateway at the same time, an address that is not this gateway's, or
something on the way that changes the `Authorization` header. A 404 that lasts has two causes, and the
message names both: the address does not lead to this gateway, or another bootstrap of it ended first and
deleted this run's secret. 90 s is chosen well above
the longest lag seen; nothing Cloudflare documents bounds it. The alternative, a wait before the first
request, would delay every run and still be a guess at the same number.

**Two runs at once take turns** (D120). A run that finds a one-time secret on the gateway says so, once, and waits until it is gone: the
other run deletes it when it ends. A run that was killed leaves its secret; that is waited for until ten minutes after it was set, when
its token is refused in any case, and then replaced. The message has the command that deletes it at once, for whoever knows that the other
run is dead. Two runs that start within a few seconds of each other can still both go on, since wrangler needs some seconds to set the secret; one of them
then ends after a minute and a half with the 401 or the 404 described above, and made nothing: run it again. (Seen on a stage with one second between them; with five they took turns.) A key file that was left empty is named as empty, so that one knows it holds no key.

**A run that is stopped deletes the secret too.** Ctrl-C, SIGTERM and a closed terminal (SIGHUP) would
end Node at once, `finally` or not, so the script listens for them for as long as the secret may be set.
It then asks nothing more, but lets what is under way finish: the answer to a request may hold the
tenant's only key, which is handed over as always, and a `secret put` cut off half-way might still take
effect after the deletion (wrangler runs in a process group of its own here, out of reach of the
terminal's Ctrl-C). It deletes the secret through the API, says what exists (nothing, or the first key
and where it is), and ends by that signal, so that a script around it stops too. If the secret could not
be deleted, or is still set afterwards, the last line says so, however the run ended (stopped, refused, or
wrangler could not set it), with the command that deletes it and the time from which the gateway
refuses its token anyway; a secret that is still set may also be another bootstrap's that runs at the same
time, which the line says too, since deleting that one would stop the other run. A second Ctrl-C ends the run at
once and says the same. What cannot be caught
(SIGKILL, a machine that dies) leaves the secret set: it is refused from its expiry on, and the next
bootstrap on that gateway waits for that, then replaces and deletes it.

A run stopped after the first key was made leaves the tenant with that key alone (`admin`; it cannot
sign in to the web app). It makes the key that can: `POST /api/v1/control/keys` with `{"name": "owner",
"scopes": ["admin", "read", "dashboards:read", "monitors:read", "monitors:ack"], "kind": "key"}`, after
which the first key can be deleted in Settings, Keys. Running bootstrap again only answers 409.

The route's key is `provision`'s first key, which has the `admin` scope only and so cannot sign in
to the web app (spike S16, S16-1). `bootstrap.mjs` hands it over at once (key file or stdout),
because until the owner key exists it is the tenant's only key. Then it removes the one-time secret
and checks it is gone (a failure there is reported after the keys are out, never instead of them).
With the first key it creates the key it hands over, `owner` (`admin`, `read`, `dashboards:read`,
`monitors:read`, `monitors:ack`), hands that over the moment control returns it (the key file is
replaced by renaming a new 0600 file over it), deletes the first key with the owner key
(`confirmName`), and prints the scopes `whoami` reports for the owner key, or "scopes not confirmed"
when `whoami` does not answer (D83, `lib/owner.mjs`). The route's own answer still says
`scopes: ["admin"]`, which is true of the first key: the gateway is not changed, because its code
is part of the serving fingerprint the stage vouched for. A 401 while KV has not yet seen a new key
is asked again for up to 90 s; every request gives up after 15 s. If the owner key cannot be made,
the first key is the one to keep and the log says it cannot sign in (and, when the answer was lost
rather than refused, that an `owner` key may exist whose secret nobody received); if the first key
cannot be deleted, the log says to delete it in Settings. A `--key-file` or `--smoke-key-file` path
that exists (a link included) is refused before anything is created, and both files are then
created, empty and 0600, before the secret is set: a path that cannot be created (a missing
directory, no permission, a file that appeared since the check) stops the run with "Nothing was
done" before any key exists (review d83-keys-r2, N-2; `lib/keyfile.mjs`). Each key is written
through the file already open. If a write fails after a key exists (a full disk, an I/O error), the
key is printed instead, with a log line saying that this is why; if replacing the first key with
the owner key fails, the owner key is printed and the log says the file still holds the first key
(N-8). A file no key was
written to is removed at the end, only while its path still names it. After each write, bootstrap
checks that the path still names the file it wrote (`namesFd`: inode and device); if the file was
moved, removed or replaced meanwhile, the key is printed instead and the log says why, so no log line
says a key is in a path that does not hold it (review d83-keys-r3, N3-3). A write that fails part-way
truncates the file again, so no part of a key is left.

**Verification, the wait and a run that is stopped (2026-12-24, measured here).**
`node --test test/bootstrap.test.mjs test/bootstrap-signals.test.mjs test/owner.test.mjs`: 53 of 53.
`bootstrap.test.mjs` runs `bootstrap()` against a gateway that answers as a location behind does.
`bootstrap-signals.test.mjs` runs the script as a process of its own and sends its process group real
signals; wrangler is a script there, and one local server is the gateway and the Cloudflare API, so the
test reads what was set, what was asked and what is left. Mutants (`scripts/mutants-bootstrap.mjs`, on a
copy of the repository, on a runner): **77 of 77 killed**; the table has those on the wait, the signals and the clean-up.
On a stage (measured on Cloudflare the same day, `spikes/s25-ci-stage/README.md`): ten tenants made one after
another, ten times exit 0 in 6.5 to 10.6 s; four runs stopped by real signals left no secret on the gateway, one
of them after it had waited out a real 401.

| Mutants | Caught by |
|---|---|
| The gateway's 401, or a 404, ends the run at once; why it waits is not logged, or logged at every answer; the token is in the log | "a location that still holds the run before's secret (401), or none yet (404), is waited out…" |
| A 401 from anything is waited out | "a 401 that is not the gateway's own…" |
| The wait has no bound; a refusal that lasts is not said to be a mismatch, or its answers are not said | "a 401 that lasts is a real mismatch…" |
| "Nothing was created" after an attempt that got no answer, before a refusal or before a signal; no timeout on the request | "after an unanswered attempt…", "a 409 says this run created nothing…", "the bootstrap request has a timeout…" |
| SIGINT, SIGTERM or SIGHUP is not listened to; the secret is not deleted then; it asks once more; it sits out the wait; it exits 1 and not by the signal | "SIGINT (SIGTERM, SIGHUP) while it waits for the gateway…" |
| wrangler's put is within the terminal's reach (in `bootstrap.mjs`, in `lib/wrangler.mjs`) | "Ctrl-C while wrangler sets the secret…" |
| A request under way is abandoned; a stopped run goes on to the owner key, or does not say that the first key is the only one | "Ctrl-C while the request that makes the tenant's only key is under way…" |
| A secret left set is not said, before a key exists or after | "a secret that cannot be deleted is said in the last line…" |
| The one-time secret is good for ten hours; the API is not tried when wrangler cannot delete it | "the one-time secret expires ten minutes after it was made; where wrangler cannot delete it, the API does" |
| A second Ctrl-C while the secret is set does not say that it may be | "a second Ctrl-C while wrangler still sets the secret…" |
| What failed hides that the secret is still set; a secret that is still set is said to be this run's, whoever set it | "the secret is removed even when setting it fails or handing over the first key throws; when it cannot be, the error says that too" |
| A 404 that lasts is said to mean another address only | "a 404 that lasts says both things it can mean…" |
| One press that arrives twice, or a closed terminal's second SIGHUP, ends it at once | "one press can arrive twice…" |
| A second Ctrl-C is ignored, or what it may leave is not said | "a second Ctrl-C ends a deletion that takes too long at once…" |
| A line nobody can read any more ends the run where it stands | "a terminal that is gone…" |
| It listens on once the secret is gone, or after a run that ended early; a signal before the secret is set does not stop it | "once the secret is gone…", "the signals are listened to only while there is something to take back…", "a signal before the secret is set…" |
| A signal hides how the asking had ended, or that the put failed | "a signal does not hide how the asking had ended…" |
| No `finally`; `--key-file` or `--smoke-key-file` not created before provisioning (their text had moved) | "the secret is removed even when setting it fails or handing over the first key throws…", "with --key-file…", "the smoke key goes to a new 0600 file…" |

**Verification, round 4 (after the third review, 2026-12-05, measured here).**
`node --test test/owner.test.mjs test/bootstrap.test.mjs`: 32 of 32. New: N3-3 (R4, the file moved
during the run: both keys printed, no log names the path; R3b, removed and made again by someone
else: both printed, that file left alone) and N3-4 (a write that fails after five bytes leaves the
file empty; an empty file is removed only while its path names it, and someone else's file at the
path is left). Mutants (`scripts/mutants-bootstrap.mjs`, on a copy): **36 of 36 killed**: the 4 new
ones (a key said to be in a path that no longer names its file; a partial key left after a failed
write; the empty-file removal ignoring the inode check, both of which survived the reviewer's run;
`namesFd` comparing nothing), and 2 of round 2's restated because their code moved ("a key whose
write failed is not printed", "an empty key file is left behind"). The whole of `deploy/`: gateway
`vitest` 374 of 374, `node --test test/*.test.mjs` 235 of 235, `tsc --noEmit` clean.

**Verification (D83, after its second review, 2026-12-05, measured here).**
`node --test test/owner.test.mjs test/bootstrap.test.mjs`: 28 of 28 pass. Round 2 added 7 to
`bootstrap.test.mjs`: the review's R1 (a directory that does not exist: refused before the secret
is set or a request is sent, for either file) and R3 (a file that appears after the check: refused,
and left alone; an `EACCES` the same way); a first-key write failing after provisioning (the key and
then the owner key printed, the reason logged, the secret removed, no empty or partial file left);
an owner-key replacement failing (N-8); a smoke-key write failing; the secret removed when the
hand-over throws; and no empty key file after a run that provisioned nothing. Round 1's 21 were (`owner.test.mjs` 11:
lag, refusals, no answer, a timeout, a lost create or delete answer, whoami failing, no key id, a
tenant mismatch, the hand-over order, and no note holds a key in any of them; `bootstrap.test.mjs`
10: `bootstrap()` itself with wrangler, the secret API and the network replaced: the first key in
the file before the owner key is asked for and the owner key in it before the delete, the stdout
order, existing paths and links refused before anything is created, the 409 wording with and
without an unanswered attempt, a secret left set reported after the keys are out, "scopes not
confirmed", the first key kept when the owner key is not made, the smoke key file, the bootstrap
request's timeout, and `lib/keyfile.mjs` against links and existing files). Against control's real
`Tenant`: `gateway/test/owner.test.ts` (3). Mutants: `node scripts/mutants-bootstrap.mjs` in a
copy of `deploy/` outside any work tree: **32 of 32 killed** (the review's 8, of which 3 survived
before; 19 for the hand-over order, timeouts, lost answers, wording and key files; and round 2's 5:
the key files not created before provisioning, for each file; a failed write's key not printed; a
failed owner-key replacement escaping as a raw error; an empty key file left behind; and the
round-1 mutant "secret removed before the hand-over" restated as "no `finally`"). The whole of
`deploy/` after it, under the machine lock: `vitest run` (gateway) 374 of 374, `node --test
test/*.test.mjs` 231 of 231, `tsc --noEmit` clean. Not reproduced here: the review's R2 (a
directory without write permission), since these runs are as root; the injected `EACCES` stands in
for it.

## The first release over the 2026-11-19 production

**Status (2026-11-28): done.** Production ran fb77292 from 2026-11-19 to 2026-11-28 and runs 375e9ba
(pull request #9) since: the Deploy workflow run 46125868615 on main (push of 375e9ba, 2026-11-28
08:27–08:36 UTC) succeeded, and afterwards `https://vis.bitcru.sh/healthz` reported release
375e9baecb137732ff188e49aab8985f479162f6 with every backend healthy, OAuth metadata answered 200 and
`/oauth/register` 201 (measured on Cloudflare, from outside). Before the merge, spike S13 ran the
same upgrade on a stage (`spikes/s13-upgrade-trial/`): Cloudflare accepted the six Rate Limiting
bindings and its version API lists them as `type: ratelimit` with `namespace_id`. What follows is
the analysis made before that deploy, kept as it was.

The owner deployed production on 2026-11-19 from main at fb77292 (PR #8) with that commit's own
tooling, which predates D69: `vis.bitcru.sh/healthz` reported that release, viz-control has
`OAUTH_CLIENT_KEY` and advertises `/oauth/register`, with no Rate Limiting bindings. Its versions carry
`VIZ_SCHEMAS` but no `VIZ_FORMATS`, `VIZ_FLOORS` or `VIZ_DEPLOY_RUN`, its record has schemas and no
formats, and viz-control has no `OAUTH_PUBLIC`. The first release of this tree goes over that.

**How it was checked.** `test/upgrade-production.test.mjs`, against the fakes, not Cloudflare. The
fake account holds production as fb77292's tool leaves it: every Worker's vars exactly as fb77292's
own `configure.mjs` generates them for production (run on a `git archive` of fb77292 in a scratch
directory on 2026-11-26; `test/fixtures/production-fb77292.json`), each Worker created by `wrangler
deploy`, viz-control's key put and deployed, the gateway's bootstrap secret put and deleted, and two
scripts of the account that are not viz's, plus a viz spike, binding Rate Limiting ids where viz would
otherwise take its first two. What versions Cloudflare keeps is **modelled** from fb77292's
`release.mjs` and `bootstrap.mjs`, not read from the account. Then the real `resources.mjs`
(rate-limit ids), `configure.mjs` (production, this tree's component configs) and `release.mjs` (plan,
deploy, rollback), twice. What it shows, step by step:

| Step | Result |
|---|---|
| Durable Object migrations | **none**: the newest tags are fb77292's (viz-publisher v1, viz-ingest v1, viz-control v1, viz-query v1, viz-ruler v2), so nothing to acknowledge; every Worker is uploaded, then promoted |
| Schemas | additive only: `publisher.Publisher` 3 → 7 and `shard.Shard` 1 → 3, both readable from 1; `ledger.Ledger` 3/2, `control.Tenant` 3/1 and the ruler's three unchanged |
| `resources.mjs ensure` | six ids for `viz-control/OAUTH_RL_*`, none bound by the unrelated scripts or the spike; only GET calls |
| `configure.mjs` | **the gate passes** with the six bindings and their ids; viz-control gets `OAUTH_PUBLIC=1` and is stamped `oauth-public` |
| Format versions | fb77292's Workers declare none, so their reads come from `deploy/records/fb7729280d79f41e4f9fa40be1867c0fd2491352.formats.json`, made from fb77292's own sources (review of D69, round 2, M2-1): every format version this tree writes is one fb77292 reads (its ingest already wrote `r2.dead-letters` 2 and read 1 and 2) |
| `release.mjs plan` and `deploy`, as the repository stands (no stage recorded) | **refused (exit 3), by one problem, nothing uploaded**: it is also the first production release with the web app (fb77292's gateway serves none), and no stage is recorded to have gone before it ("A stage before production"; review of D74, M-2) |
| `release.mjs plan`, with a stage's evidence or the owner's override (the test uses the override) | not refused; the key `set (serving version …); kept`; **FORWARD-ONLY** once: `oauth-public` (the serving viz-control is below the floor), and by nothing else; the record carries `appStage` (the stage, or the override's reason) |
| `release.mjs deploy` | exit 0; **the key is kept** (no put; the same value serves, so every registered client stays registered); viz-control serves with the six bindings and `OAUTH_PUBLIC`; the record says `forwardOnly: true` (viz-control, kind `floor`), `oauth-public` on, viz-control at the floor, serving one not |
| Automatic rollback | **not attempted**: `deploy.sh`'s own forward-only expression, run on the record, gives `viz-control below the oauth-public floor before it` |
| A failed promotion | puts back what it promoted before viz-control (viz-publisher, viz-ingest), and nothing once viz-control is promoted |
| Rollback of the whole release, to `previous.json` or to fb77292's record | **refused**, nothing moved, by one problem: `viz-control … below its floor … set OAUTH_PUBLIC=1` |
| Rollback of one Worker (`--only`, the workflow's `rollback_only`), to either record | **allowed** for viz-publisher, viz-ingest, viz-query, viz-ruler, viz-mcp and viz-gateway, each alone, the others left as they serve; **refused** for viz-control (its floor). Several of the six together are judged the same way (each by its schemas, formats and floors, the others as they serve) |
| The next release | ids kept (bound by viz-control); not forward-only; viz-control at its floor here and serving; the key kept; a rollback to the first release is allowed |

Before this change's forward-only option, the same run is **refused at the plan** (exit 3: "this
release sets OAUTH_PUBLIC=1, and the viz-control serving now is below its floor"), and every later
release with it: production could not have taken any release of this tree. That is the mutant
"oauth-public: workers.json no longer says forward-only", which the test kills. Before fb77292's
formats record (round 2 of the review of D69, M2-1, RV2-1), the release was also forward-only for
viz-ingest, and every rollback to fb77292, `--only` any Worker included, was refused by
`r2.dead-letters`, which fb77292's ingest itself writes at 2 and reads at 1 and 2.

**What the owner must know or do before merging this to main:**

0. **First: the `production` environment must allow `main` only, and hold the two Cloudflare
   secrets** (one-time setup, 1), before this tree is merged. fb77292's workflow, which is main's
   until then, has no main-only step, so until the rule is set a dispatch on another ref runs that
   ref's own tooling; and from this release on, an older commit's tooling would not judge the
   `oauth-public` floor or the gate either. Nothing in the repository can check the setting.
1. **It is forward-only, for viz-control only.** If its smoke test fails, `deploy.sh` does not roll
   back: the job fails, the new release keeps serving. A rollback of the whole release, or of
   viz-control, to fb77292 is refused (viz-control's floor: fb77292's viz-control mints credentials
   without an expiry and has none of D70's fixes). **Every other Worker can go back alone**:
   `rollback_to: fb7729280d79f41e4f9fa40be1867c0fd2491352` with `rollback_only: viz-query` (or
   viz-gateway, viz-mcp, viz-ruler, viz-ingest, viz-publisher; locally `release.mjs rollback --record
   <its release.json, or previous.json> --only viz-query`). The workflow finds fb77292's record only
   if fb77292's deploy run uploaded its `release-<sha>` artifact (90 days); `previous.json` of the
   first release is in that release's artifact. Nothing else in the path refuses: no migration to
   acknowledge (no `acknowledge_migrations`, no `Migration:` trailer), no secret to set, nothing to
   create.
2. **OAuth's key is kept.** Codes and tokens fb77292's viz-control issued (layout 1, no expiry the
   Worker can see) keep working until they expire at their objects; new ones carry their expiry.
3. **The rate-limit ids** come from the real account at that deploy, through the GETs above. The
   binding shape the scan reads (`type: ratelimit`, `namespace_id`) is training knowledge. This is a
   first allocation: if any other script shows a rate-limit binding whose id cannot be read,
   `resources.mjs` refuses to allocate (it cannot prove an id free), names the script, and nothing is
   deployed; if one shows under an unrelated type name, a collision with an unrelated script would go
   unseen ("Known risks").
4. **Not yet run on Cloudflare** (review of D69, round 2, M2-2): whether Cloudflare accepts the six
   bindings at upload, and the field names its version API lists them under. The stage trial that
   settles both, `spikes/s13-upgrade-trial/`, is prepared and not run. (Since run, 2026-11-28: both
   settled, see the status above.)
5. After it, every production release carries the six bindings and `OAUTH_PUBLIC`, and viz-control
   cannot go back below D70's third round.
6. **It is also the first release with the web app, and it will not go out by itself** (review of
   D74, M-2). The push's deploy is refused at the plan until either a stage has been deployed
   from this tree, checked, and its entry committed in `deploy/records/app-stage-evidence.json`,
   or the owner dispatches the Deploy workflow with `app_without_stage_evidence` and a reason
   ("A stage before production"). A failed app check in this release rolls nothing back (1), so
   the stage is the only place where a wrong assumption about Cloudflare's asset layer shows
   before production.

## The signals switch (D91)

**Status (2026-12-05): in the pull request that carries this section (#21), not deployed.** It sets
`"INGEST_SIGNALS": "traces,logs"` in `stack/wrangler.jsonc` (viz-ingest) and `"QUERY_SIGNALS":
"traces,logs"` in `query/wrangler.jsonc` (viz-query), for every tenant; nothing else in production
changes. #19 (`45f25dd`), which carried S19's fixes, is the release before it, and per D91 must be
serving first. Tenant `main`'s retention (D91 (3): `trace_days` 7, `log_days` 30, proposed) is set
through control after the deploy, not by this change.

**What the tooling checks at its deploy** ("Rollback floors"): the release sets the switch, so the
plan and the deploy refuse it, exit 3 and nothing uploaded, unless viz-publisher (`publisher.Publisher`
schema ≥ 4), viz-query and viz-ingest (`VIZ_FLOORS` naming `signal-data`) are at their floors both in
this release and **as they serve**; and while viz-ingest's serving or newest version carries
`INGEST_SIGNALS` as a secret. This tree's own Workers are at their floors (configure stamps them).
Whether production's serving Workers are, after #19's deploy, was **not checked here** (production
was not read): if they are not, the push's deploy is refused at the plan and nothing changes.
Afterwards the release record's `floors` entry says `signal-data` `on`, its value, and each floor
Worker at its floor here and serving.

**Rollback.** A pull request that removes the two vars. viz-query answers 404 on the Tempo and Loki
paths at once and edge 404 on the signal ingest paths; the data stays. A `release.mjs rollback` to
#19's record is allowed (every floor Worker stays at its floor); to a record below the floors
(fb77292's, say) it is refused once any kept viz-ingest version set the switch.

**The deploy tests.** Setting the switch in the repository made five tests fail as they stood
(D91 (2)); they now test what is true:

| Test | Before | Now |
|---|---|---|
| `configure.test.mjs`, "stack's test config differs … only by the publisher binding, the test main and the signals switch" | the two configs' vars equal | the switch is an allowed difference: production's config has `INGEST_SIGNALS` `traces,logs`, the test config has none (the stack's tests set it per test, on and off), and every other var is equal |
| `domains.test.mjs`, the two that failed of its tests of the first release over fb77292 with D75's hosts | the release of the tree as it stood | every production release in the file is the release before the switch (`releaseBeforeSwitch` in `test/fake-account.mjs` removes the two vars from the generated configs, and the test asserts it removed exactly those two): #19's tree, what production received before this switch |
| `upgrade-production.test.mjs`, "the first release over the 2026-11-19 production" | the release of the tree as it stood | **first, the switch release over fb77292 is refused**, by plan and by deploy: exit 3, exactly three problems, the serving viz-publisher, viz-query and viz-ingest each below its floor, and no wrangler call; then the release before the switch, as before; then, step 6, the switch release over a production at the floors goes on (record: `signal-data` on, value `traces,logs`, each floor Worker at its floor here and serving; both vars serve), a rollback of it to the release before is allowed and turns the vars off, and a rollback to fb77292 is refused by the floor |
| `upgrade-production.test.mjs`, "RV2-1, fixed: after the first release, each Worker but viz-control can go back to fb77292 alone" | its first release, the tree as it stood | its first release is the release before the switch |

The synthetic floor refusals (`release-checks.test.mjs`, `workflow.test.mjs`, `review-d69.test.mjs`)
are unchanged.

## The registration switch (D111)

`"SHARD_REGISTRATION": "logged"` in `stack/wrangler.jsonc` (viz-ingest) is D61's second release: a
shard takes a stream's first write only once the tenant's ledger has logged the stream. The same change
gives viz-control the `STREAMS` binding, through which it has a new tenant's streams, and those of a
changed pool map, registered before anybody writes to them.

**Order.** One release carries both. viz-ingest is promoted before viz-control ("callees first"), so for
some seconds the switch is on and viz-control does not yet register ahead: a tenant made in those
seconds gets one 503 with `Retry-After` on the first write of each of its streams. The other way round,
a viz-control with the binding over a viz-ingest without the entrypoint, happens on a rollback of
viz-ingest alone: the call fails, the tenant is made all the same, and control asks again later.

**What the tooling checks at its deploy**: viz-ingest at its floor ("Rollback floors", the third rule)
in this release and as it serves. Production has served such a viz-ingest since 2026-11-28 by the
repository's history; production itself was not read.

**Rollback.** Setting the variable to `lazy`, or removing it, in a pull request; or `release.mjs
rollback` to any record at the floor. Streams stay registered, and the older code takes every write. A
rollback below the floor is refused while a viz-ingest version with the switch is among those
Cloudflare keeps.

**The deploy tests.** Setting it in the repository changed what these tests say:

| Test | Now |
|---|---|
| `configure.test.mjs` | two new ones: every configuration that runs shards sets the variable, production's included, and names no other value; viz-control's `STREAMS` names viz-ingest's `TenantStreams` with its caller, in production and on a stage |
| `domains.test.mjs`, `upgrade-production.test.mjs`, "the release before the switches" | `releaseBeforeSwitch` in `test/fake-account.mjs` removes this variable too, and asserts that it removed exactly the three |
| `upgrade-production.test.mjs`, the switch release over fb77292 | refused with four problems instead of three: viz-ingest is below this floor as well |
| `release.test.mjs`, `release-checks.test.mjs` | new: the rule by itself (what the schema of a version says about its edge), and a release, a rollback and a rollback of viz-ingest alone, refused below schema 3 and allowed at it |

## CI

`.github/workflows/ci.yml` runs on pull requests to `main`, on pushes to `claude/**`, by hand, and is
called by the deploy. Jobs: `discover` (runs `deploy/ci/matrix.mjs` and `deploy/ci/browsers.mjs` on the checkout),
`wasm` (both engines built once with `CARGO_BUILD_JOBS=2`, cached, uploaded as artifact
`wasm-engines`), `rust` (`cargo test -j 2` per crate: engine/storage, promql, query,
traceql, wasm, wasm-query), and `typescript` (per component: `npm ci`, `npx tsc --noEmit`,
`npm test`; the WASM artifact for flush, compact, janitor, stack, query, engine/wasm), `browsers`
and `local-stack` ("In a browser", below), and `passed` ("CI passed", below).
Components not in the checkout are skipped with a notice: on `main` until this change's pull
request that is `app/` and `design-system/` (and `app/` also needs `design-system/`, `dashboard/` and `contracts/`).

**`app/` and `design-system/`** (2026-11-26; the matrix entries that were there before had never
run, and would have failed: `npx tsc` in `design-system/`, which has no TypeScript, and
`node tools/check.mjs` with its rendered audit, which needs a browser):

| Job | Runs | Does not run in CI |
|---|---|---|
| `app` | `npm ci` in `app/` and in `design-system/`; `node scripts/ensure-design-system.mjs` (generates `design-system/dist/`, which the sources import and git ignores); `npx tsc --noEmit`; `npm test` (vitest, 2 workers); `npm run check:tokens` (the token check on `src` and `index.html`, without the rendered audit); `node ../deploy/app.mjs handover --release ci-export --out "$RUNNER_TEMP/viz-app-export"` (the build as the deploy's `app-build` job makes it: an export of `app/` and `app.needs` outside the checkout, its own `npm ci`, `npm run build`; no secret; `ci-export` is not a commit, so the source gate does not apply. Until 2026-12-05 the job ran `npm run build` in the checkout, where `app/` could import a sibling the export lacks, and a merge that did so failed the deploy instead. `scripts/mutants-app.mjs` holds the mutant "the app is built in the checkout, not from the export the deploy builds", killed by `test/matrix.test.mjs` with the two other CI app mutants, 3 of 3, 2026-12-05); `node ../deploy/ci/app-build.mjs "$RUNNER_TEMP/viz-app-export/dist"` (the build read by `app/serve.json`'s rules, as the deploy reads it: a file serve.json does not cover fails the pull request, not the deploy) | what needs a browser is not in this job but in jobs of its own ("In a browser", below); the speed measurements (`e2e/measure-*.cjs`) and the images run nowhere in CI |
| `design-system` | `npm ci`; `npm test` (`node --test`: the checks' mutation corpus, except the mutants only a browser can catch, which it skips unless `VIZ_SLOW=1`); `node tools/check.mjs --no-render` (contrast, structure, literal values). No `tsc`: it is plain Node (`tsc: false` in the matrix) | the rendered audit (step 3 of `check.mjs`) and `tools/audit.mjs`, which have a job of their own ("In a browser", below); the slow mutants, the images (`tools/shots.mjs`) and the speed measurements (`tools/speed.mjs`) run nowhere in CI |
| `deploy` | as before, and now: the gateway's app tests under vitest, `test/app.test.mjs`, `test/app-http.test.mjs` (a server on 127.0.0.1, the real `fetch`), and `test/app-serve.test.mjs`, which starts `wrangler dev --local` (workerd from `deploy/node_modules`; no account, no network) on port 18960 | a deploy to Cloudflare |

The deploy workflow builds the app for the release in a job of its own, `app-build`
(`app.mjs handover`: an export of the commit outside the checkout, its own `npm ci`), which holds
no secret; the deploy job takes that build as an artifact and verifies it ("Who can read the
Cloudflare token"). It does not reuse the `app` job's build of the checks, which is made in place
for the tests. All of the above was run from
a fresh export of the tree with no ignored file present ("How it was verified"). One test file imports from a
directory that may be absent and is excluded, with a warning, when it is:
`stack/test/e2e.test.ts` (imports hyparquet from `bench/node_modules`, so `bench/` is
`npm ci`'d for stack, and for flush, compact and engine/wasm, whose tests read their files back
with it). query's trace and log tests need fixtures that are generated and git-ignored (tens of
MB): its job installs the Rust toolchain and `edge/`'s packages and runs
`query/tools/gen-signal-fixtures.sh` before tsc (`rust` and `prepare` in the matrix), and
`query/test/signals.bench.ts`, a benchmark over fixtures CI does not generate, is excluded with a
warning. Pull request #9's first CI run failed on all four (2026-11-26): the development branch's
suites had only run on a machine where `bench/node_modules` and the fixtures already existed.
Each exclusion names the import that justifies it, and
`test/matrix.test.mjs` fails once the file no longer contains it (commit 587f3df, which
also dropped the exclusion of `query/test/http.test.ts`: it no longer imports `app/`).
A newer push to a branch, or to a pull request, stops the run before it, whose result nobody will read. A deploy's
checks are this same file called by `deploy.yml`, and are never stopped so: the called file sees that run's event and
ref, `push` on `main` or a start by hand. Neither are the weekly run and any run started by hand.
Actions are pinned to full commit SHAs (checkout v7.0.1, setup-node v7.1.0, cache v6.1.0,
upload-artifact v7.0.2, download-artifact v8.0.2; SHAs read from the tags through the Go
module proxy and cross-checked against GitHub's tag pages). Rust comes from the runner's
`rustup` (toolchain 1.97.0), so no third-party action is involved. `test/workflow.test.mjs` holds every
workflow file to these rules, whatever its name: read-only permissions, actions pinned to a full SHA with
its version beside it, no token left on disk by a checkout, no secret in a job's environment or beside a
package's code, and no `${{ }}` inside a script. A new workflow file must be added to its list.

### In a browser (D109)

`ci/browsers.mjs` holds the suites that need a browser: which jobs there are, what each runs and what each
reads. `.github/workflows/browser-suites.yml` runs them, one job each, in parallel.

| When | What | Can it stop a merge |
|---|---|---|
| A pull request that changes something they read | In Chromium: the app's suites (`app`, `dashboards`, `monitors`, `keys`, `layers`, and `errors`, `prod` and `spacing` together: the built app against its mock API), the design system (`design system`: its build, the rendered `tools/check.mjs`, `tools/audit.mjs --quick`), and the app against viz itself run locally (`local stack`: `e2e/contract.cjs` and `e2e/real.cjs`); the page that approves an MCP client (`approval page`), and a client that connects through it to the real control plane, gateway and agent surface (`approval flow`) | yes, through "CI passed" |
| Mondays on `main`, by hand on any branch, and on a pull request that changes Playwright's version (`browsers.yml`) | The app's suites in Firefox and in WebKit, but for the approval page's; in Chromium at the runner's own time, a minute into a year and across a midnight; the design system's audit at every width | no |
| By hand, on one machine | What measures speed (`app/e2e/measure-*.cjs`, `design-system/tools/speed.mjs`), the design-review images, the mutants that need a browser | no |

- **Which pull requests.** `discover` takes the files that differ between the pull request's merge and the
  `main` it was merged into, and starts a job when one of them is under a path the job reads (or is the
  workflow or the job list). `test/browsers.test.mjs` follows the imports of every suite, of the app and of
  the mock, and fails when a file one of them reads is outside its job's paths. It also fails when a script in
  `app/e2e/` or `design-system/tools/` is in no job and not named there as left out, with why. A push to a
  `claude/**` branch does not start these jobs (its pull request does), nor does a deploy (the pull request did).
- **Playwright is pinned** in `ci/browsers/package-lock.json` (1.63.0; a development tool, never shipped) and
  installed like every other package: `npm ci --ignore-scripts`. It then downloads the browser builds that
  version names (Chromium 153, Firefox 155, WebKit 26.6) from its own server over HTTPS. **It checks no hash of
  them, and neither does anything here.** So a job that runs one is given nothing to lose: no secret, no
  environment, a token that can only read this public repository and is not left on the disk.
- **The time of day is fixed**, at 2026-12-16T10:24Z, for the suite, the mock and every page, so that a pull
  request that fails did so by its change and not by the hour; the weekly runs are what looks at other times.
  `local stack` and `approval flow` run on the runner's clock, because the Workers runtime's cannot be set.
- **No speed is judged on a runner.** Its speed is not the reference machine's and changes from run to run. The
  suites' upper limits on how long something took are printed and not judged (`VIZ_E2E_TIMES=0`); each waits for
  what it expects instead, with a generous limit. The budgets are measured by hand, before and after.
- **A suite passes when three things hold**: it exits with 0, no line of it says FAIL, and it made at least as many
  checks as its entry in `ci/browsers.mjs` names. The number is there because a suite that stops half-way, or whose
  part no longer runs, says nothing of what it left out. It is the smallest that the suite makes in any of the three
  engines. Whoever adds checks raises it, and whoever takes checks out lowers it, in the same change.
- **When one fails**, the job's summary names the failed checks, and its artifact (kept 14 days) has the log of
  each command and an image of every page that was open at each failed check.
- **By hand**, from the repository's root:
  `npm ci --ignore-scripts --prefix deploy/ci/browsers && node deploy/ci/browsers.mjs install` once, then
  `node deploy/ci/browsers.mjs run monitors` (`list` names the jobs; `--engine firefox`, `--now 2027-01-01T00:03:00Z`,
  `--times` to judge the times too).

**"CI passed" is the one check to require of a pull request.** Which jobs run depends on what a pull request
changes, and a required check that never starts blocks a merge for ever. So one last job, `passed`
(`ci/passed.mjs`), runs whatever happened before it and fails when any other job failed, was cancelled, or was
skipped although `discover` had given it something to do. To make it binding, the owner adds it to the branch
protection of `main` (Settings, Branches); the repository cannot check that setting.

### End to end, on a stage

The suites in `e2e/` test what a user of viz can rely on through the public address of a real deployment
(`e2e/README.md`). `deploy/e2e.sh` makes that deployment, runs them and deletes it:

```
deploy/e2e.sh all --stage <name> --out <dir> [--only ingest,query]     # needs the two Cloudflare variables
```

- `up` refuses a name under which anything exists, because the end deletes everything under it (exit 4, nothing
  changed), and a checkout without suites. (`check` looks at these two and does nothing else.) It deploys the stage with
  the migrations acknowledged (there is no data one could lose), bootstraps two tenants, and starts the webhook
  receiver. The stage's ruler and the receiver stop by themselves after three hours.
- `suites` runs without the Cloudflare variables. What it leaves in `--out` (`junit.xml`, `results.json`) does not
  hold the account's workers.dev name. A run in which no test ran is a failure.
- `down` deletes the stage and fails while anything named `viz-<name>-…` is left. `all` runs it whatever happened:
  after Ctrl-C, when the terminal is closed, and when nothing reads its output any more (`| tee` stopped first). A
  second Ctrl-C does not cut it off. What the deletion says is also in `<dir>/destroy.log`. Killed outright (`kill -9`,
  the machine switched off), it cannot: run `deploy/e2e.sh down --stage <name>`.

The workflow "End to end" (`.github/workflows/e2e.yml`) runs the same steps on a stage called `e2e`: started by
hand only, from `main` only, with the Cloudflare secrets of the `production` environment. Its first job is `check`: when
the name is taken or there are no suites, the run ends there. Its `destroy` job runs also when a suite failed, when the
deploy did, and when the run was cancelled, but only after a `check` that found the name free, so it never deletes a
stage it did not make. When GitHub itself is told to force-cancel, or `destroy` fails, run it again with `only_destroy`. As
in the deploy, the engines and the web app are built in a job without secrets, and only the steps that call Cloudflare
get the credentials. Its jobs name the environment with `deployment: false`, GitHub's key for using an environment's
secrets without recording a deployment, so the list of deployments to `production` stays the list of deploys. A run costs
US$0.02 to 0.08, modelled from what two runs used (`spikes/s25-ci-stage/README.md`), and at worst US$2.

**A suite that drives a browser is skipped there**, and the run's summary says so: Playwright's browser builds come
without a hash, and the runner of this job has held the account's credentials. By hand such a suite runs where
`NODE_PATH` names Playwright (`deploy/ci/browsers/node_modules`, "In a browser").

## How it was verified

All measured here unless it says Cloudflare.

- **One component, checked as CI does, and the front page, tried (`ci/component.mjs`, `ci/front-page.mjs`, D143, 2027-01-01).** `test/component.test.mjs`, eight tests: what the command does for each component is what
  `ci.yml` does; in a small pretended checkout it really runs, in order, stops at the first failure and ends with its status; and the two lists of directories, in the root README and in
  `spikes/README.md`, are those that are there. The front page's script is tried against a pretended page and app: one that is right, and seven that are not. `scripts/mutants-app.mjs "component:"` and
  `"front page:"` on a copy of the tree: **10 of 10 and 8 of 8 killed**. On empty GitHub machines with only Node and Rust, `component.mjs` passed for each of the 21 components (34 s for `e2e`, 358 s for
  `query`) and the eight crates (20 minutes together).
- **The longer metadata values of log records (D116, 2027-01-01).** The rule `log-metadata-values` came with #69: `scripts/mutants-release.mjs log-metadata-values`, on a copy of the tree, **7 of 7 killed**. #71 set the variable in
  production, and with it the mutant "the release with the readers writes such values too" lost its aim. In its place are "production stores less than a row can hold" and "production no longer stores them":
  **2 of 2 killed**, by `test/configure.test.mjs`. With the variable set four tests failed at first, because they build the release before every switch and did not know this one: `SWITCHES` in `test/fake-account.mjs` lists it now.
  Gateway 439 of 439, scripts 505 of 505.
- **The approval page's document, `/connect` (D107, 2026-12-24).** `app/serve.json` lists it in `documents` and in the new
  `keepsOpener`: the gateway serves it with every document's headers except `Cross-Origin-Opener-Policy`, so a client that is
  itself a web page keeps hold of the window it opened. The list travels in `VIZ_APP`, is covered by the entity tag, by the stage
  evidence's fingerprint and by the rules' hash, and may name documents only (`readServe` refuses anything else; a gateway that gets anything else serves no app).
  The smoke test fails when `/connect` carries the header or another document lacks it, and when the page viz-control gives a browser at
  `/oauth/authorize` would not open `/connect` (the two are different Workers, and a release with one of them signs nobody in). The app's build now also reads `contracts/`
  (`workers.json` `app.needs`), so the export holds it and CI skips the app without it. Suites (`cd deploy`, each vitest run with a module cache of its
  own): `npx tsc --noEmit` clean; `npx vitest run --maxWorkers=2` **423 of 423**; `npm run test:scripts` **253 of 253** (one failed first: the CI matrix's test made a
  checkout without `contracts/`; it now also checks that the app is skipped without any one of its needs). Mutants, on a copy of the
  tree outside git: `gateway/scripts/mutants.mjs app:` **24 of 24 killed**, five of them new (the header kept on `/connect`; taken off every
  document; the Content-Security-Policy or `X-Frame-Options` lost with it; a list that names something else accepted), all by `gateway/test/app.test.ts`;
  `scripts/mutants-app.mjs`, the eleven new ones ("D107:") and the four whose text this change moved: **15 of 15 killed**, by `test/app.test.mjs` and, for those in
  `smoke.mjs`, by `test/app-http.test.mjs` and `test/smoke.test.mjs`. `--check`: 103 of 103 and 240 of 240 apply. What a stage on Cloudflare
  showed is in `spikes/s24-consent-page/`. On 1 January 2027, with `main` at #60 merged: gateway 436 of 436, scripts 496 of 496.
- **Deploying is safe to repeat (D120, 2026-12-31).** *On Cloudflare*, on a stage (`spikes/s32-operations/README.md`): a first deploy, the same release again with a key, a deploy killed over a broken release and run again (it put the last good
  release back, all seven Workers), eighteen faults one at a time against the plan and the smoke test, and commands of `RUNNING.md`.
  *On GitHub's runners*, with `main` up to #48 (the repairs of its review on the shared machine, below). Whole suites: `deploy/` 431 of 431 (gateway) and 468 of 468 (scripts), `control/` 483, `query/` 222,
  `stack/` 81 with 1 skipped, and at the merge before that `ruler/` 451, `mcp/` 267, `edge/` 179, `publisher/` 152; `tsc` clean in each (`query/` without its benchmark). The app's suite
  in Chromium: 160 of 160.
  What the tests play: Cloudflare's API and wrangler (`test/fake-account.mjs`, `test/fake-wrangler.mjs`), and for the checks with a key a small
  viz (`test/fake-viz.mjs`) that is broken in one way after another. `test/drawn.test.mjs` opens pages in a real Chrome.
  *Mutants*, on copies outside git whose unmutated tests passed first:

  | What is broken | Killed | Test files |
  |---|---|---|
  | What a deploy goes back to; what `deploy.sh` says and does about it (`mutants-release.mjs`, "last good", "deploy.sh:") | 14 of 14; 4 of 4; 3 of 3 on a step that fails half way | `good`, `release-checks`, `secrets`, `review-d69` |
  | What a release takes away (`mutants-release.mjs`, "losses:") | 18 of 18 | `losses`, `release` |
  | Whether the start page draws (`mutants-smoke.mjs`, "drawn:") | 19 of 19 | `drawn`, `smoke` |
  | What the smoke test asks, and says without a key (the rest of `mutants-smoke.mjs`) | 48 of 48 | `checks`, `smoke` |
  | The smoke test's web app and docs, the workflow (`mutants-app.mjs`, those that touch them) | 57 of 57 | `smoke`, `workflow`, `app-http` |
  | Bootstrap: turns, signals, the hand-over (`mutants-bootstrap.mjs`) | 91 of 91 | `bootstrap-turns`, `bootstrap`, `bootstrap-signals`, `owner` |
  | How far a deletion is; a stage made over a directory with keys | 3 of 3; 1 of 1 | `resources`; `e2e-stage` |

  Two of them survived a first run and are killed by tests written for them: a bootstrap that waits for another and does not hear a
  signal, and a Worker whose triggers fail and that is put back only if Cloudflare can then be asked what serves. In the app, a panel that keeps the height it was held at fails the suite's new check.
  *After the review's repairs* (`design/reviews/d120-operations.md`), measured on the shared machine with `main` at `9dfb8185` merged: `deploy/` 431 of 431 (gateway) and
  490 of 490 (scripts), `control/` 510, `ruler/` 633, `e2e/`'s own tests 16; `tsc` clean in the three components. Mutants, on a copy: what a deploy goes back to, says and does,
  with one or more for each repair (`mutants-release.mjs`, "OPS-" and the first row above) 45 of 45; the checks with a key, before and after the deploy
  (`mutants-smoke.mjs` without "drawn:") 50 of 50; `deploy.sh`'s call after a rollback 2 of 2. The three that had survived the review's own mutants are killed. Not repeated since: the app's, `query/`'s and
  `stack/`'s suites, bootstrap's and the start page's mutants. Not tried: a deploy over a real backlog.
  *After the second look* (`design/reviews/d120-operations-2.md`), measured on the shared machine on 1 January 2027: `deploy/` 431 of 431 (gateway) and 493 of 493 (scripts, every harness's `--check` among them).
  Seven of those tests fail on the source before. Mutants, on a copy whose unmutated tests passed first: `mutants-release.mjs` ("OPS", "deploy.sh:", "last good") 51 of 51, `mutants-smoke.mjs` ("key", "before") 14 of 14;
  15 of them are new, and each is caught by `good` or `smoke`. Not tried: a refused key on a stage. The case is tested in two halves, the smoke test's record and `deploy.sh` run with it.
- **https only, and `/healthz` asked once in five seconds (D137, 2026-12-24; the suites again on 2026-12-31 after merging `main`).** `gateway/test` 425 of 425, `test/*.test.mjs`
  359 of 359, `tsc` clean.
  New tests: every kind of request over plain http on the canonical, an alias, a workers.dev and the loopback hosts, and who carries
  the header (`gateway/test/hosts.test.ts`); five backends asked once by many callers at a time and again after five seconds
  (`gateway/test/gateway.test.ts`); a body of the bootstrap that does not end (`gateway/test/bootstrap.test.ts`). Five of them fail on
  the source before. Mutants, on a copy outside git whose unmutated tests passed first: the nine of D137, the two of the health
  and the bootstrap's in `gateway/scripts/mutants.mjs`, and the four of D75 whose text moved: **16 of 16 killed**; `--check`: all
  110 apply. The local stack (`app/real/stack.mjs start`) came up, and made its tenant and keys, over http on a loopback
  address; asked by another `Host` it answered 403. Not tested: a stage, the end-to-end suites, the browser suites, and what
  the zone does with plain http on every path.
- **The browser suites on GitHub's runners (D109, 2026-12-24).** The workflow "Browsers", started by hand on the branch, so
  every engine and every time of day it has for the suites: run 51505873297 at `008fb651`, **29 of 29 jobs green** in 13
  minutes, no failure and no rerun. How many checks each suite makes in each engine is in `app/README.md`, "In Firefox and
  WebKit"; the design system's audit at every width makes 630. The jobs a pull request to the app starts, in Chromium: run
  51505876841 at the same commit, eight of eight green, the design system's checks (890, and 180 of the quick audit) and the
  local stack (157 and 31) among them.
  *Time* (measured on GitHub by this change's reviewer): a run takes 5 to 7 minutes with or without them, because the
  slowest component's job decides; one that touches the app has 38 jobs and 52 minutes of runners, 19 of them the browser's.
  *Steadiness* (the same source): with four busy loops beside them on the runner's four cores, 30 of 30 runs of the eight
  jobs passed, none near its time limit; with the browser killed at 30 different moments, 30 failures. Two races that
  only some kinds of runner lost were found so and repaired (40 of 40 and 20 of 20 afterwards, on ten runners).
  *Mutants* (`scripts/mutants-ci.mjs`, on a copy, on a runner): **91 of 91 killed**, among them one for each of the three
  conditions under which a suite passes, and those the reviewer had found to survive (the runs at other times without their
  time, packages installed with install scripts, the results of a failed end-to-end run not kept, five minutes for the
  deletion).
- **The end-to-end run (D109, 2026-12-24).** Its steps ran by hand on a stage, measured on Cloudflare:
  `spikes/s25-ci-stage/README.md`. The workflow around them has not run: GitHub starts it from `main` only. Its rules
  (who gets a secret, what is deleted when) are held by `test/workflow.test.mjs`, which evaluates its conditions for every
  way `check` and `suites` can end, and `e2e.sh` by `test/e2e-stage.test.mjs`, with stand-ins for the deploy and real
  signals. On Cloudflare: all the suites there were at that hour once (188 tests, 140 passed, 0 failed, 40 known defects, 8
  skipped), and one run stopped with Ctrl-C while the suites ran and three times more while it deleted: exit 130, nothing left.
  The suites as they are on `main` since #35 were run whole on another stage the same day: 316 passed, 0 failed, 113 known
  defects, 11 skipped, in 28 minutes. The workflow gives them 60.
- **The smoke test asks `/mcp` of every host it is served on (D109's change, 2026-12-24).** `test/smoke.test.mjs`
  answers as the gateway does on viz and on vis, and breaks one thing at a time in twenty-one ways: each must fail
  the smoke test with one problem that names it. Mutants on it in `scripts/mutants-release.mjs`: of the first eleven one
  survived, which took a `Link` without `Deprecation`, because the test always left both headers out together. Each is
  now also left out alone, and a twelfth mutant takes `Deprecation` without the `Link`: **12 of 12 killed**.
- **Every mutation harness first shows that the tests pass (2026-12-24).** `test/mutants-check.test.mjs` runs each
  of the 31 in a copy where no test can start: no test files, no packages, and an `npx`, `npm`, `cargo` and `go`
  that fail. Each must say "the unmutated tests fail" and exit with 2: 63 of 63 tests in 4 s, 31 of them these.
  **Before the change 28 of the 31 did not**: thirteen counted mutants as killed there (one ended "43 of 43 mutants
  caught"); the others stopped with another status or without the reason. Two mutants in `scripts/mutants-ci.mjs`
  take the first run out of a harness again.
- **The suites at other times (2026-12-24, measured here).** Each component's suite was run on a copy with its
  processes' clock moved (a small preloaded library, not in the repository). At 2027-01-01T00:05Z and at
  2027-11-30T12:00Z: shard 185, ledger 120, edge 172, control 409, mcp 250, query 218, flush 85, compact 44, janitor
  34, stack 60 and 4 (one skipped, as always), anomaly 292 (three skipped, as always), ruler 449, publisher 152,
  docs 24, app 297 and the gateway's 418, all passing; the deploy scripts' 319 at the first of the two. At
  2026-12-27T23:57:30Z, so that a day ended while they ran, shard, flush, compact, janitor and stack passed too. So
  none of these takes today for granted at the times that have broken tests before (stack's retention tests, fixed
  in #26). What did were browser suites (D109) and the app's local stack, whose fixed day of data had become older
  than the 30 days a tenant keeps. **These runs missed one**, which CI met at 04:12:55Z the same day: stack's "a seal leads to a
  flush…" took the minute for granted. With samples on both sides of a full hour its files sometimes lie in an order that
  leaves nothing to merge: 0.5 to 1% of the cases between 7 and 25 minutes past the hour (the real planner, asked with modelled
  files). Its samples now end in the last minute of the hour before (0.01%); 80 runs at 20 minutes of the hour passed, as did 80
  without the change, so the planner's answers are the evidence, not these runs.

- **The registration switch and its rollback floor (D111, 2026-12-24).** `npx tsc --noEmit` clean; `node --test
  --test-concurrency=2 'test/*.test.mjs'` **257 of 257**; `npx vitest run --maxWorkers=2 --fsModuleCachePath
  <fresh dir>` **418 of 418**. New tests: the table in "The registration switch (D111)". **Mutants**: four new in
  `scripts/mutants-release.mjs`, on a copy of the tree outside git (the unmutated files passed first),
  `node scripts/mutants-release.mjs 'registration (D111)'`: **4 of 4 killed**. What caught each: the floor lets
  every viz-ingest pass (`at_least` 1) → 63 tests, since configure refuses a floor its evidence does not bear out;
  the rule watches another variable → 4, first "viz-ingest's floor of registration-before-writes, shard schema 3…"
  and "SHARD_REGISTRATION goes on only over an ingest whose edge answers…"; production runs its shards `lazy` → 3,
  first "stack/wrangler.test.jsonc differs from the config production is generated from only by…" and
  "SHARD_REGISTRATION: viz-ingest runs its shards in mode `logged`…"; viz-control's binding does not say who calls
  → "viz-control's STREAMS: viz-ingest's TenantStreams entrypoint with props naming control…". On Cloudflare:
  `spikes/s27-registration/`.

- **Phase 2 waits for a version Cloudflare does not find yet (2026-12-10, branch `…-promote`).** The
  production deploy of `5538e83` failed in phase 2 on a 100146 for viz-ingest's new version and rolled
  viz-publisher back (measured on Cloudflare: "Phase 2: a version not found yet"). Fixed in
  `release.mjs` (`deployFresh`) with `lib/secrets.mjs`'s budget, whose loop is now `untilFresh`
  (`readFresh` is built on it, unchanged in behaviour). Nothing deployed; no Cloudflare call (every
  command with the Cloudflare variables unset). The fake wrangler models it: `versions deploy` of a
  version still answering 404 (`readLag`) fails with 100146, and `deployErrors` fails a Worker's next
  promotions with a chosen code, optionally after the deployment changed. Six tests in
  `test/release-checks.test.mjs`: 100146 once and twice, then success, nothing rolled back; 100146
  persisting past a 1.5 s budget fails, two to four attempts, viz-publisher put back and nothing after
  viz-ingest promoted; a 100146 whose deploy took effect is success with one attempt; another code
  (10000) is not retried and rolls back; a version answering 404 is read until it shows and deployed
  once. Suites (`cd deploy`, own `node_modules` from `npm ci`, under the machine lock):
  `npx tsc --noEmit` clean; `node --test --test-concurrency=2 'test/*.test.mjs'` **252 of 252**;
  `npx vitest run --maxWorkers=2 --fsModuleCachePath <fresh dir>` **418 of 418**. **Mutants**: eight
  new in `scripts/mutants-release.mjs` ("promotion:"), each naming `test/release-checks.test.mjs` as
  the file that holds it (the harness now takes that fifth element, as `mutants-app.mjs` does, and
  applies a replacement literally), run on a copy of the tree in the scratch directory (`git archive`
  plus the changed files, `node_modules` linked), `node scripts/mutants-release.mjs 'promotion:'`:
  **8 of 8 killed** (the unmutated base run of all ten files passed first). Which test caught each:
  not retried → the two "first 1/2" tests; every error retried, and any "not found" taken for 100146
  → "any other Cloudflare error is not retried"; the budget not kept (`deadline = Infinity`) → the
  persisting test, by its 30 s timeout (the readLag test failed too, as a side effect: the timed-out
  deploy goes on writing the fake's state); the budget the default 10 s instead of
  `VIZ_FRESH_READ_MS`, and 100146 past the budget taken as promoted → the persisting test; a 100146
  that took effect deployed again → "took effect"; no wait before deploying → the readLag test. These
  harness runs are `node --test`, not vitest, so no module cache is involved. **Found on the way, not
  fixed**: six mutants of `scripts/mutants-release.mjs` no longer apply to the source (the four named
  in the D74 entry below and "M-2: the deploy job's gate lets any ref through", "M-2: the rollback
  job's gate lets any ref through"); the harness has no `--check` and is not in
  `test/mutants-check.test.mjs`, which is how they went unnoticed. (D109's change did both, and pointed the
  six at the source again: 6 of 6 killed.)

- **The smoke test's web app check and the docs (2026-12-10).** The production deploy of `94529bf` failed its smoke
  test and rolled back: `checkApp` took the app document's links to the public site and `/mcp` for files of the build.
  Fixed (`checkApp` asks a site path as the site's and never fetches an API path; the site's roots are tested first, so an
  exact site path under an API root, `/.well-known/api-catalog`, is the site's), with the fixture build's document
  holding what `app/index.html` names. Before the fix, `test/app-serve.test.mjs` against the real gateway in local
  workerd reproduced production's 13 problems (with 502 for `/mcp`: no backend bound); after it, `npx vitest run`
  **418 of 418**, `node --test 'test/*.test.mjs'` **245 of 245**, `npx tsc --noEmit` clean. Five new mutants in
  `scripts/mutants-app.mjs` ("smoke docsfix"), **5 of 5 killed**; the harness's `--check` 229 of 229. Measured on
  Cloudflare, on a stage (`spikes/s21-docsfix-stage/`): the fixed smoke test passed, the web app check included, and
  the smoke test of `94529bf` failed there with production's 13 problems; the stage is destroyed, nothing named
  `viz-docsfix-` left. That stage ran the first version of the fix, which tested the API roots first and so skipped
  `/.well-known/api-catalog` without a word (found by the review of pull request #32): **the catalog was not checked on
  the stage**. The order is fixed and the tests show the catalog fetched and a 404 from it reported (the fifth mutant
  puts the old order back); the stage was not deployed again.
- **D102, /mcp served on the alias (2026-12-10, branch `…-mcpauth`).** Nothing deployed; no Cloudflare
  call (every command with the Cloudflare variables unset). The gateway serves `/mcp` and both
  protected-resource metadata paths on vis (`isAliasMcpPath`), with `Deprecation` and `Link`;
  `configure.mjs` fills `VIZ_HOST_ALIASES` in every Worker that declares it (viz-control and viz-mcp
  now do). Suites (`cd deploy`, under the machine lock, fresh module cache): `npx tsc --noEmit` clean;
  `npx vitest run --maxWorkers=2` **374 of 374**; `node --test --test-concurrency=2 'test/*.test.mjs'`
  **237 of 237**. `gateway/scripts/mutants.mjs` now gives each mutant a module cache of its own
  (`--fsModuleCachePath` in its temporary directory); "D75: a data path is redirected on vis" was
  re-pointed at the changed line, and two mutants were added. Run on a copy outside git (its
  `hosts.test.ts` first green, 103 of 103): "D102" 2 of 2 killed ("/mcp redirected on vis";
  "the authorization server served on vis"), "D75" 13 of 13 killed. `smoke.mjs` did not check
  `/mcp` on vis after a deploy then; it does since D109's change (the first entry above).
- **The public docs after their two reviews (D98, 2026-12-10).** The security review's S1 to S6 and the design review's R6
  (`design/REVIEW.md`, "Public docs and agent discovery (D98): security review"). Nothing deployed; no Cloudflare call (every
  command with the Cloudflare variables unset). Suites (`cd deploy`, under the machine lock, each vitest run with a module
  cache of its own): `npx tsc --noEmit` clean; `npx vitest run --maxWorkers=2` **418 of 418**; `node --test
  --test-concurrency=2 'test/*.test.mjs'` **244 of 244** (with `mutants-check.test.mjs`: every mutant of the three harnesses
  applies, app 224, gateway 95, docs 28). Mutants, on a copy of the tree outside git: `gateway/scripts/mutants.mjs` **95 of 95
  killed** (30 of them the site's); `scripts/mutants-app.mjs` **224 of 224 killed** in two passes (215 without
  `app-serve.test.mjs`, then its 9 survivors with it: 8 killed by it, and "docs S9: --no-docs is ignored" only after
  `test/smoke.test.mjs` gained a test of the command line). A first full run was stopped after 25 mutants (all killed) and
  replaced by the two passes, which take about half the time.
- **D91's signals switch (2026-12-05).** Both vars set ("The signals switch (D91)"), the five deploy
  tests brought to what is true, and the refusal over fb77292 kept and made exact. Nothing deployed;
  no Cloudflare call; production not read (every command with the Cloudflare variables unset). Suites
  (`cd deploy`, under the machine lock): `npx tsc --noEmit` clean; `npx vitest run --maxWorkers=2`
  **371 of 371**; `node --test --test-concurrency=2 'test/*.test.mjs'` **203 of 203** (198 before the
  tests were changed: the five above failed).

  Mutants of the release gate, the floors' refusal of the switch, on a scratch copy outside git
  (`deploy/node_modules` linked), under the machine lock, against `upgrade-production`,
  `release-checks`, `workflow`, `review-d69`, `domains` and `configure`: **11 of 11 killed**.
  Failing tests in brackets, then against `upgrade-production` alone. The serving-below-floor check
  removed (4; 1); the schema floor off by one, so publisher 3 passes 4 (6; 1); an unstamped Worker
  counts as at its evidence floor (7; 2); a switch naming two signals not seen as on (5; 1); the
  release's generated vars not read, so the switch is never seen (6; 1); the serving Worker judged by
  the release's code (3; 1); deploy ignores the floor problems (8; 1); plan ignores them (2; 1);
  viz-query's floor dropped from the rule (11; 1); the publisher's floor lowered to schema 3 in
  `workers.json` (7; 1); the release's own Worker below its floor not refused (1; **0**: it
  survives `upgrade-production` alone, whose releases carry this tree's Workers, all at their floors;
  `release-checks` kills it).

- **D85's re-check: `LIMIT_CEILINGS` checked before deploy (2026-12-05).** Nothing deployed; no
  Cloudflare call. `configure.mjs` runs `contracts/limits.mjs`'s parser, the one control and edge
  read the value with, on `LIMIT_CEILINGS` for each Worker that carries it, and refuses the release
  with the parser's reason. Test: `test/configure.test.mjs`, "LIMIT_CEILINGS (D85): one value for
  control and the ingest Worker, and a release whose value the shared parser refuses is refused"
  (eight values, for viz-ingest and viz-control). Suites: `npx vitest run` 5 files, 371 passed;
  `node --test test/*.test.mjs` 204 of 204 (a first run had 11 failures in `app-serve.test.mjs`
  because another tree's orphaned `wrangler dev` held port 18960; rerun once it was stopped, with
  nothing left listening there after). Mutant, on a copy outside git:

  | Mutant | Caught by |
  |---|---|
  | D1: configure does not check LIMIT_CEILINGS | 1 failed; first: `test/configure.test.mjs` "LIMIT_CEILINGS (D85): one value for control and the ingest Worker, and a release whose value the shared parser refuses is refused" |

- **D74 assembled with D75 for `main` (2026-11-28).** The development branch's D74 (`3134cbc`, the
  gateway serving the app, with its review's dispositions) merged by hand with `main`'s D75
  (`5255b39`), three ways from #9's tree (`375e9ba`, which the development branch's `deploy/` equalled
  at `6441c20`). Nothing deployed; no Cloudflare call (every command with the Cloudflare variables
  unset). What the merge decided: the gateway decides by host first, then routes the API, then the
  app's documents, then the JSON 404, so on vis every document and every app path that reaches the
  Worker is D75's 308 ("The app on vis.bitcru.sh"); `configure.mjs`, `release.mjs` and `smoke.mjs`
  carry both sets of options and checks (`--no-hosts` and `--no-app`, both after a rollback; the
  domain refusals and the app refusals listed together before upload; the host checks also ask vis
  for the app's documents and a missing asset, and a failed host check no longer stops the app and
  data checks, as m-8 wants for the other two); the D75 tests now stage the fixture build and carry
  stage evidence, since every production release since D74 serves the app. New tests:
  `gateway/test/app.test.ts`, "the app on an alias host" (7, the app's tests themselves now on viz);
  `test/app-serve.test.mjs`, "D75 with D74, on the alias host" (local workerd: the asset layer
  answers a file of the build on vis without the Worker, a document and a missing asset reach the
  Worker and are the 308); `test/smoke.test.mjs` (2: the host checks with the app, and `smoke()` on
  production with a stub network); `test/domains.test.mjs`, the last test (the hostnames and the
  stage evidence are two gates, neither excuses the other, and a stage configured without custom
  domains has production's serving fingerprint).

  Suites (`cd deploy`, `env -u CLOUDFLARE_API_TOKEN -u CLOUDFLARE_ACCOUNT_ID`, under the machine lock):
  `npx tsc --noEmit` clean; `npx vitest run --maxWorkers=2` **371 of 371**; `node --test
  --test-concurrency=2 'test/*.test.mjs'` **203 of 203** (after two tests from before the merge were
  brought up to it: `app.test.mjs`'s stage configure now names a workers.dev subdomain, as D75 needs,
  and `workflow.test.mjs` expects the rollback's smoke test with `--no-hosts --no-app`); `bash -n
  deploy.sh` clean. The same, and control's and mcp's suites, again from a fresh export of the branch
  (the pull request's description has the numbers).

  Mutants, on a scratch copy outside git (the working tree's files, image directories left out,
  `deploy/node_modules` linked), under the machine lock: **the 15 new ones killed, 15 of 15**, one only
  after a test was added. Gateway (`gateway/scripts/mutants.mjs`, killer `gateway/test/app.test.ts`,
  "the app on an alias host"): the app's documents served on the alias (8 tests failed); a document
  served on a possible alias when the aliases are unreadable (1); the app routed before the hosts
  (13). `scripts/mutants-app.mjs`, the twelve named "D75×D74": smoke, killer `test/smoke.test.mjs`:
  the app not passed to the host checks (1); a host failure does not fail the smoke test
  (**survived at first**: the only failing case also failed the app's check; killed after the case of
  a host failure alone was added); a host failure stops the checks after it (1); the documents not
  asked of the alias (2); a missing asset not asked (2); the redirect's target not compared (1); a
  redirect that may be kept passes (1). Release and stamp, killer `test/domains.test.mjs`: complete
  stage evidence clears the other refusals, at deploy (3) and in the plan (2); the stage gate not
  asked when the hostnames are refused (1); the serving fingerprint made to depend on the target
  (1). Workerd, killer `test/app-serve.test.mjs`: the app's documents served on the alias (1).
  Rerun because their patterns or tests changed with the merge, all killed: `mutants-app.mjs`'s
  "smoke: a failed app check does not fail the smoke test", "m-8: a failed data check does not fail
  the smoke test", "release: the app gate is not asked by plan" (3 of 3); `mutants-release.mjs`'s
  nine named "D75" (9 of 9; "smoke accepts any redirect of OAuth on vis" now starts at its line, as
  the web app's check below it has the same test). **Not rerun**: the rest of D74's 212 and D75's
  24 from before the merge, whose code and tests the merge did not change.

- **D75, the address moves to viz.bitcru.sh (2026-11-28).** Nothing deployed; no Cloudflare call
  (every command ran with the Cloudflare variables unset). New tests: `gateway/test/hosts.test.ts`
  (103: every data path on vis served by its backend with `Deprecation: @1795824000` and the successor
  `Link`, the request untouched; a backend's status, `Retry-After` and own `Link` kept, a throwing
  backend's 502 with the headers; every other path on vis a 308 to viz for GET, HEAD, POST, PUT,
  DELETE and OPTIONS with the query string kept byte for byte, no backend asked, `no-store`; a client
  that follows it reaches the same backend with the same method, body and query; OAuth metadata and
  registration never answered on vis; viz serves everything without the headers; other hosts served
  as canonical; no aliases configured serves every host; unreadable aliases or a `PUBLIC_URL` that is
  no origin give 500 on a possible alias and serve viz); `test/configure.test.mjs` (4: both custom
  domains, viz first, on the gateway only; `PUBLIC_URL`/`VIZ_HOST_ALIASES` of the gateway and the
  manifest's hosts; the plan's hostnames checked; a stage's `PUBLIC_URL` and `APP_URL` its gateway's
  workers.dev URL, refused without a subdomain, a placeholder only with `--ids-optional`,
  `VIZ_STAGE_VARS` may not set them); `test/domains.test.mjs` (4, end to end against the fake
  account: a production release with vis attached deploys and its gateway's triggers come from a
  config naming both; one that would detach vis, take another Worker's hostname or deploy hostnames
  the manifest does not name is refused before any wrangler call, by `plan` too; stages and other
  Workers hold no route); `test/smoke.test.mjs` (3: the host checks pass on D75's production and fail
  on a redirected data path, OAuth answered on vis, a 301/302/307, a wrong issuer, missing headers;
  retried to a deadline). Control: `control/test/moved.test.ts` (4, see control/README.md).

  Mutants, on a scratch copy outside git (`…/scratchpad/domain-mutants/`), at most 2 workers:
  **24 of 24 killed**, one only after a test was added. Gateway (killer: `gateway/test/hosts.test.ts`):
  a data path redirected on vis (31 tests failed); OAuth and its metadata served on vis (10); the
  redirect drops the query string (23); 302 instead of 308 (23); 301 instead of 308 (23); no
  `Deprecation` (30); `Link` naming vis (29); `Link` replacing a backend's own (1, "Link is added to,
  not replaced"); any non-canonical host treated as an alias (2, "a host that is neither"); unreadable
  aliases taken as none (1, "unreadable aliases"). Configure (killer: `test/configure.test.mjs`): vis
  detached (2, "holds both custom domains"; `domains.test.mjs` too); vis listed first (2); no aliases
  on the production gateway (2, "the gateway decides by host"); a stage's `PUBLIC_URL` production's
  again, in `generateWorker` (1), in `configure()` (1), or the component's kept (1), each by "S13-1".
  Release (killer: `test/domains.test.mjs`): detaching not refused (1); taking another Worker's
  hostname not refused (1); the account's custom domains not read (2); hostnames other than the
  manifest's not refused (2). Smoke (killer: `test/smoke.test.mjs`): the data-path check follows
  redirects (3); any redirect of OAuth on vis accepted (**survived at first**: the only redirect case
  had a wrong `Location` too; killed after the 301/302/307-to-the-right-place cases were added).
  Control (killer: `control/test/moved.test.ts`): a moved grant refreshed (1); a moved code exchanged
  (1). The gateway's ten are in `gateway/scripts/mutants.mjs`, the deploy's twelve in
  `scripts/mutants-release.mjs`.

  Suites (`cd deploy`, `env -u CLOUDFLARE_API_TOKEN -u CLOUDFLARE_ACCOUNT_ID`): `npx tsc --noEmit`
  clean; `npx vitest run --maxWorkers=2` **286 of 286**; `node --test --test-concurrency=2
  'test/*.test.mjs'` **147 of 147**; `bash -n deploy.sh` clean. `control` 227 of 227, `mcp` 225 of
  225, `ruler` `test/http.test.ts` and `test/golden.test.ts` 25 of 25; `tsc` clean in control, mcp,
  ruler and stack. **Not run to a result here**: `stack`'s gateway end-to-end suite and `query`'s
  `test/http.test.ts` fail before any assertion of theirs that D75 touches, at engine load
  ("module ABI 2, binding expects 4": this machine's only engine builds next to the shared
  `node_modules` are older than the binding, and no Rust build was allowed); `query`'s `tsc` reports
  only its generated signal fixtures as missing. D75 changes there only a URL constant in a test and
  the CORS origin in two configs.

- **The review of D74, its findings fixed (2026-11-27)** (`design/reviews/d74-gateway-app.md`,
  approve with changes: 2 majors, 10 minors, 7 nits; dispositions at its end). Nothing deployed and
  no Cloudflare API call. Every command ran with `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`
  removed from its environment; every credential in a test is a dummy
  (`DUMMY-not-a-credential-123`, or the fakes' `fake-token-not-a-credential`), and no test, script
  or experiment reads another process's environment or prints a variable that names a token, key
  or secret. Machine shared with a builder working in `app/` (browser suites running; load 2 to
  2.6 on 4 cores).
  - **`cd deploy && npx tsc --noEmit`**: passes. **`npx vitest run --maxWorkers=2`**: **255 tests in 4 files pass** (251 before: one new on the API's roots, and the list of paths that are never a document now follows serve.json).
    **`node --test --test-concurrency=2 'test/*.test.mjs'`** (`npm run test:scripts`):
    **189 tests pass** (172 before: 12 new in `test/app.test.mjs`, 4 in the new
    `test/app-http.test.mjs`, 1 in `workflow`), 60 s. The form `node --test test/` does not run anything on this Node
    (22.23.5: "Cannot find module …/deploy/test"; a directory is not expanded); the glob is the
    suite's own command.
  - **From a fresh export** (`git worktree add --detach` of HEAD, 0aa0f7a, in the scratch
    directory, the uncommitted files of `deploy/`, `.github/` and `design/` copied over it, `git
    status --ignored` showing no ignored file; removed afterwards):
    - *CI's `deploy` job*: `npm ci` (132 packages, 8 s), `npx tsc --noEmit` (passes), `npm test`
      (255 under vitest, 189 node tests, 68 s).
    - *CI's `app` job, in place* (it runs `deploy/ci/app-build.mjs`, so `lib/app.mjs`): `npm ci`
      in `design-system/` and `app/`, `ensure-design-system`, `npx tsc --noEmit` (passes), `npm
      test` (224 tests in 20 files), `check:tokens` (759 of 759), `npm run build`,
      `node ../deploy/ci/app-build.mjs dist` (servable). `dashboard/` needs no install for it.
    - *The deploy workflow's `app-build` job*: `node deploy/app.mjs handover --release <the
      commit> --out <a directory outside the export>`: 191 source files listed by git, `npm ci` in
      the export's `design-system/` and `app/`, `npm run build` under `/tmp/viz-app-build-…`,
      4.7 s with a warm npm cache; build `4f3bc6e41ffc`, `index.html` (921 bytes) and 7 files;
      `build.json` says `install: ci`, the commit, `dirty: false`, `by: git`. Run twice, from two
      exports: the same build hash.
    - *The deploy workflow's `deploy` job, as far as it goes without Cloudflare*:
      `deploy/deploy.sh --install-only` (`npm ci --ignore-scripts` in deploy, stack, control,
      query, ruler, mcp: 41 s; wrangler 4.164.0 then starts); `node deploy/app.mjs build --release
      <the commit> --from <that directory>`: verified, staged (8 files, 1,188,729 bytes), `via:
      handover` (without credentials it keeps nothing of earlier builds and says so);
      `configure.mjs --ids-optional`: "build 4f3bc6e41ffc (7 files …; handed over and verified),
      documents / /explore /dashboards /help /settings", `VIZ_APP` 1,623 bytes, `VIZ_APP_FILES`
      658; **`wrangler deploy --dry-run` on all seven generated configs: exit 0** (viz-publisher
      215 KiB, viz-ingest 3,546 KiB, viz-control 452 KiB, viz-query 4,613 KiB, viz-ruler 533 KiB,
      viz-mcp 1,008 KiB, viz-gateway 13 KiB with "Read 9 files from the assets directory"; the two
      WASM modules copied from the shared tree in place of the checks' artifact; **dry runs:
      nothing uploaded**). So no deployed component needs an install script to bundle. The
      suites again on that scriptless install: tsc passes, 255 and 189 pass (65 s), so workerd
      and `wrangler dev --local` start without their install scripts too.
    - *`scripts/app-stage-evidence.mjs`*, in the export only, on two fixture files standing in
      for a stage's `release.json` and `smoke.json`: wrote an entry with the five by-hand checks
      empty and said that it does not count yet. No stage exists; the shared tree has no
      `records/app-stage-evidence.json`.
    - *Again after the last edit*, from a second export at the then HEAD (4b6e024, with the
      app as its builder had left it "green" at 02:08): CI's `deploy` job (`npm ci`, tsc passes,
      255 and 189 pass, 68 s); `handover` for that commit (191 source files, build
      `b11515a9543e`, 7 files, 5.4 s); `build --from` (verified, staged, `via: handover`);
      `configure.mjs --ids-optional`; `wrangler deploy --dry-run` of the gateway (9 asset files
      read, 13.45 KiB of script). The `--install-only` installs and the other six dry runs were
      not repeated: nothing they depend on changed in between.
    - **Not run**: the workflows on GitHub; `resources.mjs ensure`, `release.mjs` and `smoke.mjs`
      against anything but the fakes; the other components' CI jobs, the Rust and WASM jobs, the
      design system's job (none touched by this change).
  - **Mutants** (on a copy of the tracked tree in the scratch directory: `git archive` plus the
    uncommitted files, `deploy/node_modules` linked; never in the shared tree; each source file
    compared with the shared tree's afterwards).
    - `node scripts/mutants-app.mjs` now holds 200 (94 before). **The 106 new ones: 106 of 106
      killed.** The first run killed 105 and gave no result for one ("a kept file over 25 MiB is
      kept"): with that mutant the test's failed comparison tried to print a 25 MiB buffer and
      the run was killed for memory (the kernel killed a process under this session's shared
      limit; which one is not known). The test now compares by count and name; rerun: killed.
    - The 94 from before this change, 14 of them rewritten because their lines changed:
      **94 of 94 killed**, in two passes (the script's `VIZ_MUTANT_TESTS`): 85 by the suites
      without workerd; of the other 9, the 8 that only the workerd run can catch by
      `test/app-serve.test.mjs`. **The ninth survived both passes**: "smoke: asset headers and
      content types are not compared". This change had opened it: the smoke test now compares
      the headers of the files the document names in one place and of the others in another,
      and the existing cases broke every asset at once, so either place alone still failed them.
      Three cases that break one file each (a named script, a named stylesheet, the icon) were
      added to `test/app-http.test.mjs`; rerun: killed.
    - So **200 of 200** in `mutants-app.mjs`, but not in one run: the passes ran over about 45
      minutes while tests were still being added, and the mutants on lines edited after their
      pass (the m-2, m-7, m-8 groups and one of m-10) were run again at the end: all killed.
    - `node gateway/scripts/mutants.mjs`: **52 of 52 killed** (49 before; 3 new for the API's
      roots). One of the 49 no longer applied (its line gained `!underApiRoot(p)`); its pattern is
      updated and it is killed. **Two further mutants survive and are equivalent**, tried by hand
      and not in the script: `routeOf` without its `underApiRoot` guard (every route in the table
      lies inside the roots today; the guard is for a route added later), and `parseApp` without
      `routeOf(p) === null` (implied by `!underApiRoot(p)`, for the same reason). The review's
      "the document is tried before the API router" stays equivalent for the reason it gave.

    | Property broken | Mutants | Killed by |
    |---|---|---|
    | **M-1 (and n-6): a credential in the build's environment; the build beside the token; a handed-over build taken unverified** (35) | `lib/app.mjs`: the environment not scrubbed, or only of Cloudflare's names; a handed-over file not compared with its SHA-256, a file the description does not name, one it names that is missing, the document, the sources' hash, the release, serve.json, and for production the commit, changed sources, sources git did not list, a linked install; no description; `handover` replacing any directory. `app.mjs`: `handover` runs beside a credential; a handed-over build stamped as built here. `deploy.sh`: the build, or the installs, started with the credentials; only Cloudflare's names removed; installs with install scripts; the token-holding job building under GitHub Actions; `--install-only` beside a credential; a build handed to it removed. `deploy.yml`: the token in the deploy job's or the rollback job's `env`, on the build step, on the install step; the build job in the `production` environment; an install with scripts; `secrets: inherit` on the checks; the deploy job not waiting for the build, not told where it is, or installing again; the build job's checkout keeping the workflow's token | `app.test.mjs` "M-1: the build's own environment holds no credential…" and "M-1: a build handed over by a job without secrets is taken as data and only when it verifies…"; `workflow.test.mjs` "M-1: the web app is built in a job that is given no secret…" and "D74, M-1: deploy.sh, run…" |
    | **M-2: production without a stage before it** (22) | the rule not asked at deploy, or by plan; evidence of other serving code; an incomplete entry; a by-hand check not made, or without a note; a smoke test that skipped the app; nobody vouching; a blank override; the override not recorded, or not logged; every release "the first", or none; an unreadable record silent; the fingerprint without the gateway's source, the asset headers, the document's headers, or wrangler; the script writing an entry for a stage without the app, with a failed smoke test, with the checks already passed, or after the serving code changed | "M-2: what counts as a stage that went before…", "M-2: the first production release with the web app is refused…", "M-2: the entry of a stage is written…"; `upgrade-production.test.mjs` |
    | **m-1, m-2: sources that are not the commit's; a linked install** (5) | no git and production builds anyway; a stamp of sources git did not list; a linked install for production, on the stamp, or stamped as `ci` | "m-1: production with a release that is a commit fails closed…", "m-2: a linked install…", "a stamp is refused when…" |
    | **m-3, m-4: headers outside the tag and the build; the app in the API's path space** (7, and 3 under vitest) | the tag over the bytes only; the build hash without the rules; the rules without the headers; an asset prefix, a file, a document under a root; an exact root not covering what lies under it | "staging: …"; "serve.json: nothing of the app lies in the API's part of the path space…"; vitest "the API has a part of the path space of its own…" |
    | **m-5, m-6: a silent loss of "Update in place"; kept files without bound or switch** (7) | no WARNING; recorded as named; no bound in time; a day in the future believed; no day written; `keep_days` not reaching the build; the workflow input not reaching `deploy.sh` | "a build whose own file list does not fit…"; "which files a new build keeps…"; "app.mjs build keeps the serving version's files…"; the workflow test |
    | **m-7, m-8: the smoke test** (10) | bytes not compared; only the document's files asked for; kept files not asked for; a lazy chunk's headers; a manifest without hashes passing, or carrying none; the data check hidden, or not failing the test; no cost in the hint; no word on the data path | `app-http.test.mjs` "smoke checkApp: every file of the version…" and "smoke: a failed app check does not hide the data check…"; `app-serve.test.mjs` |
    | **m-9: the mutants the review found alive** (14) | a stamp naming another directory, and hashing the one it names; two versions serving; production's kept files from workers.dev, a stage's from the domain; a kept file through a redirect, from any status, over 25 MiB; a link among the sources (git, walk); inherited `GIT_` variables; the smoke test following redirects, not asking a trailing-slash path, not POSTing to a document | "a stamp is refused when…"; "what serves now is read for its files only when one version serves…"; "app.mjs build keeps…"; `app-http.test.mjs` "a kept file is asked for as a browser would get it…" and "smoke checkApp: redirects are not followed…"; "a kept file is fetched from the deployment serving now…"; "sources: a link is never a source…" |
    | **m-10, n-3, n-4** (6) | the export under the checkout; a temporary directory inside it used; the export left behind, after a build and after a failed one; an unquoted reference; a kept path that clashes with the build | "m-10: the export is built outside the checkout…"; "a build is read by serve.json's rules…"; "a kept file that does not fit…" |

  - **Found on the way**: (1) **the app now imports `dashboard/src`** (the dashboards views, by
    relative path; another builder's work in `app/`, in HEAD since a snapshot commit). The first
    real `handover` failed for it: the export held `app/` and `design-system/` only, the import
    did not resolve, the build stopped, nothing would have been deployed. `workers.json`
    `app.needs` now lists `dashboard/src` (self-contained TypeScript: exported and hashed, nothing
    installed), the CI matrix says the app needs `dashboard/`, and a test fails when `app/src`
    imports from a directory that is not listed. (2) `gateway/test/app.test.ts` named
    `/dashboards` among paths that are never a document; serve.json made it one; the list now
    follows serve.json. (3) Two snapshot commits of the shared tree ("Work in progress": 0aa0f7a
    at 01:32, 4b6e024 at 02:10) took `deploy/` and `.github/` while this was under way: the first
    one minute after their suites had passed, the second between two test edits. Neither holds
    a mutant (mutants only ever existed in the scratch copy), and neither is the state reported
    here: a pull request takes `deploy/`, `.github/` and `design/` from the working tree as it
    stood when the suites above last passed (02:20), which is later than both. (4) A test of
    mine exhausted memory under mutation (above); fixed. (5) Mutants that leave the export behind
    on purpose left 20 small directories (2.2 MB) under `/tmp`; removed. (6) `node --test test/`
    (above).

- **The web app behind the gateway (D74), 2026-11-26.** Nothing deployed; no Cloudflare API call
  at all (every run with `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` removed from the
  environment); local runs only. Machine shared with another builder who was taking timing
  measurements throughout (load average 1 to 3.6 on 4 cores; I waited 24 minutes for those
  runs to end, they did not, and ran with them).
  - **`cd deploy && npx tsc --noEmit`**: passes. **`npm test`** (vitest in workerd,
    `maxWorkers: 2`, then `node --test --test-concurrency=2`): **251 tests in 4 files pass**
    under vitest, 67 of them new (`gateway/test/app.test.ts`); **172 node tests pass** (137
    before this change), 22 new in `test/app.test.mjs`, 10 in `test/app-serve.test.mjs`, 3 in
    `matrix` and `workflow`. 61 s for both.
  - **Each suite reads `app/serve.json` itself**: `gateway/test/app.test.ts` imports it and
    derives every expected document path and header from it, and fails on a key it does not
    know; `vitest.config.ts` builds the test Worker's `VIZ_APP` from it with the same
    `lib/app.mjs` code configure uses; `test/app.test.mjs` and `test/app-serve.test.mjs` read it
    through `readServe`. A changed header value changes what is demanded; a new rule fails.
  - **`test/app-serve.test.mjs`**: the real gateway source under `wrangler dev --local` (workerd
    and miniflare's asset router from the pinned wrangler 4.164.0; no account) with what
    `lib/app.mjs` generates (the staged fixture build, `_headers`, the `assets` block, `VIZ_APP`),
    requests sent raw with `node:http`: every asset and the icon with serve.json's headers and
    types and no Worker; every document from the Worker; a missing asset, 36 traversal, encoding
    and source paths, `/index.html` and `/_headers` as the JSON 404, `no-store`; nine paths that
    name a file another way as that file or a redirect to it, never a page; other methods 405
    with no body on files and the 404 on documents; API paths to the router (its own 502 here,
    no backend bound) and unknown ones the 404 under a browser's navigation headers; then
    `smoke.mjs`'s `checkApp` and `smoke()` against it, and against thirteen proxies that each
    break one rule.
  - **The real app, from a fresh export** (below): `deploy/app.mjs build --stage exptest
    --no-carry` exported 164 source files, ran `npm ci` twice and `npm run build` in the export
    in 4.8 s (warm npm cache), and staged build `b2a24d8442ad`: `index.html` (921 bytes) and 7
    files, 1,092,684 bytes. `configure.mjs --stage exptest --ids-optional
    --oauth-without-rate-limits` generated the gateway's config with it (`VIZ_APP` 1,609 bytes,
    `VIZ_APP_FILES` 658). `wrangler deploy --dry-run` and `wrangler versions upload --dry-run`
    on that config both bundle it and read the asset directory (12.47 KiB of script; **dry
    runs: nothing uploaded**). `wrangler dev --local` on that config served the real build, and
    `checkApp` passed against it (14 requests): the two scripts and the stylesheet with their
    types, both fonts `font/woff2`, the documents gzip-encoded with their headers. Local
    answers took 5 to 20 ms, which says nothing of Cloudflare.
  - **CI's commands from a fresh export** (the last pull request failed five ways on files
    that exist only where the suites had already run): `git worktree add --detach` of HEAD
    (a8f3230) in the scratch directory, this change's uncommitted files copied over, `git status
    --ignored` showing **no ignored file**, then each job as `ci.yml` runs it.
    `node deploy/ci/matrix.mjs`: 18 TypeScript jobs, `app` and `design-system` among them, one
    notice (query's benchmark). **deploy**: `npm ci`, `npx tsc --noEmit` (passes), `npm test`
    (251 and 172 pass, 62 s; run again after the last edit from an export cleaned of every
    ignored file). **design-system**: `npm ci`, `npm test` (199 tests: 139 pass, 60 skipped as
    needing a browser, 75 s), `node tools/check.mjs --no-render` (759 of 759 contrast and
    structure checks, 0 literal values). **app**: `npm ci` in `app/` and `design-system/`,
    `node scripts/ensure-design-system.mjs` (generated the missing `design-system/dist/`),
    `npx tsc --noEmit` (passes), `npm test` (168 tests in 15 files pass), `npm run check:tokens`,
    `npm run build` (7 files, the names above), `node ../deploy/ci/app-build.mjs dist` (servable
    by serve.json). No tracked file was changed by any of it. **Not run**: the other sixteen
    components' jobs (unchanged by this), the Rust and WASM jobs, and the workflows themselves
    on GitHub. What the old matrix entries would have done there, had `app/` and
    `design-system/` been on `main`: `npx tsc` in `design-system/` (no TypeScript: npx fetches an
    unrelated package) and `node tools/check.mjs` with a browser CI does not have.
  - **Found on the way**: (1) `run_worker_first: ["/*", "!/assets/*"]` answers a missing asset
    with an empty 404 carrying `immutable` (D74 (b); the experiment is two wrangler configs over
    one directory, probed raw); (2) with `index.html` among the assets and asset-first routing,
    `/index.html`, `/assets/../index.html` and `/assets/%2e%2e/index.html` are all served the
    document without its policy, which is why it is not an asset; (3) a snapshot commit of the
    shared tree (a8f3230, "Work in progress") took this change half-made; a pull request takes
    `deploy/` from the state reported green here, not from that commit; (4) four mutants of
    `scripts/mutants-release.mjs` no longer apply to the source and have not since before this
    change (their lines were rewritten in the second round of the review of D69): "floors
    rollback: the live state of Workers the record does not name is not read", "M-1: the Workers
    a record leaves out are not judged", "ids: the scan reads the serving versions only", "ids: a
    Rate Limiting binding whose id cannot be read is skipped". Not fixed here; that script and
    `mutants-secrets.mjs` were not run whole again, only checked to apply (the other 94 and all
    46 do) and their two mutants on a line this change touched were run and are killed.
  - **Mutants** (on a plain copy of the tree in the scratch directory, never in the shared
    tree; the scripts refuse to run inside a git work tree). `node scripts/mutants-app.mjs`: **94
    of 94 killed**; the first run killed 88, and the six survivors were each a missing test,
    added, then killed (below). `node gateway/scripts/mutants.mjs`: **49 of 49 killed** (the 30
    from before and 19 for the app); the first run of the 19 killed 18. No mutant survives; none
    is counted that crashed a suite instead of failing a test.

    | Property broken | Mutants (file) | Killed by |
    |---|---|---|
    | **An API path, or any unknown path, answered with HTML** | "an unknown path is answered with the document (a single-page fallback)", "only an unknown path under /api/ keeps the JSON 404" (`gateway/src/index.ts`); "a VIZ_APP that names an API path as a document is accepted"; "assets: a single-page fallback" (`lib/app.mjs`) | vitest: 48 and 40 tests, first "GET /explore/", the unknown-API-path table, "a hashed asset this version does not hold"; "a VIZ_APP that names an API path … is no app at all"; node: the `assetsConfig` and configure tests; the workerd run ("a missing asset is answered with the document": "a hashed asset this version does not hold reaches the Worker") |
    | **The Content-Security-Policy missing** | "the document is served without its Content-Security-Policy", "a VIZ_APP without a Content-Security-Policy is served" (gateway); "VIZ_APP: the document headers are not serve.json's (no policy)", "serve.json: a document without a policy is accepted", "staging: index.html is staged among the assets (served at /index.html without the policy)" (`lib/app.mjs`) | vitest "GET / is the document, with every header serve.json gives a document, exactly" (6 tests), "a document is served only with its policy…"; workerd "every document: 200 from the Worker with the document's headers" and `checkApp`; "serve.json: a rule this code does not serve by is refused"; "the staged directory holds … never index.html" and "no path reaches anything but the build's files" |
    | **Immutable (or any) caching on a document; a 404 kept** | "the document is served to be kept for good", "a VIZ_APP whose document a cache may keep is served" (gateway); "VIZ_APP: the asset headers are given to the document", "serve.json: a document a cache may keep is accepted", "_headers: one rule for every path", "assets: the Worker first except under /assets/ (a missing asset is then Cloudflare's 404 with the asset headers)" | vitest "a document is never given what an asset or a file gets" (7 tests); workerd "every document…", "every listed file (the icon)", "a hashed asset this version does not hold reaches the Worker: the JSON 404, never stored, never the asset headers" (10 tests for the last mutant); `checkApp`'s "a missing asset's 404 kept for good" |
    | **Traversal and paths that decode to something else** | "a path is decoded before it is compared (/%65xplore)", "document paths matched as prefixes", "a trailing slash is the document too", "document paths compared without case" (gateway); "kept: any path the serving version names is fetched and staged", "build: a link is followed and its target staged", "build: a file serve.json does not cover is staged anyway", "serve.json: a document path with dot segments or a trailing slash is accepted", "staging: index.html is staged among the assets" | vitest "a path that only decodes or normalises to something else is judged as it arrives", "GET /explore/", "GET /Explore" (48 tests for the prefix mutant); "which files a new build keeps … nothing but hashed assets of a known type"; "a build is read by serve.json's rules"; workerd "no path reaches anything but the build's files: traversal, encoded separators, index.html, _headers, sources" |
    | **A method other than GET or HEAD served** | "any method is served the document (POST, DELETE)" (gateway, both runs); `smoke.mjs` "POST is not tried" | vitest "POST to a document path is the JSON 404" (5 tests); workerd "only GET and HEAD are served"; `checkApp` "POST served for the files only" (added after the mutant survived) |
    | **A stale, missing or altered build released** | `release.mjs`: "the app gate is not asked at deploy", "… by plan", "a manifest that says nothing of the app is released", "a manifest whose build was left out is released", "production may go without the app", "a stage goes without the app although it was not configured so", "a stage 'without the app' may still upload assets", "the config's `assets` is not compared", "the config's VIZ_APP is not compared", "the manifest's build is not compared". `lib/app.mjs`: "a missing stamp is no problem", "another release's build is accepted (stale)", "another target's", "the sources are not compared (stale)", "serve.json is not compared", "the staged directory is not compared (altered)", "a missing staged directory is accepted", "a build handed in is accepted for production", "production at another commit", "production with sources changed", "the hash of the staged directory leaves out _headers", "the hash covers file names only", "untracked files are not sources", "ignored, generated files are sources", "what no build reads is hashed and exported". `app.mjs`: four on production's commit and `--dist`; "the app is built in the checkout", "a failed build command is not a failure". `configure.mjs`: "production may be configured --without-app", "a build that cannot be released is left out silently", "the staged build is not verified", three on who sets the vars and `assets`, two on what the gateway is given. `deploy.sh`: "the app is not built", "a failed app build does not stop the deploy", "production may be deployed without the app" | "release: a missing, stale or altered build is refused (exit 3) before anything is uploaded" (20 cases, each through `plan` and `deploy` against the fake account, asserting no wrangler call); "a stamp is refused when the build is missing, of another release, altered, stale…" (11 mutants); "sources: tracked and unignored files…"; "app.mjs build: exports the sources, builds there (never in the checkout)…; a failed build stages nothing"; "app.mjs build, production: …"; "configure refuses a build that is missing, of another release or altered…"; "D74: deploy.sh, run: a failed app build stops it before resources, configure and the release" (deploy.sh itself with a stub `node`: added after `|| true` in the build's command survived a test that only read the script's text) |
    | The assets' own headers and types; the document's bytes | seven on `_headers`, staging and `VIZ_APP`'s size; `smoke.mjs`: nine on what `checkApp` compares and whether a failure fails the smoke test | workerd "every hashed asset…", "every listed file…"; "_headers: one rule for the asset prefix…"; "smoke.mjs checkApp passes against this server, and fails against one that breaks a rule"; "smoke.mjs: a release that serves the web app is checked for it after /healthz…" |
    | Files of earlier builds | eleven: not verified against the hash, a failed fetch fatal, kept for good, not aged, aged by a release of the same build, the serving build's own files not kept, a kept file over the build's own, the variable over 5 kB, the stamp naming a file that did not fit | "a kept file is fetched … and kept only with the recorded bytes"; "which files a new build keeps"; "app.mjs build keeps the serving version's files … then ages and drops them"; "VIZ_APP_FILES names every file…"; "a kept file that does not fit VIZ_APP_FILES is not staged either" and "staging…" (both added after two survivors) |
    | Revalidation, HEAD, the record and the rollback, CI | gateway: "any If-None-Match gets 304", "a revalidation never gets 304", "a weakened entity tag is not recognised", "the document carries no entity tag", "HEAD of a document answers with the body", "documents answer without x-viz-route", "the document loses one of its other headers"; `release.mjs`: record, live state, two rollback notes; `ci/matrix.mjs`: four | vitest "revalidation: …", "HEAD of a document" (the Worker's own response checked after the mutant survived: workerd drops a HEAD body, so the answer looked the same); "release: production goes out with the staged build…", "rollback: viz-gateway alone back to a version from before the app…"; "app/ and design-system/ are checked by commands that exist…" |

    The six first-run survivors of the tooling, named: `deploy.sh` "a failed app build does not
    stop the deploy"; "a kept file overwrites the new build's own file of that name"; "the stamp
    records a kept file that did not fit the variable"; `smoke.mjs` "a 404 that is a page
    passes", "any status passes for what must be a 404", "POST is not tried". The one of the
    gateway: "HEAD of a document answers with the body".

- **The review of D69, round 2, its findings fixed (2026-11-26)** (`design/reviews/d69-deploy-safety-r2.md`,
  approve with changes: 2 majors, 4 minors). Nothing deployed; the Cloudflare API only read (an
  inventory). **M2-1**: `deploy/records/fb77292….formats.json` from fb77292's own sources
  (`scripts/record-formats.mjs`; the same maps as an independent run of this tree's reader over a
  `git archive` of fb77292). The review's RV2-1 is now a test that passes for viz-query, viz-gateway,
  viz-mcp, viz-ruler, viz-ingest and viz-publisher (`--only`, to fb77292's record and to
  `previous.json`) and still refuses viz-control, by its floor alone; the upgrade test now expects the
  first release forward-only by `oauth-public` only, and a whole rollback refused by that one problem;
  a unit test holds the file and its lookup (by record, by `VIZ_RELEASE`, by tag). **m2-1**: the scan
  reports what it cannot read; tests for an id that cannot be a number (ignored), a missing id and an
  unreadable script (a first allocation refused, naming it; nothing recorded), ids viz-control already
  binds kept in doubt, a recorded-only id not kept in doubt, viz-control's own unreadable binding (not a
  doubt), and the review's RV2-4 end to end against the fake account. **m2-2**: COMPATIBILITY §6 states
  the forward-only option. **m2-3**: `contracts/oauth.ts` and D70 say about 1 in 11,600 (checked:
  1/62 × 79,200 / 62^4 minutes, 1 in 11,567 by 2026-12-26) and that production issued layout 1.
  **m2-4**: one-time setup and the owner notes put the environment rule first. **M2-2**: the stage
  trial `spikes/s13-upgrade-trial/` is prepared and **not run** (the session's permission check
  refused deploying to Cloudflare).

  Mutants (scratch copy, at most 2 workers): **9 of 9 new killed** (M2-1 4: the record not used for a
  target, nor for a version, a version known by its tag only, the record's ingest reading 1 only; m2-1
  5: new ids taken in doubt, a recorded id kept in doubt, a non-numeric id a doubt, viz-control's own a
  doubt, an unreadable script stopping the scan). Suites (`cd deploy`): `npx tsc --noEmit` clean; `npx
  vitest run --maxWorkers=2` 183 of 183; `node --test --test-concurrency=2 'test/*.test.mjs'` **135 of
  135** (4 new: RV2-1, the formats record, m2-1's two); `bash -n deploy.sh` clean; `control` and `mcp`
  `npx tsc --noEmit` clean (the contract comment).

- **D70's gate, the rate-limit ids, the `oauth-public` floor and `/api/echo` (2026-11-26).** Nothing
  deployed; the Cloudflare API not called. New tests: `test/configure.test.mjs` 9 (the gate's six
  bindings and period read from control's source and declared by `control/wrangler.jsonc`;
  production with all six passes, ids replaced, `OAUTH_PUBLIC` set, stamped; production without the
  block refused naming all six, each one of the six removed in turn refused naming it, and the
  command's exit 1 without ids; period 10, limits 0, −5, 1.5 and "5", an unknown name, a binding
  twice, an unknown key, an id `"0"`, one outside the range and two bindings with one id refused; a
  stage without them only with `--oauth-without-rate-limits`, recorded, refused for production and
  with `--oauth-public`; `OAUTH_PUBLIC` from a component or `VIZ_STAGE_VARS` refused; `placement`
  refused on viz-control and viz-mcp, in production and a stage, viz-query's kept; `kv.oauth-dead` 1
  declared for viz-control only; the rule parses with its four exports, a missing one refused);
  `test/resources.test.mjs` 6 (allocation excludes every id an unrelated script binds, even in
  viz's range; refuses to reuse a recorded or own id an unrelated script binds; production and two
  stages, recorded or bound, never collide, a spike's ids excluded; production keeps its own ids;
  deterministic; out of range not kept; range exhausted; the scan reads serving and newest versions,
  GET only, skips Durable Object namespace ids, refuses an unreadable id or an unknown rate-limit
  type; `ensure` against the fake account records, reuses and `destroy` frees a stage's ids);
  `test/oauth-gate.test.mjs` 9 (end to end: the key refused on production without the bindings, one
  missing, all missing, no gate record, on rotation, and in `plan`, nothing uploaded; created with
  all six; a stage refused without the flag or with it on only one side, passed with both and
  recorded; production ignores it; an `--ids-optional` manifest refused; the put itself refuses;
  `OAUTH_PUBLIC` over an unstamped viz-control forward-only and its rollback refused; over a
  stamped one ordinary; once seen, an unstamped viz-control refused as a release and as a rollback;
  `signal-data` still refuses); `test/upgrade-production.test.mjs` 1 ("The first release over the
  2026-11-19 production"). The existing fixtures of `secrets`, `review-d69` and `release-checks`
  now carry what configure writes since the gate (viz-control's bindings and stamp; the
  `oauth-public` floor in the record), and one lag count in `secrets` rose by one read (the new
  rule's look for a secret switch). Gateway: `/api/echo` routed, `GET` with its key reaching query
  exactly as sent, and `/api/echo/`, `/api/echox`, `/api/echo/x`, `/api/v2/echo` 404.

  **Counterfactual.** With `serving_below_floor` removed from `workers.json` (a scratch copy), the
  upgrade test fails at the plan: "this release sets OAUTH_PUBLIC=1, and the viz-control serving now
  is below its floor" (exit 3), which is what the rule as `control/README.md` first wrote it would do
  to production.

  **control** (`control/wrangler.jsonc` gained the block): `npx tsc --noEmit` clean. The block made
  control's test plugin bind the production limits in every control test, and 22 unrelated tests
  failed; control's builder made `control/vitest.config.ts` hand the plugin a copy of the config
  without `ratelimits` (reported by the coordinator; control passes 222 of 222 since its round 3).
  My own run of control's suite in a scratch copy (0fe7684, already with that workaround) gave 220 of
  221, the one failure (`ratelimit-review-r2.test.ts`, "the list is shared …") the same with the
  committed `wrangler.jsonc`, 2 runs of 2: round 3 in progress then, not this change.

  **Mutants**, in scratch copies of the tree (no git; node_modules linked; the copy now also needs
  `engine/wasm/js` and `engine/wasm-query/js`, which the bundling test resolves), at most 2 test
  workers. `mutants-release.mjs` now runs `oauth-gate`, `resources` and `upgrade-production` too, and
  takes `re:<pattern>` to choose mutants; `mutants-secrets.mjs` runs `oauth-gate` too.
  - **Release, the 30 new** (the gate 10, `OAUTH_PUBLIC` 3, placement 2, one across Workers, the
    floor 5, `deploy.sh` 1, `--ids-optional` 1, ids 7): first run **27 of 30 killed**. *Two bindings
    of one deployment with one id, across Workers* survived: unreachable, since only a Worker with an
    `oauth` block may carry `ratelimits` and only viz-control has one; the check and the mutant were
    removed. *Another deployment's recorded ids are not excluded* survived: the test recorded ids
    stage a1 would never pick; it now records exactly the ids a1 would take first. *An id a script
    that is not viz's binds is not excluded* did not apply (its pattern assumed a line break). On a
    fresh copy of the final tree, both remaining ones: **2 of 2 killed**. So 29 of 29 in the end.
  - **Release, the 60 older ones**, on a copy of the final tree: **59 of 60 killed**, one not applied
    (*the switch goes on while a Worker serving now is below its floor*: its line now carries the
    forward-only condition); rewritten, **1 of 1 killed**. So 60 of 60.
  - **Secrets, all 46** (8 new for the gate): **44 of 46 killed**, every new one among them. Two
    older patterns did not apply (lines this change extended: the refusal list, and the `gate`
    argument): rewritten, and on a fresh copy **2 of 2 killed**.
  - **Gateway, all 30** (2 new: `/api/echo` not routed, and matched as a prefix): **30 of 30 killed**.

  Each kill is a named test failing; the lists with the test that killed each are in the scripts'
  output. **Suites at the end** (`cd deploy`): `npx tsc --noEmit` clean; `npx vitest run
  --maxWorkers=2` **183 of 183** (5 more: `/api/echo` routed, its GET test, and four near misses in
  place of `/api/echo` as a 404); `node --test --test-concurrency=2 'test/*.test.mjs'` **131 of 131**
  (106 before: 25 new); `bash -n deploy.sh` clean (shellcheck not installed here). `cd control && npx
  tsc --noEmit` clean.

- **The review of D69, its findings fixed (2026-11-19)** (`design/reviews/d69-deploy-safety.md`,
  approve with changes: 2 majors, 9 minors). Nothing deployed; the Cloudflare API not called. The
  review's two fake extensions are now the tree's: `keep` (Cloudflare keeps only the n newest
  versions, never a serving one) and `uploadSecretLag` (an upload shown without the secret it
  inherited for its first n reads); `test/fake-account.mjs` also shows a non-string var as a JSON var.

  | Finding | Disposition | Evidence |
  |---|---|---|
  | M-1 (a, b): format rollbacks judged only the Workers the record names | **Fixed.** The restored Workers are the only readers under the target (a record entry of a Worker left out is no reader); every kept version of each Worker that writes formats and is left out (since its version in the record, all when the record does not name it, its serving one always) is judged against them. `--only` (and the workflow's `rollback_only`) restores some Workers of a whole record. The rotation refusal and this README no longer offer a bare record without viz-control; they offer `--only`, judged | RV-1a, RV-1b, and a left-out viz-control rolled back since (its newer kept version counts); unit tests of the rule |
  | M-1 (c): undeclared readers never counted | **Fixed.** Every deployed Worker declares, completely, what it reads (configure refuses one without a `formats` block); one that declares nothing reads version 1 of every format, per Worker; D69's declarations (no `complete`) read version 1 of what they do not list. Forward-only asks every serving Worker. Components declare where they had a constant (edge's `KEY_RECORD_VERSION`, contracts' `CONTROL_SERVICE_VERSION` and `OAUTH_VERSION`); elsewhere `workers.json` declares version 1 for them (`reads_v1`), listed under "Needed changes in components" | M-1 (c) end to end (a viz-query that declares nothing: the release writing `kv.settings` 2 forward-only, the rollback refused); configure tests: every Worker declares; each Worker's bundled sources (esbuild's inputs from its main) against the declarations, for control's KV records, the API key and OAuth credential layouts and control's RPC answers |
  | M-2: an older commit's own tooling ran | **Fixed** (decision in D69, point 5): only main is deployed, with main's tooling. Both jobs with the credentials refuse any other ref first; the `production` environment allows main only (one-time setup, a setting); older code goes out again as a commit on main | `test/workflow.test.mjs`: the gate is the first step of both jobs and refuses `refs/heads/rv-b322599` (the review's RV-3), a `claude/…` branch and a tag; no checkout of another ref; no advice to run an older commit; and the release `b322599` makes is refused by main's tooling once the switch was on |
  | m-1: the switch's evidence ages out of the 100 kept versions | **Known risk**, not fixed (the review's scenario and remedy under "Known risks"); the text now says "among the kept versions" | RV-4 not ported (it reproduces the risk) |
  | m-2: a secret or JSON `INGEST_SIGNALS` unseen | **Fixed.** A binding of any type with the switch's name counts (a secret as on); a release is refused while viz-ingest's serving or newest version carries it as a secret | RV-5 (rollback refused, the next release refused, nothing uploaded); a JSON var seen |
  | m-3: a floor Worker outside the release not judged at switch-on | **Fixed.** Judged as it serves | RV-6: refused, nothing uploaded |
  | m-4: check, then act against a concurrent deploy | **Known risk**, not fixed; documented (local rollbacks must not overlap a deploy) | RV-10 not ported |
  | m-5: the run-mark refusal on the `wrangler deploy` path is exit 1 with Workers promoted | **Text and messages made true**: that path cannot refuse before promotion (viz-control has no version before phase 2). D69 point 3, `deploy.sh` and the failure table say exit 3 in phase 1 and exit 1 in phase 2; the messages say what serves, and the log says "REFUSED in phase 2, after promotion began (exit 1)" | RV-7: exit 1, the message names what serves and no longer says "Nothing is promoted" |
  | m-6: "set but missing from the upload" has no non-destructive exit | **Known risk**, documented with the review's scenario; the README's remedy (rollback or redeploy) corrected, and the refusal says neither lifts it | RV-8 now pins the message (k3 still refused) |
  | m-7: re-read waits for existence; `fetch` has no timeout; `VIZ_FRESH_READ_MS=""` is 0 | **Fixed.** The upload is read until the key it inherited shows; the budget is wall-clock; every API request times out after 30 s (`VIZ_CF_TIMEOUT_MS`) and is retried; an empty variable is the default | RV-11 with budgets `300` and `""`: kept, no new put; a request that never answers is abandoned at 200 ms and retried |
  | m-8: one off-floor Worker refuses every release; the remedy undocumented | **Fixed** in documentation and as a command: `--only` / `rollback_only` restores that Worker alone; never rename a rule | RV-9: refused, then `--only viz-query` restores viz-query alone (no other Worker moved), and the next release with the switch goes out |
  | m-9: claims the code does not bear out | **Corrected**: `release.mjs`'s header, this README's "Contract issues" (§6 was edited in 799ea36, after the code), COMPATIBILITY §6's bullet (its own change), DESIGN.md's two paragraphs, `deploy.sh`'s exit codes, and the failure table's missing row (a serving viz-control version that cannot be read: exit 1, nothing changed) | text |

  **Before and after.** The regression tests (`test/review-d69.test.mjs`, 12, and
  `test/workflow.test.mjs`, 2) were copied, with the fakes, into a scratch copy of `deploy/`,
  `contracts/` and `.github/` as the review read them (9958cb3, identical to this branch's head before
  the change) and run there: **13 of 14 fail**, 12 on their assertions (exit 0 where 3 is expected:
  RV-1a, RV-5, the JSON var, RV-6; not forward-only and the rollback allowed: M-1 (c); the old
  messages: RV-1b, RV-7, RV-8; exit 3 where 0 is expected: RV-11; three Workers restored where one was
  asked: RV-9; the left-out viz-control rolled back since: refused for another reason; no gate step:
  the workflow), and one, the API timeout, hangs until the event loop drains and is cancelled, which
  is the fault. The one that passes there is RV-3's half that already held: the tool of that commit
  refuses the release `b322599` would make; what failed was that the workflow ran `b322599`'s own
  tool. After the change all 14 pass. Not ported: RV-4 (m-1) and RV-10 (m-4), which reproduce risks
  left open, and the review's "held" test.

  **Mutants**, in a copy of the tree in a scratch directory (no git; node_modules linked; the copy
  needs `.github/`, `dashboard/` and `anomaly/src/` too, which the bundling test reads), at most 2
  test workers. `mutants-release.mjs` now also runs `review-d69` and `workflow`; `mutants-secrets.mjs`
  also runs `review-d69`. **`mutants-release.mjs`: 60 of 60 killed** (19 new: 12 for M-1, 2 for M-2, 3
  for m-2, 1 each for m-3 and m-8; 10 earlier patterns rewritten to the new code). The first run, on a
  copy taken before two earlier patterns were rewritten, applied 57 of 59 and killed all 57; the two
  rewritten ones and one added after it were run on a fresh copy of the final tree and killed (3 of
  3). **`mutants-secrets.mjs`: 38 of 38 killed** (7 new: 2 for m-5, 1 for m-6, 3 for m-7, 1 for M-1's
  message; one earlier pattern rewritten). Every kill is a named test failing; none survived.

  | Mutant (new) | Killed by |
  |---|---|
  | M-1: the Workers a record leaves out are not judged | RV-1a; RV-1b; the left-out viz-control rolled back since |
  | M-1: a left-out Worker judged by its serving version only | the left-out viz-control rolled back since |
  | M-1: a left-out Worker's own record entry still reads | the M-1 unit test of the rule |
  | M-1: a left-out kept version declaring nothing ignored | the same |
  | M-1 (c): a Worker that declares nothing reads nothing | `readsOf`'s unit test; M-1 (c) end to end |
  | M-1 (c): forward-only asks only serving Workers that declare | the forward-only unit test; M-1 (c) end to end |
  | M-1 (c): an incomplete var, or record, taken as complete | `VIZ_FORMATS` unit test; M-1 (c); the format rollback unit tests |
  | M-1 (c): configure deploys a Worker without `formats`; one declaring none carries no `VIZ_FORMATS`; `reads_v1` not read; viz-query's `kv.pool` dropped from `workers.json` | the configure tests (every Worker declares; formats into each version's var; the bundled-sources test) |
  | M-2: either job's gate lets any ref through (2) | the workflow test |
  | m-2: a secret switch, a JSON-var switch, or a secret on the writer at deploy, not seen (3) | RV-5; the JSON var |
  | m-3: a floor Worker outside the release not judged | RV-6 |
  | m-8: `--only` ignored | RV-9; RV-1a |
  | m-5: the deploy-path refusal says nothing is promoted; logged as a promotion failure (2) | RV-7 |
  | m-6: the refusal no longer says rollback and redeploy do not lift it | RV-8 |
  | m-7: read until it exists only; `""` a 0 ms budget; no API timeout (3) | RV-11 (both budgets); the API timeout test |
  | M-1: the rotation refusal advises a bare record without viz-control | RV-1b |

  **Suites, at the end** (`cd deploy`): `npx tsc --noEmit` clean; `npx vitest run --maxWorkers=2`
  **178 of 178**; `node --test --test-concurrency=2 'test/*.test.mjs'` **106 of 106** (88 before:
  review-d69 12 and workflow 2 new, release 19 → 21, configure 27 → 29; release-checks' and secrets'
  fixtures follow configure's complete `VIZ_FORMATS`). `bash -n deploy.sh` clean; shellcheck and
  actionlint are not installed here; the workflow was parsed as YAML and its two gate scripts run by
  the workflow test.

- **D69: format versions, rollback floors, run marks, and S9's measurements in the secret steps
  (2026-11-19).** Nothing deployed; the Cloudflare API not called (another builder's stage
  experiment ran from a separate checkout). The fakes follow what S9 measured on Cloudflare: the
  secret list names the newest version's secrets; `versions deploy` of a version that served before
  and whose value of a secret differs from the serving one is refused with 10220, one that lacks the
  secret is allowed, a new version (a rotation's promotion) is allowed; a version just created can
  answer 404, or show without the secret just put, for its first reads (`readLag`, `secretLag`);
  `racePut` lets another run of the same release upload between the checks and the put; `ignoreVar`
  uploads without `--var`. Shared by the end-to-end tests in `test/fake-account.mjs`.

  **Tests that fail without the change.** The two end-to-end files that drive the real `deploy`,
  `plan` and `rollback` (`test/release-checks.test.mjs`, 14 tests, and `test/secrets.test.mjs`, 21)
  were copied, with the fakes, into a scratch copy of the tree as it was before this change and run
  there: **23 of 35 fail**, each on its assertion (exit 0 where 3 is expected, a record without
  `floors` or `formats`, the old restore across a rotation hitting 10220 after the gateway was rolled
  back). The 12 that pass there are the 11 earlier secrets tests and the floors' negative control
  ("while the switch was never on, they refuse nothing"). One earlier test, m-9's refusal, fails
  there too, on its message only: the old code cites the secret list, which the fake now models as
  the newest version's (S9). The 13 unit tests of new functions (`release.test.mjs` 8,
  `configure.test.mjs` 5) cannot run against code that lacks them.

  What each new test shows (the end-to-end ones):

  | Test | Before this change |
  |---|---|
  | floors: the switch refused while the serving publisher (schema 3), query or ingest (unstamped) is below its floor; nothing uploaded; `plan` says the same | exit 0 |
  | floors: the switch refused with one of the release's own Workers below its floor (query unstamped; publisher schema 3) | exit 0 |
  | floors: allowed once a release at every floor has served; the record's `floors` | no `floors` |
  | floors: once a kept viz-ingest version set the switch, a release with a Worker below its floor is refused with the switch off, also when the newest viz-ingest version has it off | exit 0 |
  | floors: a rollback below a floor after the switch, whole or of one Worker (query, publisher, ingest each alone), refused; nothing restored | exit 0 |
  | floors: a rollback at every floor allowed (to the release before the switch; publisher schema 5 → 4), then below refused | the second exit 0 |
  | floors: a Worker the record does not name is judged as it serves (query put below its floor by hand) | exit 0 |
  | floors: while the switch was never on, nothing refused | passes (control) |
  | m-13: a → b (reads 2) → c (writes 2): to b allowed, then to a refused, b serving | exit 0, no `formats` |
  | m-13: c over a (reads 1 only) is forward-only (kind `format`), and its automatic rollback target refused | not forward-only |
  | m-13: a record from before format versions: allowed while only 1 was written since, refused once 2 was | exit 0 |
  | m-13: what it costs today (`r2.dead-letters` 2 refuses a rollback to an old record) | exit 0 |
  | m-13: a newer version that declares no formats is refused as unknown | exit 0 |
  | a failed promotion after a Worker the release is forward-only for was promoted puts nothing back | restored |
  | m-11: another run uploads between the check and the put: the key is on its version, exit 3, nothing promoted | exit 0, that version promoted |
  | m-11: every upload carries `VIZ_DEPLOY_RUN`; two runs differ; the record names its run | no mark |
  | m-11: an upload without this run's mark gets no put (refused before it) | put made |
  | S9: a version not seen yet (404, or without the secret just put) is read again, and the deploy goes on | exit 1 |
  | S9: a version that does not show within the budget stops the release, nothing promoted | other message |
  | S9, created: rollback across the key's creation refused up front; accepted, it serves without the key; the next deploy keeps the key | exit 0 |
  | S9, rotated: rollback across a rotation refused up front, also when accepting the loss; a record without viz-control goes ahead | gateway rolled back, then 10220 at viz-control |
  | S9: a failed promotion leaves a viz-control with a rotated key on it | restore hits 10220 |
  | a serving version that cannot be read stops the release, no key made | went on (a new key over the existing one) |

  Unit tests: `release.test.mjs` (format rollback rule, `readsOf`, forward-only by format,
  `VIZ_FORMATS` parsing, the floor rule as `workers.json` states it, malformed rules refused, the
  deploy and rollback floor rules); `configure.test.mjs` (formats read from the real components into
  the manifest and each version's `VIZ_FORMATS`, with the ruler's gate read from its source; every
  `FORMATS` map in a deployed component declared; a Worker writing what it does not read, one format
  at two versions, and read lists with nothing in common refused; viz-query and viz-ingest stamped
  `VIZ_FLOORS`, a declaration without its evidence refused, a schema floor naming no class refused;
  the publisher's floor pinned against `publisher/test/n1` (schema 3, metric tables only),
  `test/d64` (schema 4, reads the three) and `src/` (schema ≥ 4, publishes them)).

  **Suites, at the end** (`cd deploy`): `npx tsc --noEmit` clean; `npx vitest run --maxWorkers=2`
  **178 of 178**; `node --test --test-concurrency=2 'test/*.test.mjs'` **88 of 88** (52 before this change:
  release-checks 14 new, secrets 12 → 21, release 11 → 19, configure 22 → 27). `bash -n deploy.sh`
  clean; shellcheck is not installed here, so deploy.sh's changed lines were not linted. One gateway
  test had started to fail meanwhile through no change here: control's `/healthz` now answers `ok`
  and then lines on OAuth's key and rate limiters (D70, committed by control's builder), and the
  test pinned the whole body `ok\n`; it now checks the status and the first line, which is what
  control documents ("the gateway reads only the status"). The gateway's mutants were not re-run
  (its source did not change; the test still checks the path asked and the 503s).

  **Mutants**, each run in a fresh copy of the tree in a scratch directory (node_modules linked; the
  scripts refuse a git work tree), whose unmutated tests the scripts check first; at most 2 test
  workers. First runs: `node scripts/mutants-release.mjs` **40 of 41 killed**; the survivor, *a
  schema floor naming no class of its Worker is not refused by configure()*, lived because
  `configure()` read `workers.json` only from disk and the test called the check directly: it now
  takes a `plan`, and a test configures one with a wrong floor (killed on re-run). `node
  scripts/mutants-secrets.mjs` **30 of 31**: the earlier mutant *plan mode puts the secret* survived
  because its injected `ensureSecrets` call has no run id, which the new run check refuses before
  any put (the guard made that form equivalent); it now puts directly (killed on re-run). One kill
  was not a kill: *the secret check of a rollback is never run* left a parenthesis unbalanced, the
  test file did not load, and the script counted its failure; the replacement is fixed, and both
  scripts now count a test file that does not load as NO RUN. Final runs, on the final code:
  `mutants-release.mjs` **41 of 41 killed**, `mutants-secrets.mjs` **31 of 31 killed**, every kill
  a named test failing. The new mutants and the tests that killed them:

  | Mutant (release, 26 new; 15 earlier) | Killed by |
  |---|---|
  | formats: forward-only by format not marked | m-13 forward-only; the failed promotion that puts nothing back |
  | formats rollback: the check never run / a version written since accepted / only schema-bearing Workers' versions read | m-13: a → b → c, to b allowed, to a refused (and 4 others) |
  | formats rollback: a newer version declaring no formats ignored | m-13: unknown version refused |
  | formats rollback: workers.json's format Workers not judged for an old record | m-13: old record; what it costs today |
  | formats: a release declaring nothing taken to read every version | m-13: old record; what it costs today (5) |
  | formats: what a release reads is the union over its Workers | formats: what every Worker of it reads |
  | formats: two read lists in one Worker united | formats: … read lists with nothing in common refused |
  | formats: a Worker writing what it does not read accepted | the same |
  | formats: `read.` entries recorded as written | formats read from the components; the same |
  | configure: no VIZ_FORMATS on versions | formats read from the components, into each version's VIZ_FORMATS |
  | floors: the switch on while a serving Worker is below its floor | the switch refused while the serving publisher, query or ingest is below; the pure deploy rule |
  | floors: the switch on while the release's own Worker is below its floor | own Worker below its floor; the pure deploy rule |
  | floors: history never read with the switch off | a kept viz-ingest version set the switch |
  | floors: only the newest writer version looked at | the same (the newest has the switch off, an older one had it on) |
  | floors rollback: the check never run / allowed whatever the switch did | rollback below a floor refused, whole or one Worker (3, 4) |
  | floors rollback: a Worker the record does not name not judged / its live state not read | a Worker the record does not name is judged as it serves |
  | floors: only the signal names edge knows count | the floor rule as workers.json states it (`metrics2`) |
  | floors: schema floor off by one | 7 tests |
  | configure: a floor stamped without its evidence / no VIZ_FLOORS on versions | stamped on the evidence of their sources |
  | configure: a schema floor naming no class not refused | the same test, through `configure({ plan })` (after the fix above) |
  | phase 2: a failed promotion restores across a forward-only Worker | the failed promotion that puts nothing back |

  | Mutant (secrets, 12 new; 19 earlier, two of them rewritten) | Killed by |
  |---|---|
  | m-11: the keyed version's VIZ_DEPLOY_RUN not checked after the put | another run uploads between the check and the put |
  | m-11: the newest version's mark not checked before the put | an upload without this run's mark gets no put |
  | m-11: uploads without the mark | absent, a failed put, rotation, … (every keyed deploy) |
  | m-11: phase 2's `wrangler deploy` without the mark | a first deploy |
  | m-11: every run has the same mark | two runs carry different values |
  | S9: a just-created version read once | a version not seen yet is read again |
  | S9: a rollback across the key's creation not refused | S9, created |
  | S9: `--accept-secret-loss` ignored | S9, created |
  | S9: a rollback across a rotation not refused | S9, rotated |
  | S9: the secret check of a rollback never run | S9, created; S9, rotated (after the fix above) |
  | S9: a failed promotion restores viz-control across its own rotation | S9: a failed promotion leaves viz-control on its rotated key |
  | a serving version that cannot be read taken as not carrying the key | a serving version that cannot be read stops the release |
  | (rewritten) m-9: newer versions not scanned (the scan, not the old `newestServing` guard) | m-9 (2) |
  | (rewritten) plan mode puts the secret (directly) | plan |

- **After the review of D44, D52, D53 and D60** (`design/reviews/d44-d52-d53-d60.md`,
  2026-11-19; nothing deployed, the Cloudflare API not called). `test/secrets.test.mjs` **12 of
  12**, three new: **m-9**, a rollback across the key's creation (the serving version without the
  key, a newer one with it) followed by an upload that does not inherit it: exit 3, the log names
  the newer version, nothing put or promoted, and `plan` says `keep`, not `create` (before: exit 0
  and a new key, the review's `D53-1`); the same rollback with an upload that inherits from the
  newest version keeps the key, no put; **m-10**, with `WRANGLER_LOG=debug`,
  `WRANGLER_LOG_SANITIZE=false` and `WRANGLER_WRITE_LOGS=true` in the deploy's environment, the
  fake wrangler (`test/fake-wrangler.mjs` now records the three for every call) sees `true` and
  `false` on the put, and the upload keeps the environment's values. `test/configure.test.mjs`
  **22 of 22**, two new: viz-mcp's generated config (production and a stage) has the `OAUTH`
  binding to viz-control's `OAuthIntrospection` with `props: { caller: "viz-mcp" }`, a caller
  `contracts/oauth.ts` allows, and no Durable Object binding; control's main module exports the
  entrypoint and a main without it is refused; viz-mcp with control's `Tenant` class bound again
  is refused, in production and a stage, naming `binds_classes`; the four listed class bindings
  are exactly those the components have, each with a reason, and an alias (`viz-edge`) is resolved
  before the check. Whole suite: `npx vitest run --maxWorkers=2` 95 of 95, `node --test
  --test-concurrency=2 'test/*.test.mjs'` 52 of 52, `npx tsc --noEmit` clean. Mutants, run in a
  copy of the whole tree in a scratch directory (node_modules linked), whose unmutated tests the
  scripts check first: `node scripts/mutants-secrets.mjs` **19 of 19 killed**, the two new ones
  first time: *m-10, a run with a secret on stdin keeps the deploy's own log settings* (killed by
  "m-10: a secret on stdin runs wrangler with …"), *m-9, a key on a version newer than the serving
  one is not seen* (killed by "m-9: after a rollback across the key's creation …"); the 17 earlier
  ones are killed as before, several now also by the m-9 and m-10 tests. `node
  scripts/mutants-release.mjs` **15 of 15 killed**, three new: *a class of another Worker bound
  without being listed in `binds_classes`* (killed by "a Durable Object class of another Worker is
  bound only where workers.json lists it …"), *viz-mcp binds control's `Tenant` class again* (every
  configure test that generates viz-mcp in production, among them "production: the gateway …"),
  *viz-mcp's `OAUTH` binding without the entrypoint* ("every service a Worker binds …" and "viz-mcp:
  control's OAuthIntrospection entrypoint …"). The 2026-11-19 failure that kept the release
  mutants from starting (`stack/wrangler.test.jsonc`) is gone: that test passes now.
- **Generated secrets (viz-control's `OAUTH_CLIENT_KEY`, 2026-11-19).** Not run on Cloudflare:
  nothing was deployed for this change. `node --test test/secrets.test.mjs`: **9 of 9**, through
  the real `release.mjs` `deploy` and `plan`, with `lib/wrangler.mjs` spawning a fake wrangler as
  a real child process (`test/fake-wrangler.mjs`: it records every argv, the bytes it got on stdin
  and whether any environment variable held them) and the Cloudflare API answered by a stubbed
  `fetch` from the same state (any other request: 400; the token is a dummy). The tests: the
  value is 43 base64url characters from 32 CSPRNG bytes, never twice the same; **absent**: one
  `versions secret put` on the version phase 1 uploaded, value on stdin, before anything is
  promoted, and the keyed version (this release's `VIZ_RELEASE` and tag) is what serves and what
  the record names; **present**: no put, and the new version inherits the same value; **a failed
  put** stops the release with nothing promoted, and what the fake echoed back (the value) is in
  neither the log nor the error; **set now but missing from the upload**: exit 3, nothing put or
  promoted; **the newest version is not this release's**: exit 3, nothing put or promoted;
  **rotation** only when named (a new value; an unknown name refused, exit 3, with no wrangler
  call at all); **a first deploy**: `wrangler deploy` of viz-control, then the put, then
  `versions deploy` of the keyed version, then the gateway; **plan**: "would be created" or
  "kept", and no wrangler call. In every run that made or kept a value, it is checked to be in no
  argv, no wrangler environment, no log line, no file under `generated/`, and not in this
  process's environment. The whole suite afterwards (with the other engineers' changes of the
  day): `npx vitest run --maxWorkers=2` **95 of 95**; `node --test --test-concurrency=2
  'test/*.test.mjs'` **45 of 46**: the one failure is `configure.test.mjs` "stack/wrangler.test.jsonc
  differs … only by the publisher binding and the test main", which also failed before this change
  (stack's config gained `LEDGER_STATE_MAX_BYTES` that its test config lacks: stack/'s business, in
  progress). `npx tsc --noEmit` clean. `bash -n deploy.sh` clean; shellcheck is not installed here
  now, so `deploy.sh`'s new lines were not linted.
- `node scripts/mutants-secrets.mjs` in a copy of `deploy/` in a scratch directory (node_modules
  linked), after the copy's suite passed unmutated: **17 of 17 killed**, first run. The copy's
  sources were equal to the shared tree's afterwards, and the copy was deleted.

  | Mutant | Killed by (tests failing) |
  |---|---|
  | always regenerate: a key that is set is replaced | present: left alone; set now but missing from the upload (2) |
  | skip when absent: a missing key is never created | absent; a failed put; the newest version is not this release's; a first deploy (4) |
  | the value on the command line | absent; a failed put; rotation; a first deploy (4) |
  | the value in wrangler's environment | the same four |
  | the value in the log | the same four |
  | wrangler's output not scrubbed when the put fails | a failed put (1) |
  | a failed put ignored, the upload promoted anyway | a failed put (1) |
  | fail-closed dropped: a key set now but missing from the upload is replaced | set now but missing from the upload (1) |
  | the newest-version check dropped | the newest version is not this release's (1) |
  | a constant value instead of the CSPRNG | the generated value (1) |
  | a short value (8 random bytes) | the generated value; absent; a failed put; rotation; a first deploy (5) |
  | plan: a missing key reported as kept | plan (1) |
  | phase 1: the upload promoted instead of the keyed version | absent; rotation (2) |
  | phase 2: a new viz-control keeps serving the version without the key | a first deploy (1) |
  | plan mode puts the secret | plan (1) |
  | an unknown name to rotate is ignored | rotation (1) |
  | `lib/wrangler.mjs`: the value not written to stdin | absent; a failed put; rotation; a first deploy (4) |

  `scripts/mutants-release.mjs` was not re-run: its patterns are in code this change did not
  touch, and it refuses to start while `configure.test.mjs` has the failure above.
- `cd deploy && npm test`: vitest in workerd, 3 files, 55 tests (gateway routing for every
  listed path and 11 that must 404; method, headers and a 3 MiB body byte-for-byte; a
  request body that is still being written; 12 status codes with status text, `Retry-After`,
  `WWW-Authenticate` and two `Set-Cookie`; a response whose first chunk arrives 600 ms before
  its second is delivered in under 450 ms; a throwing backend gives 502; health with a
  failing and a throwing backend; control's health is its own `/healthz`, the one path asked,
  run by control's real Worker code on the test bindings, and unhealthy (503) when that code
  lacks its `TENANT` binding; bootstrap against control's real `Tenant`: no secret,
  right token twice, six wrong tokens, expired, body and query string, GET, malformed
  secret, a second token for a provisioned tenant, and storage a newer release holds (a
  `viz_schema` row at version 99: 503 with `Retry-After`, no key, storage unchanged)), then
  `node --test`, 22 tests (configure
  against the real component configs, the migration gate, acknowledgement parsing, the
  Remote Write body decoded by snappyjs and protobufjs, the CI matrix with and without
  `app/`, `design-system/` and `bench/`, and the health path `workers.json` records for each
  backend equal to the one the gateway asks, read from `gateway/src/index.ts`; that test
  fails against the `workers.json` that still named control's OpenAPI document).
  Re-run 2026-11-19: 55 and 22 pass (one matrix test added since by 587f3df); `npx tsc
  --noEmit` clean.
  **With viz-ruler and viz-mcp (2026-11-19): 77 and 25 pass** (`npx vitest run
  --maxWorkers=2`, then `node --test`). The 25 include the ruler's own Remote Write encoder
  (`ruler/src/remote.ts`, loaded in Node) read back by snappyjs and protobufjs: labels sorted,
  `3.5`, `+Inf` and `NaN` values, millisecond timestamps. Added: routing of `/api/v1/rules`, `/api/v1/alerts`,
  `/api/v1/monitors` and five paths below it to the ruler, `/mcp`, `/api/v1/agent` and two paths
  below it to mcp (11 more routed paths), 11 near misses that must 404 (`/api/v1/monitorsx`,
  `/api/v1/monitor`, `/api/v1/rules/x`, `/api/v1/alerts/x`, `/api/v1/rulesx`, `/mcpx`, `/mcp/`,
  `/mcp/x`, `/api/v1/agents`, `/api/v1/agentx`, `/api/v2/alerts`); health over five backends,
  unhealthy naming the ruler or mcp when either fails or throws; the order and stage names of
  the six deployed Workers; every service a deployed Worker binds is deployed before it and in
  the same stage (the ruler's `TENANT`, `QUERY`, `INGEST`; mcp's `QUERY`, `CONTROL`, `RULER`;
  the gateway's `RULER`, `MCP`); `--expires` sets `VIZ_STAGE_EXPIRES_AT` in every staged Worker
  and is refused for production and for a non-ISO time. `npx tsc --noEmit` clean (now also
  over `trial/sink`).
- **The publisher, schema versions and forward-only releases (2026-11-19):** `node --test
  'test/*.test.mjs'`: **35 of 35** (configure: viz-publisher deployed first with its health route
  and the publisher's own `/healthz` source; viz-ingest's `PUBLISHER` resolves to the stage's
  viz-publisher, deployed before it; every Durable Object class declared, each declared spec the
  one its class opens storage with, an undeclared class refused; the seven specs read from the
  sources with the ledger's migration 2 `readableFrom` 2, into the manifest and `VIZ_SCHEMAS`;
  `VIZ_STAGE_VARS` stage-only; `stack/wrangler.test.jsonc` equal to `stack/wrangler.jsonc` but for
  the publisher binding and the test main. release: forward-only marking (a readableFrom above
  what the serving version declares, an additive step that is not, a serving version that
  declares nothing, a first deploy, a lifecycle change); the rollback refusal naming release
  and migration, its positive cases, a record or a newer version without schema versions; A →
  B → C → B → A refused by the pure check and through `rollback()` with B serving; nothing
  restored when refused). `npx vitest run --maxWorkers=2`: 95 of 95 (the gateway's suite, which
  others have extended since). `npx tsc --noEmit` clean (now also over `trial/probe`).
  `node scripts/mutants-release.mjs` on a copy of the tree in a scratch directory, after the
  copy's tests passed unmutated: **12 of 12 killed** (a first run: 11 of 12; "only the version
  serving now is judged" survived until the rolled-back-release test above was added). The
  mutants: forward-only not marked, an undeclared serving version taken to know the new
  version, a lifecycle change not marked; `canOpen` dropped, off by one, the schema check never
  run, a newer undeclared version ignored, a record without schemas accepted, only the serving
  version judged; an undeclared class deployed, versions without `VIZ_SCHEMAS`, `compat`
  recorded as `latest`. `deploy.sh`'s new branch was not run (shellcheck is not installed here
  now); on Cloudflare, Trial 3.
- `npx tsc --noEmit` in deploy/: clean. It covers the gateway and the stage queue-name
  mapping, not `stage/ingest.ts`: typing that file means type-checking the whole write path
  (stack/, ledger/, …), which is their CI job's business and was mid-edit by others while this
  was written. The shim is checked by bundling it (`wrangler deploy --dry-run`, phase 1 of every
  stage release) and ran through the whole trial.
- `node gateway/scripts/mutants.mjs`, run from `deploy/` in a copy of the tree in a scratch
  directory (it refuses a git work tree; its header lists what the copy needs), after the
  copy's unmutated suite passed 55 of 55: **13 of 13 mutants killed** (2026-11-19). A mutant
  counts as killed only when a test ran and failed; a suite that did not load or finish is
  reported as such and counts as not killed. The copy's `gateway/src/index.ts` was equal to
  the shared tree's afterwards.

  | Mutant | Killed by (tests failing) |
  |---|---|
  | bootstrap accepts any token | refuses a wrong, missing or malformed token (1) |
  | bootstrap ignores the expiry | refuses after the window closes (1) |
  | bootstrap accepts a body or query string | takes no tenant from the request (1) |
  | bootstrap exists without the secret | does not exist while no secret is set (1) |
  | no `x-viz-route` on forwarded answers | the routing and transparency tests (27) |
  | the response body is buffered | streams the response (1) |
  | status text dropped | the status tests (12) |
  | `/api/v1/label` prefix too wide | `/api/v1/label` is a 404 (2) |
  | control prefix matches `/api/v1/controls` | `/api/v1/controls` is a 404 (2) |
  | healthy when any backend is | unhealthy when one fails (2) |
  | (then) control's health probes the OpenAPI document again | control's health is its own `/healthz` (1) |
  | bootstrap answers a `schema_too_new` refusal with 500 | a retryable 503, nothing created (1) |
  | a throwing backend crashes the gateway | retryable 502 (1) |
  | monitors prefix matches `/api/v1/monitorsx` | `/api/v1/monitorsx` is a 404 (2) |
  | `/mcp` matched as a prefix (`/mcpx`, `/mcp/x` reach the agent surface) | the three `/mcp…` near misses are 404 (4) |
  | agent prefix matches `/api/v1/agents` | `/api/v1/agents`, `/api/v1/agentx` are 404 (3) |
  | (then) the ruler is left out of `/healthz` | healthy over five backends; unhealthy naming the ruler (2) |
  | the ruler's paths go to the query service (both speak the Prometheus API) | the ruler's routing rows (8) |

  The five above are this change's: run on 2026-11-19 with the other 13, in a scratch copy
  whose `gateway/` was equal to the shared tree's: **18 of 18 killed** (the script now runs
  vitest with at most 2 workers).

- **Stage 3 of traces and logs (2026-11-19): the span, log, Tempo, Loki and plan routes.**
  Nothing deployed. `npx vitest run --maxWorkers=2`: **178 of 178** (3 files; 83 more than the
  last count above: 22 newly routed paths and 61 near misses that must 404, among them `/v1/logs`,
  which was a 404 before, `/api/traces/`, `/api/traces/abc/x`, `/api/search/tag//values`,
  `/loki/api/v1/label/x/values/y`, `/loki/api/v1/tail`, `/loki/api/v1/index/stats`, `/otlp/v1/logs`,
  `/api/echo`, `/api/v1/planx`). `node --test --test-concurrency=2 'test/*.test.mjs'`: **47 of 47**.
  `npx tsc --noEmit` clean. Through the gateway in front of the real ingest and query Workers:
  `stack/README.md`, "Through the gateway". `node gateway/scripts/mutants.mjs`, run from `deploy/`
  in a copy of the tree in a scratch directory after the copy's suite passed unmutated (178 of
  178): **28 of 28 killed**; the copy's `gateway/src/index.ts` equal to the shared tree's afterwards.
  This change's seven, and how many tests failed for each:

  | Mutant | Killed by (tests failing) |
  |---|---|
  | a trace path goes to ingest (OTLP traces and Tempo share `/api/traces/…`) | the Tempo trace-by-ID rows (5) |
  | every `/loki/` path goes to ingest (where the push is served) | the Loki rows and Loki near misses (29) |
  | the span and log ingest paths are not routed | `/v1/traces`, `/v1/logs`, `/loki/api/v1/push` rows (4) |
  | the Tempo and Loki read paths are not routed | their rows (18) |
  | a trace id matched as a prefix (`/api/traces/abc/x` reaches query) | the trace-id near misses (4) |
  | `/api/v1/plan` is not routed | its row (2) |
  | every `/loki/` path goes to query (`/loki/api/v1/tail`, index, rules reach it) | the Loki near misses (23) |

- `wrangler deploy --dry-run` of all four generated production configs: bundles (viz-ingest
  2,642.54 KiB / 799.96 KiB gzip, viz-control 303.48 / 58.00, viz-query 2,625.71 / 824.97,
  viz-gateway 7.15 / 2.75).
- The CI exclusion as first built (query's `test/http.test.ts`, then importing `app/`), on a
  copy of the sources without `app/`: query's `npx tsc --noEmit` failed with 4 errors, all in
  that file, and was clean with the `tsconfig.ci.json` the workflow writes. That exclusion
  has since been removed (above); the `tsconfig.ci.json` mechanism is unchanged and now
  serves stack's exclusion only.
- actionlint 1.7.12 (built from source through the Go module proxy) with shellcheck 0.11.0
  on both workflows: no findings. shellcheck on `deploy.sh`: clean.
- The workflows themselves have not run: this checkout has no GitHub remote access. What
  they call was run locally (the matrix script, every deploy step); the trial below ran
  `deploy.sh` itself.

## Trial on Cloudflare (2026-11-18)

`deploy.sh --stage trial` against the real account: Workers `viz-trial-ingest`,
`viz-trial-control`, `viz-trial-query`, `viz-trial-gateway` (only the gateway on
workers.dev), R2 `viz-trial-lake`, KV `viz-trial-config`, queues `viz-trial-flush`,
`viz-trial-maint`, `viz-trial-flush-dlq`, `viz-trial-maint-dlq`. Nothing was deployed to
production and `vis.bitcru.sh` was not touched. Every resource was created by these scripts
and deleted by `resources.mjs destroy --stage trial` at the end (see "Cleanup").

Client numbers below are **measured on Cloudflare from outside**: from this sandbox, through
its egress proxy, so they include that path. For scale, a request the gateway answers by
itself (a 404) took p50 41 ms, p90 80 ms, p99 181 ms (n = 100).

### What ran

| Step | Result |
|---|---|
| `resources.mjs ensure` twice | created the bucket, the namespace and four queues; the second run: "all present" |
| N0 deploy without acknowledgement | **refused, exit 3**, before anything was uploaded: three migrations `(none) → v1` listed with the trailer each needs; no Worker created |
| N0 deploy with `viz-ingest@v1 viz-control@v1 viz-query@v1` | all four via `wrangler deploy` (three migrations, one new Worker), healthy, 47 s |
| `bootstrap.mjs --tenant trial-tenant` | admin key created and written to a 0600 file; secret deleted and confirmed gone; a smoke key (write, read) created through `/api/v1/control/keys`. A second bootstrap of the same tenant: **409, nothing created**. `POST /api/v1/bootstrap` with no secret set: 404 |
| Smoke with the key, on N0 | Remote Write 204, then every query **503** (see "Needed changes" 8): N0 was deployed from the shared working tree while another engineer was changing the query engine's ABI, and the bundled `viz_query.wasm` was older than its binding. CI cannot produce this mix (one commit, WASM built from it); the rest of the trial deployed from a snapshot of the sources, built by `deploy.sh` itself |
| N1 from the snapshot, `deploy.sh` building both engines | upload four versions, then promote; 467 s including the two release builds. Its smoke test passed on health, but the answer came from N0's gateway still serving at that location; `smoke.mjs` now waits until `/healthz` reports the release just promoted (`--expect-release`) |
| Smoke on N1 with the key | Remote Write 204 in 571 ms; all 9 samples returned by a query 820 ms after the acknowledgement |
| Latency, sequential, n = 200 each | write acknowledgement (4 series × 1 sample, 204): **p50 96 ms, p90 133 ms, p99 334 ms**; query `sum(viz_trial_latency{run})` (tail rows, 200): **p50 223 ms, p90 303 ms, p99 477 ms**; no errors |
| Upgrade, rollback and failed deploy under load | below |
| How the trial ran `deploy.sh` | always with `VIZ_SKIP_NPM_CI=1` (other engineers were running tests in stack/, query/ and control/; `npm ci` there would have replaced their node_modules mid-run) and, after N1, `VIZ_WASM_PREBUILT=1` with N1's modules |
| Cleanup | below |

### Upgrade under load

A writer sent 20 Remote Write requests a second (each one sample for each of 4 series,
values known in advance), open loop, retrying refusals with the same body as Prometheus does;
a reader asked `count(viz_trial_load{run})` every second. While it ran:

1. **N1 → N2**: `deploy.sh` with release N2, which is N1's code with one trivial change
   (`VIZ_RELEASE`), so every Worker got a new version and every Durable Object had to move.
   Upload, then promote callees first, then the smoke test with the key.
2. **N2 → N1 rollback**: `release.mjs rollback --record release-N1.json`, callers first.
3. **N1 → N3 → N1, automatic**: `deploy.sh` with release N3 and a smoke key that does not
   exist, so the smoke test fails (401) after N3 is live and `deploy.sh` restores N1 by itself.

Measured on Cloudflare from outside, one run of 13.6 minutes (run id kept in the trial's
report, not committed). Write requests are counted in the window their first attempt fell in;
"refused" is any answer other than 2xx, including network errors.

| Window | s | Write requests | Refused attempts | Requests retried | Disturbance | Write ack ms p50 / p90 / p99 / max | Reads | Read errors | Query ms p50 / p99 |
|---|---|---|---|---|---|---|---|---|---|
| baseline (N1 serving) | 90 | 1,801 | 0 | 0 | none | 87 / 108 / 236 / 603 | 90 | 0 | 258 / 732 |
| N1 → N2: upload, promote, smoke | 77 | 1,537 | 0 | 0 | none | 88 / 111 / 298 / 492 | 77 | 0 | 305 / 580 |
| N2 serving (its object cutover falls here) | 150 | 3,003 | 0 | 0 | none | 83 / 101 / 221 / 408 | 150 | 0 | 357 / 637 |
| rollback N2 → N1 | 30 | 591 | 0 | 0 | none | 90 / 118 / 213 / 382 | 29 | 0 | 412 / 757 |
| N1 serving (object cutover) | 150 | 3,002 | 0 | 0 | none | 86 / 111 / 274 / 469 | 150 | 0 | 375 / 574 |
| N1 → N3 → smoke fails (401) → automatic rollback to N1 | 199 | 3,972 | 0 | 0 | none | 88 / 115 / 245 / 541 | 198 | 0 | 298 / 707 |
| N1 serving (object cutover), to the end | 120 | 2,400 | 0 | 0 | none | 90 / 109 / 271 / 395 | 119 | 0 | 332 / 616 |
| **whole run** | 816 | **16,306** | **0** | **0** | | | **813** | **0** | |

**Acknowledged samples afterwards: 65,224 acknowledged, 65,224 returned by queries with the
values sent; 0 missing, 0 wrong** (read back in 5-minute slices of `viz_trial_load{run}[5m]`,
covering lake files and the tail: by then three sample files, three series files and six
ledger log objects had been flushed to the bucket through the queues, with no dead letter).

So across four cutovers (two promotions, a manual rollback, an automatic rollback, each moving
every Worker and both write-path Durable Object classes) no write was refused or retried, no
query failed, and no acknowledged sample was lost. Latency did not visibly move: write p99
stayed between 213 and 298 ms in every window.

**When the objects actually moved** (from `wrangler tail` on viz-trial-ingest, which reports
each invocation's version; tail samples events): after the manual rollback, the Worker's
fetch handler ran the restored version from 23:37:02.0; Shard events kept arriving on the
previous version, about two a second, until 23:37:30.9, and on the restored one from
23:37:31.8, so **29.7 s later**, which is the 30 s `max_delay` (the objects never went idle,
so they did not move early). The first Shard request after the reset took 364 ms of wall time
against about 40 ms for the others. The automatic rollback showed the same: fetch at
23:42:50.9, Shard at 23:43:20.7 (29.9 s). Ledger moved within a second of Shard each time. No
invocation in the tail had an exception or an error log. The caller-visible error Cloudflare
documents for a reset ("Durable Object reset because its code was updated") did not appear in
any client answer or tail event. Why (for example, that a deferred reset waits for in-flight
requests) is not shown by this run; the tail samples, and one run at 20 requests a second is
not proof that it never happens. If it does, edge answers 503 with `Retry-After` and nothing
is acknowledged (`edge/src/route.ts`), which the writer here would have retried.

**Promotion timing**: `versions deploy` took 0.85 s per Worker and `triggers deploy` about 3 s;
a whole N1 → N2 release (upload four, promote four, smoke with data) took 76 s, the manual
rollback 30 s, and N3 with its failing smoke test and automatic rollback 199 s (90 s of that
is the smoke test retrying a 401, as it does for a key that KV has not propagated yet).

### Migration gate and forward-only rollback, live

With no load, on the same stage: the snapshot's `stack/wrangler.jsonc` was given an empty
migration step `{ "tag": "v2" }` (in the snapshot only, to exercise the gate; the component
was not changed).

| Step | Result |
|---|---|
| deploy N4 without acknowledgement | **refused, exit 3**, in 4 s: "viz-trial-ingest: this release applies Durable Object migration v1 → v2. Acknowledge it with … "Migration: viz-ingest@v2"". Nothing uploaded |
| deploy N4 with `Migration: viz-ingest@v2` | viz-trial-ingest bundled in phase 1 and deployed with `wrangler deploy` (migration v2) at its turn; the other three uploaded and promoted; smoke with data passed; 72 s |
| `release.mjs rollback` to N1's record | **refused, exit 3, nothing changed**: "the release being restored ran under Durable Object migration v1, and v2 is in force now …" |
| the same by hand, `wrangler versions deploy <N1 ingest version>@100%` | **Cloudflare refuses too**: `Invalid deployment: The version … cannot be deployed because it has a resource that was modified: the version depends on Durable Object migration "v1", but the current deployment is using migration "v2"` [code 10210] |

### Cleanup

`node deploy/resources.mjs destroy --stage trial`. The first run stopped at viz-trial-ingest:
`10064 Cannot delete this Worker as it is a consumer for a Queue` (gateway, query and control
were already deleted). `destroy` now removes the stage queues' consumers first; the second run
deleted the four consumers, viz-trial-ingest, the four queues, the KV namespace, and the
bucket's 21 objects and then the bucket. Then, listing the account: **no Worker, bucket, KV
namespace, queue, custom domain or Durable Object namespace whose name contains
`viz-trial`**; the Worker count was back to 22, the number before the trial; the only `viz-`
resources left are the three spike Workers and the spike bucket that were there before. The
trial's KV id was removed from `resources.json`; the API keys written to files during the
trial were deleted with it.



## Trial 2: monitors, alerting and the agent surface on Cloudflare (2026-11-19)

`deploy.sh --stage trial2` against the real account, then `trial/trial2.mjs`, then
`resources.mjs destroy --stage trial2` and `trial2.mjs sink-down`. Workers `viz-trial2-ingest`,
`-control`, `-query`, `-ruler`, `-mcp`, `-gateway` (only the gateway on workers.dev), and
`viz-trial2-sink` (a webhook receiver, `trial/sink/index.ts`, workers.dev, KV `viz-trial2-sink`);
R2 `viz-trial2-lake`, KV `viz-trial2-config`, queues `viz-trial2-flush`, `-maint`, `-flush-dlq`,
`-maint-dlq`. Production and `vis.bitcru.sh` were not touched.

**Cost, stated before it ran** (modelled, Workers Paid rates): at most 2 hours (the stage's
`VIZ_STAGE_EXPIRES_AT` stops the ruler's alarms and cron and the sink by themselves), about
1,100 ruler alarms an hour with one or two queries each (about 15,000 Durable Object requests an
hour across rulers, query leaves, shards and the ledger), about 1,000 Remote Write requests, a
few hundred R2 writes and KV writes: well under US$0.10 modelled, **stated as under US$1 worst
case**. It ran about 14 minutes from the first deploy to the last deletion (02:25–02:39 UTC). No bill was read from Cloudflare's
analytics for it.

**How it ran.** From a snapshot of the working tree in a scratch directory (others were editing
it), with `VIZ_SKIP_NPM_CI=1` (node_modules linked from the shared tree) and
`VIZ_WASM_PREBUILT=1` (the modules in the tree, each newer than its binding; the smoke test's
query proved the read path's module and binding agree). Since the snapshot, two files changed
without changing behaviour: `ruler/src/remote.ts` inlines a one-line helper (so Node can load it
for the encoder test), and `trial/trial2.mjs` reports `urlShownToAdmin` where it reported a
constant `urlTokenInAnswer: false`.

| Step | Result |
|---|---|
| deploy without acknowledgement | **refused, exit 3**, before anything was uploaded; the refusal listed exactly `viz-ingest@v1`, `viz-control@v1`, `viz-query@v1`, `viz-ruler@v2` |
| deploy with those four | five Workers deployed (migrations applied: ingest, control, query `v1`, ruler `v2`; mcp new); the gateway's first `wrangler deploy` failed **after** its upload with `This Worker does not exist on your account [code: 10007]` (Cloudflare's API, right after creating the script). Nothing was rolled back (migrations had been applied), as designed |
| deploy again, same release | fix forward: every Worker uploaded and promoted, the gateway too; smoke on health: **all five backends 200** through the gateway (ingest, query, control, ruler, mcp); 111 s |
| bootstrap `trial2-tenant` | admin and smoke keys written to 0600 files in the scratch directory, never printed; secret deleted and confirmed gone |
| smoke with data | Remote Write 204 in 577 ms; all 9 samples returned 1,292 ms after the acknowledgement |
| sink | deployed; its path token and the webhook secret generated here, set with `wrangler secret put` on stdin |
| keys and settings, through the gateway | data (`write`, `read`), monitors (`monitors:*`) and agent (`read`, `monitors:read`, `dashboards:read`, kind `agent`) keys through `/api/v1/control/keys`; **control's notification settings** set to the sink's URL, `webhookFormat: json`, a signing secret: 200, `webhookSecretSetAt` set, the secret not in the answer |
| routing | `PUT /api/v1/monitors/notifier` with `route: { receiver: viz:default, group_by: [alertname, run], group_wait: 0s, group_interval: 10s }`, no receivers of its own: 200 |
| rules, through the ruler's API on the gateway | threshold monitor `max by (run) (viz_trial2_value) > 100`, `for: 0s`, interval 10 s, cost class `tail`: 201; anomaly monitor on `viz_trial2_wave` (EWMA): 201; recording rule `viz_trial2:value:max = max(viz_trial2_value)`, 10 s: 200 |
| 20 runs, 15 s apart | one new series `viz_trial2_value{run="rk"} = 150` each (Remote Write 204 every time) |
| **webhook** | **20 of 20 runs notified, one firing notification each, 0 duplicate requests**; every request's `X-Viz-Signature` verified by the sink with the shared secret; `Idempotency-Key` equal to the body's `idempotencyKey`; **no secret, key or path token in any body**. Content of `r1`: `version: viz.notification/v1`, receiver `viz:default`, `name: trial2 value high`, `labels.run: r1`, `value: 150`, `annotations.summary: "run r1 at 150"`, `endsAt: null`, `Content-Type: application/json`, `User-Agent: viz-notifier`. Also the dead-man's switch (one firing notification) and resolutions as each run's series went stale |
| the Alertmanager form | `webhookFormat` switched to `alertmanager` in control (URL unchanged, so the secret kept); after the notifier's refresh (≤ 60 s) the next run (`ram`) arrived as Alertmanager's version "4" body, signed, `groupLabels {alertname, run}`, `endsAt 0001-01-01T00:00:00Z`; later resolutions too |
| anomaly rule | **evaluates**: `health: ok`, state `ok`, detector status `ok`, 1 series scored, 0 warming, 352 B of state, `lastEvaluationMs` set; `/api/v1/rules` evaluation time 0.068 s |
| recording rule | **through Remote Write and back**: the query `viz_trial2:value:max` returned `150` (the ruler's Remote Write body, decoded by edge on Cloudflare) |
| Prometheus reads | `/api/v1/rules`: four groups (`anomalies/10s`, `monitors/10s`, `trial2-recorded`, `viz:deadman`), all `health: ok`, evaluation time 0.003–0.17 s; `/api/v1/alerts`: 200, 12 alerts |
| service key | one key `service:viz-ruler/0` (`read`, `write`, created by `system:viz-ruler`) in the tenant's key list, one `key.service` audit entry: no rotation was needed |
| what the APIs show | `GET /api/v1/monitors/notifier`: `viz:default` with one signed webhook integration; neither it nor `GET /api/v1/monitors` contains the URL's path token or the secret |
| **MCP over `/mcp`** (JSON-RPC, 2025-06-18, agent key) | `tools/list`: 11 tools (those the key's scopes allow); `list_monitors`: "2 monitor(s): 1 firing, 1 ok" naming both; `get_monitor`: 11 active alerts, 62 history entries; `query`: the runs' series over 30 minutes; `validate_query`: valid, with the **query service's plan** in the structure (`execution: single`, 0 files listed: everything was still in the shards' tails); `search_telemetry`: 3 metrics. 279–915 ms per call from outside |

**Latency from rule evaluation to webhook, measured on Cloudflare** (the alert's `startsAt`,
which is the evaluation time of the tick that first saw the series, to the sink Worker's clock
when the request arrived; both Cloudflare's clocks; one sample per run, nearest rank):
**n = 20: p50 174 ms, p90 187 ms, p99 266 ms** (min 149, max 266). It includes the alarm
running after its tick, the query, the hand-off to the notifier, its flush (`group_wait: 0s`) and
the delivery. Resolutions arrive on the group's next `group_interval` tick, by Alertmanager's
rules: n = 4 in the plain form, 172 ms to 10.1 s (`group_interval: 10s`).

### Cleanup (Trial 2)

`resources.mjs destroy --stage trial2` deleted the four queue consumers, the six Workers
(callers first), the four queues, `viz-trial2-config` and the bucket with its one object; it
then reported the sink Worker and its KV namespace as left over (exit 1: they are not stage
resources); `trial2.mjs sink-down` deleted both. Listing the account afterwards: **no Worker, KV
namespace, R2 bucket, queue, custom domain or Durable Object namespace whose name contains
`viz-trial2`**; the `viz-` resources left are two spike Workers and one spike bucket that are not
this trial's. The API keys, the sink token and the webhook secret were deleted from the scratch
directory; the shared tree's `resources.json` was never written (the trial ran from the snapshot).

## Trial 3: the publisher wired in, deletion gated on publication, recorded samples, forward-only releases (2026-11-19)

`deploy.sh --stage trial3` against the real account: Workers `viz-trial3-publisher`, `-ingest`,
`-control`, `-query`, `-ruler`, `-mcp`, `-gateway` (only the gateway on workers.dev) and
`viz-trial3-probe` (workers.dev, a path that answers 404 without a token generated for the trial
and set with `wrangler secret put` on stdin); R2 `viz-trial3-lake`, KV `viz-trial3-config`, queues
`viz-trial3-flush`, `-maint`, `-flush-dlq`, `-maint-dlq`. Production and `vis.bitcru.sh` were not
touched. 03:58–04:37 UTC.

**Cost, stated before it ran** (modelled, Workers Paid rates): at most 90 minutes of the stage
(`VIZ_STAGE_EXPIRES_AT` two hours out stops the ruler; the stage was to be destroyed at the end),
a writer at 1 Remote Write request a second for at most 45 minutes and a reader at one query a
second, seven Workers and the probe, at most a few thousand queue operations, 1,000 R2 class A
and 10,000 class B operations, 50,000 Durable Object requests and 1,000 KV writes: well under
US$0.10, **stated as under US$1 worst case**. **Measured on Cloudflare** (GraphQL
`workersInvocationsAdaptive`, 03:58–04:38 UTC, read after the deletion): 7,282 Worker invocations,
4 errors, 17,627 subrequests, all under `__unknown__`, the name analytics gives deleted scripts
(the trial's were deleted at 04:37; that no other deleted script ran then is likely, not
checked). No bill was read.

**How it ran.** From a snapshot of the working tree in a scratch directory (others were editing
it), with `VIZ_SKIP_NPM_CI=1` and `VIZ_WASM_PREBUILT=1`. The first two attempts stopped in phase 1,
before anything was uploaded: the snapshot's `ruler/` was mid-edit by its engineer (`wrangler
deploy --dry-run`: no export `fetchHistory` in `ruler/src/history.ts`); `ruler/` was copied again
a minute later and bundled. One stage var for the trial (`VIZ_STAGE_VARS`): viz-ingest's
`MAINTENANCE` = `{"deleteGraceMs":120000}`, so the **ledger** releases a removed file after
2 minutes instead of an hour, and anything the publisher still holds back is visible within the
trial. Everything else at its defaults (shards seal after 10 minutes; compaction merges an hour
once it has four level-0 pairs; the publisher publishes 2 minutes after a nudge, keeps snapshots
24 h and at least two, releases a file an hour after its last snapshot expired).

| Step | Result |
|---|---|
| deploy without acknowledgement | **refused, exit 3**, before anything was uploaded; the refusal listed exactly `viz-publisher@v1`, `viz-ingest@v1`, `viz-control@v1`, `viz-query@v1`, `viz-ruler@v2` |
| deploy with those five | the seven Workers by `wrangler deploy` in order, viz-publisher first (viz-ingest's `PUBLISHER → viz-trial3-publisher:Publisher`); health through the gateway, all five backends 200; 65 s. Release record: not forward-only (nothing older existed), the seven classes' `{latest, compat}` (ledger 3/2, publisher 2/1, …). **Each version's `VIZ_SCHEMAS` read back from Cloudflare's version API** (`resources.bindings`) |
| bootstrap `trial3-tenant`, smoke with data | keys written to 0600 files in the scratch directory, never printed, deleted afterwards; Remote Write 204 in 439 ms, all 9 samples returned 980 ms after the acknowledgement |
| writer, 30 minutes (`load.mjs`, 1 request a second × 4 series) | **1,800 requests, 0 refused, 0 retried**; acknowledgement p50 72 ms, p90 89, p99 288, max 1,170 (from outside, through this sandbox's proxy); 1,798 reads, 0 errors, p50 81 ms, p99 319; **7,200 acknowledged samples, 7,200 returned with the values sent, 0 missing, 0 wrong** |
| **publication on its own** | nobody called the publisher. 04:11:57–04:12:08: three maintenance runs (after the first flushes) each ended `nudged true` (viz-ingest's log line); viz-publisher's tail shows a `safeToDelete` and a `notify` per run and nothing else; **04:13:57 its alarm** committed `v1.metadata.json` of both tables (the two level-0 pairs; format version 2, `viz.format-version` 1); 04:23:57 and 04:33:58 the next alarms committed v2 and v3 after the next rounds of flushes and maintenance. The tables read back from R2 (`metadata.json`, manifest lists and manifests decoded with `publisher/src/avro.ts`): every data file of every retained snapshot is in the bucket |
| **a deleted file waits for publication** | 04:22: the second round of flushes made four level-0 pairs; the maintenance run merged them (`merged 1`, 8 tombstones). 04:23:58 the publisher's snapshot 2 lists the two published samples files (and the two series files) as DELETED; snapshot 1, retained, still names them. 04:31:57, 04:32:03, 04:32:11 (the next maintenance runs, the ledger's 2-minute grace long past): **`deleted 0, waiting 8 (for publication 8)`**: the ledger offered all 8 objects for deletion and the publisher released none (4 are still named by snapshot 1; 4 were added and compacted away between publications, released by the publisher an hour after it saw them). At 04:36, listing the bucket: all 8 objects present (14 data objects = 6 live + 8 waiting), both DELETED entries' objects present, nothing any retained snapshot names missing. Without the gate (`janitor/test/publication.test.ts`, the same scenario unbound) they would have been deleted at the first run after 04:24. Their release (a day after a later commit expires snapshot 1) was not waited for |
| **recorded samples through a service binding** | the probe, bound to viz-trial3-ingest's `RecordedSamples` as `viz-ruler` and as `viz-mcp`: as the ruler, two batches (`42`, `+Inf`) written, 38 ms inside the probe, and returned by a query through the gateway with the tenant's key (`+Inf` and `42` at their timestamps); the same call again: written, nothing doubled. As `viz-mcp`: `unauthorized: this service binding does not name a caller …`; another tenant's batch: `invalid: batch "someone-else/…" is not one of tenant trial3-tenant's; nothing was written`; tenant `../x`: `invalid: tenant id …`; value `0x10`: `invalid: … nothing was written`. Without the probe's token: 404 |
| **forward-only release, live** | in the snapshot only (never in the repository), the ledger's spec got an empty migration 4 with `readableFrom` 4; release N2 deployed (no Durable Object migration, so uploaded then promoted, 103 s; smoke with data passed). The plan printed and the record says **`forwardOnly: true`**: "ledger.Ledger: migration 4 (…) has readableFrom 4, above version 3, which the release serving before it knew" (version 3 read from N1's `VIZ_SCHEMAS` on Cloudflare) |
| `release.mjs rollback` to N1's record | **refused, exit 3, nothing changed**: "ledger.Ledger: release trial3-n2 (viz-trial3-ingest version d06427fe-…) ran schema version 4, readable from 4, and trial3-n1 knows only up to 3: that release is forward-only (migration 4: …). Fix forward instead." viz-ingest still served N2 afterwards. Positive control: `rollback` to N2's own record (nothing newer) passed every check and restored the seven versions, exit 0 |

**What did not go as expected.** viz-ingest's tail showed three invocations of `RecordedSamples`
ending `exception` with "The Workers runtime canceled this request because it detected that
your Worker's code had hung …": the refused calls. The caller had already received each refusal,
with its message, in 2–4 ms, and nothing was written; the two successful calls ended `ok`. Not
understood (one guess, not tested: the refusal is a thrown error and the probe never disposes
the RPC stub, so the callee's invocation is closed when the probe's request ends). It counts
refused recorded-sample writes as ingest errors (the 4 errors above are probably these and one
more). Not seen locally.

### Cleanup (Trial 3)

`resources.mjs destroy --stage trial3` (from the snapshot) deleted the four queue consumers, the
seven Workers (callers first), the four queues, `viz-trial3-config` and the bucket with its 50
objects, then reported `viz-trial3-probe` as left over (not a stage resource, exit 1); it was
deleted through the API. Listing the account afterwards (Workers, KV namespaces, R2 buckets,
queues, Durable Object namespaces): **nothing whose name contains `viz-trial3`** (nor
`viz-trial`); the counts were back to those listed before the trial (20 Workers, 7 namespaces,
6 buckets, 0 queues, 28 Durable Object namespaces); the only `viz-` resource is a spike Worker
that is not this trial's. The keys, the probe token, the tails and the snapshot were deleted from
the scratch directory; the shared tree's `resources.json` was never written.

## Cost

Modelled, not read from Cloudflare's analytics (Trial 3 read invocation counts from it, above). Production idle: three Durable Object
Workers and the gateway cost nothing while unused; the hourly cron reads KV only
(`stack/README.md`, "Idle means free"); storage is whatever `viz-lake` and the queues hold.
The web app (D74; modelled at list prices read 2026-11-26, not measured on Cloudflare): its
hashed files and icon are static assets, $0 per request and for storage; each navigation or
reload is one request to viz-gateway ($0.30 per million past the included 10 million) for a
1 kB document served from memory. The experiment that settles it is item 6 of "What a first
deploy to a stage should check".
Per deploy: about 8 to 12 API calls and 4 to 8 version uploads; no charge beyond requests. With
the app: one deployment read and one version read of the gateway, and one GET to the deployment
itself per earlier file kept (0 to about 10). Since
D70's ids, `resources.mjs ensure` also reads the account's scripts' bindings: about 4 GET calls per
script (about 110 for the 28 scripts on the account on 2026-11-26), modelled, not counted on Cloudflare. The Rate
Limiting binding itself has no price on its page (read 2026-11-19): worst case of the bindings,
unknown and not modelled.
The trial (below) was stated before it ran as under US$1 worst case: at most 30 minutes of
20 Remote Write requests and 1 query a second through four Workers, a few hundred R2 writes
from flushes, a few thousand queue operations, one KV namespace and one small bucket, at
Workers Paid rates. What it sent, counted by the client: 16,306 Remote Write requests and 813
queries under load, 400 more for the latency measurement, about 20 for smoke tests and
bootstrap, five releases and two manual rollbacks. Cloudflare's GraphQL analytics, queried
right after the trial for 23:10–23:50 UTC, returned no rows for the `viz-trial-*` scripts
(already deleted, or not yet ingested), so there is no measured bill for it here.

## Needed changes in components

**`app/`** (D74): the eight items under "The web app", "Needed changes in app/" (a failed chunk
load as "viz was updated", noticing a new build by the document's `ETag`, tolerating the API of
the release before, versioning what it stores in the browser, serve.json read strictly, the
document's size, a browser for CI). None is made; nothing here edits `app/`.

From stage 3 of traces and logs (2026-11-19): what is still needed before `INGEST_SIGNALS` and
`QUERY_SIGNALS` are set in a production deployment (the gateway routes their paths already; both
Workers answer them 404 until then):

- **The rollback floors (D64, D69): done here.** The release tooling refuses `INGEST_SIGNALS` until
  viz-publisher, viz-query and viz-ingest are at their floors in the release and as they serve, and
  then refuses any release or rollback below them ("Rollback floors"). Before the switch: a release
  with this check must have served (the stamps), and, for the D67 → D64 rollback to exist, D64 must
  have served on its own (m-5).
- **Floors declared by the components themselves.** viz-query's and viz-ingest's floors are
  declared in `workers.json`, with exports as evidence. Wanted: a constant in each (e.g. a `READS`
  entry for the span and log data in `query/src/` and in the write path), which `workers.json` would
  then point at, as it points at the `FORMATS` maps.
- **Read versions declared by the components themselves** (review of D69, M-1 (c)). Every Worker now
  declares in `workers.json` what it reads. Where a component has a version constant for it,
  `workers.json` points at it (edge's `KEY_RECORD_VERSION` for `kv.key`; `contracts/control.ts`'s
  `CONTROL_SERVICE_VERSION` for control's two RPC answers the ruler reads; `contracts/oauth.ts`'s
  `OAUTH_VERSION` for `rpc.oauth`, which viz-mcp reads). Where it has none, `workers.json` declares
  version 1 on its behalf (`reads_v1`): `edge/src/route.ts` (`pool:` and `limits:`, in viz-ingest and
  viz-query), `flush/src/sweep.ts` (`pool:`), `stack/src/index.ts` (`retention:`), `query/src/config.ts`
  (`limits:`), `edge/src/auth.ts`'s `KEY_RE` (the API key's layout, in every Worker that authenticates)
  and `contracts/oauth.ts`'s `parseCredential` (the OAuth credential's layout, in viz-mcp). Wanted: a
  `READS` entry or a version constant in each, as the janitor's `READS` has for `kv.settings`, which
  `workers.json` would then point at instead.
- **A trial on Cloudflare: run once, to be run again.** Spike S10 ran stages 1 to 3 on a stage on
  2026-11-19 (`spikes/s10-signals-trial/README.md`, measured on Cloudflare, on the query build
  before ABI 8): the memory budgets held; a compaction run was killed at the 30 s CPU limit; every
  trace query was refused above about 240,000 spans in an hour; a small request cost edge seconds
  of decode CPU. Not yet run there: the same shapes on the ABI 8 build with today's caps
  (`maxSpans` 18,000, `maxLogRows` 30,000), and Grafana against a staged gateway. Both are
  conditions for `QUERY_SIGNALS` (D62).
- **Where the flags are set.** Neither is in `workers.json` or a component config; setting them is
  a var on viz-ingest and on viz-query (a release). They are per deployment, not per tenant.
- **A client run.** No Grafana Tempo or Loki data source, and no OTLP SDK exporter, has been
  pointed at the gateway. Tempo's `/api/echo` is routed to viz-query since 2026-11-26 (it answers
  `echo` behind the key while `QUERY_SIGNALS` names `traces`); `/api/status/buildinfo` is not served
  (whether Grafana's data source check needs it was not verified). `query/README.md`, "Grafana",
  describes the run.

From D70's gate (2026-11-26), for `control/`'s owner (not edited here):

- **`control/README.md`, "Needed changes elsewhere (rate limits, D70)"**: items 1 to 6 and the
  `control/wrangler.jsonc` block are done here; its "It is not added now" paragraph and the opening
  "in progress" sentence are out of date. Item 6's test "a release setting it while the serving
  viz-control is unstamped is refused" was not built as written: such a release is forward-only
  instead (D69, point 6), because refusing would strand production.
- **`control/README.md`** (line about layout 1 read early): "about 1 in 13,000" is about 1 in 11,600 by
  2026-12-26, and production has issued layout 1 since 2026-11-19 (corrected in `contracts/oauth.ts`
  and D70 by the review of D69, round 2, m2-3).
- **`control/vitest.config.ts`** now strips `ratelimits` from the config it hands the test plugin
  (control's builder, after the block made 22 tests fail): a test of control that wants the real
  bindings has to add them itself.

From the generated OAuth key (D53; none made here):

- **`.github/workflows/deploy.yml`: an input to rotate a generated secret** (`rotate_secrets`,
  passed to `deploy.sh` as `VIZ_ROTATE_SECRETS`), so a rotation can run in CI rather than from a
  workstation ("Worker secrets the deploy generates", Rotation); and one for `rollback_to` to accept
  losing the key (`accept_secret_loss`, passed as `--accept-secret-loss`), so that a refused rollback
  across the key's creation can be done on purpose from CI.
- **`control/README.md` "Needed changes" 9**: the deploy now generates `OAUTH_CLIENT_KEY`; that
  item's owner can mark the key part done. Its other part, `PUBLIC_URL` equal for viz-control and
  viz-mcp, is enforced by the deploy since D75: `configure.mjs` sets both (and the gateway's, and
  viz-mcp's `APP_URL`) from the deployment's one origin, in production and in a stage.

From Trial 2 and the ruler (none made here):

- **`query/src/index.ts`: an RPC entrypoint (`QueryService`) for the ruler**, so a group's tick
  is one call with one plan instead of N HTTP requests with a stored key. The exact shape is in
  `ruler/README.md`, "Needed changes" 1; the deploy then binds it as the ruler's `EVALUATOR`.

From the first trial:

None of these were made here; 3 was made since in query/, and 4 in control/ and the gateway.

1. **`stack/src/index.ts`: queue names are hard-coded.** `handleQueue` compares
   `batch.queue` with the literals `viz-flush` and `viz-maint` (`FLUSH_QUEUE_NAME`,
   `MAINT_QUEUE_NAME`) and treats every other queue as a dead-letter queue. Any deployment
   whose queues are named otherwise (every stage: `viz-trial-flush`) would write each flush
   message off as a dead letter, and nothing would ever reach the lake. Wanted: route by a
   configured name (a var such as `FLUSH_QUEUE_NAME`) or by the binding the consumer was
   declared for. Workaround, stage only: `deploy/stage/ingest.ts` hands the stack the batch
   under its production name and changes nothing else; production deploys
   `stack/src/index.ts` directly.
2. **One shared pool map, three values.** `stack/wrangler.jsonc` has `DEFAULT_POOL` with
   `slots: 2`; `edge/`, `query/` and `control/` have `slots: 8`. Split into Workers, ingest
   would route a tenant without a `pool:<tenant>` record to 2 slots while the query Worker
   asked 8-slot shards for its tail: recent samples would be invisible until flushed.
   Workaround: `workers.json` `shared_vars` pins one value (edge's, 8 slots) for every
   Worker that declares the var, and `configure.mjs` prints the disagreement on every run.
   Wanted: one source for the shared pool (a contract constant or a KV record), and a test
   config for stack/ separate from the one production is generated from.
3. **`query/test/http.test.ts` imported `app/src/api/client.ts`.** Done in `query/`: the test
   has its own client, and CI no longer excludes it (commit 587f3df).
4. **`control/`: no health route.** Done: control serves `GET /healthz` without a credential,
   as every Worker does (its release and the bindings it found, 503 naming one it cannot work without; it asks no Durable Object or
   KV: "Health"), and the gateway
   probes it instead of `/api/v1/control/openapi.json`; `workers.json` records it as
   viz-control's health path (a test holds the two equal).
5. **`query/wrangler.jsonc` names the write path `viz-edge` and `viz-flush`**, Workers that
   no longer exist as such; the deploy maps both (and `viz-stack`) to viz-ingest through
   `script_aliases`. Wanted: `viz-ingest` in the component config.
6. **`stack/test/e2e.test.ts` imports hyparquet from `bench/node_modules`**, so stack's CI
   job has to `npm ci` in bench/. Wanted: hyparquet as a dev dependency of stack.
7. **Schema versions the deploy can read.** Done here instead (2026-11-19): `lib/schemas.mjs`
   bundles the specs `workers.json` names with esbuild and evaluates them in a Node `vm`; no
   component changed. A spec module that does more than define values at load time would fail
   that read, loudly.
8. **`query/`: an engine that cannot start is reported as a storage outage.** In release N0
   of the trial (below) the query module and its binding disagreed (`engine: module ABI 1,
   binding expects 2`); every query answered **503 `unavailable`, "a storage component did
   not answer; retry"** with `Retry-After: 1`. The binding's refusal is right; the
   classification is not: a client is told to retry something that cannot succeed. Wanted:
   engine initialisation errors as `internal` (500).
9. **`edge/`: `/api/v1/push` was not served**: the gateway routed it to viz-ingest, whose edge
   answered 404. Done 2027-01-01 (D116): it is Remote Write, as `/api/v1/write` is.
10. Nothing else. Under load, across four cutovers, no component refused a request, failed a
    query or lost an acknowledged sample (the trial, above).

## Not deployed yet, and why

Every Worker is deployed. **viz-publisher** is since 2026-11-19: viz-ingest binds its
`Publisher` class (`PUBLISHER`, by `script_name`), every maintenance run nudges it, and the
janitor's purge deletes only what it releases (`stack/README.md`, `janitor/README.md`). It deploys
first (callees first), has no route and no cron, and the gateway asks it for its health alone (`GET /healthz`, over the binding
`PUBLISHER`). viz-ruler and
viz-mcp are deployed since Trial 2 (below): viz-ruler after viz-control, viz-query and
viz-ingest, which it calls; viz-mcp after viz-ruler; the gateway last. A test
(`test/configure.test.mjs`) fails if any deployed Worker binds one that is not deployed
before it. The web app (`app/`, built with `design-system/`, `dashboard/src` and `contracts/`) is part of the deployment since D74
(2026-11-26): it is built at each release and served by viz-gateway ("The web app"). The first
production release that carries it is the one that brings D74 to `main` (over 5255b39, whose gateway
has no page), and it is refused until a stage is recorded to have gone before it ("A stage before
production").

## Not implemented

- **Of making a deploy safe to repeat (D120), not done:**
  - **Nothing checks the data between deploys.** The canary of `design/VERIFICATION.md` is not built, and no trouble of viz's own is told
    to whoever runs it (`RUNNING.md`, "What is missing here").
  - **The deploy has no key of its own.** Until `SMOKE_KEY` is set, a deploy does not check whether data flows, and ends with a warning that says so.
  - **The smoke test does not look at the publisher**, nor at whether agents that registered before are still known, nor at whether a ledger can write its log: a publisher that
    publishes nothing passes, and so do another `OAUTH_CLIENT_KEY` and a stuck log (`RUNNING.md`, "Storage needs repair"). All three were seen on a stage.
  - **Two `deploy.sh` runs of one deployment at once** are kept apart by the workflow only, not between two shells.
  - **What R2 answers for an object that is gone is not checked on Cloudflare.** `destroy` deletes a stage's objects 1,000 with each call of R2's S3 API, with the
    deployment's own token (`lib/r2-batch.mjs`); a 404 counts as deleted, and an answer that does not name what it left fails the call, so that its keys go one
    at a time. Should R2 refuse the calls, it says so and deletes one at a time, about seven minutes for each thousand, and says how far it is.
    **Measured on Cloudflare** on 2027-01-01, 16:38 UTC: a stage with 2,949 objects, 8 Workers, 9 object namespaces, 4 queues, a bucket and a KV namespace was gone in 16 s,
    with three such calls and none one at a time; before, 2,375 objects took 17 min 22 s (OPS-F16).
    The signature equals the one in AWS's documentation and that of botocore 1.45.11 for the same request (`test/r2-batch.test.mjs` holds the first).
    Mutants (`scripts/mutants-release.mjs many:` and `destroy:`, on a copy): 12 of 12 and 4 of 4 killed.

- **CI in a browser (D109), not done:**
  - **"CI passed" is not required by GitHub** until the owner adds it to `main`'s branch protection. Until
    then a pull request can be merged with it red, as with every other job here.
  - **Speed is measured nowhere in CI**, nor are the design-review images made or the mutants run that need a
    browser: by hand, before the pull request, as before.
  - **Playwright's browser builds are not checked against a hash** ("In a browser").
  - **No branded browser and no old version**: Chromium, Firefox and WebKit as Playwright builds them. WebKit on
    Linux is not Safari on a Mac or an iPhone; a touch screen is emulated.
  - **The end-to-end workflow is not scheduled**: each run deploys to Cloudflare and costs something, so a person
    starts it. It runs no suite that needs a browser: that wants a job without the credentials, and a way to hand it
    a tenant's key that not everyone who can read this repository can read too.

- **The web app (D74), not done:**
  - **Not yet run on Cloudflare when this was written.** What is read, observed and not verified is
    tabled in "The web app"; the stage that D74's rule requires before the first production release
    with the app ("A stage before production") is what first runs it there.
  - **Nothing closes the seconds of a promotion**, when a document of the new build can ask a
    location still on the old version for a new file and get the 404: that needs two deployments
    per release, or a store shared by versions (D74 (f)). The gateway only makes that 404 never
    kept, and the app must offer the reload ("Needed changes in app/", none of them made).
  - **No browser against the gateway.** `app/e2e/prod.cjs`, the app's own check of the build under
    the content security policy in a real browser (in CI since D109), serves `dist/` itself. Whether
    the app works under the policy **as the gateway sends it** rests on the headers being byte-equal
    to serve.json's (tested), not on a browser run.
  - **A rollback does not judge the app.** It says which build comes back; it does not refuse a
    gateway rollback that removes the app, and does not compare what an older app reads of
    `localStorage` or of the API with what is there ("Needed changes in app/" 4 and 5).
  - **The smoke test after a rollback does not check the app** (`--no-app`): the manifest at hand
    describes the release rolled back, not what serves. The workflow's rollback job checks health
    only for the same reason.
  - **Kept files are bounded by builds (3) and by days (30), judged at a release, not by a
    timer**, and only as far as `VIZ_APP_FILES` fits a variable; a page left open across four
    app-changing releases in one afternoon gets the 404 for an unloaded chunk, and a kept file
    outlives its thirty days by the time until the next release.
  - **The stage rule is asked once.** After the first production release with the app, a change
    to the asset configuration or the gateway's serving goes to production without a stage
    being asked for ("A stage before production"; D74, "would change if").
  - **Nothing verifies the build job's honesty.** The handover shows the deploy job holds the
    intact output of the job that says it built the release's sources; no attestation or
    reproducible rebuild shows that the output is what the sources mean ("Who can read the
    Cloudflare token").
  - **No floor under the app's build.** A gateway rollback restores an older app without a "not
    below build X" check (review of D74, n-7; D74, "would change if": an app release that fixes
    a security defect).
  - **Assets carry no content security policy** (review, n-5): the policy is on the documents;
    `/favicon.svg` opened as a page would run a script if it held one. That is `app/serve.json`'s
    to decide, and nothing here edits it. (The API's answers carry `nosniff` since the platform review,
    SEC-F5: the gateway sets it.)
  - **No measurement of the gateway's time** to answer a document, here or on Cloudflare (it is a
    set lookup and a response from memory); local workerd answered documents and assets in 5 to
    20 ms end to end, which says nothing of Cloudflare.
  - **The app's static assets are answered on `vis.bitcru.sh` too** (D75 with D74): the asset layer
    answers an existing file before the Worker runs, on every hostname of the Worker, and its
    routing has no host rule ("The app on vis.bitcru.sh"). Documents and a missing asset there are a
    308 to viz; nothing makes a page load from vis.
  - **The published design page is not republished.** `design/artifact/viz-design.html` says, in
    the gateway's row, how the build reaches a release and that the first production release with
    the app waits for a stage or an override; the page generated from it was not published again
    by this change.

- **A WAF rate-limiting rule** on `viz.bitcru.sh` for the `/oauth/` paths (D70 (c)): by hand, outside
  the deploy; not made. (On `vis.bitcru.sh` those paths only answer a 308 since D75.)
- **D75: a check for a DNS record that already exists at a new hostname** (`viz.bitcru.sh` before its
  first deploy): wrangler replaces it without asking; the account's custom-domain list does not show
  it, and the token is not known to read DNS records. The owner checks by hand ("Hostnames").
- **D75: detaching an alias on purpose.** The tooling refuses every detachment; the change that ends
  the transition must change `lib/domains.mjs` too.
- **D75: per-host traffic.** Nothing here reads how much traffic vis still gets; the end of the
  transition is to be decided from Cloudflare's analytics for the host, not modelled.
- **A check that the account's rate-limit ids stay clear between deploys**: the scan runs at each
  `resources.mjs ensure`, not continuously; an unrelated script that starts binding viz's id is seen
  only at the next deploy.
- **The gate on a key that is kept**: `lib/secrets.mjs` refuses to create or rotate
  `OAUTH_CLIENT_KEY` without the bindings, not to keep one; configure already refuses a production
  viz-control without them, so only a manifest written by hand could promote one.

- **Formats no component lists.** Format versions are recorded from the components' `FORMATS`
  maps and read lists, and from `workers.json`'s `reads_v1` (D69; review of D69, M-1); readers are
  judged per Worker, including Workers a rollback leaves out. Formats no writer keeps in a `FORMATS`
  map are not recorded at all, so neither their writers nor their readers are judged: the ledger's
  segments and checkpoints (which the publisher reads, its `read.…` entries), shard's `series-window`
  byte, shard's tail pages (`TAIL_READ_VERSION`, `shard/src/tail.ts`, which viz-query reads), edge's
  records, and `Tenant.provision`'s answer (the gateway's bootstrap).
- **A partial rollback does not judge the Workers it leaves out as readers** of what the restored
  ones write (an older writer under a newer reader, which matters only after a reader dropped an old
  version, §4's contract step). §6 asks only that the target read what was written.
- **Gradual (percentage) rollouts.** Every promotion is 100%. Splitting would put two
  versions of the write path's objects in service at once; the tooling refuses nothing about
  it but never does it.
- **Alerting** on a failed deploy beyond the failed job and its summary.
- **How the workflows ran on GitHub is mostly not recorded here.** The owner ran Deploy on main on
  2026-11-19 (production served fb77292, the release of pull request #8, until 2026-11-28); its run
  log was not read into this README, and the upgrade test models what that run left from fb77292's
  own tooling. Deploy run 46125868615 (2026-11-28, 375e9ba, pull request #9) succeeded; what was
  read of it is in "The first release over the 2026-11-19 production".
- **Generated secrets on Cloudflare** were measured by spike S9 (2026-11-19: created case twice,
  rotated case once, first deploy once) on viz-control alone. Not run there: the up-front refusals
  and the read retries added since (modelled by the fakes, which now follow S9), m-11's run marks,
  and a whole stack's rollback.
- **Rotation without a deploy, or with overlap.** A rotation is a release; control verifies under
  one key only, so every registered client is invalidated at once. No workflow input yet.

## Contract issues

- **COMPATIBILITY.md §6, "A floor raised by a switch", was written after the code** (also
  publisher/README.md, contract issue 16). D69's floors were implemented first (`lib/floors.mjs` from 3f8582d) and
  the bullet added to §6 afterwards (799ea36), against AGENTS.md's "contracts first"; the review of D69
  (m-9) found the bullet said more than the code: it spoke of a format version the switch starts
  (D69 (c) rejected modelling it as one, and none is recorded), of "every reader" (the readers are a
  hand list in `workers.json`), of "the first version with the switch on" (the code sees any version
  Cloudflare still keeps, m-1), and of the readers "in it and as it serves" (only those in the
  release, m-3; and the code judges every release with the switch on, not only the one turning it
  on). This change corrects the bullet in its own commit, to what the code does now (m-3 fixed; m-1
  stated as the window it is), keeps D69's per-Worker floors, and adds to §6 what M-1 made the code
  do: formats are read per Worker (one that declares nothing reads version 1 of every format), and a
  rollback of some Workers judges the others as they wrote and write.
- **§6 "per format the versions it reads and writes"** is implemented from the components' `FORMATS`
  maps, the read lists three keep (the janitor's and flush's `READS`, the ruler's
  `ANOMALY_STATE_READS`), the version constants three readers use (edge's `KEY_RECORD_VERSION`,
  `contracts/control.ts`'s `CONTROL_SERVICE_VERSION`, `contracts/oauth.ts`'s `OAUTH_VERSION`), and, for
  readers with no version in their code, `workers.json`'s `reads_v1`, taken as version 1 ("Needed
  changes in components" lists them). §3.1 asks only for the written versions in one place; a
  `READS` map in every component would make "what a release reads" come from the code rather than
  from a declaration a test holds to a few signatures.

## Known risks

- **A version or a new Worker that Cloudflare does not find for longer than the freshness budget stops the release**
  ("Phase 2: a version not found yet", "a Worker not found yet"). The one incident with a version (2026-12-10) still failed
  24.7 s after the upload; how long either stays unknown is not measured. The failure is safe and says to run the command
  again. `deploy.sh` sets `VIZ_FRESH_READ_MS` to 60 s (D106), which also lengthens the secret re-reads. That is chosen above
  the one measured lag, not a measured bound: at worst it adds about a minute per Worker to a failing deploy.
- **The record of the last good release is written by whoever holds the Cloudflare token** (D120). It is not signed: someone
  who can change it can also deploy anything. It names versions, and only versions Cloudflare still holds for that Worker
  are restored, judged like every rollback.
- **A failed deploy cannot go back across the release that first makes, or rotates, viz-control's OAuth key** without losing
  it ("Rollbacks across the key"): if that deploy is stopped half-way, the next one says "NO AUTOMATIC ROLLBACK".

- **CI runs browser builds whose hash nobody checks (D109).** Playwright downloads them over HTTPS from its own
  server and verifies no hash. The jobs that run them have no secret and a token that can only read this public
  repository, so a changed build could give a false result there, and nothing more.

- **A failing weekly browser run may go unnoticed (D109).** It opens no issue. GitHub mails whoever last changed the
  schedule, and switches a schedule off after 60 days without activity in the repository (both from GitHub's
  documentation, not tried). Look at "Browsers" under Actions before a release that changes the app.

- **"CI passed" stops nothing until the owner requires it** in the branch protection of `main` ("In a browser").

- **A reviewer or a waiting time on the `production` environment holds back "End to end" too (D109)**, its `destroy`
  job among them: the stage then stands until somebody approves (its ruler and the receiver stop by themselves after three
  hours). A custom deployment protection rule makes those jobs fail, because `deployment: false` does not go with one
  (both from GitHub's documentation, read on 2026-12-24, not tried). The owner would then give the workflow an
  environment of its own, for `main` only, with the same two secrets, and name it in `e2e.yml`.

- **A tenant whose admin keys nobody holds has no way back (D83, D84).** Bootstrap refuses a tenant
  that has keys, and no other route makes a key without one. control keeps an enabled admin key
  with no expiry: it refuses to disable, delete, or rotate with under an hour's overlap the last
  one, whatever expiring admin keys exist. But an operator who loses the owner key, or a bootstrap
  run killed after the first key was made and before it was written or printed, leaves such a
  tenant. What to do: keep
  `--key-file` on a disk that survives the run; after an interrupted run look in that file or the
  terminal before rerunning; if no admin key is held, use another tenant id. There is no recovery
  path in viz today (D84, "Alternatives").
- **Bootstrap's window (D83).** Between the first key's creation and its hand-over there is one
  request's answer and one write through a file already open (a failed write prints the key): a
  run killed (SIGKILL, a machine that dies; a run that Ctrl-C, SIGTERM or a closed terminal stops
  finishes that first) in that instant loses the first key, and with it the tenant (above); one of two runs killed on a stage did
  (`spikes/s32-operations/README.md`). With no
  `--key-file`, a key that arrives after the terminal was closed is printed to nobody. Between the owner key's creation and its hand-over there is none. If the
  answer to the owner key's creation is lost, an `owner` key may exist that nobody holds; the log
  says so, and it is deleted with the first key.

- **The web app's serving rests on asset-layer behaviour seen only in local workerd** (D74): the
  405 for other methods, the redirects for paths that name a file another way, `_headers`
  replacing the uploader's `Content-Type`, and above all a missing file reaching the Worker. If a
  deployed version answered a missing asset itself with the path's `_headers` (as the
  `run_worker_first` variant does locally), browsers would keep a 404 for a year. The smoke test
  asks for a missing asset on every deploy and fails on a 404 a cache may keep; until a stage has
  passed it, production does not take this release unless the owner overrides: `release.mjs`
  refuses the first production release with the app without a recorded stage ("A stage before
  production").
- **The first production release with the app is forward-only for another reason** (the
  `oauth-public` floor, "The first release over the 2026-11-19 production"), so a failed app
  check in its smoke test does **not** roll anything back: the new gateway keeps serving, with a
  page that may be broken while the API works. The way back is `rollback_only: viz-gateway`,
  which is allowed and which brings back the previous gateway whole (its routes, not only its
  lack of a page). The smoke test now runs the data check too and says whether writes and reads
  work. Deploy to a stage first.
- **The app's build is third-party code, and so is the deploy tooling's `node_modules`** ("Who
  can read the Cloudflare token"). In the workflow the build runs in a job without secrets; the
  tooling's locked dependencies (wrangler, esbuild, workerd and what they import) run with the
  token, installed without install scripts. `deploy.sh` run by hand only removes the credentials
  from the build's and the installs' environment, which a determined dependency can get around.
  That the two jobs are separated as GitHub documents (a fresh runner each, environment secrets
  only for jobs that name the environment) is not something this repository can test; the
  workflow has not run on GitHub in this shape.
- **Merging to main will not deploy by itself the first time**: no stage has been deployed, so
  no evidence is committed, and the push's deploy is refused at the plan (exit 3, the job red,
  production untouched) until the evidence is committed or the owner dispatches with
  `app_without_stage_evidence`. Intended; stated here so that the red job is not a surprise.
- **The serving fingerprint covers whole files of the gateway** (`gateway/src/`): any edit there
  between the stage and the merge, a comment included, makes the evidence stale and the stage is
  deployed again (or the override used).
- **Kept files are fetched from the public deployment and uploaded again.** They are checked
  against SHA-256 values that come from the serving version's own variable, so what is trusted is
  the account's previous release, not the network. A serving version whose variables were set by
  hand could name any file under `/assets/` with any hash; only names and types serve.json covers
  are taken, and nothing outside the prefix.
- **A document rewritten on the way** (a zone feature that injects a script or minifies HTML)
  would break under the policy; the smoke test compares the document's bytes with the release's
  and fails if they differ, which on the first deploy means no automatic rollback (above).
- **The export the app is built in** (`viz-app-build-…` under the system's temporary directory;
  an `npm ci` of the app is 164 MB, measured here) is removed after the build, also when it
  fails; a build killed from outside leaves it behind. Module resolution from there can still
  walk up to a `node_modules` in the temporary directory's own ancestors, which are not the
  repository's.
- **The gateway's tests need `app/serve.json`** (and CI's `deploy` job with them): a checkout
  without `app/` fails them, deliberately, since `workers.json` says the gateway serves the app.

- **The Rate Limiting binding's shape in Cloudflare's version API is not verified** (D70's ids; review
  of D69, round 2, M2-2). The scan reads bindings of type `ratelimit` with `namespace_id` (or
  `namespaceId`), wrangler's upload shape (training knowledge; the fakes assume it). Since round 2
  an unreadable binding on viz-control itself no longer stops later deploys, and one elsewhere stops
  only a first allocation; but a shape under an unrelated type name would make other scripts' ids
  invisible, so a collision with an unrelated script would go unseen and the counters would be
  shared. Whether Cloudflare accepts the six bindings at upload is unknown too (if not, phase 1 fails
  before anything is promoted, and production can take no release of this tree until code changes).
  The experiment: `spikes/s13-upgrade-trial/` (prepared; not run, the session's permission check
  refused deploying to Cloudflare).
- **Two allocations at once can pick the same id.** Two stages ensured at the same time from different
  checkouts see the same free ids; the start each name picks makes a clash unlikely, not impossible.
  The next `ensure` of either sees the other's bound id and moves off it (the counters reset).
- **Per-location limits are modelled** (control's README); none of the six has run on Cloudflare.
- **The first release over the 2026-11-19 production is forward-only** ("The first release over the
  2026-11-19 production"): no automatic rollback; fix forward.

- **A run refused after its put leaves its key on the newest version** (m-11, D69). When another run
  uploaded between the check and the put, the key lands on that run's version (the PATCH has no
  condition); nothing promotes it, but the next upload inherits the newest version's secrets
  (measured, S9), so that key becomes the key at the next deploy. On a creation that is harmless (no
  client was registered under another key); on a rotation it completes the rotation one release
  late, with the record saying `kept`. CI runs are serialised by the `deploy-production` group.
- **`kept` compares names, not values.** It means "the newest version's value" (S9). A rollback across
  a rotation forced outside the tool (the API's `?force=true`, wrangler's `rollback`, the dashboard)
  brings the old key back until the next release, which returns to the rotated one silently. The
  tool refuses such a rollback; nothing stops one done by hand.
- **A rotation is detected by the deploy's own message** (`…; OAUTH_CLIENT_KEY rotated`). A key put by
  hand without it is not seen as one; Cloudflare's 10220 then still refuses the rollback, after the
  callers were rolled back (exit 1), as before.
- **Floors by evidence rest on a declaration.** viz-query's and viz-ingest's floors are stamps that
  configure gives when the named exports exist; the exports show the code has D62's and D63's
  readers, not that they behave. The declaration was added after D62 and D63, so a commit from
  before them has none and its versions are below the floors (fail closed).
- **Old records cannot be rolled back to across a viz-ingest upload** (D69): they are taken to read
  version 1 of every format, and viz-ingest writes `r2.dead-letters` 2. Since the review of D69 the
  same holds for D69's records, whose viz-query, viz-mcp and viz-gateway declare nothing. Fix forward,
  or restore that code in a new commit on main. The first release with format records over a
  deployment without them, and the first with complete declarations over one with D69's, are
  forward-only for the same reason (no automatic rollback).
- **The switch's evidence ages out with the versions Cloudflare keeps** (review of D69, m-1; not
  fixed). "Once a version with `INGEST_SIGNALS` on has existed" is read from viz-ingest's kept
  versions, the 100 newest. The review's scenario (RV-4, reproduced with the fakes keeping 4): the
  switch goes on in r2 and off in r3; runs that fail between viz-ingest's upload and viz-query's add
  viz-ingest versions and no viz-query version (phase 1 uploads in `workers.json` order); once r2's
  viz-ingest version falls out of the window, a record naming only viz-query, whose target is from
  before D62 and still kept, is accepted. In practice every record the tool writes is at the floors
  (stamped), so this needs a below-floor version made by hand, or kept from before the stamps. The
  review's remedy, not built: carry the evidence forward (once seen, stamp every later version of
  every floor Worker, e.g. `VIZ_FLOORS` with `seen: ["signal-data"]`, and carry it in each record),
  so it lives as long as any later version.
- **Check, then act: a local rollback is not atomic against a deploy** (review of D69, m-4; not
  fixed). `release.mjs rollback` computes every refusal, then restores. The review's scenario
  (RV-10, a deterministic interleaving with the fakes): a rollback to a record with a schema-3
  publisher passes its checks (the switch was never seen); a deploy that sets `INGEST_SIGNALS` then
  passes its own (the serving publisher is at its floor) and completes; the rollback restores the
  schema-3 publisher, under the switch. CI serialises its deploys and rollbacks in `deploy-production`;
  a laptop run is outside that group. Run a local rollback only while no deploy runs ("Rollback").
  The review's remedy, not built: re-check the floors immediately before each restore step.
- **A key set but missing from the upload has no non-destructive way out** (review of D69, m-6; not
  fixed; the README advised a rollback or a redeploy, which do not lift it, and no longer does). The
  refusal fires only when the newest version lacked the key at upload; the refused upload then becomes
  the newest version, a rollback does not change which version is newest, and redeploying uploads from
  it again. The review's scenario (RV-8): one upload that did not inherit the key (k2, refused); a
  rollback to k1 (allowed); k3 and k4 refused all the same, after Cloudflare inherits normally again.
  The only exit the tool offers is `VIZ_ROTATE_SECRETS=OAUTH_CLIENT_KEY`, the invalidation of every
  registered client that the refusal exists to prevent. A way that keeps the key, not verified here:
  an upload whose secret binding inherits from the keyed version by id (the version API's `inherit`
  binding takes a version, "Defaults to latest"; wrangler does not expose it), or the dashboard. The
  m-7 re-read (the upload read again until its inherited key shows) removes the case where only the
  read lagged.
- **Only main deploys, but only the workflow and a setting enforce it** (review of D69, M-2). The
  Deploy workflow refuses any ref but main as the first step of the jobs that hold the credentials;
  an older commit's own workflow has no such step, and only the `production` environment's branch
  rule ("One-time setup") keeps it from the credentials. That rule is a repository setting nothing
  here can check. `deploy.sh` run by hand from an older checkout, with the two Cloudflare variables,
  runs that checkout's tooling; nothing can refuse that from here.
- **Complete read declarations rest on `workers.json` and a test of signatures** (review of D69,
  M-1 (c)). "A format a Worker does not list, it does not read" is as true as the declarations; the
  test that bundles each Worker checks only control's KV records, the API key and OAuth credential
  layouts and control's RPC answers. A new cross-Worker read of another kind is caught only if its
  writer's `FORMATS` map names it and someone adds the reader; until then, nothing judges it.
- **A Worker whose `versions deploy` succeeded and whose `triggers deploy` failed is not put back**
  after a failed promotion: it is not yet counted as promoted, so it keeps the new version (found
  while writing the phase-2 tests; not changed here).
- **Reading the schemas runs component code in Node.** `lib/schemas.mjs` evaluates the bundle of
  the spec modules (and what they import) in a `vm` context; a spec module that does more than
  define values at load time (a top-level call to a platform API) makes configure fail, loudly.
- **A rollback lists versions.** It reads every version Cloudflare keeps that is newer than the
  target's (one API call each); far back, that is up to 100 calls per Worker.
- **Refused recorded-sample writes show as ingest exceptions on Cloudflare** (Trial 3, "What did
  not go as expected"): the caller gets the refusal; the callee's invocation ends "hung". Not
  understood.

- **viz-mcp behind the gateway shares the gateway request's six connections** with everything
  it calls (Six connections, above): `read_dashboard`'s six queries in flight then wait on each
  other inside the platform. Not measured; the trial's MCP calls took 279–915 ms from outside.
- **The ruler evaluates through HTTP one query at a time** (decision D39): fine for groups of
  tens of rules, too slow for a 1,000-rule group until query exports an RPC entrypoint.
- **Right after a destination is set in control, the notifier shows `viz:default` without its
  integration** until its first refresh (on the next hand-off or alarm; Trial 2's routing step
  showed `integrations: []`); notifications are not affected, since a refresh precedes every
  hand-off it processes.

- **A deploy is not atomic across Workers.** Between viz-ingest's promotion and
  viz-gateway's, callers run the previous release against new callees (a minute or so in the
  trial). That is the documented skew; it is safe only while every component keeps the
  one-release compatibility of `contracts/COMPATIBILITY.md`.
- **Old Durable Object code keeps serving up to 30 s after promotion** (deferred mode;
  measured in the trial: the write path's Worker code switched at once, its Shard and Ledger
  objects 29.7 s later), so for that half minute new Worker code calls old object code. A
  rollback is itself a new deployment and moves every object again.
- **Rollback is only as good as the record.** Artifacts expire after 90 days and Cloudflare
  keeps 100 versions; after that, older code goes out again only as a new commit on main, judged by
  main's tooling ("Rollback": never by running the workflow, or `deploy.sh`, of the older commit).
- **The trial ran from a snapshot of a working tree that others were editing**, with the WASM
  built from that snapshot; CI builds and deploys one commit, which cannot have that problem
  (see the trial, release N0).
