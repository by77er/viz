# S29: the stage the public demo is recorded from

**Status (2026-12-31): done.** The public demo's recording was made from the second stage, on 31 December at 21:31 UTC ("The second stage", below), and the stage was deleted the same evening, 22:04 to 22:13 UTC.
The first stage, of 24 December, was paused before its instant, and no recording was made from it; what it was good for is under "Result".

What follows was written before anything was deployed (01:10 UTC).

The public demo (`demo.viz.bitcru.sh`, decisions D94 and D97) is a recording: one Worker that answers as
of one instant T. To make a new recording the made-up shop of `demo/` has to run on a real viz for some
hours, so that dashboards, monitors, notifications, traces and logs are what viz really answered. This
is that run. `demo/README.md` says how the recording is made and read; this file says what was deployed,
what it cost and that it is gone.

## What is deployed

Stage `demo`, from `main` at c98a86f1, reached on workers.dev only
(`https://viz-demo-gateway.<account-subdomain>.workers.dev`):

- the seven Workers `viz-demo-publisher`, `-ingest`, `-control`, `-query`, `-ruler`, `-mcp`, `-gateway`,
  the bucket `viz-demo-lake`, the KV namespace `viz-demo-config`, the queues `viz-demo-flush`, `-maint`,
  `-flush-dlq`, `-maint-dlq` and the stage's rate-limit ids, all made by `deploy/deploy.sh --stage demo`;
- `viz-demo-feeder`: a cron every minute that sends the shop's last minute (353 series, about 200 spans and
  150 log lines) to the stage's gateway. No address of its own;
- `viz-demo-receiver`: stands in for the shop's chat service, so that the monitors' notifications are
  really sent. Answers 200 to a POST to one of three paths, keeps nothing, holds no secret.

`viz-demo-frozen` and its domain, the public demo itself, share the prefix and are **not** part of the
stage: `resources.mjs destroy --stage demo` deletes by exact name and does not know them. Production and
every resource not named `viz-demo-*` are not touched. No DNS record, route or custom domain is created.

**Expiry:** 2026-12-24T23:30:00Z, less than 24 hours after the first deploy. `VIZ_STAGE_EXPIRES_AT` stops
the ruler, `EXPIRES_AT` stops the feeder and the receiver, each by itself. The stage is destroyed as soon
as the recording is made.

## Worst-case cost, stated before it was deployed

Modelled at Workers Paid list rates with no included allowance, for 22.5 hours. The last recording's
stage did the same work with the same amounts and cost about US$0.014 an hour, measured on Cloudflare
(2026-12-09, 19:00 to 19:38 UTC, with two deploys and a test of 290 requests in the window).

| Item | At most | US$ |
|---|---|---|
| Feeder: 1,350 runs of at most 400 ms of CPU; the receiver: at most 1,000 calls | 540,000 CPU-ms | 0.02 |
| Worker requests: 3 ingest calls and 5 evaluations a minute, the recording, looking at it in a browser, ×4 for the calls between Workers | 300,000 | 0.09 |
| CPU of all Workers | 10 M CPU-ms | 0.20 |
| Durable Object requests | 600,000 | 0.09 |
| Durable Object duration, active time only | 60,000 GB-s | 0.75 |
| SQLite rows written, read | 600,000, 300 M | 0.60 + 0.30 |
| R2 class A, class B, storage | 30,000, 600,000, 1 GB for a day | 0.14 + 0.22 |
| Queues, KV | 60,000 operations, 100,000 reads | 0.03 + 0.05 |

**Stated worst case: US$3.** Expected: about US$0.35.

## Result

| UTC | What happened |
|---|---|
| 24 December, 01:26 to 01:28 | `deploy/deploy.sh --stage demo` from c98a86f1; tenant `demo`, its keys, five dashboards and five monitors |
| 01:28 to 01:30 | the hours before the stage: metrics from 00:33 on, spans and log lines from 19:28 on (6 MB in 729 requests, none refused) |
| 01:28 to 02:00 | minutes 01:27 to 01:59 sent by a script on this side while `viz-demo-feeder` was deployed (01:39) and its cron began. From 01:30 on some were sent twice with the same bytes; the stage kept one copy |
| 02:00 to 23:30 | the feeder, one minute at a time |
| 01:48 to 04:02 | dashboards and monitors changed after looking at them |
| 02:17, 04:50 | two rehearsals of the recording, each with an incident in progress |
| 05:46 | the work was paused; the recording planned for 10:15 was not made |
| 23:30 | the ruler, the feeder and the receiver stopped by themselves, as set |
| 31 December, 15:33 to 15:41 | everything named above deleted |

**What it cost**, from Cloudflare's analytics at list prices with no included allowance: **US$0.26** from 24 December
01:20 to 25 December 02:00, of the US$3 stated, and US$0.03 for the days it stood idle after that.

**What was learned.**

- Ingest takes metrics up to an hour old, spans and log lines up to a day. So the charts of a recording go back 25
  hours only because its metrics come from the generator; the monitors' histories begin with the stage.
- The ruler writes the time of a monitor's last evaluation down every five minutes and keeps it in memory in
  between. When nobody reads the list for a while, it says "evaluated four minutes ago" of a monitor that is
  evaluated every minute: the rehearsal of 04:50 recorded four of five monitors so. The recorder now reads the list every
  four seconds before the instant. That was enough: on 31 December the five times were 16 to 52 seconds old.
- A minute of the feeder can be read about 45 to 60 seconds after it has ended; the recorder waits 90.
- The two parts that stop by themselves held the cost of a forgotten stage to a few tenths of a cent a day. They do not
  delete it: this one stood six days longer than its 24 hours.

## Deleted

2026-12-31, 15:33 to 15:41:27 UTC, with the two commands of `demo/README.md` ("Record again"): seven Workers, the feeder and the
receiver, the bucket `viz-demo-lake`, the namespace `viz-demo-config`, four queues. The account was listed before and
after: nothing else is missing. `viz-demo-frozen` and its domain stand as before.

## The second stage, 2026-12-31

Written before it was deployed (17:08 UTC). The same stage once more, from `main` at 705bb104, without the web app (the recording needs only the API), to record the instant **2026-12-31 21:31 UTC**: 13 minutes into a payments incident (21:18
to 21:37), an hour after the database's (20:19 to 20:33). The schedule has another seed for it (`SCHEDULE_SEED` in `demo/src/schedule.ts`, 22768), because the old one has no such evening on this day.

What is deployed is what the list above names. The stage's rate limits for signing in are left out, as nobody signs in to it. **Expiry: 2027-01-01T01:00:00Z**, for the ruler, the feeder and the receiver; the stage is destroyed as soon as the
recording is made and checked.

**Worst case: US$1.10** for eight hours at the rates of the table above (US$3 for 22.5 hours). Expected: about US$0.10, from the US$0.26 that the first one cost for 22 hours of feeding.

| UTC, 31 December | What happened |
|---|---|
| 17:07 to 17:08 | `deploy/deploy.sh --stage demo` from 705bb104, in 94 s |
| 17:11 to 17:13 | the feeder and the receiver; the tenant `demo`, its keys, five dashboards, five monitors; the hours before the stage |
| 17:11 to 17:14 | four minutes sent by a script on this side until the feeder's cron began. After that it only looked: no minute was missing until 21:33 |
| 17:24 | a rehearsal of the recording |
| 21:27 | a script acknowledged the alert about slow payments with the key of the shop's made-up person on call |
| 21:31:00 | the recording: ten answers asked within 0.55 s of the instant, the other 54 and 13 metric reads until 21:32:34. Three monitors fire, one is pending, one is fine, as the schedule says |
| 21:33 | the feeder's minutes end with the instant's; nothing more is sent |
| 22:04 to 22:13 | the stage deleted (nine Workers, the feeder and the receiver, the bucket, the KV namespace, four queues). Listed afterwards: nothing named `viz-demo-` but `viz-demo-frozen` is left |

**Changed in the recording afterwards**, on this side, after the design review: the text and six queries of three dashboards (Shop overview, Orders and stock, the runbook), with `frozen.mjs reword`
(`demo/README.md`, "Change the words of a dashboard"). No time, revision, monitor, trace, log line or metric read was touched, and the stage was not asked again.

**What it cost**, from Cloudflare's analytics at list prices with no included allowance: **US$0.067** for 17:05 to 22:00 UTC, read at 22:03: rows written 0.033 (33,242), R2 writes 0.008 (1,769), Durable Object requests 0.006 (39,895) and time 0.005 (424 GB-s), CPU 0.004 (224 s), Worker requests 0.003 (10,516), the rest 0.007.
