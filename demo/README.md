# demo: a synthetic shop, and the public recording of it

A small web shop that does not exist: four services and a database whose metrics, traces and logs are
made by a program, with incidents, dashboards and monitors. Two things are made of it:

- **the public demo** (`frozen/`): `https://demo.viz.bitcru.sh`, a read-only recording of the shop at
  one instant, 2026-12-31 21:31 UTC, in the middle of an incident. One Worker serves the web app and
  answers its requests; nothing runs behind it. It ends by itself on 2027-03-31 at 00:00 UTC.
- **the stage it is recorded from** (`src/`, `scripts/`): a deployment of viz that the shop sends its
  data to for some hours, and that is deleted afterwards.

Why it is a recording: decision D97 in `design/DECISIONS.md`. Why it has that hostname: D94. A live demo
that anyone could read (D93) was considered and not adopted.

Everything here is viz's own code. No third-party code, data or tests.

## Reading the public demo

It opens on the dashboard **Shop overview**. A line under the bar says what it is: "A made-up shop
in a payments outage, recorded 31 Dec 21:31 UTC. Not live, read-only.", in the reader's time zone. That instant is "now" on every
page: a range ends there, nothing refreshes, and ages count from it.

- **Dashboards**: five. Shop overview is where to start; Service drilldown opens one service;
  Infrastructure has the pods and Postgres; Orders and stock is what the shop's owner would look at; the
  runbook is what the monitors link to.
- **Explore** runs any PromQL over the 25 hours before the instant, through the query engine that viz
  itself uses, and offers five queries to begin with.
- **Monitors**: five, as the ruler had them at the instant, with their histories.

There is no sign-in, and nothing can be changed. Where the recording has no answer, the page says "Not
in this recording" and leads back; so does an address the demo has no page at.

A figure that stands on several pages has one value: every rate, share and percentile of the dashboards is taken over 5 minutes at any
range, as the monitors take theirs, unless its title says over what ("last hour"). "Orders a minute" is asked for in whole orders, so that a page
whose last point is a minute earlier reads the same number. The exception is a count that moves: the orders that wait to be charged are 276 at the instant, 257 on a page whose last point is a minute earlier,
and fewer on a monitor evaluated before that. Their panels say that about 25 more wait each minute (24 a minute over the ten minutes
before the instant, measured here on the recording's metrics).

## What is implemented

### `frozen/`: the public demo

| File | What it does |
|---|---|
| `src/worker.ts` | The Worker. Serves the app's build by `app/serve.json`, as the gateway does, and adds to the document the `meta` element that makes the app behave as a recording's (`contracts/public.ts`). Limits engine queries to 120 a minute for each address. Leads viz's documentation paths to `https://viz.bitcru.sh`. An address with no page is 404, with a page that leads to the demo. Asks not to be indexed. From `EXPIRES_AT` on, every path is 410. Refuses to run if the instant in its configuration is not that of the recording and of the metrics. |
| `src/api.ts` | The read-only API. Metric queries go to the query engine (`engine/wasm-query`) over the bundled Parquet files, with viz-query's own reading of parameters. Everything else is looked up in the recording by path and parameters, in any order; lists of dashboards and rules are filtered as control and the ruler do. No answer: 404 `not_recorded`. A write: 405 `read_only`. |
| `src/pages.ts` | The Worker's own two pages, from the design system's tokens: after the end, with links to viz and its documentation; and for an address the demo has no page at, with a link to its first. |
| `requests.mjs` | The list of what is recorded: one entry for each request ("Add a view's answers"). |
| `scripts/frozen.mjs` | The operator's commands: `record`, `reword`, `snapshot`, `assets`, `config`, `rate-id`, `verify`, `destroy`. |
| `scripts/record.mjs` | `record`: asks the stage for everything in the list at the instant, and checks what it got: every answer 200, no key and no key's id, the monitors of one moment, and a scene that is alive (a monitor firing, one quiet, every one evaluated within two minutes, traces found). |
| `scripts/reword.mjs` | `reword`: puts the dashboards as `src/catalog.ts` has them now into the recording ("Change the words of a dashboard"). |
| `scripts/snapshot.ts` | `snapshot`: the shop's metrics for the 25 hours up to the instant as Parquet files, made by the generator through the code a stage's data goes through (edge's decoder and collector, the storage engine). |
| `recording/recording.json` | The recorded answers. The documents of the five dashboards were reworded after the instant ("Change the words of a dashboard"). |
| `recording/live-queries.json` | 13 metric reads as the stage answered them. The tests hold the bundled metrics to them, byte for byte. |
| `e2e/tour.mjs` | A visitor's tour of every page in a browser, in both themes, at 1440 and 400 px. |
| `scripts/mutants.mjs` | Breaks the Worker's and the recorder's properties one at a time, on a copy. |

### The shop

Four services with two pods each (`frontend`, `checkout`, `payments`, `inventory`) and one Postgres. Visits
follow the hour of the day, with noise. Every number is a function of a seed and the time, so any minute can
be made again and is always the same.

| Kind | What |
|---|---|
| Metrics | 353 series, four samples a minute: requests and latencies of nine routes by status and pod, the card provider's answers, CPU and memory, orders waiting, Postgres' connections, locks and query times, units in stock. Sent as Prometheus Remote Write. |
| Traces | One in 400 page views, one in 20 checkouts, and every failed checkout (up to 25 a minute), across the services, the database and the card provider. Sent as OTLP. |
| Logs | Access lines, errors with the trace they belong to, slow queries, retries. Sent as OTLP. |
| Incidents | **payments**: the card provider times out, for 4 to 28 minutes; checkouts fail and orders wait. **database**: Postgres runs into lock contention for 9 to 19 minutes; inventory slows down. They start at irregular times, up to one payments incident in three hours and one database incident in eight (`src/schedule.ts`). |
| Dashboards | Five, owned by three teams (`src/catalog.ts`). |
| Monitors | Five: checkouts failing, payments' p99, orders waiting to be charged, Postgres' connections, and one anomaly detector on the storefront's errors. They notify three on-call channels, which a Worker on the stage stands in for. |

| File | What it does |
|---|---|
| `src/rng.ts`, `src/schedule.ts`, `src/shop.ts` | The seeded draws, the incidents, and the model of the shop that everything else is drawn from. |
| `src/metrics.ts`, `src/visits.ts`, `src/otlp.ts`, `src/prw.ts` | The model as metrics, as spans, as OTLP bodies, and the Remote Write encoder. |
| `src/push.ts`, `src/feeder.ts` | Sends a range of time to a deployment; `viz-demo-feeder`, a Worker that sends each minute when it has ended, and stops by itself. |
| `src/catalog.ts`, `src/receiver.ts` | Dashboards, monitors and whom they tell; `viz-demo-receiver`, the Worker that stands in for the chat service. |
| `src/examples.ts` | The queries the public demo offers in Explore. |
| `scripts/demo.mjs` | The operator's commands for the stage: `keys`, `up`, `seed`, `backfill`, `acknowledge`, `verify`, `down`. |
| `scripts/mutants.mjs` | Breaks the generator's and the feeder's properties one at a time, on a copy (`mutate.mjs`, which both mutant scripts use, says how to make it). |

## Not implemented

- **Traces and logs in the web app.** It has no views of them yet. The recording holds some trace and log
  reads (the last lines of `frozen/requests.mjs`), for clients of the Tempo and Loki APIs; any other such
  read is "not in this recording".
- **More than 25 hours of metrics.** A link may ask for a longer range; it is drawn with what there is, and
  the page says where the recording begins.
- **Monitor histories older than the stage.** A monitor's page shows what the ruler did while the stage
  stood, a little over four hours, while its chart can go back 25.
- **Making a new recording without a stage.** What control and the ruler answer is theirs, not the
  generator's.
- **Re-sending a minute.** If the feeder misses one, the stage has a gap there. The recording's metrics do
  not: they come from the generator.

## Add a view's answers

For whoever adds a view to the app (traces, logs) that should work in the demo.

1. In the app, the view takes the time from `now()` in `app/src/lib/clock.ts`, not from the browser. On a
   recording that is always the instant, so a view that opens on "the last hour" always asks for the same
   hour, and finds the recorded answer.
2. Add the requests the view makes to `frozen/requests.mjs`, one entry each, as the app sends them. `T` is
   the instant in Unix seconds. For example, for a list of failed traces, and each trace in it:

   ```js
   { when: 'settled', get: `/api/search?q=${q('{ status = error }')}&start=${T - 3600}&end=${T}&limit=20`,
     then: (r) => r.traces.map((t) => `/api/traces/${t.traceID}`) },
   ```

   `when: 'instant'` is for what changes with the next evaluation (monitors); `'settled'` for everything
   that reads data. The order of the parameters does not matter; their values do. Leave out nothing the
   view sends by itself: a request with one more parameter is another request.
3. To find what is missing, run a copy on your machine ("Build and check") and open the view: a request that is not
   in the recording is a 404 whose message names it. `e2e/tour.mjs` fails on each of them.
4. Give the view a page in the tour's list in `e2e/tour.mjs`, with what a visitor should see on it.
5. Record again (below). Answers cannot be added to an old recording: they would be of another instant,
   and the stage it came from is gone.

What a visitor types cannot be recorded. A view with a free search should lead to searches that are
recorded, and say of any other what the app says elsewhere: "Not in this recording". The other way is to
answer them as metrics are answered: the engine bundled into the Worker also evaluates TraceQL and LogQL
(`SignalEngine` in `contracts/engine.ts`), and the generator can make the spans and log lines of any hour
again, so files of them could be bundled beside the metrics'. That is not built; the Worker has about 5 MB
left under Cloudflare's limit of 10 MB (compressed).

## Change the words of a dashboard

Titles, notes, descriptions and queries of the five dashboards may change without a new recording: what a dashboard draws comes
from the engine, over the bundled metrics. Change `src/catalog.ts`, then:

```
(cd demo/frozen && node --no-warnings scripts/frozen.mjs reword)
```

It replaces the document of each dashboard and what the list says of it (name, intent, tags, number of panels), and leaves
everything else byte for byte: who changed a dashboard and when, its revision and number, the monitors, traces, logs and metric reads. The suite
fails when recording and catalogue differ. A dashboard more or fewer, or any change to a monitor, takes a new recording.

This was done after each of the two design reviews, and once more when the chart began to show three digits, on 31 December and 1 January: all five dashboards. So their revision and
number are those of the text the stage held, not of the text shown.

A monitor's runbook link stays a whole address (`DEMO_ORIGIN`), as the ruler takes no other. On `demo.viz.bitcru.sh` it opens in
place; in a copy on your machine it opens the public demo in a new tab.

## Record again

A new recording takes a few hours, most of them waiting, and costs about as much as the last one
(`spikes/s29-demo-recording/README.md`). Commands run from the repository's root unless they say otherwise.

1. **Choose the instant.** It should be about ten minutes into a payments incident, so that monitors
   fire and nothing is over yet. `windowsBetween` in `src/schedule.ts` lists the incidents of any day.
   Set `FROZEN_AT` (a whole minute) and `EXPIRES_AT` in `frozen/wrangler.jsonc`, and `FROZEN_AT` in
   `frozen/wrangler.test.jsonc`. The note on the first dashboard (`ABOUT` in `src/catalog.ts`) says what a
   visitor walks into ("A quarter of an hour ago …"): make it true for the new instant.
2. **Deploy a stage** named `demo`, with an expiry a few hours after the instant, and make its tenant
   (`deploy/README.md`, "Stages"). State its worst-case cost first, in a README under `spikes/`. `DIR` is a
   directory only you can read; put the stage's address in `DIR/url` and the owner key in `DIR/owner.key`.

   ```
   VIZ_STAGE_EXPIRES_AT=<ISO time> deploy/deploy.sh --stage demo
   node deploy/bootstrap.mjs --tenant demo --stage demo --key-file DIR/owner.key
   ```
3. **Feed it.** `up` needs the Cloudflare credentials. The monitors' histories start here, so do it some
   hours before the instant.

   ```
   demo() { node --experimental-strip-types demo/scripts/demo.mjs "$@" --state DIR; }
   demo keys; demo up --expires <ISO time>; demo seed; demo backfill; demo verify
   ```
4. **Look at it** before the instant: sign in to the stage's app with the reader key and open every page.
   Dashboards may still be changed and seeded again. The generator and the monitors may not: the stage's data
   and the monitors' histories would no longer be of one shop.
5. **Record.** Start it any time before; it tries every request at once, waits for the instant, and says
   what is wrong with what it got. Someone on call acknowledges an alert a few minutes before. Keep the feeder's
   log of sent minutes in view until then: a minute that is missing shows as a gap in the monitors' charts.

   ```
   demo acknowledge --monitor "Payments p99 above 2 s" --at <a few minutes before the instant>
   (cd demo/frozen && node scripts/frozen.mjs record --state DIR)
   ```
6. **Build and check** (below), and look at every page again.
7. **Deploy** (below). Then delete the feeder and its receiver (`demo down`) and the stage (`node
   deploy/resources.mjs destroy --stage demo`). The last says what is left whose name starts with
   `viz-demo-`: the public demo, `viz-demo-frozen`, and nothing else.

## Build and check

```
(cd app && npm ci && npm run build)
cd demo && npm ci && npm run typecheck && npm test       # the first of them makes the metric snapshot when there is none
cd frozen
node scripts/frozen.mjs snapshot                         # again, after FROZEN_AT or the generator changed
node scripts/frozen.mjs assets                           # public/: the app's build
npx wrangler dev --local --port 8787                     # in another terminal
node scripts/frozen.mjs verify http://127.0.0.1:8787
node e2e/tour.mjs http://127.0.0.1:8787                  # needs Playwright, installed globally
```

## Deploy

By hand, and only this Worker: no workflow deploys it, and `deploy/` does not know it.

**Worst-case cost, stated before deploying.** Modelled at Workers Paid list rates (US$0.30 for a million
requests, US$0.02 for a million CPU milliseconds; training knowledge), with no included allowance. The
Worker has no other binding and costs nothing while nobody calls it.

| | Bound | Cost |
|---|---|---|
| A page, a file or a recorded answer | one request, about 1 ms of CPU | US$0.0000003 |
| A metric query | one request and at most 1,000 ms of CPU (`limits.cpu_ms`) | at most US$0.00002 |
| One visitor who opens every page | about 150 requests and 10 s of CPU | about US$0.0003 |
| An address that sends metric queries as fast as it may, each at the bound | 120 a minute for each Cloudflare location | at most US$0.15 an hour |
| An address that floods everything else | not limited | US$0.30 for a million requests |

So the worst case is **US$0.15 an hour for each address that floods the engine, and US$0.30 for a million
other requests, with no ceiling over many addresses**, as for any public Worker (Cloudflare's protection
against floods stands in front of it). Until 2027-03-31, visitors are expected to cost well under US$1.
`frozen.mjs destroy` stops it at once.

With the Cloudflare credentials, from `demo/frozen/`:

```
node scripts/frozen.mjs config --rate-id 7075            # .build/wrangler.jsonc, workers.dev only
npx wrangler deploy --config .build/wrangler.jsonc
node scripts/frozen.mjs verify <the workers.dev address>
node scripts/frozen.mjs config --rate-id 7075 --domain   # now with demo.viz.bitcru.sh
npx wrangler deploy --config .build/wrangler.jsonc
node scripts/frozen.mjs verify https://demo.viz.bitcru.sh
```

7075 is the Rate Limiting namespace this Worker has had since its first deploy; `frozen.mjs rate-id` finds
a free one. The hostname is this Worker's since the first time, so a later deploy without `--domain` reaches it
too. List the account's custom domains before and after (`GET /accounts/<id>/workers/domains`) and
compare: only `demo.viz.bitcru.sh` may differ. For about a minute after a deploy some locations still
answer with the version before.

## Delete it

`node scripts/frozen.mjs destroy`, from `demo/frozen/` with the Cloudflare credentials. It detaches
`demo.viz.bitcru.sh` if it is this Worker's, which deletes its DNS record, and deletes the Worker. Do not run
it to replace the demo: a deploy does that. After `EXPIRES_AT` the Worker may stay: it answers 410, at the
price of a request.

## Verified

All of it on the recording of 31 December 2026, 21:31 UTC (`demo/frozen/recording/`, made that day from the second stage of `spikes/s29-demo-recording/`), unless a row says otherwise.

| What | Where | Result |
|---|---|---|
| `npm run typecheck` | here | clean |
| A snapshot made from nothing, `frozen.mjs snapshot` | here, on 1 January with `main` at #62 | the four files are byte for byte the ones the live demo has. It had stopped working with #58, which makes a batch only when it is sent |
| The generator's suite, `npx vitest run` | here, last on 1 January with `main` at #62 | 39 of 39 |
| Its mutants, `node scripts/mutants.mjs` | here | 23 of 23 killed, after the unmutated tests passed. Three of them first gave no result: with another schedule the test file did not load. It loads now, and a test says what is missing; the three were run again |
| The recorder's tests, `node --test frozen/test/record.test.mjs` | here, the same | 8 of 8 |
| The frozen Worker's suite | here, the same | 29 of 29 |
| The mutants of the frozen Worker and the recorder, `node frozen/scripts/mutants.mjs` | here | 61 of 61 killed, each group after its unmutated tests passed |
| `frozen.mjs verify` on `wrangler dev` | here | 98 of 98 |
| `e2e/tour.mjs` on `wrangler dev`: every page at 1440 and 400 px, both themes, with axe | here | 1125 of 1125 |
| Upload size, `wrangler deploy --dry-run`, on 24 December | here | 9.0 MiB, 4.4 MiB compressed |
| `verify` and the tour on `https://demo.viz.bitcru.sh` | a GitHub runner, 1 January, after the demo was put back at 05:09 UTC | 98 of 98, and 1125 of 1125. In a first run the tour had four failures, all of its own: it measured the query field by its line of text alone; it called a shift of two millionths one; and Cloudflare ("Speed Brain", a setting of the zone) answers 503 when Chromium fetches the page behind a pressed link ahead, which the app does not need and nobody sees |
| The page it opens with, ten loads each, `https://demo.viz.bitcru.sh` | the same runner | wide screen: the first panel after 285 ms (worst 404). Phone with a quarter of the CPU and Fast 4G: 1.47 s (worst 1.50). Layout shift 0.0009 |

## Known risks

- **The recorded answers are of one release of viz.** An app that reads something else from control or
  the ruler would find it missing here. The demo keeps the app it was built with, so this matters when it is
  built again: then `npm test`, `verify` and the tour say so.
- **The documentation sends people here.** "Getting started" (`docs/pages/10-getting-started.md`) links to the demo for whoever has no key.
  When it ends on 2027-03-31 they find an ended recording: record it again before then, or take the link out.
- **The cost has no ceiling over many addresses** (above).
- **Anyone can run queries on the engine in this Worker.** That is its purpose; its limits (series,
  samples, one second of CPU) hold here as they do in production, and there is nothing else to reach: no
  storage, no secret, no other tenant.
- **Cloudflare adds its Web Analytics script to pages on `demo.viz.bitcru.sh`**: a setting of the zone, not
  of this Worker. The app's content security policy blocks it, so a browser's console shows one error on
  each page. It does nothing else.
