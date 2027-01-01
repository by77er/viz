# The shared stage of the platform review: `review`

Eight areas of the review were tried on one deployment, each in tenants of its own. The operations area had a stage to
itself ([README.md](README.md)), and so did each builder who repaired something that only Cloudflare can show.

**What it was.** `main` at c98a86f, deployed on 2026-12-24 at 00:19 UTC with `deploy/deploy.sh --stage review` and expiring on
2026-12-26 at 06:00 UTC, when its ruler stops by itself. Everything is named `viz-review-…` and only the gateway has an address,
on workers.dev:

- Workers `viz-review-{publisher,ingest,control,query,ruler,mcp,gateway}`, and `viz-review-sink`, the webhook receiver
  ([webhook-receiver.md](webhook-receiver.md));
- R2 bucket `viz-review-lake`, KV namespace `viz-review-config`, queues `viz-review-{flush,flush-dlq,maint,maint-dlq}`.

No route, DNS record or custom domain. Production was not touched.

**Tenants.** Two for each area (`rv-<area>` and a second one to test isolation), made with `deploy/bootstrap.mjs`; their keys in files of mode 0600
in the scratch area, never printed, and removed at the end.

**Cost, stated before it was deployed** (modelled at Workers Paid list prices, allowances ignored): US$10 at the very worst for all stages
of the review together, most of it for load tests.

**Cost, measured on Cloudflare** (`spikes/s10-signals-trial/analytics.mjs`, the account's analytics for this stage's own Workers, objects,
bucket, namespace and queues; list prices, allowances ignored): **US$1.54** for the 54 hours from 2026-12-24 00:15 to 2026-12-26 06:15 UTC, and
US$0.008 for the five days after its ruler had stopped. In the 54 hours: 797,481 Worker requests with 3,446 s of CPU, 1,160,605 Durable Object
requests with 5,638 GB-s, 137.6 million rows read and 631,767 written, 13,342 class A and 50,719 class B operations of R2, 132,057 reads of KV.

**Delete it.** `node deploy/trial/trial2.mjs sink-down --stage review`, then `node deploy/resources.mjs destroy --stage review`, then compare the
account's inventory with the one in [README.md](README.md).

**Status:** deleted on 2026-12-31 between 15:33 and 15:49 UTC, five days after its end; the bucket still had 2,320 objects. The account's inventory
before and after differs by nothing but the stage's own seven Workers and its receiver, its bucket, namespace, four queues and objects, and those of
the demo's stage, deleted in the same run. Production and the public demo were not touched.
