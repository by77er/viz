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
of the review together, most of it for load tests. *Measured on Cloudflare:* to be read when it is deleted.

**Delete it.** `node deploy/trial/trial2.mjs sink-down --stage review`, then `node deploy/resources.mjs destroy --stage review`, then compare the
account's inventory with the one in [README.md](README.md).

**Status:** running, for the tests of the repairs. When it is gone, this line says when and what it cost.
