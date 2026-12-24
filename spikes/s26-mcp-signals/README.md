# S26: an agent with traces and logs, on a stage (2026-12-24)

**Status: deployed, seeded and deleted; the investigation (points 3 to 5 of the plan) has not been done.**

- Deployed 2026-12-24 03:55 to 03:57 UTC, at commit `48810c80`: the Workers
  `viz-agents-{publisher,ingest,control,query,ruler,mcp,gateway}`, the R2 bucket `viz-agents-lake`, the KV namespace
  `viz-agents-config`, the queues `viz-agents-{flush,maint,flush-dlq,maint-dlq}` and six rate limit namespaces.
- Seeded 04:11:05 to 04:11:16 UTC: the trace of 5,000 spans in 1.4 s, 100,000 log lines (207 of them errors) in 7.0 s, the shop
  (74 series, 7,168 spans, 1,250 log records, 1,320 access log lines) in 2.0 s. Measured from outside of Cloudflare.
- Deleted 04:50:40 to 04:51:11 UTC with `resources.mjs destroy`, whose check of the account found nothing left of the stage's Workers,
  bucket, KV namespace, queues and objects. The cost was not read.

## Why

D110 lets agents read traces and logs through the MCP tools. The tests of `mcp/` run the tools against
the real query service in local workerd (`mcp/test/real`). What they cannot show is how the tools do
behind the gateway on Cloudflare, with data that comes in through edge and lies in shards and in R2
files, and whether somebody who has nothing but the tools' answers gets from an alert to its cause.

## Plan, names and worst-case cost (written 2026-12-24 02:35 UTC, before anything was deployed)

**What.** This branch, with `deploy/deploy.sh --stage agents`: every Worker as `viz-agents-<component>` on
the account's workers subdomain, the stage's R2 bucket, KV namespace, queues and rate limit
namespaces, each named `viz-agents-…`. No custom domain, no route, no DNS. The WASM engines are taken
prebuilt from the same `engine/` tree as `main`.

**What is done there.**
1. Two tenants, each with a first key (`deploy/bootstrap.mjs`); a key that may only write, and an agent's
   key that may only read. Keys are in files of mode 0600 outside of the repository.
2. `seed.mjs` sends, with the write key: one trace of 5,000 spans, five hours old; 100,000 log lines over an
   hour, four to three hours old; and 55 minutes of a small shop (`mcp/test/incident.ts`: about 7,000 spans, 1,300
   log records, 1,300 access log lines, 74 series), in which one dependency starts to fail.
3. The investigation: from an alert on the error rate to its cause, one tool call at a time with `call.mjs`
   (the official client, protocol revision 2026-07-28), each call chosen from the text of the answers before it.
   The transcript goes below, with what was awkward.
4. The two large things through the tools: sizes and times.
5. The end-to-end suites `mcp-signals` (this branch) and `mcp` (the platform review's).

**Worst-case cost, stated before anything runs** (modelled, Workers Paid list rates):
- **Requests:** under 20,000 Worker requests, all suites included: under US$0.01.
- **Durable Objects:** about 20 objects (eight shards, the ledger, the ruler, the tenants), if none of them ever
  slept in eight hours: 20 × 0.125 GB × 28,800 s = 72,000 GB-s, US$0.90. In practice an object sleeps
  seconds after its last request. Rows: under 100,000 written, US$0.10.
- **R2:** under 5,000 writes and 50,000 reads: US$0.04. Storage: under 100 MB for a day.
- **Total:** a few cents expected; **worst case US$1**.

**Expiry and deletion.** `VIZ_STAGE_EXPIRES_AT` is set to less than 24 hours after the deploy; the ruler's
alarms and the crons stop by themselves then. The stage is deleted with `node deploy/resources.mjs destroy
--stage agents` as soon as the checks are done, and the account is then listed for anything named `viz-agents-`.
The workers subdomain is not written here or anywhere in the repository.

## Files

- `seed.mjs`: sends the data. Refuses production.
- `call.mjs`: one tool call through the official client, printed as a model gets it; `tools` lists them.
