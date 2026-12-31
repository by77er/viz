# S32: a stage for deploying, breaking and running viz by its own instructions

**Status: planned.** This part was written before anything was deployed.

D120 changes what a deploy does when it fails, what it checks and what it tells the operator, and `deploy/RUNNING.md`
says what to do about a viz in trouble. Neither can be shown on a pretend account: whether Cloudflare takes a write with
the deploy's token, how long a key takes to be known, what a killed deploy leaves behind and whether an instruction works
are facts about Cloudflare. This stage is for those.

## Plan, names and worst-case cost (written before anything was deployed)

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
