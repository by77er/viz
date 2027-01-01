# S32: a stage for deploying, breaking and running viz by its own instructions

**Questions.** D120 changes what a deploy does when it fails, what it checks and what it tells the operator, and `deploy/RUNNING.md`
says what to do about a viz in trouble. Neither can be shown on a pretend account: whether Cloudflare takes a write with
the deploy's token, how long a key takes to be known, what a killed deploy leaves behind and whether an instruction works
are facts about Cloudflare.

**What was deployed.** The stage `dep`, as `deploy/deploy.sh --stage dep` makes it: seven Workers `viz-dep-…` (only the gateway has an address, on
workers.dev), a bucket, a KV namespace, four queues. With the app. One tenant, with an owner's key and the key for the smoke test that `bootstrap.mjs` makes.
The source is 509bf8c9: D120 with its review's repairs, and `main` up to #55.

**Status (2027-01-01): done, and deleted** between 01:27:38 and 01:32:12. The account was listed before and after: nothing named `viz-dep-` is left.

**Cost, at worst** (modelled, Workers Paid list prices, stated before the deploy): US$2. **Measured on Cloudflare** (its analytics, 31 December 22:00 to 1 January 01:25 UTC, list prices without the included allowance): **US$0.06**. That is 22,644 requests to Workers with 87.2 s of CPU, 38,532 requests to Durable Objects with 236.6 GB-s, 1,056,780 rows read and 28,815 written, 1,108 class A and 7,297 class B operations in R2, 758 queue operations, and in KV 4,795 reads and 579 writes, deletes or lists.

Everything below was seen on Cloudflare on 31 December 2026 and 1 January 2027, once each unless a number says otherwise.

## Three deploys (acceptance checks 1 to 3 of D120)

| | What was done | What happened |
|---|---|---|
| 1 | `deploy/deploy.sh --stage dep` in an account without the stage, without a key | exit 0 after 83 s. No Worker was answered 10007. `/healthz` healthy at the first question, the app served as staged. The plan said `NO AUTOMATIC ROLLBACK`: no release had passed here yet. The summary ends with `passed; WARNING, DATA NOT CHECKED` and says how to give a key. The release is on record as the last good one, so the token of a deploy may write that object |
| | `node deploy/bootstrap.mjs --stage dep …` with `--smoke-key-file` | the tenant, an owner's key and the key for the smoke test |
| 2 | the same release again, with the key | exit 0 after 152 s. Before the upload the seven checks passed; after it too: a metric came back 0.4 s after it was accepted, a log line 0.3 s, a trace 0.9 s, 4.5 MB of log lines from a file in R2 after 5.8 s, the tenant's watchdog had been evaluated 5 s before |
| 3 | a release whose viz-query answers every PromQL question with nothing; `kill -9` for its whole deploy once that Worker was promoted | `/healthz` and `release.mjs status` name the mixture: publisher, ingest and query on the broken release, the other four on the good one, and the last good release |
| | the same command again | exit 1 after 298 s. Before the upload: `FAILED ALREADY: metrics, agents`. Afterwards the same two failed and five passed. The deploy put back all seven Workers of the last good release, not the mixture it had found, and that release passed |

The defect this was for (OPS-F4) is that a deploy after a killed one put the broken half back.

## Eighteen faults, one at a time

`e2e/ops/smoke-breakages.mjs`: each is put into a copy of the source, planned, deployed as one Worker, and tried by the smoke test without a key and with one.
"Refused" is the plan's exit 3: the deploy would not have begun.
The run gives `/healthz` 45 s to become healthy, so its failures there take 46 or 47 s. `deploy.sh` waits 180 s: a real deploy needs that much longer to fail.

| Fault | Before the upload | Smoke test without a key | Smoke test with a key |
|---|---|---|---|
| viz-ingest without its FLUSH_QUEUE binding (`ingest-no-flush-queue`) | **refused** by the plan (exit 3) | **fails** (47 s): `/healthz` 503, "ingest lacks FLUSH_QUEUE" | **fails** (47 s): `/healthz` 503, "ingest lacks FLUSH_QUEUE" |
| viz-ingest without its R2 binding: nothing can be flushed (`ingest-no-bucket`) | **refused** by the plan (exit 3) | **fails** (46 s): `/healthz` 503, "ingest lacks BUCKET" | **fails** (46 s): `/healthz` 503, "ingest lacks BUCKET" |
| nobody consumes the flush queue (`ingest-no-consumer`) | **refused** by the plan (exit 3) | passes (3 s) | passes (48 s) |
| viz-ingest without its hourly cron (`ingest-no-cron`) | **refused** by the plan (exit 3) | passes (3 s) | passes (27 s) |
| the flush consumer throws on every message (`ingest-flush-throws`) | accepted | passes (3 s) | **fails** (89 s): storage |
| every push of logs and traces answers 500 (`ingest-logs-500`) | accepted | passes (3 s) | **fails** (91 s): logs, traces, storage |
| viz-query without its LEDGER binding (`query-no-ledger`) | **refused** by the plan (exit 3) | **fails** (47 s): `/healthz` 503, "query lacks LEDGER" | **fails** (46 s): `/healthz` 503, "query lacks LEDGER" |
| viz-query without its R2 binding: stored files cannot be read (`query-no-bucket`) | **refused** by the plan (exit 3) | **fails** (47 s): `/healthz` 503, "query lacks BUCKET" | **fails** (47 s): `/healthz` 503, "query lacks BUCKET" |
| every PromQL query answers "success" and nothing (`query-nothing`) | accepted | passes (3 s) | **fails** (60 s): metrics, agents |
| every LogQL and TraceQL request answers 500 (`query-logs-500`) | accepted | passes (3 s) | **fails** (90 s): logs, traces, storage |
| every route of the control API answers 500: no sign-in, no keys, no settings, no dashboards (`control-500`) | accepted | passes (3 s) | **fails** (97 s): control |
| the ruler evaluates nothing (`ruler-asleep`) | accepted | passes (3 s) | **fails** (88 s): rules |
| the publisher publishes nothing (`publisher-throws`) | accepted | passes (3 s) | passes (16 s) |
| every MCP tool call fails (`mcp-tools-fail`) | accepted | passes (3 s) | **fails** (88 s): agents (and rules, see below) |
| the gateway without its MCP binding (`gateway-no-mcp`) | **refused** by the plan (exit 3) | **fails** (46 s): `/healthz` 503, "the gateway lacks its binding to mcp" | **fails** (46 s): `/healthz` 503, "the gateway lacks its binding to mcp" |
| the gateway without its RULER binding (`gateway-no-ruler`) | **refused** by the plan (exit 3) | **fails** (47 s): `/healthz` 503, "the gateway lacks its binding to ruler" | **fails** (47 s): `/healthz` 503, "the gateway lacks its binding to ruler" |
| the web app changed after it was built (`app-stale`) | **refused** by `configure.mjs` | not deployed | not deployed |
| viz-control with another OAUTH_CLIENT_KEY: agents that registered before are unknown (`control-other-oauth-key`) | accepted | passes (3 s) | passes (26 s) |

**What this says.**

- **Nine of the eighteen would not have been uploaded**: `configure.mjs` refuses one, the plan eight.
- **Without a key the smoke test catches none of the other nine**: each is live after 3 s with exit 0. With a key it catches seven, within 60 to 97 s.
- **Two pass with a key too**: a publisher that publishes nothing, and a viz-control with another `OAUTH_CLIENT_KEY`, which no longer knows the agents that registered before (their
  next sign-in is answered 400). The smoke test does not ask for either.
- A consumer or a cron that a configuration no longer names stays on Cloudflare: `wrangler deploy` takes none away. So those two faults change nothing when they are deployed all the
  same, and the smoke test is right to pass. The plan refuses them because of what they would do to a viz made anew.

**What the run found, and what became of it.** After the case in which the ruler evaluates nothing, the smoke test of every later case failed on the rules too, and so did that
of the unbroken release at the end, at most about ten and a half minutes after the ruler was whole again and 13 minutes (767 s) after a rule had last been evaluated. A ruler that does nothing sets no alarm for its next turn either, and a ruler that is whole again
does not know. viz-ruler's cron, every 15 minutes, looks for objects with rules and no alarm: at 23:45, at its next turn, rules were evaluated again. `deploy/RUNNING.md` said that
the release before was the repair; it now says to wait for the quarter hour as well, and so does the smoke test's message. `smoke-breakages.mjs` waits until rules are evaluated before
it goes on. The two cases that this had hidden (the publisher's and the control's) were run a second time, alone; the table shows that second run.

## The smoke test on a viz that is whole

Five times in a row with the key and nothing changed between: 5 of 5 passed, in 57 to 62 s each. Most of that is the wait for the tenant's watchdog, which is evaluated once a minute; a run that met it sooner was
done after 27 s. A metric came back 0.1 to 0.2 s after it was accepted, log lines after 0.1 to 0.2 s, a trace after 0.3 to 0.5 s, 4.5 MB of log lines from a file in R2 after 4.8 to 7.2 s.

## What Cloudflare answers

These were assumed by the played account of `deploy/test/`, and were seen to be so. The output of the first two was not kept:

- a version id that is none, or that does not exist, is answered 404 with code 100146;
- a queue's consumer that is a Worker is named by the field `script`;
- after the last Worker of a release is promoted, one gateway sees that release in all six others at the first to the third question, three seconds apart. 180 s are allowed.

## Commands of `deploy/RUNNING.md`

Each as it is written there, with the stage's names in place of production's.

| Entry | What was done | What happened |
|---|---|---|
| Data is no longer stored | `wrangler queues info` | names `viz-dep-ingest` as the only consumer |
| | `wrangler queues pause-delivery`, then the smoke test | exit 1 after 90 s: `storage` fails, "4.5 MB of log lines were accepted, and 88.0 s later they are still read from the ingest buffer, not from a file"; the other six pass |
| | `wrangler queues resume-delivery`, then the smoke test | exit 0 after 27 s, its log lines in a file after 2.7 s |
| Dead letters | the list, `wrangler r2 object get … --remote --file`, `wrangler r2 object delete … --remote` | three letters, left by the consumer that throws (above). One holds one entry: the queue, "retries exhausted", when, and the message with a tenant and a shard. It was gone after the deletion |
| Storage needs repair, its first line | twelve objects of 19 bytes under the keys at which the ledger of the tenant may write its next piece of log, then the smoke test three times | the ledger tried at least once a minute, as far as the tail showed it, and wrote the line with the key of one of them: at 00:02:23, 00:03:23, 00:03:55 and 00:04:24, the last two with other requests. A tail from 00:00:16 to 00:01:34, while the objects lay there, shows none, so one minute without the line proves nothing. The smoke test passed all three times, and the answers were right |
| | `wrangler tail`, as the operator would | with `--status error` the line does not come, since the run that writes it ends well; with `--search "log stuck"` it does. `RUNNING.md` did not say where to look for it, and does now |
| | `wrangler r2 object get`, then `delete`, of the key in the line | 56 s later the ledger had written that piece and the next, with the eight versions that had waited |
| The owner key of a tenant is lost | `bootstrap.mjs` for a tenant that has keys | exit 1 after 19 s: "already has keys: this run created nothing" |
| | `kill -9` for a `bootstrap.mjs` six seconds after it began to set its one-time secret, then the same command with another file | the kill hit the moment between the key's making and its writing. The file was empty, and the tenant had a key that nobody holds. The second run waited ten minutes, until the first one's token was refused in any case, and then said that the tenant has keys. `RUNNING.md` said that a key that exists is in the file. It now says what an empty file means, and that another tenant id is the way on |
| | the same with another tenant, killed earlier; then the command that the waiting run prints, `wrangler secret delete VIZ_BOOTSTRAP --name …` | the waiting run went on by itself and made the tenant, 27 s in all |
| | two `bootstrap.mjs` for two tenants, one second apart | both set a secret. One made its tenant in 8 s; the other was answered 401, then 404, and ended after 96 s having made nothing. Run again, it made its tenant in 13 s |
| | the same, five seconds apart | the second waited for the first, and both made their tenant, after 13 s and 18 s |

## The end-to-end suites

`e2e/run.mjs` on the same stage, for the first time with everything that `main` held up to #55 and with the web app, in two tenants made for it and with the webhook receiver of `deploy/trial/`:

| Suites | Passed | Failed | Known defects | Skipped | Took |
|---|---|---|---|---|---|
| query, storage, mcp, security | 130 | 0 | 22 | 0 | 3 min 41 s |
| control, ingest, ingest-senders, docs, health, monitors, ops | 190 | 1 | 37 | 1 | 8 min 50 s |
| app, in Chromium | 31 | 0 | 19 | 0 | 2 min |

- A known defect is a test of the right behaviour that is marked with its finding and fails as expected. None of them passed unnoticed.
- **The failure was the test's.** MON-40 wants a resolution within five seconds of its evaluation, and gave its route a `group_interval` as long as the rule's own interval, ten seconds. viz looks for changes at a group's own times, every `group_interval` from its first message, as Alertmanager does.
  A resolution that comes a moment later after its evaluation than the alert did misses that time and goes out ten seconds on (the receiver had the alert at 00:35:22.2 and the resolution at 00:35:52.1, 30 s instead of 20). Alone and as it was, the test failed four times of six;
  with a `group_interval` of two seconds none of six. The suite has the two seconds now.
- CTL-16 was skipped: it needs the tenant's last admin key, and the suites that ran beside it had made four more.

## Not done

- Of the plan below: a Cloudflare token that does not work (an earlier stage had that), and the deletion of a stage with some thousand objects (this one held 731 objects, gone in four and a half minutes).
- Cloudflare's answer 10007 did not come, so what the deploy does about it is still known from a played wrangler only.
- Any damage to stored data but a foreign object where the ledger writes its log. The other rows of "Storage needs repair" are known from a lab.
- A production, with a domain, in an account without one.

## The plan, as it was written before anything was deployed

**Names.** Only names that start with `viz-dep-`: the stage `dep` as `deploy/deploy.sh --stage dep` makes it, that is the
Workers `viz-dep-{publisher,ingest,control,query,ruler,mcp,gateway}` (only the gateway has a public address, on
workers.dev), the R2 bucket `viz-dep-lake`, the KV namespace `viz-dep-config`, the queues
`viz-dep-{flush,flush-dlq,maint,maint-dlq}`, and the six rate limit namespace ids `deploy/resources.mjs` allocates. No
custom domain, no route, no DNS record. Production and the other stages are not touched.

**What runs on it.**

1. A first deployment, and more than one release after it, each with the smoke test: the first without a key, which has
   to end with a warning, the others with the key of the tenant that `bootstrap.mjs` makes.
2. A release that is broken, whose deploy is killed once the broken Worker is promoted, and the same command again: it
   has to end on the release that worked.
3. `e2e/ops/smoke-breakages.mjs`: eighteen faults, one at a time, each against the plan and the smoke test.
4. The smoke test again and again on a viz that is whole: how long it takes, and whether it ever fails.
5. Every step `deploy/RUNNING.md` gives, each on the trouble it is for: flushing that stands still, dead letters, a ruler
   that evaluates nothing, a token that does not work, a killed deploy, a damaged object in the bucket.
6. Bootstraps: interrupted, and two at once.
7. `deploy/resources.mjs destroy --stage dep` with some thousand objects in the bucket.

**Worst-case cost, stated before anything runs** (modelled at Workers Paid list prices, allowances ignored): about 60
uploads and 60 smoke tests, a few thousand requests each worth less than US$0.0001 (US$0.10); Durable Objects awake for up to
20 hours, at most ten at a time, 128 MB each (US$1.20); some 20,000 R2 writes and deletes for the last step (US$0.10); KV,
queues and logs under US$0.10. **Stated as US$2 worst case.** The usage is read from the analytics API afterwards.

**Expiry.** `VIZ_STAGE_EXPIRES_AT` is less than 24 hours after the first deploy: the stage's ruler stops by itself then.
Nothing else on it runs on a timer that would not stop when nothing is written. The stage is destroyed at the end of the
run whatever happens.

**Keys** (the tenants' API keys) are generated here into files of mode 0600 in the scratch area, never printed, and
removed at the end.
