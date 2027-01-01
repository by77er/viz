# e2e: end-to-end tests of a deployed viz

These suites test one deployed viz the way its users reach it: through the public URL, with an API
key, as a sender, a Grafana, an agent or a person in the web app. They use no Cloudflare API and no
internals, so what passes here is what a user gets. The component suites (`npm test` in each
directory, run by CI) test the parts; `deploy/smoke.mjs` checks that a release answers; this checks
that the product does what its documentation says.

Each test is a row of the platform's functionality matrix
(`design/reviews/platform-2026-12/`), and its name starts with the row's id.

## Run it

Against a stage (never against production by accident: the harness refuses `viz.bitcru.sh` unless
`VIZ_E2E_PRODUCTION=1` says it is meant, because the suites write data, keys and monitors):

```sh
deploy/e2e.sh all --stage <name> --out <dir>                    # deploys the stage, runs every suite, deletes the stage
```

The workflow "End to end" (GitHub, Actions, "Run workflow", on `main` only) does the same on a stage called `e2e` and keeps
the results. What both do and what they cost: `deploy/README.md`, "End to end, on a stage". To keep a stage and run suites on
it again and again:

```sh
deploy/e2e.sh up     --stage <name> --state ~/.viz-e2e          # about 3 minutes; the keys go into 0600 files there, never into the repository
node e2e/run.mjs     --stage <name> --keys ~/.viz-e2e --sink ~/.viz-e2e/sink --only query
deploy/e2e.sh down   --stage <name> && rm -r ~/.viz-e2e         # when done; the next `up` refuses a directory that still holds keys
```

`--only ingest,query` runs some suites, `--name 'ING-0[1-4]'` some tests. `--url <origin>` takes the
place of `--stage` (which reads the URL from Cloudflare). `--sink <dir>` names the state directory of
`deploy/trial/trial2.mjs sink-up`, the webhook receiver the notification tests need; without it they
are skipped, and the summary says so. The run writes `results.json` (one row per test, with its id)
and `junit.xml`.

Some tests need more than a deployment and are skipped, with the reason, unless a variable says that
they are meant:

| Variable | What it allows |
|---|---|
| `VIZ_E2E_TENANT_LIMITS=1` | Tests that lower the whole tenant's limits for some minutes: run them alone, in a tenant nobody else uses |
| `VIZ_E2E_SENDERS=<dir>` | Tests with real senders. The directory holds the programs `prometheus`, `otelcol`, `alloy` and `promtail`; a missing one skips its tests |

The suite of the web app (`app`) also needs Playwright with its Chromium, found through `NODE_PATH` or beside this directory, and
axe-core, which `npm ci` in `app/` installs. Without them its tests are skipped, and each says which is missing.

`npm test` here tests the harness itself, without a deployment.

## Writing a suite

- One file per area, `suites/<area>.e2e.mjs`, using `node:test` and `lib/viz.mjs`; no other
  dependency. `suites/health.e2e.mjs` is the example.
- **A name is an id and a promise:** `ING-07 a body over 2 MB is refused whole with 413`. The id is
  the matrix row; the words say what a user can rely on.
- **Assert the exact answer**, not that something came back: the values written, the status and the
  reason, the count. Where a specification or another implementation defines the right answer, say
  which in a comment.
- **Share the tenant.** Every series, stream, trace, key, dashboard and monitor a test makes carries
  `runId`, and every query names it, so runs in parallel and data already there change nothing. What
  is made is taken away: `onCleanup`, and `after(cleanup)` in every file.
- **Wait with `eventually`,** with a bound that comes from the documentation ("a change to a key
  reaches every service within 60 s"), never with a fixed sleep. Assert on its `ms` when the time is
  the promise.
- **A known defect is a `todo`:** write the test for the right behaviour and mark it
  `{ todo: 'ING-F3: what is wrong' }` with the finding's id. It is reported and does not fail the
  run. When the defect is fixed the run fails until the marker is removed. A finding of the platform review that no test here can
  show has a row in `design/reviews/platform-2026-12/open.md` instead; `test/findings.test.mjs` fails for one that has neither.
  It also holds the repository's `STATUS.md` (D143): each blocker and major that is open is named there, and none that is repaired. Three faults
  put into a copy of that page, a name taken out, a repaired one added and one that never was, each made it fail.
- **Skips say why:** `{ skip: 'needs --sink' }`. A missing result is never a pass. Put it on each test, never on a
  `describe`: node reports a skipped `describe` as one line, and its tests are missing from the results.
- Never print a key, a token or the account's workers.dev subdomain. The harness takes key-shaped
  text out of what it prints; do not build messages around it.

## Not implemented

- No pull request and no deploy runs the suites, and nothing starts them by itself: they need a stage, which needs the
  Cloudflare credentials and costs money. A person starts them ("Run it"). CI runs the harness's own tests (`npm test`).
