# The webhook receiver of the shared review stage

The reviews of monitors and of the control plane need somewhere for viz to send notifications. It is
`viz-review-sink`, the Worker in `deploy/trial/sink/`, on workers.dev, with one Durable Object class.

- **Worst-case cost, modelled before it was deployed:** under US$1 until it expires: some 20,000 requests, a few
  of them held open for ten seconds. It has no cron. A Durable Object sets one alarm, which empties it after a day.
- **Deployed** on 2026-12-24 at 00:35 UTC, and again at 01:18 with its records in Durable Objects instead of KV:
  `node deploy/trial/trial2.mjs sink-up --stage review --state <dir> --expires 2026-12-26T06:00:00Z`.
  `<dir>` then holds its address and its two secrets, for `e2e/run.mjs --sink <dir>`.
- **It stops by itself:** from 2026-12-26 06:00 UTC it answers 410 and records nothing.
- **Delete it** with `node deploy/trial/trial2.mjs sink-down --stage review`. `deploy/resources.mjs destroy` does not
  know it. It is still up when this is written.
