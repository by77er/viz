# Operations: deploying, upgrading, rolling back, watching and loading a viz

Reviewed on 2026-12-24. "The new release" is `main` at c98a86f, what production runs. "The older release" is bb3eb03,
the merge of pull request #24 (2026-12-05). "My stage" is a deployment made for this review alone
(`spikes/s23-platform-review/README.md`: what it was, what it cost, how it was deleted); "the shared stage" is the one
the other areas used. Times are UTC. Every number was measured on Cloudflare unless it says otherwise.

## Verdict

viz keeps its promise about data: through upgrades, rollbacks, a deploy killed half way, a flush consumer that threw for
ten minutes and a small company's load with and without a stop in it, no acknowledged write was lost or counted twice, and
none of 35,000 answers that I checked was wrong. What surrounds the data is weaker: a deploy passes its own checks with
most of the product broken, nobody is told when flushing or alerting has stopped, and no page says what to do then. And at
that company's rate logs and traces can be stored but not searched, because a query over more than about a minute of them
is refused.

## Matrix

OPS-01 to OPS-12 and OPS-39 are tests of that name in `e2e/suites/ops.e2e.mjs`. The rest need the Cloudflare account, or
somebody who deploys meanwhile; the scripts are in `e2e/ops/`, each says at its top how to run it.

| Id | What a user can do | Result | Evidence |
|---|---|---|---|
| **See it from outside** | | | |
| OPS-01 | See without a key whether a viz is up, and which part is not | works, with a caveat | Test. A part that lacks a binding is named; one that throws on its work looks healthy |
| OPS-02 | See which release serves | works, with a caveat | Test. It is the gateway's release |
| OPS-03 | See that a deploy stopped half way | works | Test, since the repair of OPS-F6. With the account: `deploy/release.mjs status` |
| OPS-04 | See that the publisher is down | works, with a caveat | Test, since the repair of OPS-F6: that it answers, not that it publishes |
| OPS-05 | Be sure that nobody else can make a tenant | works | Test: without the operator's one-time secret the route is the ordinary 404 |
| OPS-06 | Be sure that only the gateway is public | works | Test: no other Worker answers on workers.dev |
| OPS-07 | Read a sample, a log line and a trace back within a minute | works | Test: 1.1 to 1.5 s for all three |
| OPS-08 | Rely on rules being evaluated on time | works | Test. By hand: a rule every 10 s left 216 of 216 samples in 36 minutes, an upgrade included |
| OPS-09 | Have an alert that always fires, to notice when alerting stops | works, with a caveat | Test. No page a user reads says that it exists; the time shown may be minutes old (OPS-F17) |
| OPS-10 | See that a rule cannot be evaluated, and why | works | Test: in the rules API and in the list of monitors |
| OPS-11 | Use the control API and the agents' endpoint with a key | works | Test |
| OPS-12 | Send a refused or unanswered write again | works | Test: a refusal stores nothing; one body sent five times at once counts once |
| **Upgrade and roll back** | | | |
| OPS-13 | Upgrade while senders and dashboards go on | works | `traffic.mjs`. Older to new, three times, 119 to 135 s: every write acknowledged, after 0.5 s at worst, and stored once; every answer exact. 512 of the first run's 17,542 reads were refused for their size (OPS-F5), with or without a deploy going on |
| OPS-14 | Roll back while they go on | works | Twice, 37 s: the same. An additive migration of the ruler's storage lies between the two releases |
| OPS-15 | Survive a deploy that dies half way | works | Killed after three of seven Workers: 44 s on a mix of both releases, nothing lost, nothing wrong |
| OPS-16 | Run the killed deploy again | works | It finishes. One read in 1,250 was refused, with 503 and `Retry-After: 1` |
| OPS-17 | After that, go back to the release before | broken | OPS-F4 |
| OPS-18 | Have rules evaluated through all of it | works, with a caveat | One pause of 50 s in five changes of version. After a ruler lost its timer, a cron started it again within 3 minutes (every 15 at most) |
| OPS-19 | Be stopped before a release that is broken | works, with a caveat | OPS-F1 |
| **Begin** | | | |
| OPS-20 | Put up a stage from a clean checkout | works, with a caveat | From a clean clone, as `e2e/README.md` gives it: refused after 75 s, up 149 s after the migrations were acknowledged. The suite passes on it, OPS-02 only since the test accepts the release name of a deploy made by hand. What nobody is told: OPS-F8. That it often stops half way: OPS-F11 |
| OPS-21 | Put up a production of one's own | not implemented | No page describes it: OPS-F8 |
| OPS-22 | Make the first tenant | works | `bootstrap.mjs`: 8 to 11 s, keys into files of mode 0600. The three commands of "One-time setup" are right |
| OPS-23 | Make a second tenant right after | works, with a caveat | Ten of ten on my stage, six of ten on the shared one: OPS-F7 |
| OPS-24 | Interrupt a bootstrap and run it again | works, with a caveat | OPS-F9 |
| OPS-25 | Be stopped when an argument is wrong or the tenant exists | works, with a caveat | Seven mistakes (no tenant, a bad name, a misspelled option, a stage never configured, a key file that exists, one file named twice, a folder that does not): each refused with a clear message, nothing done. For a tenant made seconds before, a 401 in place of the explanation |
| OPS-26 | Destroy a stage and have nothing left | works, with a caveat | `resources.mjs destroy --stage ops`: nothing named `viz-ops-` is left among Workers, buckets, KV namespaces, queues, Durable Object namespaces and domains, and nothing that was there before is gone. It took 17 minutes: OPS-F16 |
| OPS-27 | Not destroy production by mistake | works | Every way I found to name it is refused with exit 1 before the account is asked. Tried without credentials |
| **Know that something is wrong, and what to do** | | | |
| OPS-28 | Notice that flushing is stuck | broken | OPS-F2, OPS-F3 |
| OPS-29 | Notice dead letters | broken | OPS-F2 |
| OPS-30 | Notice that the ruler has stopped | works, with a caveat | The Monitors page says "Evaluated 15 min ago", in ordinary text. OPS-F2 |
| OPS-31 | Understand that the Cloudflare token no longer works | works, with a caveat | Tried with one that is not valid: the deploy stops before it changes anything (OPS-F10). A running viz does not need the token |
| OPS-32 | Understand that a tenant is over its limits | works | The sender reads which limit, how much of it is used, on how many shards; 429 has `Retry-After`. A new limit was in force after 60 to 62 s. `over-limits.mjs` |
| OPS-33 | Lose nothing while flushing is stuck, and go on after the repair | works | Ten minutes with a consumer that throws, under traffic: 4,553 writes stored once, 8,822 answers exact; the files were written 22 s after the repair, with no further help. Five minutes without flushing under the load of OPS-35: 41,000 refusals, every request taken in the end, everything stored once |
| OPS-34 | Get back into a tenant whose owner key is lost, or restore a tenant from a backup | not implemented | `deploy/README.md`, "Known risks", says the first; no page mentions the second |
| **Carry a small company's load** | | | |
| OPS-35 | Send 50,000 series every 15 s, 1 MB/s of logs and 200 spans/s | works | `load/driver.mjs`, 15 minutes, 24 senders inside Cloudflare: 14,400 requests, none refused; 3,000,000 samples, 4,500,000 lines and 180,000 spans, each stored once. Acknowledged after (p50 / p99) 138 / 378 ms for metrics, 65 / 194 for logs, 56 / 97 for traces |
| OPS-36 | Keep metric dashboards open meanwhile | works, with a caveat | Five people, twelve panels each, every 15 s. 2,400 metric panels: 1.3 s (p50), 3.2 s (p99); a page 2.2 s. Four panels ran into the limit of 30 s, all within six seconds: one part of a query took 37 s, and I did not find out why. One more was refused (OPS-F14) |
| OPS-37 | Look at logs and traces at that rate | broken | 1,095 of 1,200 log and trace panels refused. OPS-F5 |
| OPS-38 | Know what it costs | works, with a caveat | US$0.74 an hour at list prices for that load, read from analytics; more than half is for rows written, which go by the number of requests and not by their size. No page tells a user (`deploy/README.md`, "Cost", is about an idle one) |
| OPS-40 | Send the last hour again after an outage, at once | works, with a caveat | `catch-up.mjs`: 11 million samples of 50,000 series taken in 20 s, 22 million of 100,000 series in 43 s, all there once. What it means for the operator: OPS-F18 |
| OPS-39 | See from an answer how long its query computed | broken | `todo` test, OPS-F13 |

## Findings

### OPS-F1 (major): a release that stores nothing, or answers nothing for logs and traces, passes every check of the deploy

- **Reproduce.** `node e2e/ops/smoke-breakages.mjs --stage <s> --tree <throwaway checkout> --smoke-key-file <f> --out
  <dir>`. It breaks one thing at a time, asks `configure` and `release.mjs plan` about it, deploys it, and runs the
  smoke test without a key, as production's deploys run it, and with one. (The white page is a `throw` at the top of
  `app/src/main.tsx`, released by hand.)

  | What was broken | Without a key | With a key | What a user got meanwhile |
  |---|---|---|---|
  | viz-ingest has no flush queue; has no R2 bucket; nothing consumes the queue; no hourly cron; the consumer throws | passes | passes | nothing yet: writes are refused once the buffers are full (OPS-F3) |
  | every push of logs and traces answers 500 | passes | passes | that |
  | viz-query has no R2 bucket | passes | passes | 503 for a trace search |
  | every log and trace query answers 500 | passes | passes | that |
  | every route of the control API answers 500 | passes | passes | no sign-in, keys, settings or dashboards |
  | the ruler evaluates nothing; the publisher publishes nothing | passes | passes | no alert; no Iceberg table |
  | every MCP tool call fails | passes | passes | that |
  | viz-control has another OAuth key | passes | passes | registered agents are unknown (400) |
  | the web app throws before it draws anything (a whole release, through `deploy.sh`) | passes | passes | a white page, seen in Chromium |
  | viz-query has no ledger | passes | caught | 500 for logs, traces and older metrics |
  | every PromQL query answers "success" and nothing | passes | caught | empty panels |
  | viz-gateway has no binding to viz-mcp, or to viz-ruler | caught | caught | |
  | the web app's sources changed after its build | caught by `configure` | | |

- **What should happen.** `design/VERIFICATION.md:63` asks for this, "always": "A canary tenant writes known data and
  reads it back continuously". It is not built.
- **Production has no key.** The log of its latest deploy (run 48490843292, 2026-12-10) says "SMOKE_KEY not set; the
  write-and-read check was skipped", so the first column applies there. `deploy/README.md:1401` calls the key optional.
- **What stops most of them before.** Production's workflow runs CI first, and CI has a test that fails for each of the
  sixteen faults of this kind that I tried: eight in a configuration file (the tests of `deploy/`), eight in code (their
  component's suite). What is left is whatever shows only on Cloudflare, a secret, and everybody who runs `deploy.sh` by
  hand, which runs no test. The first trial on Cloudflare met such a fault: queue names in the code that no stage has, so
  nothing would have reached R2 (`deploy/README.md`, "Needed changes in components"). Every check in the table would have
  passed it.
- **Cause.** Without a key the smoke test asks `/healthz` (OPS-F6) and the web app's files; with one it also writes one
  sample and reads it back from the shard's buffer (`deploy/smoke.mjs`). `plan` does not compare a Worker's bindings,
  crons and consumers with those of the version it replaces.
- **Fix.** (1) Set `SMOKE_KEY` in production, and let a deploy without it say so in its result and not in a line of its
  log: minutes, and the owner's to do. (2) Write and read a log line and a trace, call `whoami` and one MCP tool, look at
  the age of the watchdog's last evaluation: small, `e2e/suites/ops.e2e.mjs` has each. (3) Let `plan` list what a Worker
  loses: small. (4) Wait for one flush to reach R2: medium, it needs something to ask.
- **Largely done (D120), and open until production has the key.** With `SMOKE_KEY` the smoke test now writes and reads all three signals, waits
  for log lines to come back from a file in R2, and asks control, one MCP tool and the rules; the start page is opened in a browser when it is built;
  `plan` refuses a release that takes a binding, cron or consumer away. Every fault of the table but two is caught, by the smoke test
  or by `plan`: tried against a small viz broken in that way, not on Cloudflare yet. The two that still pass are the publisher that publishes nothing and another OAuth key. Without the key a deploy
  still passes, and its summary now warns of what nobody checked.

### OPS-F2 (major): nothing tells an operator that something is wrong, and no page says what to do

- **Reproduce.** `stuck-flush.mjs`, `over-limits.mjs`, and the two faults of `smoke-breakages.mjs` named
  `ingest-flush-throws` and `ruler-asleep`, left in for ten minutes. What showed each:

  | Trouble | In viz | At Cloudflare | What the documentation says to do |
  |---|---|---|---|
  | Flushing is stuck: the queue delivers nothing | nothing that says so. Dashboards get ten times slower within four minutes, then senders get 429 (OPS-F3); `/healthz` healthy | the queue's backlog, about 3 minutes late | nothing |
  | Dead letters: the flush consumer throws | nothing. `/healthz` healthy, every query right | 72 exceptions in viz-ingest's metrics, one of them kept in its logs; 7 objects under `dead-letters/` in R2 | nothing: "Alerting on dead letters" is under "not implemented" (`stack/README.md:337`) |
  | The ruler evaluates nothing | the Monitors page says "Evaluated 15 min ago", in ordinary text beside "1 firing"; `watchdog.lastEvaluationMs` of `/api/v1/monitors` stands still; `/healthz` healthy | nothing | nothing; no user page mentions the watchdog |
  | One rule cannot be evaluated | state `error` with the reason, in the rules API and the list of monitors | | |
  | The Cloudflare token no longer works | nothing: a running viz does not need it | the next deploy stops (OPS-F10) | nothing |
  | A tenant is over its limits | the sender reads exactly which one; the operator reads nothing | | the limits: `docs/pages/65-control.md`, `70-errors-and-limits.md` |
  | A request takes a minute. Seven did on the shared stage from 02:06 to 03:07: one to viz-control 42 s, six to viz-ruler 23 to 112 s | nothing; `/healthz` answers in milliseconds, the gateway sets no time limit | six are successes with HTTP 200, one was given up by its client. None is in the logs kept, and P99.9 of the two Workers' time is 4.3 and 0.7 s: only the maximum shows it, which the analytics API gives | nothing |
  | A merge needs more CPU than Cloudflare allows (OPS-F18) | nothing | an error more in viz-ingest's metrics once it is killed, no log of it. Before that only the maximum shows it: P99.9 was 2.1 s where the longest run used 16.9 | nothing |

- **What should happen.** `design/VERIFICATION.md:63`: "viz monitors itself from a separate tenant", always.
  `design/SELF-MONITORING.md` calls itself a proposal of which nothing is built.
- **Procedures that exist**, all in `deploy/README.md`: rolling back, a deploy that fails, one-time setup, making a tenant,
  rotating the OAuth key, switching logs and traces off, a first release over an old production.
- **Procedures that are missing**: every "nothing" above; a deploy that was killed (OPS-F4); storage that needs repair
  (STO-F4 in `storage.md`); a queue that grows; replacing the Cloudflare token; who looks, at what, how often.
- **Fix.** (1) One page, "Running viz", with a row per trouble: what shows it, what to do. A day. (2) What the objects
  already know, where a check can ask for it: age of the oldest unflushed segment, how full the fullest buffer is, dead
  letters, how late the ruler and the publisher are. Medium; STO-F5 asks for the same. (3) Until then
  `node e2e/ops/operator-view.mjs --stage <s>` gathers what Cloudflare knows.
- **The page is there (D120): `deploy/RUNNING.md`**, an entry for each trouble of the table, with what of it was tried. Points (2) and an alert are not
  done: somebody has to look.

### OPS-F3 (major): when flushing stops, logs are refused after a minute and metrics after three

- **Reproduce.** `node e2e/ops/stuck-flush.mjs --stage <s> --url-file <f> --key-file <f>`. It pauses the delivery of the
  stage's flush queue and pushes log lines until viz refuses them. For metrics, pause the queue the same way under
  `load/driver.mjs run --logs 0 --traces 0`; for all three signals, `ingest-cpu.mjs` pauses it beside a load.
- **Happens.** `429 ingest buffer is full; retry the whole request`, so long after the queue stopped:

  | What is sent | First refusal |
  |---|---|
  | Log lines at 5 MB/s | 13 s, with 48 MB taken |
  | The load of OPS-35: 1 MB/s of lines, 50,000 series every 15 s, 200 spans/s | lines 69 s, metrics 2 min 54 s, spans none in five minutes |
  | The metrics of that load alone | 3 min 26 s |

  Dashboards go first, since every query reads all that is not flushed. With metrics alone a panel that took 1.3 s took
  4 s in the third minute and 14 to 23 s in the fourth to sixth. With all three signals, a third of the panels that viz had
  answered until then (41 of 128 in two minutes) were refused from 3 min 35 s on, with 503 "a storage component did not
  answer; retry" ("Durable Object is overloaded"), until the queue went on. viz lost nothing: the last refusals came 9 to
  50 s after the queue went on, and all that was acknowledged was there once (5.1 million samples, 8.6 million lines,
  180,000 spans), and nothing that was refused.
- **What should happen.** Refusing is right, and documented (`docs/pages/30-ingest.md`). But senders keep minutes, not
  hours. Mine give up after five, and lost 292 requests of 1,560; Prometheus set up as the page shows keeps nothing after a
  429 (ING-F5 in `ingest.md`). So somebody has to know within a minute or two, and today the sender is the first to know.
- **Cause.** A shard holds 64 MiB for one tenant, and a line of 160 bytes takes 223 of them. A tenant has two shards.
- **Fix.** The second point of OPS-F2 first. A larger buffer only moves the minute.
- **Decided** (D113, point 15): the buffer stays as it is. Still open: that somebody is told within a minute or two (OPS-F2).

### OPS-F4 (major): when a deploy was killed and is run again, the automatic rollback puts the broken release back

- **Reproduce.** Release a viz-query that answers every PromQL query with nothing. Kill `deploy.sh` once that Worker is
  promoted, as a cancelled job or a runner that dies does. Run the same deploy again, with `SMOKE_KEY`.
- **Happens.** The smoke test notices (`FAILED at read`), and `deploy.sh` starts its "automatic rollback to the previous
  release". It logs `rollback to broken-query-1 (smoke test of broken-query-1 failed)` and restores the broken viz-query:
  ten queries of ten were still empty. The summary says "rollback: previous release restored". The line after it, "after
  rollback: NOT healthy", is about the name of the gateway's release, not about the queries. Users had empty answers for
  about ten minutes, until I deployed `main` again.
- **The same by hand.** After an upgrade from bb3eb03 to c98a86f was killed at the third Worker and run again,
  `release.mjs rollback --record deploy/generated/stage-<s>/previous.json` exits 0, says "viz rollback: c98a86f", and
  leaves three Workers of c98a86f under four of bb3eb03. That mix served right for as long as I watched it (OPS-15).
- **What should happen.** `deploy/README.md`, "When a deploy fails", promises "the previous release, restored automatically"
  after a failed smoke test. It has no row for a deploy that was killed.
- **Cause.** Every run writes `previous.json` from what serves when it starts (`deploy/release.mjs:743`), here the mix, and
  names it after viz-ingest's release alone (`:620`). In production the record of the last good run is kept for 90
  days as an artifact of that run, and `rollback_to` uses it. The automatic rollback does not.
- **Fix, small.** When the Workers that serve are not all of one release, say so before anything is uploaded, and roll
  back to the record of the last whole release. Add the row to the table.
- **Repaired (D120):** a deploy that passes its smoke test records its versions in the deployment's bucket, and one that fails goes back to
  those, every Worker, whatever served when it began (`deploy/lib/good.mjs`; `deploy/test/good.test.mjs` stops a deploy at each point). Measured
  against a played account, not on Cloudflare.

### OPS-F5 (major): at a small company's rate, logs and traces can be looked at for seconds, not hours

`query.md` has the defect and its cause (QRY-F2). This is what it means at the load of OPS-35, 1 MB/s of lines (5,000 a
second, from ten services) and 200 spans a second.

- **Reproduce.** `node e2e/ops/load/driver.mjs` with `up`, `run` and `collect`; its viewers ask for such panels over the
  last 5 or 15 minutes. By hand, while it ran:

  | Question | Longest window answered | Refused at |
  |---|---|---|
  | The newest 100 lines of one service | 50 s | 70 s |
  | The newest 100 lines of all ten | 5 s | 8 s |
  | Failed traces of all services | 60 s | 90 s |
  | `sum by (level) (count_over_time({service_name="…"} \|= "…" [5m]))`, the example of `docs/pages/40-query.md` | | 5 min |

- **Happens.** Of 1,200 log and trace panels 1,095 were refused; 75 s after the load began, all of them. Each refusal is a
  clear 422 that names the limit; none was a wrong answer.
- **What should happen.** An answer. "What are the errors of the last hour" is the question logs are kept for. D62 records
  the limit as accepted for now. At this size it leaves a company with logs and traces that it stores and cannot search.
- **Fix.** As in QRY-F2: read newest first and stop at `limit` (medium), and split counts by file (large). Until then say on
  the query page up to which rate the two signals can be searched.

### OPS-F11 (major): a first deployment often stops half way on an answer of Cloudflare's, and the advice printed is wrong

- **Reproduce.** `deploy/deploy.sh --stage <new name>` with the acknowledgements it asks for. Mine stopped at the third
  Worker after 54 s: `viz-ops-control … This Worker does not exist on your account. [code: 10007]`, exit 1.
- **How often.** In three of the five first deployments on record: this one, Trial 2 (`deploy/README.md`), and S10,
  where it came four times in one release (`spikes/s10-signals-trial/README.md`). The shared stage's and my second one
  went through.
- **What it says.** "A Durable Object migration has been applied, so nothing is rolled back … Fix forward: push a commit
  that repairs the release". No commit repairs it. The same command again does, in 98 s.
- **Cause.** `wrangler deploy` of a Worker that does not exist yet reads it back before Cloudflare's API knows it.
  `deploy/README.md:2928` says that "`release.mjs` could retry". Pull request #34 gave promotion such a retry, for a
  neighbouring answer (100146); this one has none.
- **Fix, small.** Retry `wrangler deploy` on 10007 within the same budget, and print "run it again" where that is the
  remedy.
- **Repaired (D120):** `wrangler deploy` of a Worker that did not exist when the run began is tried again on 10007, within 60 s; past that the deploy
  says to run the same command again. Tested with a wrangler that gives this answer, not on Cloudflare.

### OPS-F7 (major): making a second tenant right after a first can fail with 401, and works a minute later

- **Reproduce.** `node deploy/bootstrap.mjs --stage <s> --tenant a …`, then the same for `b`, `c` and so on without a
  pause. It is a matter of luck. On the shared stage four of ten failed with `bootstrap failed: 401 {"error":"invalid
  bootstrap token"}`; tried again after 18 s it failed once more, after 61 s it worked. On my stage ten of ten worked, 8 to
  11 s each, but the same 401 came for a tenant made a few seconds before, where a 409 and an explanation were due, and
  after an interrupted run.
- **What should happen.** "One-time setup" gives one command per tenant and says nothing about waiting. The message says
  that the operator's token is wrong, and it is not.
- **Repaired in #37:** a 401 of the gateway's own is asked again for up to 90 s, as a 404 is, and the log says why it waits.

### OPS-F8 (major): somebody who wants a viz of their own finds no way described

- **Reproduce.** Take a clean clone and an account of your own, and follow `deploy/README.md`. What is missing, wrong or out
  of order, in the order I met it:
  1. Nothing says where to begin. The front page describes `deploy/` as "How a push to `main` becomes a deployment at
     `viz.bitcru.sh`", and "One-time setup (the owner)" is about that one deployment. The shortest way, one line for a
     stage, is in `e2e/README.md`.
  2. No page lists what is needed. Without Rust the first command ends in `engine/wasm-query/build.sh: line 9: cargo:
     command not found`. The versions (Rust 1.97.0 with the wasm target, Node 22) are only in the workflows. What the
     Cloudflare token must be allowed to do is in step 1 of the owner's setup.
  3. That line, `deploy/deploy.sh --stage <name>`, stops after 75 s with "REFUSED" and exit 3: a first deployment needs five
     Durable Object migrations acknowledged. The message asks for "a commit trailer or dispatch input", which nobody at a
     shell has. What works, `VIZ_ACK_MIGRATIONS="viz-publisher@v1 …"`, is said only in a comment at the top of `deploy.sh`.
  4. With it the stage was up after two and a half minutes. The time before, the same command had stopped half way
     (OPS-F11).
  5. The first tenant works as step 3 of "One-time setup" gives it, once `--stage <name>` is added to both commands.
  6. For a production, `deploy/workers.json` attaches `viz.bitcru.sh` and `vis.bitcru.sh`, and `control/wrangler.jsonc` and
     `mcp/wrangler.jsonc` name the first as the public address. No page says to change them. The first release is also
     refused until a stage's evidence for the web app is committed. (Tried with `release.mjs plan` over a pretend account
     that is empty, not on Cloudflare.)
- **What should happen.** The project is Apache-2.0 and calls itself a platform for Cloudflare; its README should get a
  reader to a running one. It is major because the page, followed to the letter, aims at the owner's domain.
- **Fix.** One page, "Your own viz": what is needed, one command, what to change for a domain. Half a day. Let `deploy.sh
  --stage` acknowledge the migrations of a stage that does not exist yet: small.
- **Repaired (D120):** `deploy/RUNNING.md`, "Your own viz", linked from the front page: what is needed, the commands for one on `workers.dev`, what to change
  for a domain. A stage's first deployment no longer asks for its migrations. The way with a domain was read from the scripts and not tried.

### OPS-F6 (minor): `/healthz` says "healthy" of a viz that stores nothing, answers nothing, or is half upgraded

- **Reproduce.** The broken Workers of OPS-F1: for 15 of the 17 that were deployed `/healthz` said `healthy`. After a deploy
  killed at the third Worker it named the old release; during an upgrade it named the new and the old one in turn for
  about ten seconds.
- **What should happen.** No page promises more than "answers". But it is the only thing that a monitor outside can ask.
- **Cause.** Five backends are asked for a route that answers a constant (`edge/src/index.ts:317`,
  `query/src/index.ts:509`), viz-publisher is not asked, and the release is the gateway's own
  (`deploy/gateway/src/index.ts:276`).
- **Fix, small.** Every backend answers with its release and the bindings it finds; ask the publisher too. Two `todo`
  tests wait for it: OPS-03 and OPS-04.
- **Repaired (D120):** each Worker answers with its release and the bindings it found, the publisher is asked too, and a mix of releases is named in `notes`
  (`contracts/health.ts`). What a binding cannot show, a queue without its consumer or a handler that throws, `/healthz` still does not say.

### OPS-F9 (minor): after an interrupted bootstrap the same command refuses to run, over a file it left empty

- **Reproduce.** Ctrl-C within the first seconds of `bootstrap.mjs --key-file a.key --smoke-key-file b.key`, then the same
  command: `--key-file a.key exists; it may hold a key from an earlier run. Move it away or name another path.` The file
  has 0 bytes. With other paths it works. Interrupted later, the file does hold the tenant's only key, and the message is
  right.
- **Two at the same time** both fail, one with a 404 after 97 s and one with `wrangler secret put exited 1`. Nothing says
  that only one may run. Both can be run again.
- **Repaired in #37:** a file to which no key was written is removed at the end, also after Ctrl-C, and the message about a 401 or
  404 that lasts names another run as a cause.
- **And since D120** a bootstrap that finds another's one-time secret waits for its turn, and a key file that is empty is said to be empty.

### OPS-F19 (minor), repaired in #37: a stopped bootstrap left its one-time secret set

Held back until the repair was on `main` (`c3e1f734`, 2026-12-24).

- **What happened.** `deploy/README.md` said that the secret is removed "in a `finally`, whatever happened before". Ctrl-C or a closed terminal
  ends Node without it, so `VIZ_BOOTSTRAP` stayed on the gateway and its route stayed open until the secret's own end, ten minutes later. Left behind when I
  stopped the run with the secret just set, and when the first key had just been written; not when I stopped it earlier or later.
- **How bad.** Little by itself. The secret holds only the hash of a random token, which nobody was shown and which ends with the process.
- **Beside it:** after the secret is replaced or deleted, some locations go on accepting the previous one for a while: in 3 of 6 rounds of 200 requests, up to
  18.3 s after the change (34 s in the lead's own runs). What makes the token good for one key is that the tenant has one afterwards (409), which
  held in every case. The README says so now.
- **Repair.** The script listens for the three signals, lets a request under way finish, deletes the secret and says what exists.

### OPS-F20 (minor), repaired in #47: one tenant's merges could end the maintenance run that others share

Held back until the repair was in production (`770dde41`, 2026-12-31, 18:12 UTC). It is the other half of OPS-F18.

- **What happened.** A sample whose value never changes takes 0.4 to 0.9 bytes in a merged file, and merges were priced by size. 33 million such samples (150,000 series over
  55 minutes, within the default limits), sent in a minute and a half, led to two runs ended at 32.0 and 30.0 s of CPU, beside runs of 18.7, 29.8 and 30.4 s.
- **Whom else it reached.** One run takes up to 20 messages, of any tenants, one after the other. When it was ended, the tenants after the heavy one got nothing done until
  their messages came again, and each delivery spent one of five retries. Read in `consumeMaintBatch`, not tried with two tenants. Merges and expiry were late; nothing was lost.
- **Repair.** Merges are priced by what is in the files. Every tenant's expiry and deletion come before anybody's merges. A batch that comes back does one smaller merge and sends what is due
  for the others on as messages of their own (D113 points 5 to 7). Not run again with this load.

### OPS-F10 (minor): when Cloudflare refuses the token, the deploy stops at a number, and no page says what to do

- **Reproduce.** `CLOUDFLARE_API_TOKEN=<not a token> node deploy/resources.mjs ensure --stage <s>`: `resources: Cloudflare
  API 400 on /r2/buckets?per_page=1000: 9106 Authentication failed (status: 400)`, exit 1. Nothing is changed, which is
  right. I tried a token that is wrong, not one that has expired.
- **What should happen.** The variable and the remedy in the message; a row in "When a deploy fails"; how long the token
  lives and how to replace it in "One-time setup".
- **Fix, small.**
- **Repaired (D120):** the message names the variable, the secret and the page; `deploy/RUNNING.md`, "The Cloudflare token does not work any more", says how to
  replace it. Nothing warns before a token expires.

### OPS-F12 (minor): log streams without a `job` or `instance` label all go to one shard

- **Reproduce.** `stuck-flush.mjs` with and without `--instance`: with flushing stopped, the first refusal came after 60 MB
  when the streams had an `instance` label (86 MB in all), and after 48 MB when they had not.
- **Cause.** A tenant writes to two shards, chosen by `job` and `instance` alone (`edge/src/logs.ts:251`). A sender whose
  streams are labelled `service_name`, `host` and `env` fills one. It also gets half of its rate limit (ING-F6).
- **What should happen.** The page's own example labels its stream `service_name` and `level`
  (`docs/pages/30-ingest.md`), and nothing says what that costs.
- **Fix, small.** Choose by the hash of the whole stream when both labels are missing, or say on the page which labels
  spread a tenant's logs.
- **Repaired** (D116): a stream with neither label is routed by the hash of the whole stream.

### OPS-F18 (minor): merging an hour of many metrics takes more CPU than Cloudflare allows, and nobody hears of it

- **Reproduce.** `node e2e/ops/ingest-cpu.mjs --stage <s> --out <dir>` lists the CPU of every flush and merge; beside it
  run a load, or `catch-up.mjs`, which sends the last hour of many series at once. The limit is Cloudflare's default of
  30 s for one run of a Worker; no `wrangler.jsonc` sets another.

  | What | Longest run | What it did |
  |---|---|---|
  | Flushing, after five minutes without it under the load of OPS-35 | 2.4 s | 56 segments, 44 ms each |
  | Merging, that load without a stop | 7.0 s | |
  | Merging, after those five minutes | 9.8 s, priced at 14.1 | 30 MiB |
  | Merging an hour of 50,000 series every 15 s | 10.2 s, priced at 7.0 | 31 MiB, 25 million rows read |
  | Merging that hour with 200,000 series in it (44 million samples, in three batches) | 29.8 s, priced at 12.9; the next two were killed, at 32.0 and 30.0 s | 61 MiB, 47 million rows read |

- **Flushing is far from the limit. Merging metrics is not.** On the shared stage, with up to 30 million samples in it,
  single runs took 16.0 and 16.9 s. How many series it takes depends on their data.
- **What happens at the limit.** Cloudflare ends the run (`exceededResources`). Every merge it had finished is kept,
  three in this case; the queue delivers the message again at once, and the next two runs did the rest. The 33 million
  samples that I counted afterwards were all there once. So nothing is lost, and the work is not tried for ever as long
  as one merge alone fits. The largest here, 15 million rows in 12 MiB, took 14 to 21 s, reading and writing included;
  one may be a third larger. A message whose runs are killed six times becomes a dead letter, and the hourly timer asks
  again.
- **Who hears of it.** Nobody. Cloudflare's metrics count two errors, its logs kept neither run, viz has nothing (OPS-F2).
- **Cause.** Before a merge starts viz prices its CPU, and a run takes on work for 15 s. Metrics are priced by size
  alone, 200 ms a MiB; the price by rows is 0, "no measurement" (`compact/src/compact.ts:137`). A sample takes about one
  byte in these files, so the merge of 12 MiB is priced at 2.5 s.
- **Fix.** (1) Price metrics by rows as well: these runs used 0.4 to 0.63 ms per thousand, so 1 ms leaves a margin. One
  number, and its tests: small. The default limit is then enough. (2) Until that is out, and as a net after it,
  `"limits": { "cpu_ms": 120000 }` in `stack/wrangler.jsonc`; `deploy/configure.mjs` passes it on. D82 decided against a
  higher limit because the same Worker takes the public writes. What bounds those is the size of a body: the longest on
  the shared stage took 1.0 s of CPU.
- **Beside it.** The isolates of these runs stood at 100 to 133 MiB of memory, and Cloudflare's limit is 128; none was
  ended for it. And runs of one tenant overlap: after the five minutes 13 went on at once, and 29 of 170 merges were
  done twice.
- **Repaired in #47** (D113): a merge is priced by the values in its files and their bytes before compression, with factors measured on Cloudflare (S28).
  By them the largest merge above comes to about 13 s, so it is cut into smaller ones: a step takes on 8 s, a run 15. A message that comes back after a run that was ended
  does one smaller merge, and a merge that was cut off is remembered and said in one line at error level. The load of this finding was not run again, `cpu_ms` is left at Cloudflare's
  default, and most such lines are not kept, because Workers Logs has one run of viz-ingest in a hundred: telling an operator is OPS-F2.

### Smaller things

- **OPS-F13 (nit).** `X-Viz-Engine-Ms`, one of the headers that the query page gives for understanding a query, is always 0:
  in the 2,495 answers under load, and for `quantile_over_time(0.9, (sin(vector(time())) + cos(vector(time())))[11d:1s])`,
  which computes for most of a second (OPS-39). A Worker's clock stands still while it computes
  (`query/src/coordinator.ts:1196`). Take the header off the page, or fill it another way.
- **OPS-F14 (minor).** A query over more than 20,000 series is refused (`max_series`) in the first seconds of a tenant's
  data and answered from then on: the panel "error ratio" of the load, 24,000 series, 15 s after the start of both runs.
  Whether to split a query is decided from the series already in files (the comment above `seriesEstimate` in
  `query/src/coordinator.ts` says so).
- **OPS-F15 (minor).** The cost goes by requests, and no page tells the person who sets up a sender. The shards wrote 89,794
  rows for the 14,400 requests of the load; a batch takes 5 or 6 whatever its size (`design/DECISIONS.md:4274`). Rows are
  US$0.43 of the US$0.74 an hour, so a host that sends once in ten seconds costs about a tenth of one that sends every
  second.
  **Repaired** (D98): "How much at once" on the page "Send data" says so, and each printed configuration collects for ten seconds.
- **OPS-F16 (minor).** Destroying a stage takes about seven minutes for each thousand objects in its lake: 17 min 22 s
  for my 2,375, the product of three hours. They are deleted one call at a time (`deploy/resources.mjs:368`), and
  nothing says so or shows progress; spike S19 was cut off by its shell's limit this way. Delete in batches of 1,000, or
  say how far it is.
  **Repaired:** 1,000 objects go with each call (`deploy/lib/r2-batch.mjs`), and one at a time, said so, if R2 refuses. On Cloudflare, 2027-01-01: a stage with 2,949 objects
  was gone in 16 s.
  Since D120 it also says how many are left and for about how long, and goes on when it is run again.
- **OPS-F17 (nit).** The list of monitors and the rules API may say that a rule was last evaluated minutes ago when it runs
  every minute: 163 s for a rule whose newest sample was 43 s old, and up to 176 s for the watchdog. After a restart the
  ruler knows only what it wrote down in the last five minutes (`contracts/rules.ts:718-727` says so; no page a user or an
  operator reads does). Whoever watches that time has to allow six minutes.

## Not tested

- **Production**: its workflow, `rollback_to` and its custom domains. It is off limits here; I read the log of its last run.
- **A release that cannot be rolled back**, by a storage or a format version: no such release lies between the two I had.
- **A Cloudflare token that has expired.** I used one that is not valid.
- **Two deploys of one stage at the same time.** The workflow excludes it for production; nothing does for `deploy.sh`.
- **The web app that throws, against the app's own tests.** The other faults in code were tried against theirs.
- **Load for longer than 15 minutes, or from more than one tenant at once**, and logs from one very busy host.
- **Rotating the OAuth key**: spike S9 did.
- **Damage to storage**: `storage.md`.
- **What a merge over a closed day needs**: a day closes two hours after it ends, longer than my stages lived. Its files are
  denser than an hour's, so it is the likeliest one to need more than a run has (OPS-F18). One day on a stage would tell.
- **A noise I could not make again**: the shared stage's gateway logged "Can't read from request stream after response has
  been sent" about 2,000 times between 00:50 and 01:50 (20 kept, at 1 in 100). 700 refused requests with bodies left none
  on mine.

## What I ran

- All on 2026-12-24 from 00:30 to 04:50 UTC, with Node 22.24.0, wrangler 4.164.0, Playwright 1.63.0 with its Chromium, and
  curl. The list of runs, the usage and the cost are in `spikes/s23-platform-review/README.md`.
- `node e2e/run.mjs --only ops`: twice in a row on the shared stage: 10 passed, 3 `todo`, about a minute. Once on mine:
  OPS-02 failed, because the test knew only the release names of the workflow; corrected, it passes on both.
- `e2e/ops/`: `traffic.mjs` (five runs: a writer of metrics, logs and traces and a reader that checks each answer exactly),
  `stuck-flush.mjs`, `over-limits.mjs`, `operator-view.mjs`, `smoke-breakages.mjs`, `load/driver.mjs`, `ingest-cpu.mjs`,
  `catch-up.mjs`.
- CI's own tests, here, against sixteen of the faults of OPS-F1: `configure.test.mjs` and `release.test.mjs` of
  `deploy/` for the eight in a configuration file, a suite of the component for the eight in code. Green without the
  fault, red with it.
