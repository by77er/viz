# Spike S28: what a merge costs, and what is left when one is stopped at the CPU limit (D113)

## Status

Part 1 ran on 2026-12-24, 04:14 to 04:36 UTC, and gave the prices in `compact/src/price.ts`. A second round
with more extremes, and part 2, are prepared and have **not** run ("Not settled"). Everything that was
deployed is deleted ("Deleted").

Compaction prices a merge in CPU before it starts it (D82), because a Worker cannot measure its own CPU
and an invocation that passes its limit is stopped where it stands. The price is so much for each value
and so much for each MiB before compression that the merge's files hold, which their footers say
(`compact/src/price.ts`). This spike measures the figures: merges of ordinary data and of the extremes
that the ingest limits allow, one merge per invocation. Its second part runs the maintenance consumer
under a CPU limit that one of its merges cannot keep, and reads what Workers Logs keeps of that.

## Plan, names and worst-case cost (written before anything was deployed)

**From where.** A copy of the branch's tree, frozen before the first deploy, with the engine built for
`main`'s sources (`engine/wasm/js/viz_engine.wasm`; `engine/` does not differ from `main`). Not a
product stage: two small Workers that run the product's own code, so that every invocation is one
merge, or one maintenance batch, and nothing else.

**Exact names.** Only `viz-merge-*`:

- Part 1, prices: Worker `viz-merge-probe` (`probe/worker.ts`, on workers.dev, every request needs a
  key), bucket `viz-merge-lake`.
- Part 2, the limit: Worker `viz-merge-maint` (`maint/worker.ts`: the real `consumeMaintBatch`, Ledger,
  Shard, flush and engine, and a stand-in for the publisher; its `limits.cpu_ms` high while the data is
  made and low for the trial), KV namespace `viz-merge-config`, queues `viz-merge-maint` and
  `viz-merge-maint-dlq`, its Durable Object classes, the same bucket.

No route, no custom domain, no cron, no alarm that renews itself. Secret `KEY` of each Worker: made here,
in a 0600 file in the scratch area, set on wrangler's stdin, never printed, shredded at the end.
Inventory of the account before and after (`spikes/s11-large-ledger/inventory.mjs`).

**Expiry.** `DEADLINE`, at most 24 hours after the first deploy: past it both Workers refuse every
request, and the consumer acknowledges what it is given without working. They are deleted at the end
of the run, which is the stop that counts.

**Part 1.** `probe/shapes.ts` lists the shapes (20 at first; 25 since, "Not settled"): metrics (constant, steady, noisy, new series in every
file, 128 labels), spans with their trace_index (12 short attributes, 128 attributes, none, one long
one, repetitive and not, 128 events, 128 links, 128 attributes on the resource too, traces of 64
services), logs (JSON lines, one letter, 200 KB repetitive, 60 KB of noise, random words, 128
metadata entries). `make` builds each flush file (about 4 MiB of batches, what a shard seals) in an
invocation of its own, with edge's decoders and the engine; `merge` reads files from R2 (at most the
16 MiB that a step reads), merges them with the engine and writes the output, as a compaction step
does, one merge per invocation, each twice. What is read: `cpuTime` of each `merge` invocation from
`wrangler tail`, and what the inputs hold. It counts if a price per value and per MiB before
compression, for each table, is at or above every measured merge without being more than about twice
the ordinary ones.

**Part 2.** Three tenants in one batch: one with little to merge, one whose merge passes the Worker's
CPU limit, one more after it. Read: how far each got before the invocation ended (deletions, nudges,
what was acknowledged), whether an acknowledgement made before the end counts, when the messages
come back, what the redelivery does, and whether the merge that could not be done is remembered. Its
logs are to be kept whole (every line the Worker prints, no log of the invocation itself; viz-ingest
keeps those of one invocation in a hundred), and are then read back through Cloudflare's Observability API: how many bytes a line counts
for, and what is left there of an invocation that was stopped.

**Worst-case cost, modelled** (Workers Paid list prices, ignoring the included allowances):

| Item | Bound | US$ |
|---|---|---|
| Worker requests | 10,000 | 0.01 |
| Worker CPU | 10 M CPU-ms (part 1 is about 250 `make` at 3 s and 250 merges at 5 s, run at most four times over; part 2 at most 200 invocations at 10 s) | 0.20 |
| Durable Object requests and duration | 20,000 and 5,000 GB-s | 0.07 |
| SQLite rows written | 50,000 | 0.05 |
| R2 class A / class B | 10,000 / 50,000 | 0.05 / 0.02 |
| R2 storage | 5 GB for a day | < 0.01 |
| Queue operations, KV writes | 10,000, 1,000 | 0.01 |
| Workers Logs | 10,000 lines of 2 KB | 0.01 |
| **Total** | | **under US$0.50** (the stage's bound is US$2) |

**Delete.** `run.mjs down` for both parts, then `node deploy/resources.mjs leftovers --stage merge` must
list nothing, the inventory difference must be exactly nothing, then the keys, tails and results
are shredded or removed from the scratch area.

## Results of part 1 (measured on Cloudflare, 2026-12-24)

126 merges of 20 shapes, six runs each, one merge an invocation: 756 runs, none failed; 713 of them have
their CPU (`cpuTime` from `wrangler tail`; the tail lost the others). `measured.json` holds every merge: what
its files hold and the CPU of its runs, cheapest first. WASM memory reached 84.9 MiB. A selection; "before" is
the price by rows and size that the merge had until then (D82), "price" the one fitted here:

| table | shape, merge | files | rows | million values | raw MiB | CPU ms | before | price |
|---|---|---|---|---|---|---|---|---|
| metric | `steady` more | 5 | 2,412,500 | 9.66 | 29.0 | 1,056–1,882 | 481 | 2,171 |
| metric | `constant` half | 4 | 4,753,200 | 19.01 | 38.0 | 2,571–2,925 | 481 | 4,092 |
| metric | `constant` day | 8 | 9,506,400 | 38.03 | 75.9 | 5,908–7,236 | 861 | 8,084 |
| metric | `noisy` eight | 7 | 1,417,500 | 5.69 | 23.7 | 733–1,396 | 2,900 | 1,347 |
| metric | `churn` eight | 8 | 416,000 | 1.87 | 21.1 | 221–519 | 1,223 | 476 |
| metric | `labels` eight | 8 | 51,200 | 0.23 | 32.7 | 61–141 | 557 | 297 |
| spans | `attributes12` both | 2 | 139,392 | 11.01 | 26.7 | 4,102–4,785 | 9,160 | 9,043 |
| spans | `services` eight | 8 | 341,064 | 19.44 | 9.6 | 5,524–6,092 | 22,269 | 15,700 |
| spans | `bare` eight | 8 | 341,064 | 19.44 | 7.9 | 7,035–8,711 | 22,269 | 15,692 |
| spans | `attributes128` eight | 8 | 22,520 | 7.00 | 16.9 | 4,269–4,711 | 1,564 | 5,788 |
| spans | `resources` eight | 8 | 22,520 | 12.68 | 19.9 | 8,467–9,606 | 1,564 | 10,343 |
| spans | `events` eight | 8 | 17,280 | 7.57 | 25.2 | 2,932–3,426 | 1,435 | 6,281 |
| spans | `links` eight | 4 | 4,704 | 2.66 | 19.7 | 937–2,318 | 10,109 | 2,325 |
| spans | `long` both | 2 | 1,200 | 0.07 | 68.7 | 141–341 | 2,611 | 498 |
| trace_index | `attributes12` both | 2 | 139,392 | 1.95 | 4.9 | 781–1,343 | 1,889 | 1,906 |
| trace_index | `bare` more | 3 | 426,330 | 5.97 | 14.9 | 3,662–4,447 | 5,496 | 5,621 |
| trace_index | `services` eight | 8 | 5,336 | 1.08 | 0.5 | 383–593 | 164 | 1,078 |
| logs | `lines` more | 3 | 157,981 | 2.05 | 34.1 | 1,327–2,476 | 10,722 | 3,070 |
| logs | `short` eight | 8 | 608,496 | 7.91 | 2.9 | 2,756–3,369 | 15,312 | 5,770 |
| logs | `metadata` eight | 8 | 29,680 | 7.87 | 3.6 | 3,124–4,846 | 842 | 5,767 |
| logs | `words` eight | 4 | 62,919 | 0.82 | 13.6 | 589–816 | 9,653 | 1,287 |
| logs | `stacks` both | 2 | 400 | 0.01 | 76.1 | 529–904 | 2,717 | 3,530 |
| logs | `noise` eight | 3 | 225 | 0.00 | 12.9 | 494–715 | 9,117 | 682 |

- **Values and bytes before compression say what a merge costs; rows and file size do not.** The dearest run
  of a day of constant series cost eight times its price before, of spans with 128 attributes on the span
  and on the resource six times, of log lines with 128 metadata entries six times; and lines of noise a
  tenth of theirs.
- **The prices**: ns a value and ms a MiB before compression: `metric_samples` 200 and 5, `metric_series` 100
  and 5, `spans` 800 and 5, `trace_index` 900 and 10, `logs` 700 and 45, and 100 ms a merge. No merge that
  they let the policy pick (at most 8 s) cost more in any run, but for small ones, by up to 0.46 s.
  Ordinary data (`steady`, `attributes12`, `lines`) is priced at 1.3 to 2.5 times its median.
- **The same merge costs up to 1.9 times as much in one run as in another**, in two groups: two kinds of
  machine. The prices are for the slower.

## Not settled

- **Second round** (prepared, not run): five more extremes (`typed`, `distinct`, `eventattrs`, `pairs`, `streams`) and
  twelve runs of each merge. They work on this machine; what they cost on Cloudflare is not known, and the prices
  may have to rise for them. The answer of `/merge` then also says how many merges its isolate has done
  (`nth`): whether the half second that small merges cost more is an isolate's first merges.
- **Part 2** (prepared, not run): its Worker bundles; it was never deployed.
- **The engine.** The prices are of `main`'s engine at c98a86f1. After a change of its merge, part 1 is due again.

## Deleted

2026-12-24, 04:48 UTC: `run.mjs down` deleted the Worker `viz-merge-probe` and the bucket `viz-merge-lake` with its 676
objects; the Worker, queues and KV namespace of part 2 never existed. `resources.mjs leftovers --stage
merge` lists nothing, and the inventory of the account names nothing of this spike. The key and the
tail are shredded. Cost, modelled: under US$0.10 (about 4 M CPU-ms, 1,100 requests, a few thousand R2
operations).
