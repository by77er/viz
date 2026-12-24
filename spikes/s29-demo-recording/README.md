# S29: the stage the public demo is recorded from

**Status (2026-12-24, 04:55 UTC): the stage runs, and the recording is not made yet.** Deployed from 01:26 to 01:28 UTC;
the feeder has sent every minute since 02:00. It is kept for the recording at 10:15 UTC, or, if that is missed, at about
14:04, 16:56 or 20:04 UTC, each in a payments incident. The ruler, the feeder and the receiver stop by themselves at 23:30 UTC;
the rest stays until it is destroyed:

```
node --experimental-strip-types demo/scripts/demo.mjs down --state DIR   # the feeder and the receiver
node deploy/resources.mjs destroy --stage demo                          # from the checkout that deployed it
```

The second command ends with status 1 because it finds `viz-demo-frozen`, the public demo, which must stay.

**Cost so far:** US$0.04 at list prices with no included allowance, measured on Cloudflare (its analytics, 01:26 to 03:50 UTC).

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
