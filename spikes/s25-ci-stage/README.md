# S25: the bootstrap's wait, and the steps of the end-to-end workflow, on a stage

**Status (2026-12-24): done, and deleted.** The stage `ci` stood from 03:01 to 03:37 UTC and again from
04:06 to 04:21 UTC, and nothing of it is left (checked after each, the second time at 04:21:09 UTC).
"Why" and "Plan" were written before the first deploy; "Results" is what came of it.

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

## Results (measured on Cloudflare, 2026-12-24, UTC)

**What was deployed**: the Workers and the web app of commit `d587441b`, with the `deploy/bootstrap.mjs` and `deploy/e2e.sh`
of this pull request as they then stood, the engines CI had built, and `e2e/` with its receiver at `28626574` of the branch
`…-e2e`. One client, in one place, drove everything.

### The steps of the workflow, one by one

| Step | When | How it went |
|---|---|---|
| `deploy/e2e.sh up --stage ci` | 03:01:37 to 03:04:15 | The deploy took 128 s and its smoke test passed; then two tenants and the receiver |
| `deploy/e2e.sh suites` | 03:08:03, for 1,335 s | 188 tests: **140 passed, 0 failed, 40 known defects** (each marked in its suite with what is wrong), **8 skipped** (five need real senders, three lower the tenant's limits) |
| `deploy/e2e.sh down --stage ci` | 03:36:11 to 03:37:59 | Exit 0: the queues' consumers, the Workers, the queues, the KV namespaces, the bucket and the receiver are gone, and the list of what is left is empty |

### The bootstrap

- **Ten tenants made one after another**: ten times exit 0, none had to wait for a location that was behind. From the start of a
  run, the first key came after 2.9 to 6.6 s, the one-time secret was deleted after 5.2 to 9.4 s, and the run ended after 6.5
  to 10.6 s.
- **Four runs stopped by a real signal** ended by that signal, and afterwards the gateway had no one-time secret, each time:

| Signal, and when | Ended after | What was left |
|---|---|---|
| SIGINT while wrangler sets the secret | 1.7 s | nothing |
| SIGTERM just after the first request | 1.2 s | nothing |
| SIGHUP after it had waited out a 401 | at once: its work was done | the tenant and its owner key, in its file |
| SIGINT when the first key was in its file | 3.0 s | the tenant and that first key, and the log says what can be done with it |

### Where the 34 s in the bootstrap's texts come from

Not from this stage: of the fourteen runs above, one met a 401 from a location that was behind, and waited it out. They come
from another stage of the same day, before the bootstrap asked again after a 401:

- Ten tenants were made one after another. Four of the runs were refused with 401 because a location still compared with the secret of
  the run before; the longest that was seen is **at least 34 s** after the secret had been replaced, and the same runs worked 40 s later.
- Measured on purpose: the secret was replaced six times, with 200 requests over the 40 s after each. In three of the six rounds
  the previous secret was still met, for the last time 18.3 s after the change in one and up to 3.3 s in the others.

So it differs from one time to the next, 34 s is the longest seen and not a bound, and Cloudflare documents none.

### The whole run, stopped with Ctrl-C

`deploy/e2e.sh all --stage ci`, from 04:06:00: the same Workers, with `deploy/e2e.sh` and `deploy/bootstrap.mjs` as they are in this
pull request, and `e2e/` at `5c03354d`. A program sent SIGINT to the run's whole process group, which is what a terminal does.

| After the start | What happened |
|---|---|
| 888 s | 151 tests of the suites had ended (the first of them after 588 s, because node prints a file's tests when the file has ended) |
| 890.9 s | First Ctrl-C |
| 891.4 s | The deletion runs |
| 895 s, 899 s, 903 s | Ctrl-C again, three times: it goes on |
| 907.4 s | Ended, exit 130 |

Afterwards the list of what is left on Cloudflare was empty, and the directory with the tenants' keys was gone. What the deletion said
was in `destroy.log`. A run stopped so leaves no `results.json`, because the harness writes it at the end.

### Cost

**Read from Cloudflare's analytics API** (which names a deleted Worker's use only for a while, and a deleted Durable Object's not at all):

| | Used | At list price |
|---|---|---|
| Second run, 04:05 to 04:25, its eight Workers: the deploy, two bootstraps, five minutes of the suites | 10,522 requests, 17.1 s of CPU time | US$0.004 |
| First run, 02:55 to 03:45, its bucket: the deploy, sixteen bootstraps, all suites | 231 PUT, 21 LIST, 342 GET and HEAD (100 MB read), 225 DELETE | US$0.001 |

**Modelled**: a whole run costs **US$0.02 to 0.08**. All suites take four times as long as the part measured above, so at most four
times its requests (US$0.004 to 0.02). The rest is Durable Object time, which could not be read: four to twelve objects awake for the
40 minutes the stage stands (US$0.015 to 0.045), and their requests and rows (under US$0.02). Reading the usage of a stage while it
still stands, half an hour after its suites have ended, would settle it.
