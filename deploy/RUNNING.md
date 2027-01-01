# Running viz

For whoever runs a viz: what shows that something is wrong, and what to do about it. How a deploy works is in `README.md` beside this
file; what it refuses, and what is then left serving, is its table "When a deploy fails".

Each entry ends with **Tried**: what was done on Cloudflare or in a test, and what was only read in the source. Names are production's.
A stage called `s` has `viz-s-` where production has `viz-`: `viz-s-ingest`, `viz-s-flush`, `viz-s-lake`.

**Nothing in viz calls you.** No alert reaches the operator when viz itself is in trouble (`design/SELF-MONITORING.md` is a proposal).
Somebody has to look, and "What to look at" is short enough for once a day. The first to notice a stuck flush is otherwise a sender.

## What you need at hand

- A checkout of this repository with Node 22, and `npm ci` done in `deploy/`.
- For the commands below that ask Cloudflare: `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` in the environment. Never write the
  token on a command line; `read -rs CLOUDFLARE_API_TOKEN && export CLOUDFLARE_API_TOKEN` takes it without showing it.
- `wrangler` runs as `npx wrangler` in `deploy/`.
- For questions to a tenant: a key of that tenant. An operator has no key that opens every tenant.

## What to look at

| Look at | How | Wrong when |
|---|---|---|
| Whether every Worker answers and serves one release | `curl -s https://<host>/healthz` | `status` is not `healthy`, or `notes` is not empty |
| Whether data flows | `node deploy/configure.mjs --ids-optional > /dev/null && node deploy/smoke.mjs` with `SMOKE_KEY` in the environment, both with `--stage <name>` for a stage (`README.md`, "The key of the smoke test"). Not every few minutes: each run stores some megabytes | it ends with anything but 0, or with a warning |
| The queues | Cloudflare's dashboard, Queues: the backlog of `viz-flush` and `viz-maint` | messages wait for more than a few minutes. The backlog is shown about 3 minutes late |
| Dead letters | the dashboard, R2, bucket `viz-lake`, prefix `cell-0/dead-letters/` | there is a new object |
| Errors and CPU | the dashboard, each Worker's metrics: errors, and the **maximum** of CPU and wall time, not a percentile | exceptions, or `Exceeded CPU Limit` |
| Whether rules are evaluated | the Monitors page, "Evaluated … ago"; or `watchdog.lastEvaluationMs` of `GET /api/v1/monitors?filter=all` | more than six minutes. Below that it can be old without anything being wrong |

For a stage, `node e2e/ops/operator-view.mjs --stage <name>` prints the queues, the newest dead letters and the error lines Cloudflare
kept, in one go. **Workers Logs keeps one run in a hundred** (`observability.head_sampling_rate` in `workers.json`), so a line that is
not there proves nothing. `npx wrangler tail viz-ingest --status error` shows failing runs as they happen.

`/healthz` says whether the Workers answer, which release each serves and which bindings each has. It does not say whether data is
stored, whether a queue delivers or whether a rule is evaluated.

## The Cloudflare token does not work any more

**What shows it.** A deploy stops with `Cloudflare did not take the token in CLOUDFLARE_API_TOKEN` and a code from Cloudflare, for
example `9109` or `10000`; wrangler says `Authentication error [code: 10000]`. A running viz does not need the token: senders, queries and
monitors go on. What stops is every deploy and rollback, `bootstrap.mjs` and the end-to-end run.

**What to do.**

1. In Cloudflare's dashboard, My Profile, API Tokens (or Manage Account, Account API Tokens, if it was made there), look at the token. If
   it expired or was rolled, make a new secret for it ("Roll"), or make a new token with the same permissions: Workers Scripts edit,
   Workers R2 Storage edit, Workers KV Storage edit, Queues edit, on this account, and for a production with a domain the permission for
   Workers custom domains on that zone (`README.md`, "One-time setup", step 1). If it is active, it lacks a permission: the message names the path it was
   refused on.
2. Put it where it is read.
   - The workflows Deploy and End to end: the secret `CLOUDFLARE_API_TOKEN` of the GitHub environment `production`.
     `gh secret set CLOUDFLARE_API_TOKEN --env production --repo <owner>/<repository>` asks for the value and does not show it.
   - A laptop: the environment variable `CLOUDFLARE_API_TOKEN`.
3. Try it without changing anything: `node deploy/configure.mjs --ids-optional > /dev/null && node deploy/release.mjs status`. It prints
   what serves.
4. Run the deploy that failed again. If it stopped after it had promoted some Workers, that is "A deploy was killed" below.
5. If the token may have leaked, revoke the old one, whatever its date. Who holds it can replace every Worker and read the whole lake.

**When it expires** is shown in the dashboard only; nothing here warns before. Write the date down where you will see it.

**Tried:** a value that is no token, on Cloudflare: the deploy stopped before it changed anything. The message is tested with
Cloudflare's codes for an expired and a revoked token (`test/cf.test.mjs`). Replacing the token was not tried; the names of the secret and the
variable are those the workflows and `lib/cf.mjs` read.

## A deploy was killed

A cancelled job, a closed laptop, a runner that died.

**What shows it.** `/healthz` has notes such as `query serves release …, and the gateway …`. `node deploy/release.mjs status` (`--stage
<name>` for a stage) lists each Worker's release, and the last release that passed its smoke test. Where nothing was deployed from this
checkout, run `node deploy/configure.mjs --ids-optional > /dev/null` first, with the same `--stage`.

**What to do.** Run the deploy again, of the same commit or a repaired one. If it fails its smoke test it puts back the last release that
passed, every Worker of it, not the mix it found (`README.md`, "What a deploy goes back to"). To go back at once: the workflow Deploy with
`rollback_to` set to the full commit of a release whose deploy succeeded.

The workflow reads the trailers `Migration:` and `Drops:` since the oldest release that a Worker still serves, so what was acknowledged for
the deploy that was stopped counts again. From a shell, set `VIZ_ACK_MIGRATIONS` again. Should the run be refused (exit 3), it names what
is missing: give it in the input `acknowledge_migrations`.

If the run ends with `SMOKE_KEY was refused before this deploy and after it`, either the key is at fault or both releases are: nothing was put back and
nothing recorded. Set a key that works and run the deploy again, or put the last good release back with the command in the summary.

If the plan says `NO AUTOMATIC ROLLBACK`, it says why; the usual reasons are a migration, or that no release has passed here yet.

**Tried** on a stage: a deploy killed after three of seven Workers were promoted, one of them broken. `/healthz` and `release.mjs status` named the mix. The same command
again found the broken checks before it uploaded, failed the same two after it, and put all seven Workers of the last good release back, which then passed (298 s in all).
`rollback_to` and the trailers were tried in tests only (`test/good.test.mjs`).

## Data is no longer stored: the flush queue is stuck

**What shows it.** Messages wait in `viz-flush`. Dashboards become slow within minutes, since every query then reads all that waits in the
buffers; after that senders get `503 ingest buffer is full; nothing was stored; retry the whole request`. How long that takes depends on the load. Measured
on a stage at 1 MB/s of log lines and 50,000 series every 15 s: log lines were refused after 69 s, metrics after about 3 minutes.
`/healthz` stays healthy.

**What to do**, in this order. Nothing acknowledged is lost meanwhile: it waits in the shards. What is refused is lost once its sender gives up.

1. `npx wrangler queues info viz-flush` names the queue's consumer; it must be `viz-ingest`. If there is none, deploy the release that
   serves again: a deploy sets the consumers.
2. Delivery may be paused (the dashboard, the queue's settings). `npx wrangler queues resume-delivery viz-flush` resumes it.
3. If viz-ingest throws, `npx wrangler tail viz-ingest --status error` shows it. If that began with a deploy, roll back
   ("Rollback" in `README.md`). If not, look at Cloudflare's status page for Queues, R2 and Durable Objects.
4. If the repair is a release, deploy it as always. A backlog can take longer to drain than the smoke test waits. A deploy with
   `SMOKE_KEY` asks beforehand what works, and does not go back to the release that serves for a check it had failed then: it ends with exit 1, the
   repair stays, and its summary says so. **Where something else may fail too, or for a second repair after a first that did not pass, start the workflow Deploy by hand with
   `no_automatic_rollback`** (from a shell `VIZ_NO_ROLLBACK=1`): the smoke test then only reports.
5. Afterwards the backlog drains by itself. What became a dead letter meanwhile is taken up by the next hourly run.
6. A release that stayed that way is not known as good. Until a deploy passes, the next one that fails, also one that a push to `main` starts, puts
   the last good release back. Merge nothing until what failed works, or start the workflow by hand with `no_automatic_rollback`. Once the backlog
   is gone, run the workflow Deploy again: it deploys what `main` holds then, and records it when it passes.

**Tried** on a stage: a paused queue (`e2e/ops/stuck-flush.mjs`; writes were taken again 9 to 50 s after it went on, everything acknowledged
was there once) and a consumer that throws for ten minutes (files were written 22 s after the repair, nothing lost). The queue was resumed through
Cloudflare's API there. Another time with the commands of 1 and 2: the smoke test failed on `storage` while delivery was paused, and passed 27 s after it was resumed. What the deploy does (4 and 6) was tried in tests only.

## Dead letters

**What shows it.** Objects under `cell-0/dead-letters/` in the bucket, by queue. A message is written there when its last delivery failed
(after 8 retries for the flush queue, 5 for maintenance), or at once when it is not one viz can read.

**What to do.**

1. Read the newest: `npx wrangler r2 object get "viz-lake/<key>" --remote --file letter.json`. Each entry of `letters` has the queue, the
   reason, when, and the message, which names a tenant and a shard and holds no samples.
2. Find why it failed: the entry above, or "Storage needs repair" below.
3. **Do not send the message again.** It only says "there is something to do here": the data is still in the shard, and the hourly run
   asks for the work again. If new letters for the same tenant or shard come every hour, the cause is still there.
4. The objects are never deleted by viz. Delete them when you have read them.

**Tried** on a stage: a consumer that throws left seven such objects, and the work was done after the repair without them. An object was read and deleted with `wrangler` there.

## No rule is evaluated

**What shows it.** Every monitor's "Evaluated … ago" grows past six minutes, and so does `watchdog.lastEvaluationMs`. No alert is sent. A
tenant can learn it from outside: the ruler's watchdog is an alert that always fires, and a service that receives it can raise the
alarm when it stops coming (`ruler/README.md`, "dead-man's switch").

**What to do.**

1. `/healthz`: does `ruler` answer, and is anything `missing`? `npx wrangler tail viz-ruler --status error` shows a failing alarm.
2. If it began with a deploy, roll back.
3. **Then wait up to a quarter of an hour.** A ruler that did nothing set no timers either, and the release before does not start them. viz-ruler
   looks every 15 minutes (at :00, :15, :30, :45) for objects that have rules and no timer and starts them again (`ensureArmed` in `ruler/src/registry.ts`).
   Until then the smoke test says `no rule is evaluated`, also of the release that was put back. A release that repairs the ruler therefore fails
   `rules` at first. Where the release that served had passed its own smoke test, the repair stays, without being recorded as good; elsewhere only
   `no_automatic_rollback` keeps it. Until a deploy passes, the next one that fails, also one that a push to `main` starts, puts
   the last good release back. Merge nothing until rules are evaluated, or start the workflow by hand with `no_automatic_rollback`. Then deploy again.
4. If one tenant stays still for hours, that did not help, and there is no other handle.

**Tried** on a stage: a ruler that evaluates nothing, and that it shows as said here. The repair there was the release before; the watchdog was
evaluated again at the next quarter hour, 13 minutes after the last time.

## One rule is in error

**What shows it.** The monitor's state is `error`, with the reason beside it. The others go on.

**What to do.** It is the tenant's to repair: the reason is usually a query over a limit or one that is no longer valid. If it is `a storage
component did not answer` and stays, see "Storage needs repair".

**Tried:** the state and the reason were seen on a stage.

## A tenant is over its limits

**What shows it.** Only the sender sees it: a refusal that names the limit, its value and how much is
used; for the ingest rate it is a `429` with `Retry-After`. Nothing tells the operator.

**What to do.** The tenant's limits are under Settings, General (`docs/pages/65-control.md`, "Limits"). A changed limit is in force after
about a minute. `503 ingest buffer is full` is not a limit of the tenant's: that is the stuck queue above, or more than two shards take.

**Tried** on a stage (`e2e/ops/over-limits.mjs`): a new limit was in force after 60 to 62 s.

## Some requests take a minute

**What shows it.** Only the maximum of wall time in the Worker's metrics. Percentiles do not (P99.9 was 4.3 s while single requests took 42
to 112 s), `/healthz` does not, and the logs keep one run in a hundred.

**What to do.** Note the time and the Worker, and look at Cloudflare's status page. If one query is slow every time, its response
headers `X-Viz-…` say what it read (`docs/pages/40-query.md`). There is no more to say yet: the seven requests seen on a stage were
never explained.

## A merge needs more CPU than Cloudflare allows

**What shows it.** `Exceeded CPU Limit` in viz-ingest's metrics. viz writes one line, `merge.failed`, at error level, and most such
lines are not kept.

**What to do.** Nothing at first: finished merges are kept, no data is lost, and the message is tried again with a smaller piece of work
(D113). Queries over that hour read more files until it is done. If the errors come back every hour for a day, set `"limits": {
"cpu_ms": 120000 }` in `stack/wrangler.jsonc` and deploy.

**Tried** on a stage before D113: two runs were ended, and all 33 million samples counted afterwards were there once. The higher limit
was not tried.

## Storage needs repair

viz refuses to answer where it would have to guess, so damage shows as errors and not as wrong numbers. **No deployed route or script repairs
storage**: `restartFromSqlite`, `rebuildFromLog` and the others that the components' READMEs name cannot be called from outside. What
can be done today:

| What shows it | What it is | What to do |
|---|---|---|
| `ledger <tenant>: log stuck, drain stopped: <key> exists with other bytes …; operator: repair R2 …` | something that is not the ledger's lies where it writes its next piece of log. Answers stay exact; publication and new checkpoints wait | keep a copy (`npx wrangler r2 object get "viz-lake/<key>" --remote --file copy`), then delete **that one object, the key exactly as the line gives it** (`npx wrangler r2 object delete "viz-lake/<key>" --remote`). The ledger goes on at its next try, at most a minute later |
| The same line with another reason | the log itself is damaged or incomplete | delete nothing. Keep the line and the listing of the tenant's prefix, and stop deploying until somebody has read `contracts/LEDGER-LOG.md` against it |
| A query answers 503 and names a file, for longer than a few minutes | a data file is gone from the bucket | nothing in viz brings it back. Retrying does not help. Queries for other times work. If you have a copy of the bucket, put the object back under its key |
| All metrics queries of one tenant answer 503 `a storage component did not answer; retry`, others work, and its dead letters come every hour | one batch in a buffer cannot be read | nothing can step over it today. Writes are still taken, until the buffer is full |
| `retention:<tenant> cannot be read` | the tenant's retention setting is damaged. Nothing of it is expired | save the retention again under Settings |

**Where the first two are seen.** The ledger tries again at least once a minute, as far as a tail showed it: `npx wrangler tail viz-ingest --search "log stuck"`
shows the line, mostly within a minute or two. One minute without it proves nothing: a tail of 78 s on a stage had
none. `--status error` does not show it, since the run that says it ends well. Nothing else does at first: `/healthz` and the smoke test pass, and every answer is right. But
the shards keep all that they cannot hand over, so in the end it looks like the stuck queue above.

Never delete anything else under `cell-0/` by hand, and never empty the bucket of a viz that serves.

A ledger, a publisher or a shard that lost its own storage starts again by itself: the first two from the bucket, with nothing lost; a shard without the
rows that were not yet in files (seconds to minutes of data), which nothing reports.

**Tried** on a stage: the first row, with these commands. The ledger went on 56 s after the object was deleted and wrote all that had waited. In a local lab only: the other rows but the last.

## The owner key of a tenant is lost

If another admin key of the tenant exists, sign in with it and make a new one under Settings, Keys. **If none does, there is no way back
in**: `bootstrap.mjs` refuses a tenant that has keys. Data keys go on working. Make a new tenant with another id and point the senders
at it.

After a `bootstrap.mjs` that was interrupted, look in its `--key-file` first ("One-time setup" in `README.md`). If the file is empty, run the same
command again with another file. Where that says that the tenant already has keys, the run was killed in the second between the key's making and its writing, and nobody
holds it: take another tenant id. Nothing is lost, since nobody could write to that tenant yet.

**Tried** on a stage: bootstrap on a tenant that has keys is refused; a `bootstrap.mjs` ended with `kill -9` left an empty file and a tenant that had a key, and another tenant id was the way on.

## Your own viz

What it takes to run a viz in an account of your own. It costs what Cloudflare charges for a Workers paid plan and its use (`README.md`,
"Cost").

**What is needed:** a Cloudflare account with the Workers paid plan and R2 switched on; a token with the permissions named under
"The Cloudflare token" above; Node 22; Rust 1.97.0 with the target `wasm32-unknown-unknown` (`rustup toolchain install 1.97.0 --profile
minimal --target wasm32-unknown-unknown`); git and bash.

**Without a domain**, on `workers.dev`, is a stage that you keep. From a clean checkout, with the two Cloudflare variables set:

```
deploy/deploy.sh --stage mine
node deploy/bootstrap.mjs --stage mine --tenant <a name> --key-file ./owner.key --smoke-key-file ./smoke.key
SMOKE_KEY="$(cat ./smoke.key)" deploy/deploy.sh --stage mine
```

The first makes everything and ends with a warning, since no key exists yet that could check the data. The second makes a tenant and its
owner key, which signs in to the web app. The third deploys the same again, and this time checks that data flows. The address is in
the first command's log, in the line `smoke: https://…`. If it stops with `run the same command again`, do that. A stage expires only if `VIZ_STAGE_EXPIRES_AT` was set.

**With a domain** (a production):

1. In `deploy/workers.json` set `domain` to a hostname in a zone of your account, and empty `domain_aliases`. As it stands it names the
   hostnames of the project's own deployment, whose zone your account does not have.
2. In `control/wrangler.jsonc` and `mcp/wrangler.jsonc` replace `https://viz.bitcru.sh` with yours. (The deploy sets
   `PUBLIC_URL` and `APP_URL` from `domain` itself; `CORS_ALLOW_ORIGINS` in the first file it leaves as it is.) The public documentation under `/docs`
   also names that address in its examples: `docs/README.md` says how it is built.
3. The first production release wants to have been seen on a stage first: `README.md`, "A stage before production", or the reason in
   `VIZ_APP_WITHOUT_STAGE_EVIDENCE`.
4. A first production deploy needs its Durable Object migrations acknowledged; a stage's does not. `VIZ_ACK_MIGRATIONS="viz-publisher@v1 …" deploy/deploy.sh`,
   with the names that the refusal lists.
5. Then the tenant and the smoke key as above, without `--stage`.

To take a stage away: `node deploy/resources.mjs destroy --stage mine`. It deletes the data too. It can be run again where it stopped.
(Measured on Cloudflare: 16 s for a stage with 2,949 objects.)

**Tried** on Cloudflare: the way without a domain, all three commands in this order (83 s, some seconds, 152 s). The way with a domain was never tried
from an empty account; its steps are read from the scripts.

## Reading the tables with other programs

Metrics, logs and traces stand in the bucket as Iceberg tables too: `metric_samples`, `metric_series`, `logs`, `spans` and `trace_index`,
each under `cell-0/iceberg/`. Any program that reads Iceberg can read them, for whoever holds access to the bucket. Every tenant's rows are
in the same tables, so a tenant cannot be given that access, and viz has none of its own to give (`design/DESIGN.md`, §3.3).

Make an R2 token that may only read this bucket (Cloudflare's dashboard, R2, "Manage API tokens"). In DuckDB:

```sql
INSTALL iceberg; LOAD iceberg;
CREATE SECRET viz (TYPE s3, KEY_ID '<access key id>', SECRET '<secret access key>', REGION 'auto',
  ENDPOINT '<account id>.r2.cloudflarestorage.com', URL_STYLE 'path');

-- A metric: the samples, and the labels of their series.
SELECT to_timestamp(s.ts / 1000) AS time, l.labels->>'job' AS job, s.value
FROM iceberg_scan('s3://viz-lake/cell-0/iceberg/metric_samples') s
JOIN iceberg_scan('s3://viz-lake/cell-0/iceberg/metric_series') l USING (tenant, day, metric_name, series_id)
WHERE tenant = '<tenant>' AND day = current_date AND metric_name = 'up' ORDER BY time DESC LIMIT 20;

-- Which service logged errors today.
SELECT service_name, count(*) AS errors FROM iceberg_scan('s3://viz-lake/cell-0/iceberg/logs')
WHERE tenant = '<tenant>' AND day = current_date AND severity_number >= 17 GROUP BY service_name ORDER BY errors DESC;

-- The slowest operations of the last day.
SELECT service_name, span_name, count(*) AS spans, quantile_cont(duration_nano / 1e6, 0.95) AS p95_ms
FROM iceberg_scan('s3://viz-lake/cell-0/iceberg/spans')
WHERE tenant = '<tenant>' AND start_time >= now() - INTERVAL 1 DAY GROUP BY ALL ORDER BY p95_ms DESC LIMIT 20;
```

- Name the tenant and a day or a time in every query. The files are laid out by them, and without them all of them are read.
- It has to be `TYPE s3` with the endpoint. With DuckDB's own `TYPE r2` the answer is `NoSuchBucket`, because the tables name their files
  by `s3://` addresses.
- The newest rows are missing. They reach a file within ten minutes at most, and the tables about two minutes after that.
- A row that a sender repeated can stand there twice until the files are merged (`publisher/README.md`, "What is implemented").
- The columns are described in `contracts/TRACES.md` and `contracts/LOGS.md`. `lower(hex(trace_id))` is a trace's id as viz shows it.

**Tried** on Cloudflare, 1 January 2027: DuckDB 2.0.1, from outside, on a stage's bucket with some 36,000 spans and 39,000 log records: these three, 1 to 3 s each.

## What is missing here

- An alert for any of this. The things worth asking (the age of the oldest unflushed segment, dead letters, how late the ruler
  is) are known inside the objects, and nothing can ask for them.
- A tool for the repairs above, and a way back into a tenant whose keys are lost.
- Restoring a tenant from a backup: viz makes none.
