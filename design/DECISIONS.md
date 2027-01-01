# viz — decision log

Each entry: the decision, the alternatives, why, and what would change it. Evidence lives in
`research/NN`.

## D1. A per-tenant ledger is the authority; the tail is joined to it by a fenced watermark

**Decision.** One Durable Object per tenant lists the live files of all that tenant's tables
and a watermark per shard. Rows not yet in a listed file are in exactly one shard. A query
reads one ledger version and asks shards for rows above the watermark; a shard that has
discarded past that watermark refuses and the query retries.

**Alternatives.** (a) Draft 2: visibility state inside Iceberg snapshots, one committer per
table. (b) Commit to Iceberg every few seconds and have no tail. (c) Cloudflare's managed
streaming ingest.

**Why.** Review showed (a) stalls ingest during a catalog outage, grows metadata with
tenants × days, cannot commit across tables atomically, and guarded truncation with a timer
rather than a fence (`REVIEW.md`). (b) collides with a 60-second practical commit floor and
per-operation billing. (c) has a 20-stream cap, no sort control and silent drops. The ledger
is one tenant's worth of state in one transactional store, which is the smallest thing that
can be proven correct.

**Would change if.** A single tenant's ledger cannot keep up (then: one ledger per shard
group).

## D2. Iceberg is a publication, not the write path

**Decision.** A per-cell publisher turns ledger changes into Iceberg snapshots every few
minutes. viz's own queries never read Iceberg metadata.

**Why.** External interoperability is the reason to have Iceberg; it does not need
second-level freshness. Decoupling means a slow, costly or broken catalog cannot lose data,
delay queries or stall ingest, and the publication can be checked against the ledgers.

**Accepted by the project owner on 2026-11-18** as a worthwhile compromise.

**Cost.** Two metadata forms exist. The ledger is authoritative; the scrubber proves the
Iceberg view equals it.

## D3. Tenant-pure files in shared tables; dedicated cells for direct access

**Decision.** Every data file holds one tenant. Small tenants share a cell's tables; a
tenant that needs direct Iceberg access, residency or scale gets a dedicated cell.

**Alternatives.** Table or namespace per tenant (research 04); shared files sorted by tenant
(research 05).

**Why.** Catalog operations are billed, so per-tenant tables cost dollars per tenant per
month in commits alone. Tenant-pure files make retention and erasure file drops and make
isolation checkable per file. Shared tables cannot be handed to a tenant's own engine
without exposing other tenants, hence dedicated cells for that.

## D3a. viz is the only writer; managed compaction off

**Why.** The one documented corruption incident on the managed stack involved two writers
disagreeing (research 11), and managed compaction is not documented to preserve sort order
or indexes.

## D4. Catalog behind an interface, with an R2-native implementation

**Decision.** Publish Iceberg metadata directly to R2 with conditional writes first; add
commits to the managed Iceberg REST catalog as a second implementation of the same interface.

**Why.** Interoperability with DuckDB, Spark, Trino and Snowflake is a product feature. The
managed catalog has no published limits, does not support jurisdiction buckets, and has an
open corruption report (research 01, 11). The ledger in the committer makes either
implementation rebuildable.

## D5. Rust core, TypeScript shell

**Decision.** Parsing, planning, Parquet encode/decode and evaluation live in a Rust crate
with no I/O. TypeScript owns bindings, HTTP, Iceberg metadata plumbing and orchestration.

**Alternatives.** Pure JS/TS with `hyparquet` and `icebird` (research 05); DataFusion or
DuckDB in WASM.

**Why.** No reusable PromQL evaluator exists in TS; the Rust `promql-parser` crate does
(research 06). A sans-I/O core is what makes deterministic simulation possible on a platform
with no first-party simulator (research 12), and the same code can run in a Container for
plans that exceed isolate limits. DataFusion and DuckDB are too large for a 128 MB isolate
with a 1 s startup limit.

**Evidence (2026-11-18, `bench/README.md`).** The same encode and rate-and-sum query
implemented both ways, each tuned, reading each other's files with identical results: Rust
compiled to WASM was 4–9× faster (encode 240 ms vs 1,030 ms; full-scan query 32 ms vs
291 ms), used 18–20 MB of WASM memory per query, and instantiated in under 10 ms. It stayed
about 4× ahead on a file encoded to favour JS. Measured in a sandbox, not on Cloudflare.

**Evidence on Cloudflare (2026-11-18, `spikes/s2-engine-in-worker/`).** Billed CPU per
query, net of receiving the file: 8.7 ms against 158 ms for the selective query and 70 ms
against 698 ms for the full scan. Rust is 10–18× cheaper in production, more than in the
sandbox. Production CPU is about twice the sandbox's wall time for Rust.

**Still open.** A zstd build for WASM, and sustained memory behaviour: single requests
overshot 128 MB without failing, which is not something to design to.

**Would change if.** Those checks fail; the pure-JS Parquet stack is plan B for I/O, with
evaluation still needing to be written.

## D6. Flat rows for samples and spans

**Decision.** One row per sample; one row per span; a separate per-day series table and a
trace index.

**Alternatives.** Chunk blobs per series-window (Cortex, Thanos, Mimir trials); nested
row-per-trace (Tempo).

**Why.** Flat rows are readable by any Iceberg engine, need no write-time assembly, and keep
row groups small. The estimated storage premium is a few dollars per million series per
month (research 03). Sorting spans by service and time measured far better for search, and
a trace index plus bloom filters covers lookups (research 04).

**Would change if.** Spike S6 shows flat samples above ~3 bytes each or too slow to decode.

## D7. Rules in packed ruler objects, classified by what they read

**Decision.** Many rules per ruler object, one tick, shared scans, state written on
transitions only. Each rule is classified at save time as tail, recent or rollup, and its
cost is shown.

**Why.** Scheduling shape dominates cost: an object per rule is about $60 per 1,000 rules
per month and a Workflow per rule about $690 (research 08). The often-quoted $0.35–0.50
applies only to rules answered from shard tails; review showed rules that read objects cost
dollars per thousand, so the design says which is which.

## D8. Agents are advisory, read-only and guard-triggered

**Decision.** Agentic monitors never page, never write to tenant systems, and run only when
a deterministic guard fires or a person asks.

**Why.** Published root-cause accuracy is 25–60% with material hallucination rates, and
log-borne prompt injection is demonstrated (research 08, 12).

## D9. Own dashboard spec, patch-based, digest-first

**Decision.** `viz.dashboard/v1`: small closed schema, stable panel ids, JSON Patch edits
with dry-run against real data, text digests as the agent-readable and accessible form.

**Alternative.** Adopt Perses verbatim.

**Why.** Perses is pre-1.0 with its spec being reorganised (research 09). The shape is kept
close enough that import and export are mechanical.

## D10. Per-signal tables

**Decision.** Separate tables for metrics, spans and logs, sharing resource attributes.

**Why.** Every production system examined stores signals separately, including those that
market a unified model (research 11). Profiles are deferred until the OpenTelemetry signal
is stable.

## D11. Route by sender, not by series

**Decision.** The shard key is the resource fingerprint (target labels or OTLP resource).

**Why.** Hashing by series sends one request to every shard and makes every query tail-read
every shard (review, platform C1). A sender-stable key keeps one request in one shard while
still giving each series exactly one home.

## D12. Encode outside the shard

**Decision.** Shards seal small segments; a stateless Worker sorts and encodes them.

**Why.** Sorting and encoding tens of MB inside a single-threaded 128 MB object blocks
acknowledgements and risks out-of-memory loops (review, platform C2, correctness 15).

## D13. Shards are pooled from the first line of code

**Decision (project owner, 2026-11-18, replacing an earlier choice the same day to defer
pooling).** The shard is built multi-tenant: each tenant's log inside a shard object is a
stream `(shard, tenant, incarnation)`. A dedicated tenant is a pool containing only itself,
so there is one code path.

**Why now.** Retrofitting tenancy into the write-ahead log later would touch every table,
key and invariant in the most correctness-sensitive component. Building it in costs one
extra key column.

**What it buys.** A small tenant's marginal cost is a share of a shard that is already
awake, instead of roughly $4 per month for one of its own. Tenants that need full isolation
are assigned a dedicated pool.

**Implemented** in `shard/` with tests for the properties pooling puts at risk: no
cross-tenant tail reads, per-tenant sequencing and dedup, backpressure that stops at the
tenant, per-stream discard. Shuffle-shard routing limits how many tenants share a whole
slot set.

**Open.** CPU fairness on the shared single thread, and behaviour under load.

## D14. Build order

**Decision (project owner, 2026-11-18).** Metrics, then traces and rules, then logs and
detection.

## D15. The publisher is never upstream of ingest

**Decision.** Shards discard on the ledger's acknowledgement, not on publication. The
publisher's backlog is the ledgers' R2 change logs; it applies net changes, so files added
and compacted away before publication are never published. A stalled publisher delays
external readers and physical deletes, nothing else. Publication lag has its own alert.
Managed-catalog publication is deferred until there is a concrete analytics or export need.

## D16. A design system is the ground truth for the interface

**Decision (project owner, 2026-11-18).** Design changes are reviewed against
`design-system/` by an expert reviewer before merging, and pull requests show before and
after images. Merging after an approving review does not need the owner, for now.

**The system.** Neutral greys with no hue; four full-strength action colours (blue, red,
green, yellow) that are the same in both themes and double as status marks beside a word;
one sans family (Schibsted Grotesk) for interface and reading text and a monospace for
data; small radii, hairlines and a single shadow. The first version used a serif; the owner
asked to try a sans with personality, and a side-by-side render of the same screen in the
serif and nine sans candidates settled it.

**Speed and feedback are requirements.** Input is acknowledged within a frame, local view
changes finish within 100 ms with no loading state, and feedback must be meaningful,
accurate and useful: progress is drawn only when measured. Budgets are in the rules and
the review rubric.

**Why these choices.** A hue-free interface means colour on screen is always data, state
or an action. One family gives one voice from 13 to 44 px. Every
text and control pairing is checked for contrast in both themes by
`design-system/tools/check.mjs`, and the chart palette by a colour-vision validator.

**Open.** No icon set; no React component package; the app does not use the system yet.

## D17. Query leaves are Durable Objects

**Decision.** The leaves that read R2 during a query are stateless Durable Objects taken
from a warm pool per cell, not Workers reached through service bindings.

**Evidence (measured on Cloudflare, 2026-11-18, `spikes/s1-fanout-r2/`).** R2 reads are
limited to six at a time per request, and a service-bound callee spends from its caller's
budget: 96 reads took 727–958 ms however they were divided. Across Durable Object leaves
the same 96 reads took 312 ms, and 192 reads took 173 ms. Waiting on 96 callees at once is
not limited in either case. One range read costs about 45 ms regardless of size below 1 MB.

**Cost.** A leaf object bills requests and duration like any Durable Object, and first use
of an object adds a few hundred milliseconds, so the pool must stay warm under load and
empty when idle.

**Would change if.** A different Worker script reached by service binding turns out to have
its own budget (not tested), or contention on shared warm leaves is worse than the cold
start it avoids.

## D18. Seals reach flush through a Queue, with a marker-driven sweep under it

(Restored 2026-11-18: D18–D21 were lost when this file was rewritten from an older copy the
same day. A second entry numbered D18, on self-monitoring, follows D22.)

**Decision.** A shard that seals a segment writes a `{tenant, shard}` message to an outbox
table in the same transaction and hands it to a Cloudflare Queue; the flush Worker is the
queue's consumer. The hourly sweep is the safety net, and it finds work by listing KV
markers that shards maintain, never by asking shards. Finding shards from the KV pool maps,
as first asked, would wake every shard every hour; that is the operator's `full` sweep,
with its limitation in `flush/README.md`.

**Alternatives.** (a) The shard calls the flush entrypoint directly (`ctx.waitUntil` plus a
sweep). (b) A sweep only. (c) The shard's own alarm re-notifies while segments are pending.

**Why.** (a) ties a flush run, which can take seconds and several R2 writes, to the
lifetime and the connection budget of the object that must stay free to acknowledge
writes, and gives no retry: every failure would wait for the sweep. The Queue supplies
at-least-once delivery, backoff, batching and a dead-letter queue. What it adds is a send
that can fail (covered by the outbox: the alarm retries it), duplicates (flush is
idempotent) and dead letters (written to R2 and logged; the sweep re-enqueues the stream).
(b) alone delays every flush by up to the sweep period. (c) would also work and needs no
KV, but a cron that asks every shard would wake idle objects, and the owner asked for a
sweep that is cheap when idle; the marker gives that.

**Easy to revisit.** The transport is one method, `Shard.announce`. Replacing the Queue
with a direct call changes that method and the consumer's entry point; the outbox, the
marker and the sweep stay.

**Would change if.** Queue delivery latency on Cloudflare makes freshly sealed data wait
noticeably (unmeasured; the tail keeps it queryable meanwhile), or the per-message cost
matters at high seal rates.

## D19. `series_id` stays a plain hash; locality is not bought with id bits

**Decision.** `contracts/BATCH.md` is unchanged: `series_id` is FNV-1a 64 of all labels.
`DESIGN.md` §5.1 no longer says the id begins with a hash of promoted labels.

**Evidence (measured here, `engine/storage/examples/locality.rs`, re-run 2026-11-18;
200,000 series, 50 metrics, skewed namespace/job/pod/route/status labels; both encodings
return identical results for every query).** Id (b): top 12 bits from a hash of
`namespace`, next 12 from a hash of `job`, low 40 from the full hash. One samples file of
all series, at three file shapes: 30, 60 and 120 samples per series (60, 120 and 240 row
groups of 100,000 rows; at 60 the file is 16–17 MB, the size of an as-built compaction
output for such a tenant). Bytes are the compressed row groups that row-group statistics
cannot exclude, which is how the engine prunes; "pages" is what a reader with page-level
statistics would fetch, which the engine does not have. Select is whole files in memory,
median of 5.

| Query | 30 / sample | 60 / sample | 120 / sample |
|---|---|---|---|
| `{namespace="ns-15"}` (2% of series), row-group bytes, (a) → (b) | 12.1 → 9.4 MB (1.3×) | 17.2 → 10.5 MB (1.6×) | 27.6 → 10.8 MB (2.6×) |
| same, page bytes | 12.1 → 2.1 MB (5.8×) | 17.2 → 1.6 MB (10.7×) | 26.7 → 1.6 MB (16.5×) |
| same, select | 344 → 280 ms | 462 → 328 ms | 654 → 312 ms |
| `{job="job-040"}`, row-group bytes | 12.1 → 9.2 MB (1.3×) | 17.2 → 10.3 MB (1.7×) | 27.6 → 10.3 MB (2.7×) |
| `{__name__="metric_01_total"}` (full-metric scan), row groups | 7 = 7 | 13 = 13 | 26 = 26 |
| same, bytes / select | 1.39 → 1.27 MB, 113 → 127 ms | 1.84 → 1.66 MB, 123 → 149 ms | 2.97 → 2.77 MB, 147 → 159 ms |
| `namespace` on that one metric, row-group bytes | 1.39 → 0.54 MB (2.6×) | 1.84 → 0.38 MB (4.8×) | 2.97 → 0.32 MB (9.3×) |

The samples file is 6–10% smaller with (b) and the series file 30% smaller.

**Why not.** The bar set for changing the id was at least 3× fewer bytes for
`{namespace="x"}` without hurting the other queries. As the engine reads (row groups), it
is 1.3–2.6×, below the bar at every shape; it passes only with page-level pruning, which
does not exist, or for a namespace matcher combined with a metric name in larger files.
The full-metric scan reads the same row groups and its select was 8–21% slower (single
runs on a noisy machine). And the id itself gets worse: with 40 bits left to distinguish
series that share a namespace and job, the expected number of colliding pairs among n such
series is n²/2⁴¹: 0.005 at 100,000, 0.45 at 1,000,000 (the default active-series limit),
against 3·10⁻⁸ for 64 bits. Nothing downstream detects a collision: two series with one id
are merged silently in every file and every query. The same locality is available without
that by sorting on a promoted-label column ahead of `series_id` (`contracts/TABLES.md`
already plans promoted columns), which costs a schema change instead of collision
resistance.

(An earlier version of this entry quoted only the one-metric row, 9.3×, as "the namespace
query". The decision did not change; its first reason did.)

**Would change if.** The engine gains page-level pruning (a page index), so that the 6–17×
by pages becomes bytes actually not read, AND ids become wider than 64 bits or `edge` or the
shard gains a collision check that makes a narrower hash safe.

## D20. Tombstones live in the ledger

**Decision.** The keys removed by `replace` and `expire` are recorded by the ledger, in the
transaction that removes them, with the ledger version and time of the removal. The
janitor is stateless and deletes only what the ledger's `deletable` returns.

**Alternative.** A per-tenant janitor Durable Object that is told about removals, or reads
them from the ledger's R2 log.

**Why.** "Removed", "logged" and "live" are all facts the ledger already holds, and it can
answer them in one synchronous read; a second object would learn of a removal in a
separate step that can be lost or reordered, and would have to ask the ledger whether the
removal is logged anyway. Keyed by version, the rule survives the planned change of the
log to segments (`contracts/LEDGER-LOG.md`) and gives the publisher's gate a place to go.

**Cost.** One more row write per removed key in the ledger, and a table that grows until
the janitor runs.

## D21. The active-series limit refuses new series by id; the shard meters, `edge` filters

**Decision.** `edge` sends each batch's series ids with it. The shard keeps, per stream, a
two-bucket sliding window of ids: an exact set while small, above that a HyperLogLog for
the count and a Bloom filter for membership. A batch that would take the stream over its
share of the tenant's limit is refused whole with the ids that are new and do not fit;
`edge` leaves those series out, sends the rest again, and tells the sender: **400** for
Remote Write, naming the limit and how many new series and samples were refused (the
samples of existing series are written), and `partial_success` for OTLP. (This replaces
"429 for Remote Write", reversed after review R-4: a sender that retries 429 resends the
same new series for ever and falls behind on the series the tenant already has; Remote
Write senders do not retry 4xx other than 429.)

**Alternatives.** (a) `edge` splits a batch into one per series. (b) A HyperLogLog alone.
(c) Refuse the whole request at the limit.

**Why.** (a) multiplies appends and row writes by the series count. (b) cannot say whether
an id has been seen: only about m/n of new ids move a register (0.4% at a million), so a
tenant at its limit could keep adding series. (c) stops the series a tenant already has,
which punishes it for someone's cardinality mistake. Returning the refused ids keeps the
shard ignorant of the batch format and costs one extra round trip only when a limit is hit.

**Share.** The tenant's limit is divided evenly over the slots it may use; a tenant whose
senders are unevenly spread hits one shard's share early.

**Would change if.** Limits need to be exact across shards (then the count moves to a
per-tenant object), or the Bloom filter's 1 MB ceiling (about 800,000 ids per bucket at 1%)
is reached by real tenants.

## D22. Which file wins a rewritten sample: a precedence the ledger assigns

**Decision.** Every live file has a precedence range the ledger assigns
(`contracts/ledger.ts`, `LiveFile`): a flush file ranks by the version of the `add_unit` that
admitted it; a compaction output covers `[min, max]` of its inputs of the same table and
day, and the ledger admits it only if no other live file of that table and day that
overlaps it in time ranks inside that range (else `conflict` with `blocking`). `plan` lists
files in ascending precedence; readers and compaction hand files to the engine in that
order, and the later file wins. This replaces "the one later in key order wins", which the
query Worker's engineer found wrong: keys sort as text, so a stream's tenth batch sorted
before its second, an older write could beat a newer one, and compaction baked that in.

**Alternatives.** (a) Sort keys numerically (zero-pad the sequence numbers): fixes one
stream's flush files, says nothing across streams or for compaction outputs, whose keys
carry no order. (b) Precedence per row: a version column in every samples file, kept by
merges, the reader taking the highest. Exact whatever is merged with what, but a schema
change for every reader, including the other engineers' query engine, and 8 bytes a row.
(c) Precedence = the newest input's, with no rule on what may be merged: wrong as soon as
a merge skips a file in between (a budget, an hour bucket), because the output would then
outrank that newer file with rows older than it.

**Why.** Files that can share a row (same table, day and overlapping time) end up with
disjoint ranges, so one number orders them, the read path stays "sort by a field" and the
file format does not change. The rule is checked in the one place that sees every live
file, in the same transaction as the swap. Admission order is the write order within a
stream (units are contiguous) and across streams once the shard-map handover is built
(DESIGN §4.1).

**Cost.** An hourly merge may not jump over a file of a neighbouring hour that overlaps it
in time and was admitted in between (a segment straddling the hour); such files wait until
their day closes, where merges are runs in precedence order and never jump. Tested: random
rewrites across flushes and compactions always read back as the latest write
(`stack/test/precedence.property.test.ts`).

**Would change if.** Merges get blocked often enough on real data that hours stay
unmerged (then: hour buckets by admission, or per-row precedence), or two streams can
write the same series concurrently (then admission order is not write order).

## D23. Monitoring viz with viz: one deployment, for performance (proposed)

**Status.** Proposed 2026-11-18 as a future goal and revised the same day on the owner's
direction; not built. Details in `design/SELF-MONITORING.md`.

**Proposal.** viz's own telemetry goes to a `viz-internal` tenant in the same deployment:
component metrics aggregated in memory and sent every 15 s, fire-and-forget; Cloudflare's
analytics pulled every minute for billed CPU, duration and R2 operations; one freshness
prober. The aim is understanding scaling and nominal performance, with cost per unit of
work measured rather than modelled.

**Owner's direction.** Keep it simple and avoid a second deployment. The first version
proposed a separate meta cell, an outside watcher and an off-platform heartbeat to survive
viz's own outages; those are deferred until viz carries traffic someone depends on.

**Accepted cost.** Shared fate: when viz is down, its view of itself is down too.
Cloudflare's own dashboard remains available for diagnosis.

## D24. Versioned Durable Object storage: one runner in `contracts/`, a `compat` floor, refusal

**Decision.** Every Durable Object class records `{component, version, compat}` in a table
`viz_schema` and opens its storage with `openSchema` (`contracts/schema.ts`) in its
constructor, inside `blockConcurrencyWhile`: the missing migrations and the new version row
commit in one `transactionSync`. Each migration declares `readableFrom`, the lowest schema
version a release must know to open storage it has touched; `compat` is the largest of those
applied. Code that finds `version` above what it knows opens the storage as it is when
`compat` allows, and otherwise refuses on every entry point (`schema_too_new`, 503, alarm
re-armed) and writes nothing. Formats outside SQLite carry a version by the rules of
`contracts/COMPATIBILITY.md`; readers refuse what they do not know. The runner is one shared
module in `contracts/`, imported by each component, not a copy per component. Implemented in
`control/`, `ruler/` and `publisher/`; `design/UPGRADES.md` lists what the others must do.

**Alternatives.** (a) `PRAGMA user_version`: smaller, but Durable Object SQLite does not
authorise it (measured: `SQLITE_AUTH` in workerd), and it holds one number, not the owner or a
compatibility floor. (b) A copy of the runner in each component, keeping "components depend
only on `contracts/`" trivially true. (c) No floor: every migration makes its release
forward-only. (d) A hash of the schema instead of a number, compared on open. (e) Versions per
row, migrated lazily when read.

**Why.** `contracts/` already carries small pure code that every component imports (`TENANT_ID`,
`ledgerLogKey`), and the runner is a contract in the same sense: the refusal behaviour and
the meaning of `compat` must be identical everywhere, so that a release tool can decide
rollback safety from `schemaRelease` alone; copies would drift. The runner has no I/O and no
platform types. The floor (c) matters because a rollback is the normal response to a bad
deploy (Cloudflare documents that a rollback re-assigns Durable Objects to old code on the
new storage): most changes are additive (a table, a nullable column) and should leave the
previous release a valid rollback target; only breaking ones make a release forward-only. A
schema hash (d) detects a difference but cannot say whether the older code may proceed.
Per-row versions (e) spread the decision over every read path and still need a floor.

**Cost.** One table and one row per object; a constructor that reads `sqlite_master` once;
every entry point checks a field. A refusal is an outage for the refused objects until the
newer release serves them again: safe, not available. The first versioned release cannot
protect itself from a rollback to code from before it, so it must be the rollback floor before
any migration 2 ships.

**Would change if.** Cloudflare authorises a richer storage metadata API (or `user_version`)
with the same transactional guarantee; or deploys become strictly forward-only (no
rollbacks), when `readableFrom` would always equal `version`; or a component needs a
migration too large for the constructor's 30 s, when backfills move to alarm-driven batches
under the same version row.

## D25. The MCP server uses the SDK v2 handler directly, not the `agents` wrapper

**Decision.** `mcp/` serves MCP with `createMcpHandler` from `@modelcontextprotocol/server`
2.4.0 (the TypeScript SDK's v2 line, implementing the 2026-07-28 revision), on a plain
Worker. The Worker does its own routing, Origin check and authentication in front of it.

**Alternatives.** (a) `createMcpHandler` from `agents` 0.33.0 (`agents/mcp/server`), which
wraps the same SDK v2 handler and adds route matching, CORS, Origin/Host checks and an
`AsyncLocalStorage` auth context. (b) `McpAgent` from `agents`, a Durable Object per session.
(c) `@modelcontextprotocol/sdk` 1.x, the sessionful v1 line.

**Why.** All three run in workerd (checked: `mcp/` `npm run spike:libs`). The wrapper (a)
adds what this Worker already does itself, plus a dependency tree (`yaml`, `nanoid`,
`capnweb`, `partysocket`, OpenTelemetry, …) and `nodejs_compat`. `McpAgent` (b) is marked
deprecated and feature-frozen in its own types, and needs sessions this server does not
keep (D26). The v1 SDK (c) is built around sessions; its client is still used in tests as
the 2025-era client.

**Would change if.** viz adopts `@cloudflare/workers-oauth-provider` and its integration turns
out to need the wrapper (it wraps any `fetch` handler, so probably not), or the SDK v2 line
stops supporting Workers without `nodejs_compat`.

## D26. The MCP server is stateless: a server per request, no sessions

**Decision.** Every HTTP request to `/mcp` builds a fresh server; nothing is kept between
requests. Revision 2026-07-28 is served natively (per-request `_meta`, `server/discover`, no
`initialize`); 2025-11-25, 2025-06-18 and 2025-03-26 clients are served through the SDK's
stateless legacy path (`initialize` and `ping` answered, no session id). `GET` and `DELETE
/mcp` are 405. Paging state travels in cursors bound to the tool and its arguments, with the
time range and dashboard revision pinned.

**Alternatives.** (a) Sessions held in a Durable Object per session (`McpAgent`). (b)
Sessions in KV. (c) Sessionful only for the 2025 revisions.

**Why.** The spec became stateless at 2026-07-28 (research 09 §2.1, 08 §5.4), and nothing
the tools do needs server-side state: identity is checked against the control plane on
every request, and a cursor carries what a next page needs. A Durable Object per session would
put a stateful hop and a billable object on every agent call for no behaviour; KV cannot
give a session read-your-writes. Costs: no server-initiated messages (`subscriptions`,
progress, `logging/setLevel` are not offered), and every page re-runs its queries.

**Would change if.** viz needs server-to-client notifications (subscriptions to a monitor or
a dashboard), or measured re-query cost of paging dominates an agent's spend.

## D27. The JSON agent API mirrors the MCP tools, one dispatcher for both

**Decision.** `mcp/` also serves the same tools as plain JSON: `POST /api/v1/agent/tools/{name}`
with the tool's arguments as the body, plus resources and prompts under `/api/v1/agent/…`.
Both surfaces go through one dispatcher (scopes, argument schema, budget hook, counters), so
a call returns the same text and structure on either; tool errors carry their HTTP status.

**Alternatives.** (a) MCP only. (b) A REST design of its own (resources per noun, e.g.
`GET /dashboards/{id}/digest`), with MCP tools calling it. (c) Agents use the control plane
and the Prometheus API directly.

**Why.** Agent hosts without MCP, scripts, the agentic monitors' Workflows (DESIGN §7) and
tests need the same operations; one dispatcher means one place for scopes, cleaning of
untrusted text and budgets, and a test asserts the two surfaces answer identically. A REST
design of its own (b) would be a second contract to keep equal to the first. The underlying
APIs (c) return raw data with tenant text unfenced and no token budget, which is what the
tools exist to avoid.

**Would change if.** The in-app assistant or the UI needs operations that are not tools (then
they belong in the control plane or query APIs), or a tool's arguments stop being
expressible as one JSON object.

## D28. Per-identity agent budgets are returned counters, not server-side counters

**Decision.** Every agent tool result carries `usage` (queries, series, points, upstream calls,
milliseconds); the caller (an agent host, AI Gateway, or an agentic monitor's Workflow with
per-run and per-day budgets, research 08 §6.4) sums them and stops. Each single call is
bounded by the server's limits, and the query service enforces the tenant's own. A
`BudgetHook { admit, record }` in `mcp/src/session.ts` is the seam for a server-side cap.

**Alternatives.** (a) Counters in KV per identity. (b) Counters in a Durable Object per
identity or tenant.

**Why.** KV has no atomic increment, allows about one write per second per key and propagates
in tens of seconds, so a per-call counter under-counts concurrent calls by design while
costing a write per call: it would look like enforcement without being it. A Durable Object
(b) is exact but puts a stateful hop on every call of a surface that is otherwise stateless
(D26).

**Would change if.** Agents that do not budget themselves become common enough that a tenant
needs a hard server-side cap; then (b), behind the existing hook.

## D29. Agents propose and a person applies, including new dashboards

**Decision.** An agent identity's dashboard writes are proposals: named changes to an existing
dashboard, or a whole new dashboard (`POST /api/v1/control/proposals`), reviewed and applied by
a person in the control plane. `write_dashboard` mode `apply` is refused for an agent (403
with an offer to propose) rather than silently turned into a proposal; whether a caller may
apply comes from the control plane's `whoami` (`mayApply`). The agent surface has no apply,
approve, revert or delete tool, and it does not honour `admin`: agent keys get explicit
scopes. A tenant can let agents apply (`agentsMayApply`). Applying a proposal, of whatever kind and whoever wrote it,
follows the same rule as a direct write (since 2026-12-24 for a change too, so that "a person applies" holds with several
agents).

**Alternatives.** (a) The control plane turns an agent's apply into a proposal and says so
(its behaviour for `PATCH`), with the agent surface passing that through. (b) New dashboards
are not proposable: an agent can only describe one in text. (c) A creation proposal stored
apart from proposals (its own table), or as a JSON Patch replacing the document root.
(d) `admin` honoured on the agent surface as it is in the control plane.

**Why.** D8: agents are advisory; a person decides what changes. A silent proposal (a) leaves
an agent believing it applied something. Without creation proposals (b) the commonest agent
task, "build a dashboard for X", ends in text a person must paste. A creation is a row of
the same proposals table with an additive nullable `spec` column (control schema version 2),
so review, expiry, decline, listing and caps are shared, and the previous release stays a
valid rollback target; a separate table (c) duplicates all of that, and a root-replacing
patch hides a creation in the shape of a change, which every path that handles changes
(rebase check, partial apply, edit) would then have to recognise anyway.
`admin` is total in the control plane (keys, settings, `agentsMayApply`), so honouring it
here (d) would let an agent key escape every agent rule.

**Would change if.** People routinely approve agent changes without reading them (then the
review is theatre and the rule should be revisited with data), or `user` identities with
roles arrive and replace keys for people.

## D30. An unreferenced compaction output is deleted only once an input of it is gone for good

**Decision.** A compaction step never deletes its outputs, not even when `replace` answers
`conflict`. Every output carries the list of its inputs as R2 custom metadata (`viz-inputs`,
`{"v":1,"inputs":[…]}`, checked against the `inputs16` in its key). The orphan sweep
(`janitor/`) deletes an output that the ledger neither lists nor tombstones only when one of
its inputs is **gone for good**: not live in the same ledger read, and its object absent from
the sweep's listing. Objects are deleted only after a logged removal (purge) or once they can
never be listed (this sweep, by the same rules), so such an input never becomes live again,
and `replace` admits an output only with every input live. Compaction output keys are
unchanged. Replaces the earlier rule, which deleted an unreferenced output by its R2 upload
age (≥ max(24 h, 2 × the step deadline)) and let a conflicted step delete its outputs when the
ledger did not know them. Alongside it, for flush files (spec F15): a newer incarnation of a
stream makes an older incarnation's file dead only once that newer incarnation has a logged
unit, which proves its registration is logged.

**Why it was needed.** Output keys are a function of the inputs, so a retry ADOPTS the objects
an earlier attempt left (`exists`). The adopted object keeps its old upload time, so the
sweep could judge it by an age that says nothing about the step now holding it, and delete
it between that step's PUT and its `replace`: a live file with no object, then its inputs
purged (review R-2; the protocol model's F13). And "an input is gone, so no step can list
these outputs" was false while the input's removal was unlogged: a ledger rebuilt from its
log brings the input back and an identical step commits the very objects the conflicted
step deleted (the model's F14, critical). Both are acknowledged-row loss (I1, I11).

**Alternatives.** (a) **Step-unique output keys** (the model's fix for F13/F14): a fresh step
id in every output key, so no step adopts or deletes another's object; a conflicted step
deletes only its own outputs, and only once the conflicting removal is logged; the sweep
keeps its age rule. Sound, and checked by the model, but it changes the key format of
`contracts/TABLES.md` (a format change under `contracts/COMPATIBILITY.md` §3.4, read by query,
the publisher and the sweep), turns every retry into a new pair of objects to be cleaned up
(no adoption), and keeps the sweep's safety resting on two clocks (the Worker's step deadline
against R2's upload time). (b) **An intent in the ledger** before the PUTs (the reviewer's
suggestion), which `orphanCheck` reports as known: needs new ledger state and RPCs, and with
adopted keys still races (the sweep may judge before the retry records its intent; R2 deletes
are not conditional), so it needs (a) as well. (c) **Refresh the upload time on adoption**
(re-PUT): does not close it; the sweep decided on its earlier listing. (d) **HEAD and re-PUT
after `replace`**: narrows the window, does not close it. (e) **Never adopt; fail the step on
an existing object**: a crashed attempt then blocks its job until the sweep removes the
leftover.

**Why this one.** It closes R-2, F13 and F14 with one rule that rests on ledger facts already
monotone (a removed key whose object is gone never returns), as D20 did for removals, and on
no clock. Nothing on the step's path is added: the record rides on the PUT the step already
makes. No contract or key format changes; the only new persisted format is the versioned
metadata record, which compact writes and janitor reads (golden files in both). A retry still
adopts its predecessor's objects, so a crash costs no extra objects.

**Cost.** A leftover output lives until one of its inputs is purged (the inputs' delete grace,
then the next orphan sweep, at most daily), or for as long as its inputs stay live: R2 bytes,
not correctness, and bounded by retention. An output whose record is missing or unreadable is
never deleted automatically (reported as `unknown_inputs`). A merge whose input names exceed
6 KB of metadata is refused (`too_many_inputs`; about 25 pairs at 120-byte keys; the
budget allows 8). The sweep lists with metadata and asks the ledger about the missing inputs
of each unreferenced output in the same read.

**Would change if.** R2 offers a conditional delete (then the sweep could delete exactly the
version it judged, and age would do); the ledger gains intents or leases for other reasons;
merges need more inputs than metadata holds (then the record moves to a sidecar object or
the keys become step-unique, alternative (a)); or leftovers accumulate enough to matter.

## D31. Split execution: leaves own ranges of series keys, aggregate exactly, and are counted by samples and by series

**Decision.** A PromQL query whose every selector sits inside a decomposable aggregation
(`sum`, `avg`, `count`, `group`, `min`, `max`, `stddev`, `stdvar`, `topk`, `bottomk`,
`count_values` over a series-local argument) is split over `L` leaf Durable Objects when one
isolate is not enough. Part `j` owns the series whose key (the `series_id`, or a hash of the
labels the argument cannot change) falls in `[j·2^64/L, (j+1)·2^64/L)`, so every sample of a
series, lake and tail, reaches one leaf (I17). Leaves pull their part's rows from reader
leaves (one call per group of at most six files) and the coordinator cuts the tail by part.
Every aggregation is computed exactly and order-independently (exact sums rounded once,
total orders for `min`/`max`/`topk`), so a split answer is byte-identical to one place.
**`L` is the larger of two counts**, each at three quarters of one isolate's limit: the scan
bound (plus tail) over `maxSamples`, and the series the query loads, estimated from the
series files' row groups before any fetch, over `maxSeries`. A query splits when either is
above its threshold (`splitAboveSamples`, `splitAboveSeries`), or its files do not fit one
place. `/api/v1/plan` returns that decision from the ledger and, since D138, the series files of the range.

**Why.** Sized by samples alone, a query over many series with few samples each ran in one
place, or on too few leaves, and was refused by `max_series`: measured here, `sum by (job)`
over 100,000 series was refused after materialising 87 MiB, where 7 leaves answer it
(`query/CARDINALITY.md`). Exact aggregation is what makes split results comparable byte for
byte with one place; a Neumaier sum cannot be exact under a different order.

**Alternatives.** (a) Split by file or by time: a series' rows in several leaves, wrong for
`rate` across the seam and double counting. (b) Ship every series' values to the coordinator:
not compact. (c) Leaves read every file themselves: six reads in flight per object, about
100 sequential waves for a day of flush files. (d) Learn `L` from the leaves' counts after a
first round (re-split): robust to a bad estimate but pays a whole extra read; kept as the
fallback if the estimate proves unreliable. (e) Partials as Arrow IPC (DESIGN §6.2 as first
written): the binary form here is smaller and exact.

**Cost.** Every part reads every file and decodes its `series_id` column (`L`-fold reads
until row groups are cut by key range); extracts cross RPC at 20 bytes a row. A sum can
differ from Prometheus' compensated sum in the last bit (it is the correctly rounded one).
The series estimate counts whole row groups (high for a small metric among large ones), and
is low when a shard's segments are shorter than one scrape interval.

**Would change if.** Row groups are cut by `series_id` within a metric (then a part reads only
its key range and `L` costs little), or Prometheus-identical last bits matter more than split
invariance, or the estimate misleads in production (then alternative (d)).

## D32. Read-side cardinality: exact counting with caps sized to the isolate; no sketch yet

**Decision.** `/api/v1/status/tsdb` and `/api/v1/status/cardinality` count exactly, from
`metric_series` files and tail series tables (no sample is read), in one place or over
leaves that each own a range of `series_id`s. Distinct series and distinct label pairs plus
(metric, label, value) triples are capped (`maxCardinalitySeries` 1,000,000,
`maxCardinalityPairs` 400,000); above a cap the report is refused, naming it, never
approximated. The report is counted over leaves when the series files hold more than
`cardinalitySplitAboveSeries` (50,000) series. The write path keeps its approximate
active-series limit (D21: HyperLogLog and Bloom filter); that is admission, not reporting.

**Why.** Below the caps the error is zero, which is what a person cutting cardinality needs
to trust. The caps are where memory runs out: measured here, the coordinator's merge holds
about 130 bytes of WASM memory per distinct pair or triple (25.9 MiB for 200,000), and one
place 51.9 MiB for 100,000 series. The earlier pair cap of 2,000,000 would have let a merge
reach about 260 MiB before refusing, past a 128 MB isolate (natively it reached 288 MiB at
1,000,000 unique values and was then refused).

**Alternatives.** (a) HyperLogLog per label name for distinct values and pairs, and a
heavy-hitter sketch (SpaceSaving) for top pairs: memory bounded whatever the cardinality,
about 1.6 % error at 1 KiB per counter, but approximate exactly where a person decides what to
drop. (b) A streaming merge of summaries sorted by (label, value): exact, memory about the
summaries' bytes (30 MiB at 1,000,000 unique values) instead of 280 MiB of hash maps; the
first thing to build if tenants hit the cap. (c) No caps: an isolate dies instead of a 422.

**Would change if.** Tenants hit the pair cap in practice (build (b), then raise the cap), or a
report over a window wider than the caps allow is needed (then (a), labelled approximate).

## D33. Anomaly rules that do not page default to robust z with the quantile spread; pages stay on a static threshold; the other detectors explain

(Rewritten 2026-11-19. **This replaces the earlier D33**, "Anomaly rules page on EWMA or a static
threshold; the other detectors explain", which made EWMA the default for rules that do not page and
marked the quantile spread as unvalidated. Its "would change if" came true: the quantile spread held
its score on data it had not seen. Its clause that burn rate was to compile to recording rules had
already been replaced by D42: an SLO is its own rule kind.)

**Decision.** An anomaly rule (`contracts/rules.ts`, version 2; the text of its defaults changed with
no version change, since the stored form did not) that names no detector and does not page uses the
robust z-score with the quantile spread: k 2 times the 99th percentile of |x − median| over the
trailing 1,500 points, severity `ticket`. With `severity: page` and no detector it is a static
threshold, and the author gives the level. `robust_z` and `seasonal` named without a spread get the
quantile spread with the configuration frozen on NAB (robust z as above; seasonal 1 season, k 2,
adapt robust); `spread: "mad"` gets the library's own defaults, with a warning that quotes both
benchmarks. EWMA stays nameable, warned with both numbers. CUSUM defaults to `info` and may not
page; STL and PELT are not rule detectors; burn rate is the SLO rule kind (D42). The window is the
largest whose stored state fitted the per-series limit (64 KiB) for any values while state was
stored as JSON; the configuration frozen with a 4,000-point window can be named and is refused at
save over that limit, with what it is and what fits (once D60's ring blocks are written, in a later
release, it fits, and is still not the default). Defaults are resolved and written out when a rule is saved, so every rule stored
before keeps what it was saved with; a rule saved again over a stored one (the same group, and the
same monitor id, or the same name and expression) keeps, for each field it leaves out, the stored
value that was the default when it was stored, and the save says so. The guide, served at
`GET /api/v1/monitors/detectors` from one copy in `ruler/src/anomaly.ts`, labels every number with
its kind of evidence: held out, confirmed or not confirmed on unseen data, post hoc.

**Alternatives.** (a) Keep EWMA (the earlier D33). (b) The confirmed configuration as frozen, window
4,000: raise the per-series state limit to about 150 KB, or store the window incrementally (blocks
of rows, a point appended each tick) and raise the limit for this detector. (c) A window of 1,000
points (about 37 KB, 28 series a rule). (d) The window in time on 5-minute rollups (4,000 points =
14 days), which SMD did not test. (e) The window at the edge of the save-time estimate (1,781
points at 36 bytes a point). (f) Resolve defaults at evaluation, so that every rule follows today's
defaults. (g) Resolve them afresh at every save, stored rule or not. (h) The quantile spread for
pages too.

**Why.** On SMD (28 servers' metrics; every parameter frozen on NAB before SMD was fetched;
`anomaly/README.md`) the frozen robust z with the quantile spread scored 42.8 (NAB held out 44.8),
the static threshold 16.4 and EWMA 10.4: robust z − EWMA +32.4 [20.7, 48.7] (95%, machine
bootstrap), event F1 0.441 against 0.206, which is the earlier D33's condition met by a rule written
in advance. EWMA did not hold (below the threshold in every profile), so (a) keeps a default that
failed on data it had not seen. The frozen window needs about 145 KB of state a series, over the
ruler's 64 KiB. The rule the project lead set: measure, held out on NAB, the largest window that
fits, and adopt it if it beats EWMA and the threshold held out on NAB and on SMD; else keep EWMA.
1,500 points is that window by the longest number encoding (39.7 bytes a point; 60.9 KB a series
with eight labels and an explanation, measured here). Measured here (`ruler/tools/anomaly-default/`):
NAB held out (window fixed, k chosen on each half) 42.6 / 29.7 / 55.4 (standard / low FP / low FN),
against EWMA 30.1 / 3.9 / 40.8 and the threshold 21.8 / 5.5 / 32.7; SMD (window 1,500, k 2)
42.5 / 21.2 / 50.8, +32.0 [20.6, 48.1] over EWMA and +26.0 [14.6, 35.1] over the threshold. The SMD
figure is **post hoc**: only the 4,000-point window was pre-registered, and k was fixed at the frozen
2 before the run. (c) scored lower on both (NAB 39.4, SMD 37.6, post hoc) and below the threshold in
SMD's low-FP profile (9.9 against 15.5). (e) passes the save check, but values that print long reach
72 KB and are refused at run time. (b) needs a storage change and a larger budget; (d) is untested.
(f) would change stored rules at the upgrade; (g) would change a rule whenever a pipeline re-applies
an unchanged rule file. (h): on SMD the quantile spread's low-FP lead over the threshold is not
significant (+7.5 [−8.8, 19.7] at 4,000 points, +5.7 [−12.4, 19.0] at 1,500) and it raised about
eight times the threshold's unmatched alarms per machine-day (12.2 against 1.5).

**Cost.** State: about 55 KB a series as JSON (estimate; 1.4 KB for EWMA), so a default rule keeps
at most 18 series (1 MiB a rule; it was 100), and a shard holds about 16 such rules at their cap
(16 MiB). The release that turns on D60's writer (Float64 ring blocks) brings about 18.8 KB a series
(estimate; 17.8 KB measured here, whatever the values): 55 series a rule.
CPU, by the D51 model (extrapolated: its robust z prices were calibrated at 3,992 and 11,768 bytes of
state, here 55,400): 0.35 ms a point, so a warm-up costs 0.53 s a series and the 5 s budget warms
about 9 series; a rule with more starts cold and warms live (it scores after 20 points; its window is
full after 25 h at a 1-minute interval). In Node here the per-point cost grew 4.4–5.6 times from 288
to 1,500 points, the model 4.5 times; it is not measured in workerd at this size. Each tick
serialises and writes each series' state (whole batches per row: 2 rows and 879 KB a tick at 18
series, measured); with D60's writer on, the head and the current block (2 rows, 13 KB).
The 4,000-point configuration: 0.92 ms a point by the same model (3.7 s
to warm one series), at most 7 series a rule, where its limit is raised; 22 within the default
limits once D60's ring blocks are written (46.1 KB a series measured here). A rule saved again may keep EWMA indefinitely; each
such save warns. The evidence is two public benchmarks, nothing measured on viz's own data, and the
chosen window's SMD score is post hoc.

**Would change if.** viz's own labelled incidents rank the detectors differently; a third benchmark
contradicts SMD; the window's state can be stored incrementally (then the frozen 4,000 points, or a
window in time on rollups: D60 does this, read now and written from a later release, where the
4,000-point window fits; the default stays 1,500 until this decision is taken again, with the
warm-up of a 4,000-point rule measured in workerd); the CPU model, measured in workerd at 1,500 points, prices warm-ups
higher (then a smaller window or a larger budget); or a detector gains a calibrated false-alarm rate
fit to page.

## D34. The publisher is nudged by the maintenance run and driven by its own alarm; no cron, no queue

**Decision.** Every maintenance run (`stack/src/maintain.ts`, the consumer of `viz-maint`)
nudges its cell's publisher (since D113 before its merges, and again if they changed the ledger) with
`nudge(PUBLISHER, cell, [tenant])`
(`publisher/src/nudge.ts`): one RPC to `Publisher.notify`, which writes the tenant to
`pending` and a `publish` deadline (`publishIntervalMs`, 2 min, after the first nudge, so
nudges coalesce into one commit per table). The nudge is best effort and bounded (2 s); if it
is not recorded, the run marks the tenant due an hour later, so the hourly cron runs it again
and it nudges again. The publisher's one alarm serves every deadline it has, kept as rows of
`due` (storage migration 2, additive): `publish` (and its retry after a hole, a refusal or a
backlog, `retryMs`), `sweep` (an orphan grace period after a commit or a failed attempt, then
the grace end of what it marked) and `expire:<table>` (when the newest snapshot has been the newest
for the window, so one expiry drops all the others; until D113 the newest two were kept whatever
their age). The alarm is set at the earliest
deadline and deleted when there is none. Nothing on the ingest or flush path, and nothing in
the cron, calls the publisher. As built in `publisher/`, and **wired since 2026-11-19**:
`stack/wrangler.jsonc` binds `PUBLISHER` (class `Publisher` of viz-publisher, which deploys
first), a run (`stack/src/maintain.ts`) nudges only when that binding
exists, and the janitor's purge also waits for the publisher's `safeToDelete`
(`stack/README.md`, "The publisher wired in"; on Cloudflare, `deploy/README.md`, Trial 3).
A tenant whose only waiting tombstones are held back by the publisher is looked at again after
6 h, not every delete grace (1 h): a release comes at the earliest a day after the removal is
published (since D113 also in a cell that publishes nothing more). Would change if the publisher told the janitor when it releases a tenant's keys.

**Alternatives.** (a) The ledger's drain nudges after writing a segment: the exact moment a
change becomes readable, but it puts a publisher call on the drain, which shards wait on for
`logged` (D15), and on every drain (up to five a second per busy tenant), in the component
that most needs to stay simple. (b) A `viz-publish` queue fed by the ledger or by flush: a
send, three queue operations and a consumer invocation per message where one RPC does, and
the queue's retries are not needed (the publisher's `pending` row is the durable part).
(c) The hourly cron calls `publish()`: lists every tenant's log every hour and wakes the
publisher every hour while idle. (d) The flush consumer's `onFlushed` nudges: covers units
but not the ledger changes the maintenance run makes (compaction, retention). (e) No
deadlines table: the expiry and sweep schedule cannot survive the alarm being re-set for a
publish, so they would need a periodic wake.

**Why.** Every ledger change comes from a flush or a maintenance run, and every flush that
changed something already causes a maintenance run (D18, R-11(b)); a run's own `replace` or
`expire` leaves tombstones, whose purge brings another run once the removal is logged. So a
nudge at the end of each run reaches the publisher after every change is in R2, at the cost
of one RPC per run, with no new state outside the publisher and no change to the ledger. A
change logged after the publisher read the log (the drain runs 200 ms after the commit) is
published at the next nudge; the purge's run guarantees one. A ledger that starts a new
incarnation without any change starts it from what R2 holds, which is what was published, so
the re-base can wait for the next nudge. Idle cost: zero. A deployment whose maintenance
markers are not due sends no nudge (stack/test/triggers.test.ts), and after its last commit
the publisher's alarm runs a bounded number of times (5 in `publisher/test/triggers.test.ts`:
a sweep, one expiry per table, the sweep that marks and the one that deletes) and is deleted.

**Cost.** Publication lags a change by up to `publishIntervalMs` after its maintenance run,
and by up to the delete grace (1 h) in the rare case that the drain was later than the
publish. A tenant stopped by a hole, a corrupt or an unsupported segment is retried every
`retryMs` (1 min) for as long as it lasts: a wake and a few R2 operations per minute, not
backed off. One SQLite table more in the publisher (migration 2, `readableFrom` 1: release 1
on this storage publishes on nudges and loses only the expiry and sweep deadlines). The
publisher was never deployed, so the bootstrapping rule (COMPATIBILITY.md §6, no migration 2
before the first versioned release is the floor) protects no deployment here; the first
release deployed carries both migrations.

**Would change if.** Maintenance runs stop following every flush (then the flush consumer
nudges as well); publication must be fresher than a few minutes (then the ledger's drain
nudges, with the call kept off its critical path); or the nudge RPC rate to one publisher
object becomes a hot spot (then the maintenance consumer nudges once per batch).

## D35. viz is Apache-2.0; TraceQL and LogQL are clean-room

**Decision.** The owner chose Apache-2.0 for viz (2026-11-19). The query engines for TraceQL
and LogQL, whose reference implementations (Grafana Tempo and Loki) are AGPL-3.0, are written
clean-room from public documentation and checked against Tempo and Loki only as black boxes
run at test time; their test suites are fetched at test time and never stored. An earlier
TraceQL crate that transcribed Tempo's parser tables, ported its evaluator and vendored its
tests was removed from the tree and is not shipped.

**Alternatives.** AGPL-3.0 for all of viz, keeping the ported crate (simplest; every operator
of a modified viz as a service must publish its source, and permissive or closed reuse is
ruled out). Keeping TraceQL out of viz (no trace queries).

**Why.** Everything else in viz is original or permissively licensed, the parsers are
contained pieces, and differential testing against the real engines makes a clean-room
rewrite checkable. Apache-2.0 keeps every later licensing option open.

**Would change if.** A clean-room engine cannot reach useful conformance in reasonable time,
or the owner decides viz should be copyleft.

## D36. The ledger answers after its SQLite commit and logs to R2 in batched segments; an incarnation's base is in R2 before it commits

**Decision.** A ledger mutation commits its change to an outbox table in the same SQLite
transaction and answers. Its alarm (200 ms after the first unlogged commit; a commit also
starts a drain once one is due) writes every pending change as one immutable segment
object per drain, `If-None-Match: *`, after recording the segment's bounds durably, and
deletes those rows and advances each stream's *logged* watermark only once the PUT
returned; a retry writes exactly the recorded segment. Shards may still discard only up to
the logged watermark. A checkpoint (the whole state) is written after at least 256 segments
and only once the log since the last checkpoint is as large as it, and replaces the older
one; segments are kept. The state is bounded: `addUnit` answers `full` above 16 MiB of
estimated state. The release is forward-only for the ledger's storage (schema migration 2,
`readableFrom` 2); after a rollback that drained the first layout anyway, the roll-forward
restarts the incarnation from SQLite, and a rebuild refuses an incarnation holding both
layouts.
Starting an incarnation (a new tenant, storage loss, or storage still on the first layout)
runs outside `blockConcurrencyWhile`: requests wait at most 2 s and are then refused as
retryable (`ledger_unavailable`), and the incarnation's base segment is written to R2
**before** SQLite commits the incarnation, so one incarnation number never names two
histories. Contract: `contracts/LEDGER-LOG.md`; code: `ledger/src/ledger.ts`. **The checkpoint
format and the 16 MiB size limit described here are replaced by D47** (2026-11-19: alternative
(h) below, built); the rest stands.

**Alternatives.** (a) As built before: one R2 object per change, written before the
mutation answers. (b) One object per change, written in the background. (c) Group commit
on the request path: concurrent mutations share one segment PUT and are answered after it.
(d) The log in another Durable Object or in D1 instead of R2. (e) Rebuild inside
`blockConcurrencyWhile`, as before, with checkpoints only. (f) Commit the incarnation first
and write its base with the first drain (the plan before the protocol model). For
checkpoints: (g) every N segments (as first built); (h) the state written as many lines
across several drains from a snapshot, with a rebuild that streams into SQLite. For the
rollout: (i) two releases, readers first; (j) after a rollback, stay stuck until an operator
acts.

**Why.** (a) admitted about one unit per second (S4): an R2 PUT takes 0.17–0.4 s whatever
its size and AGENTS.md forbids one on the acknowledgement path. (b) keeps one Class A write
per change and a strictly ordered queue of PUTs, so the drain falls behind at the rates
that matter (17 units/s per large tenant). (c) still puts a PUT on every acknowledgement
and couples callers' latency to R2's tail. (d) moves the durability problem rather than
solving it, and a rebuild would depend on a second stateful service. The SQLite commit is
already durable; what R2 adds is survival of storage loss, and the shards' discard rule
already waits for that. (e) failed the review (R-3): a rebuild over about 600 per-change
objects already takes 29 s on Cloudflare, where about 30 s resets the object, so the
tenant could never serve again. (f) is the model's trace F11: two storage losses before a
first drain start the same incarnation number with different contents.

For checkpoints, (g) failed review S-2: a checkpoint is the whole state, so at a busy tenant's
write rate it costs seconds of blocked object and tens of GB of R2 a day per tenant; tying it
to the log's volume bounds both by the log. (h) is the real fix for large states and is not
built: until it is, the size limit keeps a base, a checkpoint and a rebuild inside one
isolate, and refuses (retryably, explicitly) rather than letting the object reset. For the
rollout, (i) had no earlier release to protect (no ledger was in production); the boundary is
made real by the version row instead. (j) is what happens for any other break in the log;
the rollback's own signature is healed at once because SQLite holds every committed change
and the protocol model checks that fix (review S-1).

**Measured** (on Cloudflare, `spikes/s4-ledger-scale/`, 2026-11-19, n = 3, 20 s runs): with
eight writers, 234–422 units per second against 1.7–3.3 for (a) the same day; `addUnit`
median 16–31 ms against 2.3–4.1 s; logged watermark caught up 0.2–0.8 s after the last
unit. Rebuild of 5,008 changes from 104 segments: 5.4 s, state identical.

**Cost of it.** Changes committed but not yet in a segment when storage is lost are lost,
as before (one drain cycle, about 0.2–1 s at load). Flush acknowledges shards a drain cycle
later, so a flush run usually ends `awaitingLog` and its queue message is retried once.
An outbox row is one SQLite value, so one change is limited to Cloudflare's 2 MB per value.

**Would change if.** R2 PUT latency fell to a few milliseconds (then (c) is simpler); a
tenant needed more than about 400 units per second from one ledger (then the drain's JSON
encoding, which shares the object's thread, is the next limit: split the tenant); a tenant
needs more live files than the size limit allows (then (h)); or losing one drain cycle of
changes on storage loss became unacceptable (then the log must be on the request path
again, and the ceiling goes with it).

## D37. A shard refuses early when it has too much in flight, and commits concurrent appends as one group

**Decision.** `append` answers `backpressure` with scope `overload` and a jittered
`Retry-After` before it reads or writes anything when the shard already has 64 appends in
flight or 16 MB pending. Accepted appends join an open group that commits in one SQLite
transaction at the end of the current event (or at 4 MB); each caller is answered only
after that transaction, with its own sequence number; a failed transaction answers every
member with the error and stores nothing. `edge` answers an overload refusal with **503**
and the shard's `Retry-After`, and refuses a tenant's next request before decoding it while
every shard it may write to is inside that wait. A full buffer (tenant or shard cap) is **503**
too since D116, which replaces "a full buffer stays 429" here: that is the one refusal a sender
meets when flush has stopped, the hour in which it must keep its data.

**Alternatives.** (a) As built: one transaction per append, and the runtime's own overload
errors at saturation. (b) Early refusal answered 429. (c) A group window of a few
milliseconds instead of the end of the event. (d) Larger in-flight limits (256) or none.

**Why.** (a) saturated at 230–340 requests per second per shard with the 99th percentile
near 1 s under overload, and its 503s came from the runtime after the request had queued.
(b) Remote Write senders must retry 5xx and may retry 429, and the commonest one does not:
measured 2026-12-24 with the released programs (`edge/README.md`, "What senders do with each
status"), Prometheus 3.17.0 with its default `queue_config` drops a batch answered 429 at the first
answer, and every sender tried sends one answered 503 again. (c) and (d) were tried only in local
workerd, where the clients and the shard share one thread (`shard/bench/results/tuning.log`):
at 64 clients a 2 ms window raised throughput by a quarter and the 99th percentile from 243
to 409 ms; at 160 clients a limit of 256 refused nothing and gave the most throughput (821/s,
99th 270 ms), 16 the lowest latency with half the requests refused, and 64 sat between.
Those runs do not single out 64. It was kept because it bounds what an acknowledgement can
wait behind to about one group, and it held on Cloudflare (below); tuning it there is not
done.

**Measured** (on Cloudflare, `spikes/s3-ingest-throughput/`, 2026-11-19, n = 3, 10 s runs,
50 series per request): at 64 clients 864–1,056 acknowledged requests per second, median
50–59 ms, 99th 129–148 ms, against 301–340, 157–178 ms and 446–493 ms for (a) the same day;
at 200 clients the refusals took 0–7 ms at the median and acknowledged requests kept a 99th
percentile of 137–276 ms.

**Would change if.** The runtime exposed its own queue depth (then the limit could follow
it), or measured CPU per append changed enough that 64 in flight no longer bounds latency.

## D38. Pool and shard names never contain `_`

**Decision.** Pool and shard names are segments of `[A-Za-z0-9-]` joined by `/`
(`POOL_NAME`, `SHARD_NAME` in `contracts/ledger.ts`; `contracts/TABLES.md`). `edge` refuses a
pool map naming another (503), a shard object addressed by another name serves nothing,
and the ledger answers `invalid` to a unit of such a stream. `dedicatedPool` turns a
tenant id's `_` into `-`.

**Alternatives.** (a) Escape the shard part of flush-file keys so any name is encoded
one-to-one. (b) Leave names free and have the orphan sweep match a key against every
stream whose encoding equals it.

**Why.** Flush-file keys write a shard name with `/` as `_`, so pools `a/b` and `a_b` would
give two streams of one tenant the same key part, and the orphan sweep could judge a file
by the wrong stream's logged watermark and delete a file that may still be admitted. (a)
changes the key format every reader parses (a format change across janitor, compact,
publisher and the goldens) to protect names nobody uses; (b) has to guess which stream
wrote a file. Every name in use already fits the rule, so nothing written changes.

**Would change if.** Pool names have to carry characters outside the set (then (a), as a
new key format version).

## D39. The ruler reaches the engine over the query HTTP API with a service key that control issues; notifications go to a destination set in control, read over the Durable Object binding

**Decision.** Until viz-query exports an RPC entrypoint, the ruler evaluates through the
Prometheus HTTP API it already serves (`QUERY` service binding, `/api/v1/query`, `/query_range`,
and `/plan` for save-time validation) and writes recording rules through Remote Write
(`INGEST`). Both authenticate with a **service key**: an ordinary API key named
`service:viz-ruler/<shard>`, scopes `read` and `write` fixed by `contracts/control.ts`, which the
tenant's `Tenant` object issues to the Ruler object over its Durable Object binding
(`serviceKey`) and the ruler keeps in its SQLite. Each request rotates it; a refused key is
replaced only when it is older than KV propagation (3 minutes) and at most every 5 minutes; a
key a person disabled is not replaced. Every engine call of one Ruler object passes one gate
that admits a single call at a time. The tenant's default notification destination (webhook
URL, `alertmanager` or plain `json` body, write-only signing secret) is a control setting; the
notifier reads it over the same binding (`notificationTarget`) at most once a minute while it
has work, keeps a copy in its SQLite, and offers it as the reserved receiver `viz:default`.

**Alternatives.** (a) An RPC entrypoint on viz-query taking the tenant as an argument (the
ruler contract's `EVALUATOR.evaluate(tenant, requests)`): the right end state, but query/ could
not be changed here (README of ruler, "Needed changes"). (b) The ruler writes its own
`key:` record into KV: a second writer of the key store, a key the tenant cannot see or revoke.
(c) A shared internal secret plus a tenant header that query trusts from service bindings:
query takes the tenant only from the key, and changing that is a query change and a weaker
rule. (d) The tenant pastes a `read` key into the monitors API: a manual step for every tenant,
and a credential in a request body. For the destination: (e) control publishes it to KV, as it
does retention and pool maps: the signing secret would sit in a namespace every viz Worker
reads. (f) The ruler's own notifier config only (it existed): then control's `notifications`
setting stays inert, and a person sets alerting up in two places. For the six-connection
budget: (g) let groups due together query concurrently (up to `maxConcurrentGroups`, 4).

**Why.** (a) is not available today and (b)–(d) give up either "the tenant comes only from a
credential" or "keys belong to control". A service key keeps both: query, ingest and edge see
an ordinary key and take the tenant from it; control lists it, audits each issue, and a person
can disable it. The binding to `Tenant` is how the gateway already provisions tenants, and the
ruler takes the tenant from its own object name, never from a request. Reading the destination
over the binding keeps the secret in two objects' storage instead of KV, and a stored copy keeps
routing unchanged during a control outage. One call in flight: a service-bound callee spends
from its caller's six connections (AGENTS.md, spike S1), and one query of viz-query can open
several at once (ledger, then shards and leaves in parallel), so concurrency in the ruler would
only queue inside the platform; (g) is what the gate replaces.

**Cost.** A batch of N expressions is N HTTP requests in sequence, not one plan with shared
scans (DESIGN §7): a group's tick takes the sum of its queries' latencies, about 0.1–0.3 s each
(modelled from the deploy trial's query latency), so a 1,000-rule group would need minutes and
hit `groupTimeoutMs` (120 s). A rotation per refused key, and a stored bearer key per rule shard.
Recording rules land through ingest's normal path, with its quotas.

**Would change if.** viz-query exports an RPC entrypoint (`ruler/README.md`, "Needed changes"):
then `EVALUATOR` is bound, the HTTP path and the service key's `read` scope go, and a group is
one call. If the platform's connection limit for service-bound callees turns out not to be
shared (only the self-binding case was measured), the gate can admit more.

## D40. TraceQL: a hand-written parser bounded at 100 levels; Go's regex dialect, through a crate shared with LogQL; where Tempo's documentation is silent, its evaluator's observed behaviour, not its storage shortcuts

**Decision.** `engine/traceql` parses TraceQL with a hand-written lexer and recursive-descent
/ precedence-climbing parser (no parser crate or generator). Its semantics come from Tempo's
public documentation; where the documentation is silent (operator precedence, the metrics time
grid, quantile buckets, how missing, empty-array and NaN values compare, result keys), from
Tempo v3.1.1's behaviour observed as a black box. Where Tempo answers the same question two
ways depending on its query plan (its storage layer applying a condition itself versus its
evaluator), viz follows the evaluator; where Tempo contradicts its documentation (union
structural operators such as `&>>` returning only some of the left-hand spans), viz follows
the documentation. Each such difference is a named rule in the crate's differential comparison
(`engine/traceql/README.md`). `=~` and `!~` use Go's `regexp` dialect, as Tempo's
documentation says and its answers show (ASCII `\w \d \s \b`, `\Q…\E`, octal escapes, Go's
refusals), fully anchored with `.` matching a newline; patterns are translated for the Rust
`regex` crate by `engine/goregex`, the translator viz-logql uses too, and Unicode classes
(`\p{…}`) are Unsupported. Nesting is bounded where the query is parsed: deeper than 100
levels of parser recursion or of syntax-tree height (the bound viz-logql and `engine/query`'s
PromQL use), a regex nested deeper than 64 levels or compiling to more than 1 MiB, or more
than 16 regexes, and `parse` refuses the query, so no later pass can exhaust a stack (a stack
overflow traps a WASM instance; it is not an error). The bound of 100 replaces an earlier
200 (2026-11-19), and the regex dialect replaces Rust's own, which this entry left implicit.

**Alternatives.** A permissively licensed parser crate or a parser generator (none exists for
TraceQL; a generated parser carries grammar tables into the WASM module: `promql-parser` and
what it pulls in, grammar tables included, are about 90% of `viz-promql`'s module,
`engine/promql/README.md`). Reproducing every observed Tempo answer, plan artefacts included
(byte-compatible with one Tempo release, but it would copy defects: Tempo returns nothing for
a lone `{ !(status = error) }`, and `{ v = "1.0" || .b }` drops spans without `b`). Following
only the documentation (leaves precedence and the metrics grid undefined). For regexes: Rust's
dialect as it is (Unicode-aware `\w \d \s \b`, so `=~ "\w+"` matched `é` and `日本` where Tempo
does not, and it accepts patterns Go refuses, such as `(?x)`, `x{1001}` or `a)|(b`, which a
textual `^(?s:…)$` wrapper turned into a differently anchored pattern); a second copy of
viz-logql's translator inside this crate (two copies drift: the shared one gained a dozen Go
rules and a fix for a quadratic case that a copy would have left behind); translating Unicode
classes too (Go and Rust differ in the names they accept and in what a script name means, and
the tables add to the module). For nesting: explicit heap stacks in every pass (parser,
validation, conversion, planning, evaluation and an iterative `Drop`) instead of a limit,
which accepts any depth Tempo does but rewrites every recursive function; or keeping 200.

**Why.** The hand-written parser is small (no grammar tables in the module: the whole engine
is 1.28 MB raw and 0.43 MB gzipped, measured here), reports positions directly, and keeps the
clean-room record simple (D35). Tempo is the compatibility target, so its evaluator settles
what the documentation leaves open; answers that depend on Tempo's internal plan cannot be
specified and are not copied. On regexes Tempo is Go's `regexp`: of 289 probe patterns on 70
subjects, viz now gives Tempo's answer for every one but the 11 Unicode classes (before, 98 of
the other 278 differed: 28 matched differently, 37 were refused and 33 accepted against Tempo),
and the shared translator agrees with Go's own `regexp` on 100,000
generated patterns (`engine/goregex/README.md`). One bound at `parse` covers every pass. The
bound is 100 because nothing legitimate comes near it: measured with `nesting()`, Tempo's own
284 parseable examples nest at most 10 levels and the 3,600 generated differential queries at
most 12. At 100 the costliest query needs 144 KiB of native stack (278 KiB at 200), and in Node
it runs with V8's stack cut to 96 KB and the module's to 128 KiB (at 200 it trapped at 96 KB;
the defaults are about 1 MiB each); one bound for all three engines is simpler to state to
users and to the query Worker.

**Would change if.** Tempo documents a different semantics, or fixes the plan-dependent cases
differently; or clients turn out to depend on a Tempo artefact (then that one rule is copied
and recorded here). For the limits: clients send longer chains than 97 operators (generated
`||` lists are the likely case; a chain of one associative operator could then be built as a
balanced tree), or a Workers isolate turns out to have a much smaller stack than Node's. For
regexes: users need Unicode classes (then Go's names and its Script semantics are translated
and measured against the module size), or Tempo moves off Go's `regexp`.

## D41. Series-level pruning: the layout stays; the index fragment gains row-group series bounds and the footer's place; pages are skipped in memory, not fetched

**Decision.** Files keep the layout they had (row groups of at most 100,000 rows, data pages
of at most 20,000, the offset index the `parquet` crate writes, no column index): the Parquet
bytes of a flush or a merge do not change. The index fragment (`FileEntry.index`) gains, per
row group, the `series_id` of its first and last row (`"sid"`), and per file where the footer
region starts and how long it is (`"foot"`), additively within version 1
(`contracts/TABLES.md`, "The index fragment"). A reader that has resolved its matchers against
the `metric_series` files, or owns a split part's `series_id` range, fetches the footer region
and the row groups whose `(metric_name, series_id)` range can hold one of its series, joining
ranges less than 64 KiB apart and reading the whole object when the ranges would cover half
of it; inside a row group it decodes `series_id`, then skips the pages of `ts` and `value` that
hold none of its rows, by the offset index, without reading them. The query Worker resolves
first only when the fragments alone say a query does not fit one place and a matcher selects
by more than the metric name (one more round of reads); split readers read their part's id
range of each sample file; the label endpoints read series files only (item 3 of
`query/CARDINALITY.md`, same entry).

**Why (measured here, native, `engine/storage/examples/layout.rs`, one ten-minute unit of
100,000 series, load average 10 to 15).** What a one-series read fetches is one row group and
the footer whatever the row-group size: 235 KiB at 100,000 rows, 140 KiB at 50,000, 90 KiB at
25,000, 79 KiB at 10,000, always two range reads, all under the 1 MB below which a range read
costs about one round trip (AGENTS.md). Smaller row groups cost where it is scarce: the
fragment grows from 1.7 KiB a file (10 row groups) to 3.3, 6.5 and 16.2 KiB, against the
ledger's 16 MiB of state for all of a tenant's live files (`contracts/LEDGER-LOG.md`), and the
footer from 6.9 to 55 KiB. Smaller pages cost bytes (+1.3 % at 8,192 rows, +4.5 % at 4,096,
+15 % at 1,024) and did not make one-series decode measurably faster (0.5 to 0.7 ms at every
size: a row group is five pages of 20,000 rows, and four are skipped). A column index (per-page
min and max) doubled the footer region (16.7 to 34.0 KiB at 4,096-row pages) and would let a
reader skip decoding `series_id`, which is the cheap column. A selection spread over the id
space (`namespace=…`, a twentieth of the series) needs every row group at every size measured:
`series_id` is a hash of all labels (D19), and no layout of this kind changes that.

**Alternatives.** (a) Row groups of 10,000 to 50,000 rows: fewer bytes per one-series read,
same number of reads, a 2 to 10 times larger fragment in the ledger. (b) Pages of 1,000 to
8,000 rows, with or without a column index: more bytes on every read, no measured gain.
(c) Fetching pages (two round trips: footer and page index first, then pages): three ranges a
row group instead of one, for bytes that are below 1 MB anyway. (d) Row groups cut at metric
boundaries: unnecessary with first/last-row bounds, which are exact across metrics.
(e) Locality in the id (D19), or a promoted label before `series_id` in the sort key: the only
ways to make a `namespace=…` selection read less; a format change, not taken here.

**Would change if.** A range read's cost on Cloudflare grows with its size below 1 MB (then
smaller row groups, and a fragment that is not in the ledger's state); the ledger's state cap
is lifted or fragments move out of it; or label locality is added to the sort key (then pages
pay, and a column index with them).

## D42. An SLO is a rule kind evaluated from one query per tick and per-series bucket rings, not compiled to recording rules

**Decision.** An SLO burn-rate rule (`contracts/rules.ts`, version 4) is an objective, a
compliance window and an SLI written with `$window`. Each tick the ruler sends ONE expression per
rule in the group's batch: the SLI's two parts over the last interval, told apart by
`label_replace(…, "viz_slo_part", …) or …`. It keeps, per series, a ring of interval buckets as
long as the longest alert window and a ring of about 720 coarse buckets over the compliance
window, as rows (a head and blocks of 60 and 24 buckets; three rows a tick), warmed from history
when the rule is new (D43). The alerts are the SRE Workbook's (anomaly/'s `SRE_WORKBOOK_RULES`,
judged by its `evaluateWindows`), one alert per series and severity (`page`, `ticket`). A window
counts once 90% of its buckets have data (`min_coverage`). This replaces the earlier D33's "burn rate is to
compile to recording rules".

**Alternatives.** (a) Compile to recording rules, as Sloth and Pyrra do: one recording rule per
window (seven for the workbook's alerts) and alerting rules over them. (b) Query every window at
every tick: 7 to 14 expressions, the longest reading three days. (c) The library's incremental
detector (`burnRate.detect`) with its JSON state. (d) The three alerts of the workbook's Table 5-8
rather than the four of its alert expressions. (e) One alert per series carrying the most urgent
severity.

**Why.** Through the HTTP wiring (D39) every expression is one request in sequence and (b) reads
the 3-day window each minute, a rollup-class read per tick; (a) costs the same seven windowed
reads per tick through the recording rules, plus Remote Write and a read of what was written, and
the sentence would still lack the budget left. One bucket per tick is a tail-class read, and the
windows are sums over state. (c) copies its whole ring into and out of JSON at every point
(anomaly/README: 1.7 ms a tick through JSON at 1-minute buckets, 67 KB of state per series) and
would rewrite it every tick; the ruler's rings write one block and the head. The four alerts are
what the library already reproduces against every table of the chapter; the fourth (1 d / 2 h at
3×) resets a slow burn sooner. Per-severity alerts are what the workbook's expressions and Sloth
produce, so routing and inhibition (`severity=page` over `severity=ticket`) work unchanged; (e)
would resolve one alert and fire another whenever the severity changed.

**Cost.** State per series: 4,320 + 720 buckets at a 1-minute interval: about 80 KB in memory, and
40–170 KB stored depending on how the counts print (whole numbers, or extrapolated increases),
counted against the per-object state budget; a 10-second interval needs 25,920 buckets. Three rows
written a tick (measured), 0.3 ms CPU a tick at one series and about 9 ms at 100 (measured here,
`ruler/README.md`). The window sums are the ruler's own (fixed-order, block-cached), not the library's
loop: the same buckets give the same sums however they arrived, and agree with the library at
every point when the counts are whole numbers (tested), but they are a second implementation of
the summing. The budget-left figure's far edge moves an hour at a time (one coarse bucket).
`$window` must be the bucket: an author used to `rate(x[5m])` must write `[$window]`.

**Would change if.** viz-query exports an RPC entrypoint that plans a batch with shared scans
(then (b)'s reads cost little more than one); the ruler gains a cheaper store for rings than a
row per block; or SLOs need windows longer than the 100,000-bucket ring (then coarser fine
buckets, or (a)).

## D43. New anomaly and SLO rules are warmed from history before their first evaluation, under budgets checked before anything is fetched; backtests run the same evaluation under larger budgets; both read history in memory-sized windows

(Rewritten the same day: the first version fetched each read whole and bounded only the bytes read;
a 7-day backtest over 100 series then held about 0.6 GB, which would have killed the Durable Object
rather than been refused. The windows and the memory budget are new. Their CPU budget is D51.
Revised after the review of the ruler's pull request: windows sized at the rule's bound were many
small queries, each re-reading its look-back and files, while only the whole reads were planned.
Reads are now counted first and cut by the points they hold, and every window is planned as it is
fetched.)

**Decision.** When an anomaly or SLO rule is created (a new rule key: a new detector, parameter,
SLI or interval), a warm-up job is stored with it. At the rule's first tick the ruler builds the
reads its history class needs (the detector's look-back, or an SLO's longest window and compliance
window) at the rule's interval. It reads them **in time windows, one at a time, in order**,
feeding each step through the rule's own evaluation and carrying only the rule's state from one
window to the next, then commits the state rows and the status in one transaction. Windows fit a
memory model (`ruler/src/history.ts` `MEMORY`: the rule's state, its alerts and intervals, plus 768
bytes per point of one window) to a budget (16 MiB for a warm-up, 32 MiB for a backtest). When one
window per 11,000-step engine piece fits at the series bound the rule's evaluation enforces, the
windows are the pieces. Otherwise the read is first counted (`count(<expr>)` over the same range and
step: the series it has at every step) and cut into windows by the points counted. Every query is
planned with viz-query's `/api/v1/plan` before it is fetched and the sums compared with the cost
budget (3,000,000 samples and 16 MiB for a warm-up, 20,000,000 and 128 MiB for a backtest): before
anything is fetched, the whole reads (a lower bound of any windows) and the counts; after the counts,
before any window, the counts and every window as it will be fetched, or, past 32 windows, each
contiguous group's plan counted for every window in it (an upper bound: a window reads a subset of
its group's files). The run is refused when the model cannot fit (the state alone, or one step at
the bound), when the windows would take over 1,000 queries, when a sum exceeds the budget, or when a
plan carries the engine's own refusal. A count above the rule's bound, or a window holding more
points than its count said, stops the run. An engine failure is retried at the next tick while the rule waits (three attempts), then
the rule starts cold; a refused warm-up starts it cold and says why. Backtests of threshold, anomaly
and SLO rules take the same path and answer `over_budget` (with the model's peak and budget) having
fetched nothing or only the counts; an anomaly or SLO backtest starts with the state a warm-up at `fromMs` would leave.

**Alternatives.** (a) Start cold and warm live (as before). (b) Evaluate live at once and merge
history in later. (c) Fetch what fits the budget and warm partially. (d) No cost budget: the
engine's own limits refuse what is too large. (e) One budget for warm-ups and backtests. (f) Fetch
each read whole (the first version of this decision), bounded only by bytes read. (g) Size windows
by the series a plan estimates or a first window shows. (h) Size windows at the rule's bound and plan
only the whole reads (the second version). (i) Plan every window, or a sample of windows scaled by
their number.

**Why.** (a) leaves a seasonal rule silent for its k periods and an SLO's ticket windows
meaningless for three days. (b) cannot work for sequential detectors. (c) gives a detector a state
that is neither cold nor warm. (d) is per query, and the engine's limits are about its memory, not
what the tenant pays for an automatic read. (e) warm-ups run by themselves at every save; a backtest
is asked for. (f) holds the whole read: measured here, 0.4–0.6 GB for a week of 100 series, and it
cannot complete under a 128 MB V8 heap limit, where windows sized by the model do (`ruler/README.md`,
part 13 and "Streaming"). (g) would let one window outgrow the budget by the factor the estimate was
wrong by (a plan does not see the shards' tail; an alerting expression such as `up == 0` has no
series until an outage, then hundreds); the count gives every step's series before any window is
read. (h) made a week of a few series 326 queries for an alerting rule, each re-reading its
look-back and the files it touched, while only the whole read was compared with the budget:
`avg_over_time(x[1d])` read each day file about 46 times and the look-back 326 times what was
planned. (i) a sample's maximum times the number of windows is not a bound unless the sample holds
the dearest window, which only planning them all shows; planning contiguous groups is a bound
because the plan grows with its range, and caps the plan requests at 32.

**Cost.** A read the bound would cut into windows is scanned once more by its count, so it costs
about twice its scan plus what its windows re-read (each window reads its own look-back and every
file it touches: `avg_over_time(x[1d])` over 7 windows of a day reads 2 or 3 day files per window,
2,800,000 samples where the whole read is 800,000; this is planned, and refused over the budget,
not estimated). A read of many series is still many windows. Plan requests before a run: one per
11,000-step piece of each read and of its count, plus at most 32 for the windows (ledger reads,
10–70 ms each, through the object's one-call gate); past 32 windows the grouped plan can exceed
what is fetched by up to the group size, refusing runs that would fit. A week at 1 minute of a few
series is two range queries and two plans (it was 326 queries and one plan); an SLO warm-up with
two series, three of each (it was six and two). The count and the windows are read at different
moments; late data between them is allowed up to 10% and a series a step. A new rule's first tick
waits for its warm-up. 768 bytes a point is calibrated against resident memory in local workerd,
not measured on Cloudflare.

**Would change if.** The plan reports the tail and the series a read returns at each step (then no
count query); viz-query exports an RPC entrypoint that streams results (then one query per
read again); or the Durable Object memory limit changes.

## D44. MCP clients connect with OAuth served by control: signed stateless registrations, a person approves with an admin key, each grant is backed by an agent key the resource uses downstream, and every request is checked by control

**Decision.** The control plane is the authorization server for the agent surface's `/mcp`
(MCP 2026-07-28, "Authorization"; `contracts/oauth.ts`). It publishes RFC 8414 metadata at
`/.well-known/oauth-authorization-server` and serves `/oauth/register` (RFC 7591),
`/oauth/authorize`, `/oauth/token` and `/oauth/revoke` (RFC 7009). Public clients only, PKCE
`S256` only, exact redirect URIs (https, or http on a loopback host), one resource (`<public
URL>/mcp`, RFC 8707). mcp publishes RFC 9728 metadata and answers 401 and 403 with the
`WWW-Authenticate` the specification gives.

- **Registration stores nothing.** The client id is the registration (name, redirect URIs,
  issue time), signed with control's `OAUTH_CLIENT_KEY`. The tenant is not known when a client
  registers (it registers before anyone signs in), so a client is stored in a tenant only when a
  person of that tenant approves it; that is where the per-tenant bounds apply (clients, live
  grants, approvals per hour). A registration nobody approved within 24 h is refused; a bound
  client with no live grant is deleted after 30 days.
- **Consent through the control API.** (Since D107 a browser gets a page to approve on, which sends the
  approval described here; every other client gets the text.) There is no web UI, so `/oauth/authorize` validates the
  request and answers a plain-text page that says what is asked (client name marked unverified,
  redirect host, scopes, resource, lifetimes) and how to approve: `POST
  /api/v1/control/oauth/approve` with the request handle, by a person (kind `key` or `user`, never
  `agent`) holding `admin`; `dryRun` shows exactly what would be granted. The grant holds the
  requested scopes the approver's own key holds (admin counts for the dashboards scopes only;
  `admin`, `write`, `monitors:write|ack` are never grantable), and the grant follows that key
  afterwards: suspended while it is disabled, ended once it is deleted. The answer carries the
  redirect with the code, `state` and `iss`, which the person opens. The server never redirects
  by itself.
- **A wider dashboards scope includes the narrower ones, and the person is told** (2026-12-24). `OAUTH_SCOPE_INCLUDES` in
  `contracts/oauth.ts` says what control's routes and the agent surface decide: the page names it beside the scope, the answer warns of what
  is included without having been granted by name, and `withheld` holds only what the application cannot do. *Alternatives:* scopes that
  stand each for itself (a key with `dashboards:write` could then not read what it changes, and every key in use would lose
  something); refusing an approval that leaves a narrower one out (an error for what can be said in a sentence). *Would change if* a scope
  is added that can be used without the one below it.
- **A grant is backed by an agent key.** Approval creates an ordinary key `oauth:<grantId>`
  (kind `agent`, the grant's scopes, expiring with the grant). The resource calls the query
  service, the control plane and the ruler with that key, never with the client's token. The
  key's secret is not stored: it is sealed (AES-256-GCM, key derived by HKDF from the credential)
  under each live code, access token and refresh token, which are themselves stored only as
  SHA-256. Control unseals it when it validates a token for the resource. The resource asks
  through `OAuthIntrospection`, a named entrypoint of viz-control (`contracts/oauth.ts`): one
  method, `introspectAccessToken(token, resource)`, answered only to a binding whose `props.caller`
  is `viz-mcp`, with the tenant taken from the token. viz-mcp holds no binding to control's
  `Tenant` class (review of D44, M-1: such a binding reaches every method of every tenant's object,
  `invoke` with a made-up identity included), and `deploy/configure.mjs` refuses to deploy one.
- **Every request is checked by control**: audience, expiry, grant and key state. Revocation
  takes effect at `/mcp` on the next request. Codes are single use (a second use revokes the
  grant); refresh tokens rotate on every use (presenting a used one revokes the grant). Since the
  second review of D70, a token the tenant's object has called dead (unknown, expired, revoked,
  rotated) is listed by the Worker and refused there before any limit or object; revocation's
  result says whether the token is dead (`RevokeResult.dead`), and the grant view counts the refresh
  tokens issued in its last day (`refreshesLastDay`), which shows a client collecting them.
- **Credentials name their tenant in clear** (`vza1.<tenant>.<secret>`), so the server can find
  the tenant's object; that object holds only the credential's SHA-256, so a credential edited to
  name another tenant matches nothing. Because a forged one can name any string, a `Tenant` object
  nobody provisioned no longer creates storage when it is constructed: `provision` opens it.
- **A made-up credential reaches no object** (review of D44, M-2). The secret's 43 characters are
  a 27-character body and a 16-character tag, HMAC-SHA-256 under a key derived by HKDF from
  `OAUTH_CLIENT_KEY`, over the prefix, tenant and body. `/oauth/token`, `/oauth/revoke` and
  `OAuthIntrospection` check the tag in the Worker before any tenant's object is asked; a
  credential without it gets the answer an unknown one gets. The tag does not make a credential
  valid (the object's hash does). **Since the review of D70 (B-1) the body carries the
  credential's expiry** (layout 2: the marker `e`, the expiry in minutes, 22 random characters, about
  131 bits; layout 1, issued before, was 27 random characters), so the Worker also refuses a
  credential past its expiry before any rate limit counts it or any object is asked (D70). The shape
  and the tag are unchanged, so a release that knows only layout 1 still reads layout 2, and this
  release serves layout 1 credentials until they expire in the object. And a token request or revocation that changed nothing writes
  nothing: the alarm is re-armed only after a write (each `setAlarm` is billed as a row written).
  Measured here (local workerd, three runs of 300 sequential forged `/oauth/token` requests against
  a tenant with a live grant): 1.50–1.69 ms, one object call and two `setAlarm` each before;
  0.13–0.18 ms, none and none after. The entrypoint costs every `/mcp` request one service-binding
  hop: a live token's introspection took 1.76–2.42 ms through it against 0.90–1.62 ms on the object
  directly (measured here; not on Cloudflare).
- **Only a key approves, until people can be checked.** `Tenant.invoke` accepts only an identity
  with an API key, which it checks against its own keys whatever the caller says about it; an
  approver that is not a key is refused, and a grant recorded with one counts as ended (the check
  fails closed). An approver key's expiry is an alarm deadline.

**Alternatives.** (a) `@cloudflare/workers-oauth-provider` wrapping mcp's `fetch`: grants and
tokens in KV outside the tenant's object and its audit log, revocation bounded by KV
propagation, and it still leaves the downstream credential and the tenant-bound consent to
write. (b) Pass the client's token downstream and teach the query service, control and the ruler
to accept it: forbidden by the specification (token passthrough), and the token would work
outside its audience. (c) Keep the downstream key's secret in clear in SQLite, or encrypted under
one Worker secret: a dump of the object, or one secret, would yield working credentials for
every grant. (d) Store registrations at registration time: no tenant yet, so a global registry,
which is either a new Durable Object class (a lifecycle change, its own release) or KV writes
from unauthenticated requests. (e) Client ID Metadata Documents instead of registration: the
2026-07-28 revision prefers them and deprecates registration, but they need control to fetch
arbitrary client URLs (SSRF, caching); not built yet. (f) A pending grant stored at
`/oauth/authorize`: needs the tenant before anyone has authenticated. (g) Redirect automatically
from `/oauth/authorize`: open registration makes every redirect URI untrusted, so the server
would be an open redirector (OAuth 2.1 §7.12.2).

**Why.** The tenant's object already holds keys, the audit log and the rules for agents (D29);
grants there are tenant-scoped by construction, are revoked in one transaction with their key
and its KV record, and appear in the audit log. The backing key reuses what every downstream
service already enforces (scopes, tenancy, liveness) and keeps the token's audience to `/mcp`.
Sealing means neither a database dump nor a token without control yields the downstream
credential.

**Alternatives to the tag (review of D44, M-2).** (h) A record per known tenant in KV, checked
before the object: it stops names nobody provisioned, but not the attack the review measured,
forged credentials naming a real tenant, and a record published at approval may not have reached
the location of the code exchange that follows within seconds (KV propagation, and cached misses).
(i) A negative cache in KV: the same, plus writes driven by unauthenticated requests. (Since the
second review of D70 there is a KV list, for another purpose: credentials this deployment made
whose object has called them dead, written only on that answer, so its writes follow what layer 2
lets be minted, never what a request asks; D70.) (j) A
Workers Rate Limiting binding as the check: approximate and per Cloudflare location by its
documentation ("Requests can exceed your configured limit"; "Other Cloudflare locations maintain
separate counts"), and keyed by the only identifiers an unauthenticated request has (IP, which the
documentation advises against, or the tenant, which hands the attacker the limit); it bounds a
source's rate, not what reaches a tenant's object. Still wanted before public exposure, for the
Worker's own CPU (`control/README.md`, Known risks); built as one layer of D70, keyed after the tag.

**Cost of the tag.** Replacing `OAUTH_CLIENT_KEY` (D53, by a deploy told to) now also ends every
code and token: clients connect again and a person approves again, rather than only registering
again. One HMAC per token, revocation and introspection request in the Worker.

**Would change if.** A sign-in exists (then `/oauth/authorize` shows a consent page to a signed-in
person and redirects, and the approver check learns to follow a person); Client ID Metadata
Documents become what clients use (then they replace registration and its signing key); KV
propagation of a new key record is measured slow enough to break the first downstream call after
approval (then the resource retries, or control publishes the key earlier); sender-constrained
tokens (DPoP) become required; or a rotation of `OAUTH_CLIENT_KEY` must keep sessions (then the tag
key becomes a generated secret of its own, or control verifies tags under two keys).

*Amended 2026-11-19 after the review of D44, D52, D53 and D60 (`reviews/d44-d52-d53-d60.md`, M-1,
M-2, m-1 to m-3, m-5, m-6): the entrypoint, the tag, no writes on no change, key-only approvers.
The decision itself stands. Amended again the same day after the review of D70
(`reviews/d70-rate-limits.md`, B-1): the credential body's layout 2, carrying its expiry under the
tag; this replaces the text under which the body was 27 random characters. The decision stands.
Amended again the same day after the second review of D70 (`reviews/d70-rate-limits-r2.md`, R2-M2):
revocation's result says whether the token is dead, the grant view counts refreshes in its last
day, and the Worker lists credentials found dead (D70). The decision stands.*

## D45. The ruler writes recorded samples through a named entrypoint of viz-ingest; the service binding is the credential

**Decision.** viz-ingest exports `RecordedSamples`, a `WorkerEntrypoint` with one method,
`write(tenant, batches)` (`contracts/ingest.ts`, `edge/src/recorded.ts`). Only a Worker whose
deployed config has a service binding naming that entrypoint can call it; the binding carries
`props: { caller: "viz-ruler" }`, which only that config sets, and any other caller is refused
(`unauthorized`). The tenant is the explicit first argument, which only a binding holder can
supply; it is validated (`TENANT_ID`) and every batch id must start with `<tenant>/`. The
samples go through Remote Write's own validation, routing and appends; the promise resolves
only when everything is durably appended, and rejects with a message that starts with a
refusal word otherwise; a call with any invalid sample writes nothing. The ruler's existing
`SINK` binding path uses it unchanged; its one-line binding is in `edge/README.md`, "Needed
changes".

**Alternatives.** (a) Remote Write over HTTP with a service key control issues (D39, today): a
stored key per Ruler object, issued, rotated, propagated through KV (a fresh key may not have
reached every location) and checked on every request. (b) A shared secret or HMAC in the RPC
arguments: a secret to store and rotate again. (c) The entrypoint without a `props` check: any
viz Worker given a binding to it could write any tenant's samples. (d) A status union as the
result, the house style for RPC: the deployed ruler treats a resolved `write` as written, so a
resolved refusal would fail open. (e) The tenant in `props`: bindings are static per Worker, and
the ruler serves every tenant.

**Why.** A service binding cannot be forged from outside the account, and a named entrypoint is
not reachable over HTTP at all, so the binding is a credential nobody has to store, rotate or
leak; `props` names the caller so a binding added for another purpose does not grant this. The
explicit, validated tenant is the same rule as `contracts/control.ts` (the caller derives it
from its own binding context). Rejecting on every failure matches `Sink.write` in
`contracts/rules.ts`, which the ruler already implements.

**Cost.** One more export on viz-ingest and one more caller list to keep. The accept window
applies as for Remote Write: samples of a tick more than an hour old are `invalid`. Measured on
Cloudflare in Trial 3 (`deploy/README.md`) through a probe Worker standing in for the ruler.

**Would change if.** The platform attests the calling script itself (then `props` is not
needed); another Worker needs to write derived series (it is added to
`RECORDED_SAMPLES_CALLERS`); or query gets the same kind of entrypoint (then the ruler needs no
stored key at all, the ruler's README "Needed changes" 1).

## D46. Release records carry each Durable Object class's schema versions, stamped on every version; a rollback judges every version since its target

**Decision.** `deploy/workers.json` names, for every Durable Object class a Worker defines, its
`SchemaSpec` or why it keeps no storage. `deploy/lib/schemas.mjs` reads the specs from the
sources (esbuild bundles just them; a Node `vm` evaluates the bundle with platform modules
stubbed; `contracts/schema.ts`'s own `schemaRelease` runs on them). Each class's `{latest,
compat}` goes into the release record and into **every version's `VIZ_SCHEMAS` var**. A
release is recorded forward-only when a class's `compat` is above what the version serving
before it declares (a version that declares nothing counts as knowing version 1), or when it
changes a class's lifecycle. `release.mjs rollback` lists every version Cloudflare keeps of the
target's Workers that is newer than the target's, reads their `VIZ_SCHEMAS`, and refuses,
naming the release and migration, when any of them ran a class the target cannot open
(`canOpen`). A record or a newer version without schema versions is refused, not guessed.

**Alternatives.** (a) Each component publishes a generated `schema.json`: a change in every
component, and a second copy of the spec to keep in step. (b) `/healthz` reports the schema:
needs the version running and a request to it, and says nothing about versions no longer
serving. (c) A high-water mark the deploy writes to KV or R2: extra state outside the versions,
KV's eventual consistency, and a rollback that restores old versions must still update it. (d)
The chain of CI release records: artifacts expire after 90 days and the job would download
many. (e) Judge only the version serving now: a forward-only release that was itself rolled
back would be missed (A → B → C with C raising `compat`, back to B, then to A passes, and A
cannot open what C migrated: `deploy/test/release.test.mjs`).

**Why.** A rollback can only reach a version Cloudflare still keeps, and every such version
carries what its code knows, so the data the check needs lives exactly as long as the rollback
is possible, with no store of its own. Judging every version since the target is the rule of
contracts/COMPATIBILITY.md §6 ("the newest release that ever ran since T"), made conservative
(uploaded versions that never served count too).

**Cost.** A deploy reads one version per Worker (it already did, for the release tag); a
rollback reads one version per Worker per version since its target (tens of API calls). A spec
module that does more than define values at load time breaks the read, loudly. Format versions
(queue messages, R2 objects, KV records) were not recorded here, so the tool did not refuse a
rollback below the reader of a format; since D69 they are recorded, in a var of their own
(`VIZ_FORMATS`), and it does, judging what each Worker it restores reads against what was written
since, also by the Workers it leaves serving (D69, as revised after its review).

**Would change if.** Format versions join the record (the same var can carry them); components
start publishing their specs in a form the deploy can read directly; or Cloudflare keeps
deployment metadata that makes listing versions unnecessary.

## D47. A ledger checkpoint larger than one part is written in parts across drains from the state at its version, kept by pre-images; a rebuild streams into SQLite

This replaces the size limit of D36 as the answer to review S-2 (D36's alternative (h)).

**Decision.** A checkpoint of a state above 1 MiB (estimated) is format 2: the drain only begins
it, in the synchronous step that fixes the segment ending at the committed version (a row with
that version, the streams and a new attempt name); later drain steps write parts of at most
1 MiB, one PUT each, files in SQLite's key order then tombstones, a segment always first; then a
manifest, `If-None-Match: *`, which alone makes the checkpoint exist. Every mutation committed
meanwhile records, in its own transaction, the pre-image of each file it adds or removes ahead of
the checkpoint's cursor, and advances a `tracked` version; a part merges live rows with
pre-images, so it is the state at the checkpoint's version, and a checkpoint whose `tracked` is
behind (a release without this code committed) is abandoned. Superseded checkpoints are deleted
only once the newer manifest is in R2, manifests before parts. A state of one part or less is
still written as one object (format 1). A rebuild loads a checkpoint part by part, a base line
element by element (`readLedgerLogStream`), into SQLite in transactions of a few hundred rows,
and a new incarnation's base is written from SQLite in pieces into one conditional PUT; nothing
holds the state. The size limit becomes the largest state measured (300 MiB, about 300,000
files), bounded by rebuild time, not memory. Format 1 is still read; migration 3 is additive.

**Alternatives.** (a) Keep the 16 MiB limit (D36). (b) A snapshot: copy the state into SQLite
tables at the checkpoint's version, then write it out across drains. (c) Rows that record the
version that added and removed them (soft deletion in `file`), read as of the checkpoint's
version. (d) The checkpoint as one object written with an R2 multipart upload across drains
(format 1 unchanged). (e) Build each checkpoint from the previous checkpoint and the segments
since, outside the object. (f) Write a format-2 checkpoint at every new incarnation as well, and
never read a base whole. (g) Format 2 for every state.

**Why.** (a) caps a tenant at about 15,800 files. (b) writes every row of the state again at
every checkpoint (billed row writes, seconds of copying in one step). (c) changes what a row of
`file` means, so every reader of it changes and the release becomes forward-only. Pre-images cost
row writes only for files changed ahead of the cursor while a checkpoint is being written, and
leave `file` as it is. (d) cannot be conditional (`If-None-Match` does not apply to a multipart
completion), needs parts of 5 MiB, and a rebuild would still parse one object. (e) needs a sorted
merge of the whole state outside SQLite. (f) doubles a start's writes; a streaming reader of the
base costs one parser instead and also reads format-1 checkpoints and older bases. (g) would
change, for every small tenant, the bytes the publisher's golden scenario pins, for no benefit:
a state of one part is one part either way.

**Measured** (here, workerd, the release before on the same data; `ledger/README.md`): at
100,000 files the longest step a caller waited for during a checkpoint fell from 0.93 s to 2 ms
and the process grew by 14 MB instead of 410 MB; a rebuild grew it by 12 MB instead of 196 MB
but took 5.4 s instead of 3.9 s; at 300,000 files a checkpoint was 272 parts in 9.3 s and a
rebuild took 20 s, memory flat. Not measured on Cloudflare.

**Cost of it.** About two row writes per file changed during a checkpoint window; a few hundred
PUTs per checkpoint instead of one (about $0.01 a day for a busy tenant, modelled); slower
rebuilds; one more table pair and a `tracked` write per mutation while a checkpoint runs. The
publisher re-bases in bounded memory since D55, but production keeps the 16 MiB limit
(`LEDGER_STATE_MAX_BYTES` in `stack/wrangler.jsonc`), for two reasons from the review of D47, D48
and D55 (P-2, P-3; `design/reviews/d47-d48-d55.md`):
- a release before D47 cannot hold or checkpoint a larger state: it answers `full` to every unit
  and its drain builds the whole state in memory, so a rollback or gradual deployment to one must
  never meet one (production's first release, fb77292, has D47 and D55);
- a rebuild above 16 MiB (20 s here at 300 MiB) and a first publication (27–38 s here) had not
  been measured within a Durable Object's CPU limit on Cloudflare. They have been since (S11,
  `spikes/s11-large-ledger/`, measured on Cloudflare 2026-11-19, CPU from the analytics API): at
  64 MiB a rebuild after a storage loss used 14.2 s of CPU and a first publication 5.6 s; at
  150 MiB 16.4–18.6 s and 14.0 s, within the 30 s default but without margin (the cost per file
  varied twofold between runs); 300 MiB was not run and extrapolates to 32–37 s (65 s at the
  slower rate measured) and 28–32 s, over it. The publisher's re-base keeps progress across
  invocations since D55's amendment; the ledger's rebuild keeps none.

**Would change if.** A rebuild of the largest tenants takes too long on Cloudflare (then keep
rebuild progress, or start a new incarnation from the old checkpoint); R2 offered conditional
multipart completion (then (d) is simpler); or row writes during checkpoints show on the bill
(then (c), forward-only). **Production's 16 MiB** can be lifted to 64 MiB by S11's measurements
(its recommendation; not done: `stack/wrangler.jsonc` still says 16 MiB), and no further until a
rebuild above that is measured with margin or keeps progress, or `limits.cpu_ms` is set and then
measured. The release that lifts it must have a rollback floor with D47 and D55, and its record
must say what a rollback below it does to a tenant above 16 MiB: forward-only for such tenants,
or the record carries the state limit and the rollback check compares it.

## D48. A shard filters and pages its tail reads itself, by reading the batches it stores; the unpaged form stays

**Decision.** `Shard.tailRead` takes optional `TailReadOptions` (`v` 1): a time range, metric
names, exact label values and a range of `series_id` (unsigned, the engine's split key), a page
budget and a cursor. The shard decodes each stored `VZB1` batch above the watermark, keeps the
series and rows the filter keeps, and returns them as new `VZB1` batches (series entries and
values copied as bytes), at most `maxBytes` a page, with `page.next` bound to the tenant,
incarnation, watermark and filter, through the end fixed by the first page. A batch whose kept
rows do not fit a page is refused (`page_limit`), never cut. Without options the answer is as
before; an older shard ignores options, so `page` in the answer is how a caller knows. An
answer without `page` in the middle of a paged read is the whole tail: the caller either drops
the pages it has and uses that answer alone, or refuses the read retryably and plans again;
never mixes the two (the query coordinator refuses with 503, D54; review of D47, D48 and D55,
P-9). The same review asked that a new filter field come with `v` 2, because a `v` 1 shard
ignores fields it does not know and still pages. The two fields added since stayed in `v` 1 and
are made safe at the caller instead: `signals` (D63) and the time range that skips span and log
batches (D72) are sent only to the signal's own shards, chosen by name, every batch that comes
back is checked by its header, and the engine selects the same rows whether or not the shard
skipped any (D62, 4.), so an older shard's superset changes no answer. A field whose superset a
caller could not tell from a filtered answer still needs `v` 2.

**Alternatives.** (a) Filter at the coordinator (as `engine.splitTails` does now). (b) Per-batch
metadata (time bounds, metric names) written at append and used to skip whole batches. (c) A
second, filtered RPC method instead of options on `tailRead`. (d) Run the engine (WASM) in the
shard to select rows. (e) Page without filtering.

**Why.** (a) still moves the whole tail over RPC and counts it against the query's fetch budget:
the wall CARDINALITY.md measured (20 MB of tail refused every query of a 100,000-series tenant).
(b) skips little: a batch from one sender spans most metrics and every series key; it would add
work and a schema change to the append path, which is the shard's hot path. (c) is cleaner under
skew (an old shard fails the call instead of ignoring options) but asks every caller to change;
options plus `page` keep current callers working and are additive. (d) puts a second engine
instance and its memory in the object that acknowledges writes, for a filter that needs a byte
compare. (e) bounds the answer but not what a query must fetch.

**Measured** (here, workerd; `shard/README.md`): on a 22 MB tail of 100,000 series, one series
read 248 bytes, a selective query 0.7 MB and a split leaf of 8 2.8 MB, the engine selecting
identical samples from each; times were the same as reading the whole tail locally (30–140 ms),
because the shard still scans every batch.

**Cost of it.** The shard now reads inside stored batches (only on this read path; appends do
not). CPU per filtered read is proportional to the shard's whole tail for that tenant.

**Would change if.** Filtered reads show on the shard's CPU under load (then (b)); queries need
regular-expression matchers or `without` splits pushed down; or `query/` prefers failing on an
old shard to filtering itself (then (c)).

## D49. LogQL's vector operations run on viz-promql's evaluator, through its hooks

**Decision.** `engine/logql` computes LogQL's range aggregations itself, then prints the rest of
a metric query as PromQL whose leaves are placeholder selectors, and evaluates it with
`viz-promql` (`query_range_expr` / `query_instant_expr` with an `EvalHooks::replace` that
supplies the placeholders' values). Vector aggregations, binary operators with vector matching,
`label_replace` and `vector()` therefore have one implementation for both languages. The
translation applies the two LogQL rules that differ: a comparison between two scalars returns
0 or 1 without `bool`, and `label_replace`'s regular expression is translated to the Go dialect
(by `engine/goregex`, the translator every LogQL and TraceQL regex goes through, D40).

**Alternatives.** (a) A LogQL evaluator of its own for the vector layer. (b) One logical plan for
PromQL, TraceQL and LogQL that all three lower into (§6.1), with one executor.

**Why.** LogQL's documentation defines these operations as PromQL's; `viz-promql` is already
checked against the Prometheus corpus and a Prometheus differential, and the LogQL differential
run against Loki agrees with it except where Loki's own grouping of empty-valued labels creates
duplicate series (`engine/logql/README.md`). (a) would duplicate about a thousand lines of subtle
code (matching errors, compensated sums) and drift from it. (b) is the stated direction but does
not exist yet; the hook keeps LogQL's own part small enough to move onto it later. The cost is
that `viz-logql` links `promql-parser` (most of its 2.4 MB WASM module, none of it extra inside
`engine/wasm-query`, which links it already) and evaluates a printed query.

**Would change if.** Loki's vector semantics move away from PromQL's further than the translation
can absorb, `viz-promql`'s evaluator changes in a way LogQL must not follow, or the shared plan of
§6.1 is built.

## D50. Where Loki's documentation is silent, viz-logql follows Loki's observed behaviour

**Decision.** `engine/logql` is written clean-room from Loki's documentation (Loki is AGPL-3.0).
Where the documentation does not decide a behaviour (window edges, error-label wording and
precedence, parser corner cases, label-name sanitising, filter ordering, `rate_counter`'s
arithmetic, ties at the log limit), it reproduces what Loki v3.7.10 returns when run as a black
box, and records each finding (`engine/logql/README.md`, `CLEANROOM.md`). It departs only where
Loki contradicts its own documentation or is inconsistent: metric queries whose samples carry
parser errors fail even under `sum`, entries of merged streams are sorted by time, empty-valued
labels do not produce duplicate series, and ties are broken deterministically.

**Alternatives.** (a) Implement the documented behaviour only and leave the rest to judgement.
(b) Port Loki's code. (c) Follow the documentation and Prometheus' conventions where Loki's
differ from them.

**Why.** viz serves Loki's HTTP API so that Grafana and existing queries work unchanged; a
query that returns different lines or values than Loki is a bug to the people running it, and
the documentation leaves dozens of observable details open. (a) gave 41 differences on the first
generated differential run; following observed behaviour brought the run to zero unexplained
differences over 7,895 evaluations. (b) is ruled out by the licence. (c) would be cleaner where
Loki looks wrong (`rate_counter`) but surprises users comparing the two.

**Would change if.** A Loki release changes an observed behaviour (the differential run is pinned
to a tag and would show it), or viz decides a Loki behaviour is a bug worth diverging from; each
divergence is then listed in the README's "Differences from Loki".

## D51. Warm-ups and backtests are refused on a modelled CPU cost, checked before any window is read; they are not resumed across invocations

**Decision.** A Durable Object invocation (a request, or an alarm) may use 30 s of CPU by default
and 5 minutes at most (`limits.cpu_ms`); over it the object is reset, not refused
(`ruler/README.md` part 14 cites the documentation). So the ruler prices every warm-up and backtest
with a CPU model (`ruler/src/history.ts` `CPU`: µs per point read, by rule kind and, for robust_z
and seasonal, by the state they keep per series; per window; per run) calibrated in local workerd
at 1.5 times the largest measurement. Before any window is read (after the series counts of D43),
the run projects its whole cost: a counted window at the points its count gave, a window not
counted at every step holding the rule's bound (it fits one window per engine piece, so at most
tens of thousands of points), every window's allowance. That is an upper bound, so an allowed run
is never stopped part-way; over the budget it is refused with only the counts read. (The first
version projected before each window from the most series seen so far and could stop part-way.)
Budgets: 20 s for a backtest (its own request); 5 s per alarm
for all its warm-ups together, each reserving what is left before it reads. A warm-up over the
whole 5 s is refused and its rule starts cold; one that fits the whole but not what this alarm has
left waits for the next alarm (no attempt counted) and is then warmed whole there.

**Alternatives.** (a) Resumable runs: a cursor and the rule's state persisted after each bounded
slice, continued from later alarms, with progress and the final result through the API. (b) Run
them elsewhere (a Workflow or a separate Worker with its own limits) and hand the state back. (c) A
static up-front bound from the plan and the rule's series bound alone, before any read. (d) Raise
`limits.cpu_ms` to 5 minutes and keep runs unbounded. (e) Measure CPU at run time instead of
modelling it.

**Why.** (a) writes the run's whole state as rows at every slice (an SLO rule's rings are about
80 KB a series), needs a job lifecycle (progress, cancellation, results kept and expired) and a
second deadline in an object whose single alarm is the tick schedule, and competes with the live
ticks on one thread; the refusal covers every case measured at 100 series and names its remedy.
(b) moves the evaluation away from the code live ticks run, which the backtest/live equivalence
rests on. (c) prices every rule at its bound (1,000 series for an alerting rule) however few series
it has, refusing most backtests; the counts give the points instead (a short read, not counted, is
still priced at the bound). (d) only moves the cliff: a
1,000-series week of EWMA is about 50 s measured, and alarms share their time with ticks. (e) is
impossible inside workerd: its clocks do not advance during computation, so a run cannot see its
own CPU.

**Cost.** Useful runs are refused: a week of 1,000 series at 1 minute, and the warm-up of a daily
seasonal rule over 100 series at 5 minutes, at the defaults; and a short read of a rule with a
generous `max_series`, priced at that bound although its series are few. An over-budget long run
still reads its counts. The model's prices are calibrated on this machine under load, not on Cloudflare,
and its per-run and per-window allowances are not measured. A warm-up deferred to the next alarm
delays its rule's first evaluation by an interval.

**Would change if.** People need full-resolution backtests of thousands of series over weeks (then
(a) or (b)); viz-query's plan reports the series a read returns (then the check can refuse before
any read); Cloudflare's measured `cpuTime` for the same runs disagrees with the model by more than
its margin (then the prices change); or the platform exposes CPU time to the running code.

## D52. The ruler writes recorded samples through `RecordedSamples`, and falls back to Remote Write for one release when the entrypoint does not answer by its contract

**Decision.** The ruler binds viz-ingest's `RecordedSamples` entrypoint as `SINK` (`props: {
caller: "viz-ruler" }`, D45) and sends every recording-rule flush there with the Ruler object's
own tenant; no key goes with it (`ruler/src/recorded.ts`). It treats the answer as
`contracts/ingest.ts` says: `unauthorized`, `invalid` and `series_limit` are reported on the rules
at once, never retried; `too_large` splits the call by whole batches; `backpressure`, `overloaded`
and `unavailable` are retried inside the tick, after the hint in the message (at most 5 s, and
never past the group's budget). A rejection whose message starts with **no** refusal word means
the entrypoint did not answer by its contract (the viz-ingest release serving the call lacks it,
or the platform failed the call); then, and only then, the same batches go through Remote Write
over `INGEST` with the shard's service key, the path of the release before, and the Worker logs
that it did. `INGEST` stays bound for this purpose for one release. (That a word-less rejection
means only these was not true at first: with a shard marked hot, an unreadable pool map was
rejected bare. Since 2026-11-19 every error the entrypoint sees carries a word, an unexpected one
`unavailable`; review of D52, m-8, `edge/README.md`.)

**Alternatives.** (a) No fallback: a rejection without a refusal word is retried like
`unavailable` and, after three attempts, the tick's samples are dropped (counted). Promotion is
callee first (viz-ingest before viz-ruler) and rollback caller first, but both directions of skew
remain while a deployment propagates, and a rollback leaves Ruler objects on the newer code for up
to 30 s (deferred code updates) while viz-ingest is already back on a release without the
entrypoint (contracts/COMPATIBILITY.md §1); every recording rule due in that window would lose a
tick. (b) Fall back on any rejection: a refusal says the entrypoint exists and decided; sending
the same samples by Remote Write would bypass its whole-call validation (Remote Write keeps the
valid part of a request) and double the load on an overloaded shard. (c) Recognise the platform's
"missing entrypoint" error by its text: not documented, not measured on Cloudflare (workerd
refuses to start such a binding at all), so it would be a guess; the contract's refusal words are
the one thing that is promised. (d) Two releases, entrypoint first and the binding later, with
no fallback: still loses ticks on a rollback across the second release, and the entrypoint
already shipped with D45. (e) A flag var to switch sinks: vars belong to a version, so a rollback
restores the old value with the old code; it adds a step and no safety.

**Why.** Recorded samples have no outbox: they are sent inside the tick, and a tick that cannot
deliver them drops them, so a sink that fails during an ordinary rollback would put a gap in every
recorded series, which contracts/COMPATIBILITY.md exists to prevent. Re-sending is harmless on both
paths (one value per series and timestamp), so falling back costs nothing in correctness; the
service key it uses already exists for queries (D39) and already carries `write`. Falling back
only when the contract was not followed keeps every contract answer meaningful and keeps the key
out of steady-state writes.

**Cost.** One more code path for one release, and `INGEST` kept bound. In steady state no write
uses the key (tested); in a skew window each flush is one failed RPC plus one Remote Write.
Whether Cloudflare accepts a version whose binding names an entrypoint the serving callee lacks,
and what such a call returns, is **not measured**: the fallback does not depend on the answer,
but if the upload is refused, a release adding a new entrypoint and its first caller must ship
the entrypoint one release earlier (a stage trial settles it: deploy the previous ingest, upload
this ruler, run a recording rule).

**Would change if.** Every viz-ingest release that may run (the rollback floor and later) has
`RecordedSamples`: then the fallback and `INGEST` go (callee first, contracts/COMPATIBILITY.md
§4), and once query has its own entrypoint the ruler holds no key at all; or recorded samples get
an outbox (then a failed write waits instead of falling back).

## D53. The deploy generates control's OAuth client key once, on the version it uploads for a release, and never replaces it unless a deploy is told to

**Decision.** viz-control's Worker secret `OAUTH_CLIENT_KEY` (the HMAC key that signs OAuth
client registrations, D44) is made by the deploy, not by a person: 32 bytes from Node's CSPRNG,
base64url, handed to `wrangler versions secret put` on stdin (`deploy/lib/secrets.mjs`). It is
put only when the version a release would promote does not carry it. Where: right after phase 1
uploads viz-control, on that upload (checked to be the newest version, since the command patches
the newest one), so the keyed version is the release's own code and config and serves nothing
until phase 2 promotes it in place of the upload. A viz-control that goes out with `wrangler
deploy` (new, as on the first production deploy, or applying a Durable Object migration) gets it
on the version just deployed, and the keyed version is deployed before the next Worker. Every
later upload inherits it. It is replaced only by a deploy run with `VIZ_ROTATE_SECRETS=
OAUTH_CLIENT_KEY`. If the Worker has it now (a serving version, or a version
newer than every serving one, which a rollback across the release that created the key leaves
behind) but the upload does not carry it, the release is refused before anything is promoted
(exit 3) instead of generating a new one. Every wrangler run that gets a value on stdin runs with
`WRANGLER_LOG_SANITIZE=true` and `WRANGLER_WRITE_LOGS=false`, whatever the deploy's environment
says. The release record names each such secret and what was done (kept,
created, rotated), never a value. `release.mjs plan` says it would create the key and changes
nothing.

**Alternatives.** (a) `wrangler secret put` before phase 1: Cloudflare documents that it "creates
a new version of the Worker and deploys it immediately"; it deploys outside the release (the
serving code plus the key, a deployment no record names), wrangler 4.164.0 refuses it with code
10215 whenever the newest version is not the deployed one (a failed earlier run leaves one), and
on a Worker that does not exist (the first deploy) it creates a placeholder Worker `export
default { fetch() {} }` without asking in CI. (b) `wrangler secret put` after phase 2: a second
deployment of viz-control after promotion, so its Durable Objects move twice, the new release
serves for a while without the key, and the record names a version that no longer serves. (c)
`--secrets-file` on `versions upload` or `deploy`: one version with code and key, but the value
must come from a file (or `/dev/stdin`, platform-dependent) and "process environment values
override file values". (d) The operator sets it by hand once, as for the bootstrap token: easy
to forget, and the failure is a silent 503 on `/oauth/register`. (e) Declaring the secret as
required in control's wrangler config (Cloudflare documents that deploys then fail when it is
missing): a check, not provisioning, and it would fail the first `wrangler deploy` of viz-control,
since `versions secret put` needs a version to exist.

**Why.** Cloudflare says to use `wrangler versions secret put` "if using gradual deployments": it
"will only create a new version of the Worker, that can then be deployed using `wrangler versions
deploy`" (Workers docs, Secrets, read 2026-11-19). That is exactly the upload-then-promote flow:
nothing serves early, nothing but the release's code is promoted, a failure stops before phase 2,
the release record and `previous.json` name versions as they served, and a rollback restores
versions as for any release. Never generating over a key that exists is what keeps registered
clients valid; refusing when the evidence disagrees is the fail-closed reading of
contracts/COMPATIBILITY.md's promise.

**After the review (2026-11-19, `reviews/d44-d52-d53-d60.md`).** m-10: wrangler 4.164.0 writes
every log level to a debug log file unless `WRANGLER_WRITE_LOGS` is false and redacts request
bodies only while `WRANGLER_LOG_SANITIZE` is true; with sanitising off in the deploy's
environment, the key's PATCH body was in that file (reproduced with the real wrangler). Both are
now forced for runs with stdin, which is what "never in a file" needs. m-9: after a rollback across
the key's creation, an upload that did not inherit the key was given a new one, silently. Of
refusing the rollback or detecting it at the next deploy, detecting it was chosen: a rollback is
the incident tool and must not be blocked by a key, the next deploy has to look anyway, and the
evidence is cheap (one list call, and one read per version newer than the serving one, none
normally). The release then stops with exit 3 and names the version that carries the key; the
operator promotes that release again or replaces the key on purpose. m-11 (another run of the same
release uploading between the newest-version check and the put) is fixed with D69: every version a
run uploads carries `VIZ_DEPLOY_RUN`, unique to the run, and the keyed version must carry this run's
or nothing is promoted (exit 3).

**Measured on Cloudflare, 2026-11-19, S9** (`spikes/s9-oauth-key-rollback/`; the created case run
twice, the rotated case once). A rollback across the release that **created** the key is allowed (no
10220): the restored version serves without the key, because a secret belongs to each version, so
`/oauth/register` answers 503, the metadata drops `registration_endpoint` and every registered
client is refused at `/oauth/authorize` (by reading control's code, not measured: its codes and
tokens too), until the next deploy, which keeps the key because uploads inherit the **newest**
version's secrets (m-9's exit-3 branch never fired). A rollback across a **rotation** is refused by
Cloudflare (10220, "secrets have changed"); `release.mjs` then exited 1 after `restore()` would have
moved the callers first; forced through the API the old key serves until the next release takes
the rotated one back while its record says `kept`. A version read right after it was created was
not there yet in 2 of 16 reads (a 404, a version without the secret just put). The script's secret
list names the newest version's secrets, not the serving one's. What the tool does about each (D69,
`deploy/README.md`): a rollback across the creation is refused up front (exit 3, nothing moved)
unless `--accept-secret-loss OAUTH_CLIENT_KEY`; a rollback across a rotation is refused up front
always (wrangler's `versions deploy` cannot force it); a failed promotion leaves a viz-control whose
key it created or rotated where it is; a version just created is read again for up to 60 s (D106); the
secret list is no longer read as evidence.

**Cost.** One to three more API reads (after a rollback, one more per version newer than the
serving one) and, on the release that creates or rotates the key, one more version of viz-control.
Measured on Cloudflare, 2026-11-19, S9: uploads inherit the newest version's secrets, whatever made
it (a `versions upload` or a `versions secret put`), not the deployed version's; a rollback to a
version without the key is allowed and leaves OAuth broken for every MCP client until the next
deploy, which is why the tool refuses it unless told to accept that; a rollback to a version with a
different value is refused by Cloudflare (10220), which is why the tool refuses it before moving
any Worker, and why a rotation cannot be undone by a rollback (only by leaving viz-control out of
the rollback, or by fixing forward). Rotation needs a deploy; there is no dispatch input for it yet.
The record's `kept` compares names, not values: it means "the newest version's value".

**Would change if.** Control verifies registrations under an old and a new key (then rotation can
be automatic and overlapping, and a rollback across one stops breaking clients); wrangler can upload
a version with secrets read from stdin (then code and key go in one version); wrangler's `versions
deploy` takes `force` (then a rollback across a rotation could be offered, with the warning that the
next release takes the rotated key back); or more generated secrets appear (they join
`GENERATED_SECRETS`, and one `versions secret bulk` replaces one put per secret). The two earlier
conditions were settled by S9: uploads do inherit the key (from the newest version), and a rollback
is refused with 10220 for a rotation but not for the creation.

## D54. The query coordinator reads each shard's tail filtered and paged under one byte budget for all shards; split parts read the rest in their key range, to an end fixed before the split, only when it does not fit

*Revised 2026-11-19 after the adversarial review of D54, D56 and D59
([`reviews/d54-d56-d59.md`](reviews/d54-d56-d59.md), M-1 to M-3, m-1 to m-3, m-7). This entry
replaces the earlier D54 of the same day, which gave each shard's read the whole budget, let
parts read "to the shard's end" when the coordinator's first page did not fit, cut a tail that
fit in the engine, and did not bound the parts that read the rest.*

**Decision.** Every tail read from `query/` passes the shard's `TailReadOptions` (D48): the hull
of the read's times, its metric names when every range pins one, and the label values every
range pins (the cardinality report sends no filter: it counts a tail series by the span of its
rows in each batch, which a time filter changes at the window's edges). Pages are followed to the
end under the read's byte budget (one place: `maxFetchBytes` minus the files; split execution,
label endpoints, the report: `maxFetchBytes`), and **that budget is one for all the shards of the
read** (`readShared`): the reads start in parallel, each under an equal share of what is left;
then, one at a time in shard-name order, each read that stopped at its share goes on with what
the others left. Held together they never pass the budget, and whether they fit never depends on
which shard answered first. A refusal on any page re-plans or fails exactly as on the first; a
page that does not advance the read, and a page asked for past the query's deadline, are refused
(503). **The coordinator reads first** and cuts what it read by split key **in JavaScript**
(`cutByKey`: bytes copied; the key is the `series_id`, or, for a series that carries a label the
key leaves out, the FNV-1a hash of its other labels, as the engine computes it), letting each
batch go as it is cut. When the tail fits, each part gets its cut. When it does not, and the
query decomposes over a split key the shards can cut (`without` at most `__type__`/`__unit__`),
the query is split (from one place too): the coordinator **fixes each shard's end** (from the
read's first page; when the first page did not fit, from the shard: `Shard.describe`, the
stream's last sequence number, after checking that its incarnation is the one read and that it
has not discarded above the read's watermark, else the query re-plans), and each part reads the
rest of each shard's tail after the last batch the coordinator read **through that end**, with
the filter and its key range, under its own `maxFetchBytes` (one budget over the shards, as
above; a batch past the end neither counts nor is kept, and ends the read). It cuts its rows by
split key and refuses the query if any belong to another part (a series carrying
`__type__`/`__unit__`). **At most `maxTailReadParts` (16) parts** may read rests; past it the
query is refused (422, naming the limit). A part over its byte cap makes the split **run again
once** with `k` times as many parts (`k` ≥ 2, so the new key ranges nest in the old and the
coordinator's cut is cut again, within `maxLeaves`, the pool and `maxTailReadParts`), else the
query is refused (422). A query that cannot be split is refused with `max_fetch_bytes`. A shard of
the previous release answers with its whole tail: the coordinator uses it as before; a part (the
shard rolled back after the coordinator's read) applies the shard's own filter, key range
included, to that answer, so only its rows count. A leaf of the previous release, which ignores
the rest it is given, is refused (503). The span and log tail reads (D62) go through the same
reads: one budget over the signal's shards, resumed in the second round with the signal's
filter, and the same per-page checks. They are never split, so a span or log tail that does not
fit is refused at once (422), and no end is learned for it: the end exists only for the parts.

**Alternatives.** (a) Every split part always reads its own key range (shard/README.md "Needed
changes" 2): no coordinator cap on the tail at all. (b) The coordinator always reads the whole
tail and cuts it (before: refused above 16 MiB, and a shard's answer above 32 MiB cannot cross
RPC at all). (c) When the tail does not fit, parts re-read it from the watermark and the
coordinator drops what it read. (d) Cut in the engine (`splitTails`), as the first D54 did for a
tail that fits; or only below a measured threshold. (e) A size probe (`describe`) before every
read. (f) Learn the end from `page_limit` carrying `through` (additive in `v` 1) instead of a
`describe` call. (g) Each part says the end it read to and the coordinator refuses (503) when
they differ. (h) One budget split evenly over the shards (`cap / S` each). (i) Bound the shard's
work by running the parts' rests one shard call at a time, or by having the shard serve a key
range without scanning every batch.

**Why.** A filtered read costs the shard a scan of its whole tail per call (D48, "Cost of it"),
and the shard is the object that acknowledges writes: (a) makes every split query scan each
shard's tail `L` times where one scan serves a tail that fits, and leaves the coordinator without
the tail's size to choose `L`. (b) is the wall CARDINALITY.md measured. (c) scans and moves the
coordinator's part twice. (d) held 6.2 to 6.4 times the tail in coordinator WASM memory
(measured here, local workerd: 132.6 MiB for 21 MiB of 100,000 series; 31.63 MiB for 5.09 MiB
of 20,000 and **98.06 MiB for 15.28 MiB of 60,000**, just under the cap, on the path kept as
the safe one); the JavaScript cut is exact for every split key (tested against the engine's) and
held the coordinator at 1.63 MiB of WASM for both, with the same answers, in a third to a half less
time locally
(`query/README.md`, "Measurements"), so a threshold buys nothing. (e) costs a call
before every read; `describe` is called only when a first page did not fit. (f) changes the
shard's answer, and a shard of the previous release would not carry it, so the call is needed
during a deploy anyway; `describe` is a method of both releases. (g) fails queries that a fixed
end answers. (h) calls a tail "over" when one shard holds most of it at a fraction of the cap.
(i) does not lower the scanning: every stored batch spans the whole key space (one sender's
scrape covers all its series), so no per-batch bound skips one for a key range. Without a fixed
end, parts read different appends and a query answered a value no state held (review M-1: 110
where the store held 80, then 120); without one budget the coordinator held 1.7 to 1.9 times its
cap and a part 1.7 times its own (M-2); a split sized from a read that saw no page was refused
(m-3). Measured here (local workerd, load 7.6 to 9.3; `query/README.md`, "Measurements"): with
21 MiB unflushed, the previous release refused every call (`max_fetch_bytes`); with the cap raised
it answered the one-series query in 267 ms and this release in 149 ms with identical bodies,
reading 0.002 MiB of tail instead of 21; with 68 MiB unflushed (one scrape per request), every call
of the previous release failed (an RPC answer over 32 MiB) and this release answered all but the
label calls.

**Cost of it.** A split whose tail does not fit asks each shard once from the coordinator (plus a
`describe` when its first page did not fit, and a second round of pages when it stopped at its
share) and once per part, and each part's read is a scan of the shard's tail for the tenant from
where it starts: up to `1 + maxTailReadParts` scans of a shard per query, on the object that
acknowledges writes; a re-split counts its parts against the same bound, and D59's rerun reads the
rests again (twice the parts' scans). Measured here (local workerd, load 2.0 to 2.6): one part's
read scanned the shard's whole tail for the tenant at 390 to 815 MiB/s, 12 to 30 ms at 10.6 MiB a
shard and 45 to 69 ms at 34 MiB (two calls of at most 32 MiB, between which appends run); at the
bound, 17 scans of a 34 MiB shard tail are 0.8 to 1.2 s of the shard's thread for one query (it
was 1.5 to 2.3 s at 32 parts). On Cloudflare not measured. A tail whose series carry `__type__` or `__unit__` and does not fit is refused, not
answered. Rows outside the query's ranges travel to the parts (the shard's filter is a superset)
and are dropped there. The tail's series are estimated from the pages read.

**Would change if.** Shards skip batches without scanning them (per-batch metadata, D48 (b): then
(a) costs little and the coordinator need not read first); append latency and refusals measured
on Cloudflare while split queries read a 20 to 50 MiB tail at 8 and 16 parts (the experiment the
review names) show `maxTailReadParts` too loose or too tight; the split key stops leaving out
`__type__`/`__unit__` for series that carry them, or shards can cut by a key that leaves labels
out; or the tail contract moves into `contracts/` with an end in `page_limit` (then (f)).

## D55. The publisher re-bases a tenant from its newest checkpoint, else its base, streamed into SQLite; a re-base that cannot be read whole publishes nothing

**Decision.** When the publisher meets a ledger incarnation it has no cursor in (a new tenant, a
new incarnation after a ledger storage loss, the publisher's own storage loss), it starts from
the newest checkpoint of that incarnation whose format it reads (1: one object; 2: a manifest
and parts), else from the base at the head of the incarnation's first segment, then reads the
segments after it as before. Nothing holds the state: a base line or a format-1 checkpoint is
parsed element by element (`readLedgerLogStream`), parts are read in order with at most four
requested ahead, and every R2 operation of a publish takes one of six shared slots (a GET until
its body has been read). Files and tombstones go into a SQLite table, `stage` (publisher storage
migration 3, additive); the changes read after the starting point are applied to it; the commit
takes what the tenant adds and removes as `stage` against `live`, in SQL, and writes manifests a
page at a time, two at once. A resync from R2 fills `live_next` a manifest at a time and swaps it
in in one transaction. Each part is checked against its key and its manifest (tenant,
incarnation, version, attempt, part number, record count), records must be in strictly
ascending key order across parts, and the parts must add up to the manifest's files, tombstones
and bytes. Any disagreement stops the tenant (`corrupt`), and so does a part that is not there
(`incomplete`). Neither publishes anything of the checkpoint, and the alarm retries. A
checkpoint of a format this code does not read is passed over for the base. The tombstones a
checkpoint or base carries are recorded as removed by the commit's snapshot, so files a
checkpoint skipped are released, and only once no snapshot that could reference them is
retained. A tenant's log is read once per publish, from the lowest of its tables' cursors,
or from the newest checkpoint or base when a table has no cursor in the newest incarnation. A
table whose cursor is below the version a log read from a checkpoint or base starts at
(`log.start`) is re-based too, never planned from its cursor. Planning from the cursor would
skip the changes between, and they are not in what was read. That skip was the blocker P-1 of
the review of D47, D48 and D55 (`design/reviews/d47-d48-d55.md`), fixed with its test.
`planFromCursor` also refuses a log that starts above its cursor, as defence in depth: it is not
reachable with the first rule. This lets the ledger's 300 MiB apply, but production keeps the
16 MiB limit (`stack/wrangler.jsonc`; D47, "Cost of it" and "Would change if"; review P-2, P-3).

**Alternatives.** (a) Keep reading the base whole, with the 16 MiB pin (D47's interim). (b) Stream
the base only and never read checkpoints (the change `ledger/README.md` asked for). (c) A new
incarnation writes a format-2 checkpoint at start, so a re-base reads parts only (D47's (f)).
(d) Diff by merging the key-ordered input against `live` read in key order, with no staging.
(e) On a missing or mismatched part, fall back to the base in the same publish, as the ledger's
rebuild passes over a bad checkpoint. (f) Keep the published keys of the tenant in memory and
stream only the files.

**Why.** (a) caps a tenant at about 15,800 files. (b) bounds memory on its own, and is what a
re-base right after a ledger storage loss does here (a new incarnation has no checkpoint before
its 256th segment); reading the newest checkpoint is added so that a publisher that re-bases
late, or after losing its own storage, does not read every segment since the base, and because
the base is one object of about 250 MB at the limit while parts are 1 MiB reads, a few at a
time. Measured here at 300,000 files: a re-base took 8.0–8.5 s from parts, 9.6–13.4 s from the base
and about 17 s from a format-1 checkpoint of the same state, all with identical output.
(c) doubles a start's writes in the ledger, which owns that choice. (d) needs its input in key
order: parts are, a base is not promised to be (the contract says nothing of `added`'s order),
and the changes after the start must be merged in as well. (e) would hide a corrupt checkpoint,
which should be seen, and turns a missing part, which a retry heals once the newer checkpoint
is listed, into a read of the whole base; it is kept as what would change. (f) is memory in
proportion to the tenant: 300,000 keys of about 130 characters are tens of MB of the 128 MB.

**Measured** (here, local workerd, `publisher/bench/`, 2026-11-19, load average 7–9; not on
Cloudflare): at 300,000 S4-shaped files (an estimated state of 299 MiB), a first publication, a
re-base onto a new incarnation, a publish from the cursor and a resync from R2 all completed
with V8's old space capped at 32 MB (plus 12 MB of young generation; the test runner shares that
heap), from parts, from the base and from a format-1 checkpoint, with byte-identical Iceberg
output; at 24 MB the first publication ran out of heap. Two of the tuning steps that got it
there: manifest entries built as the Avro encoder reaches them, and a resync decoding manifests
record by record (each was out of heap at 48 MB before). The publisher before this change, on
the same data, needed more than 48 MB at 32,000 files and more than 128 MB at 100,000, and grew
the process by up to 226 MB there.

**Cost of it.** A re-base writes every file of the tenant to `stage` and deletes it after
(about two row writes per file, 600,000 at the limit: modelled at about $0.60 per re-base at
$1 per million rows written, a price from training knowledge); a first publication also writes
each added file's statistics into its row once. Re-bases are slower than holding the state in
memory: at 100,000 files 2.3 s from parts against 1.0 s for the publisher before (which could
not reach 300,000 in an isolate), and a first publication of 300,000 files took 27–38 s. The commit writes two
manifests at a time instead of four. A corrupt checkpoint stops that tenant's re-base until the
ledger writes a newer one or an operator removes it. The publisher becomes a reader of the
checkpoint format, which `contracts/LEDGER-LOG.md` says only the ledger reads; a newer format
is passed over, so the ledger still needs no readers-first release to change it.

**Amended 2026-11-26: a re-base that does not fit one invocation goes on across invocations.**
Measured on Cloudflare, 2026-11-19, S11 (`spikes/s11-large-ledger/`): a first publication from the
base took 14.0 s of CPU at 150 MiB, about 0.09–0.13 ms per file, and 300 MiB extrapolates to 28–32 s
against the 30 s default limit, so the largest tenants exceed it, the case this entry named as what
would change it. The streaming re-base above is kept, and a publish's re-base work is now bounded by
a budget (`maxRebaseFilesPerPublish`, 100,000 units: files staged, added files written ahead,
manifest entries rebuilt). A checkpoint in parts is staged part by part into `rebase_stage`, each
part in one transaction with its marker in `rebase_step` (checkpoint key, attempt, parts done,
running totals, last keys), and stops at the first part boundary past the budget; the next publish
continues the same checkpoint, so the per-part and whole-checkpoint checks still span every part.
Once staged, the changes after it are applied for every table in one transaction, all or none, and
the step records the version reached and the snapshot id its commit will have; the files it adds are
then written into manifests ahead of that commit, a manifest per transaction, each ADDED entry
carrying that snapshot id (sequence numbers are inherited); the commit, first in a publish of its own
and with nothing else admitted to it,
lists them after HEADing each at its recorded size. Every step re-reads and re-checks the kept state:
a newer ledger incarnation, another checkpoint, or a re-based table whose cursor moved drops it. A
re-base read whole within the budget is committed as before, byte for byte. `stage` is left to the
older releases (the release in production, `test/n1/` at storage version 3, and the development states
after it; they empty it at every attempt); the new tables are storage migration 7, additive, which
those releases ignore. After a lost storage a table is rebuilt from R2 the same way, a manifest
at a time into `live` with a done mark each. Alternatives: (g) a higher `limits.cpu_ms` alone (up to
5 minutes): moves the wall, and Durable Objects are billed by wall time so it would not cost more,
but a tenant past it still never finishes, and S11 saw the per-file cost vary threefold between
runs; (h) staging resumable but the commit whole: the commit is about half a 300,000-file
first publication's CPU here (5.8 s of 9.9 s in the upgrade, 13.5 s of 17.9 s in a first
publication); (i) commits of part of a tenant's files without moving its cursor: a snapshot that is
no ledger version; (j) one snapshot id reserved per table for the next commit: any other commit of
the table before it invalidates the manifests written ahead; (k) entries written with a null snapshot
id (inherited): readers must support inheritance, and a whole re-base's bytes would differ; (l)
resuming inside a base: needs a byte offset at an element boundary and a contract change to
`readLedgerLogStream`. Measured here (local workerd, `publisher/bench/upgrade.bench.test.ts`): a
300,000-file tenant's first publication in 7 publishes, at most 4.8–5.4 s of CPU each (19.8 s and
22.7 s in all, two runs), against 19.8 s in one publish for the development state before it (`800b926`); from a base the step
that stages it whole 7.8–8.4 s. Modelled on Cloudflare from S11's per-file cost: at most about 9–13 s
per publish. In workerd tests: a re-base over several runs ends exactly as one uncapped re-base for
three starts; one cut off at each R2 operation in turn (95, 157 and 181 cuts on the three starts) loses
nothing committed and releases its removed files as its twin does; a newer
incarnation mid-way commits nothing of the old; the release in production (`test/n1/`, storage
version 3, which the first release of this tree upgrades to 7 in one step) and the development state
before this change (`test/m6/`, never deployed), on storage left mid-way, ignore
it (`publisher/README.md`, "Re-bases and rebuilds in steps").

**After the adversarial review (2026-11-26, `design/reviews/publisher-steps.md`: approve with
changes).** M-1: the publish that commits a re-base in steps admitted other re-bases up to the whole
budget; now nothing is admitted once a commit is chosen, so the commit is the only re-base work of its
publish (other tenants are still read from their cursors). M-3: a commit cut off between its metadata
write and its SQLite transaction never recorded the tombstones its re-base staged (whole re-bases too),
so those files were never released; they are now recorded before the metadata write as well, a record
not yet released keeping the highest sequence number any attempt gave it. M-2: `locationPrefix` cannot
change while manifests are written ahead. M-4: tested against the release actually in production
(`test/n1/`): the upgrade 3 → 7, a rollback in the middle of a staging and of a write ahead, rolled
forward. M-5: the four checks no test reached now have tests and mutants.

**Would change if.** A publish at the budget, measured on Cloudflare, comes near the limit (then a
smaller budget: steps commit nothing, so it costs only alarm wakes) or far from it (a larger one);
the step that stages a base whole, the commit of a re-base in steps (both grow with the tenant), or a
rebuild after a conflict nears the limit (then resuming inside a base, or those in steps too);
corrupt checkpoints appear in practice (then (e)); the contract orders a base's files by key (then
(d), no staging); or the manifest gains per-part sizes or digests (then each part is checked on its
own as it arrives, not only the totals at the end).

## D56. The label endpoints are counted over leaves by ranges of `series_id`, each part listing its files in waves and counting distinct series by id

**Decision.** `/labels`, `/label/<name>/values` and `/series` run in one place while the series
files their window needs fit `maxFetchBytes` and the tail fits the coordinator (D54). Otherwise
they are counted over `L` parts, as the cardinality report is (D32): part `j` lists the series
whose `series_id` is in its key range, reading its row groups of every series file (from the
fragments) in waves of at most half of `maxFetchBytes`, one engine call a wave, and its part of
the tail. The engine returns, with each listing, the ids of the series it listed, so a series in
many files counts once; the coordinator merges the parts' lists in the engine's order (UTF-8
byte order) and adds their counts against `maxMetadataSeries`. The answer is byte-identical to
one place. `L` is the series in the files over `cardinalitySplitAboveSeries`, at least 2.
Prometheus' `limit` is applied to the merged list (the first `limit`, and its warning).

**Alternatives.** (a) Each part reads its row groups in one engine call under a per-part byte
cap. (b) A listing session kept in the engine (files added one by one, like a split leaf's
gathering session). (c) Raise the cap for label calls and stay in one place. (d) Parts by file
(each part some of the files): a series would be counted by several parts. (e) Cut each part's
listing at `limit` in the engine.

**Why.** A series file of under 100,000 series is one row group (D41), so (a) gives every part
every file whole, and its cap refuses exactly where one place did (measured here: 190,000 series
over an hour are 72 files and 18.71 MiB, each read whole by each of 4 parts). Waves bound what a
part holds whatever the window. (b) is the same bound with more engine code and a session that
dies with the instance; returning ids is a few lines. (c) is what the isolate cannot hold: one
place held 61 to 64 MiB of WASM for these calls with 18.71 MiB read (local workerd). (d) cannot
count distinct series without shipping them. (e) changes nothing the cap protects (the part's
whole listing is still built) and is not exact for `/series` without a merge by label set.

**Cost of it.** `L` parts read every series file of under 100,000 series `L` times (74.8 MiB for
18.7 MiB at 4 parts; Cache API hits after the first) and decode its `series_id` column; locally
the calls took 2 to 2.6 times one place with its cap raised (load 8 to 11). A part's ids live in
its memory (8 bytes and a set entry per series of the part).

**Would change if.** Series files are cut into more row groups by `series_id` (then each part
reads its own range: `partPlan` already plans it); the metadata calls get an index of their own
(label values per metric, written at flush); or Prometheus clients come to depend on `limit`
shortening the work, not only the answer (then (e)).

## D57. Spans and log records are `VZB1` signals 2 and 3, canonicalised by edge, appended to shards of their own (`{pool}/traces`, `{pool}/logs`)

**Decision.** A span batch and a log-record batch have the metrics header (magic, signal 2 or
3, `n_rows`, and the size of an entry table at offset 12), an entry table (resource and
instrumentation scope for spans; stream labels and `stream_id` for logs), fixed-width columns,
and variable-length columns as offsets plus data, every column 8-aligned
(`contracts/BATCH.md`). `edge` canonicalises before encoding: attributes typed, sorted by UTF-8
key with the last duplicate kept, arrays, key-value lists and bytes as canonical OTLP JSON,
event and link attributes as canonical OTLP JSON lists; so the flush encoder copies bytes and
both sides test against one strict format. The batches go to shards of their own: for a
tenant with pool map `{pool, slots, spread, epoch}`, spans to pool `{pool}/traces` and log
records to `{pool}/logs`, same slots, spread and epoch, routed by the sender key as metrics are,
so one sender's three signals take the same slot number. As built, `edge` appends only when
`INGEST_SIGNALS` names the signal (off in production); flush drains those shards since D63.

**Alternatives.** (a) One stream for every signal: a shard stream holds metrics, spans and logs,
and flush splits a segment by signal. (b) A signal in the shard's stream key (a shard schema
change, and a new field in the ledger's stream identity, object keys and the orphan sweep).
(c) Another batch format: OTLP protobuf stored as received and decoded at flush, or Arrow IPC.
(d) Row-oriented records instead of columns. (e) Canonicalise in the flush encoder instead of
`edge`.

**Why.** (a) puts log bytes in every metrics tail read (the shard reads each stored payload of
the range it filters, D48; its filter throws on a batch that is not metrics, so every metrics
query would fail once a log batch was stored), and lets log volume set when a stream seals, so
metrics files would shrink to the logs' cadence. (b) gives the same separation, but changes
the shard's storage and every component that names a stream; with derived pools the shard
name already separates the streams, and everything is keyed by shard name. (c) OTLP bytes
stored as received leave validation to flush, which runs after the acknowledgement, so a
refusal could no longer reach the sender as `partial_success`; Arrow IPC adds a dependency to
`edge` and the engine for a format the shard never reads. (d) Columns are what signal 1 is and
what a shard-side tail filter (D48) would read for logs. (e) would make the Rust encoder parse
OTLP values and produce ECMAScript number text; `edge` has both already.

**Cost.** Up to three shard streams per tenant in each ledger's watermarks (only for tenants
that send spans or logs), and a base pool name at most 113 characters that does not end in
`/traces` or `/logs` (the second rule added 2026-11-19, stage 3: a metric shard of such a pool
would be the same object, under the same name, as another pool's span or log shard; edge refuses
the map, `contracts/BATCH.md`). Query, flush and the
sweeper must know the derived pools (`edge/README.md`, "Needed changes"). Measured here (Node,
load 8 to 9, not workerd): `edge` decodes and batches OTLP traces in 16 to 22 µs a span, OTLP
logs in 10 to 19 µs a record, Loki push in 3 to 5 µs an entry; `engine/storage` encodes a million
spans in 4.9 s (95.5 MB of Parquet) and a million log lines in 1.9 s (58.6 MB)
(`engine/storage/README.md`, "Spans and logs").

**Would change if.** The shard gains a signal-aware stream key for another reason (then the
pools fold back into one); a logs tail filter needs streams metered (log batches would then
carry `seriesIds` = stream ids against a stream limit); or idle per-signal shard objects or the
larger watermark lists are measured to cost more than the separation saves.

## D58. OTLP logs take Loki's documented default stream labels without `k8s.pod.name` and `service.instance.id`; everything else is structured metadata

**Decision.** For OTLP logs, the stream labels are the resource attributes `service.name`,
`service.namespace`, `deployment.environment.name`, `cloud.region`, `cloud.availability_zone`,
`k8s.cluster.name`, `k8s.namespace.name`, `k8s.container.name`, `container.name`,
`k8s.replicaset.name`, `k8s.deployment.name`, `k8s.statefulset.name`, `k8s.daemonset.name`,
`k8s.cronjob.name` and `k8s.job.name`, names mapped `[^A-Za-z0-9_]` to `_`, plus
`service_name="unknown_service"` when there is no service name. Every other resource attribute,
every scope attribute and every record attribute is structured metadata, key-value lists
flattened with `_`, colliding names joined with `;`, the more specific level winning. A record
with neither `time_unix_nano` nor `observed_time_unix_nano` is refused (`contracts/LOGS.md` §1).

**Alternatives.** (a) Every resource attribute a stream label (the proposed `LOGS.md`). (b)
Loki's full documented default list, with `k8s.pod.name` and `service.instance.id`. (c) Only
`service.name`. (d) A per-tenant choice (not built; it is the obvious next step). For the
timestamp: (e) the time of ingestion, as Loki does.

**Why.** (a) makes a stream of every process (`process.pid`, `host.id`, command lines), refuses
resources with more than 32 attributes, and streams are what the sort order, the index
fragment's stream list (at most 256 a file) and the shard's stream count grow with. (b) Loki's
documentation (read 2026-11-19) itself recommends new users move pod name and instance id to
structured metadata for cardinality; without them a stream has at most 16 OTLP labels, inside
Loki's default limit of 15 plus `service_name`. (c) loses the selectors operators use first
(`{k8s_namespace_name=…}`, `{deployment_environment_name=…}`). (e) makes a retried request a
new set of rows (a new timestamp each time), which the row key `(stream_id, ts, line,
metadata)` cannot recognise.

**Would change if.** The per-tenant setting is built (this list becomes its default); users
mostly select by pod (then (b)); or Loki's documented default changes.

## D59. Split parts read their `series_id` range of the series files too, and the split runs again with whole series files if any part sees a series whose key is not its id, or cannot say

*Revised 2026-11-19 after the adversarial review of D54, D56 and D59
([`reviews/d54-d56-d59.md`](reviews/d54-d56-d59.md), B-1, reproduced): the earlier text took a
reader's answer without `foreign` as "none", so during a deploy a split answered 200 without a
series. This entry replaces it.*

**Decision.** When a split's key is the `series_id` of every series that carries no
`__type__`/`__unit__` (D54's "the shards can cut"), its readers read the series files by the
part's id range (`part_plan`), as they read the sample files (D41). Every reader of this release
counts the series it sees whose id is in its range but whose key is another part's (`foreign`,
ABI 5) and always answers the count. A reader's answer without it (a reader of the previous
release, which ignores the request and reads by name and time) makes its split leaf's count
unknown (`foreignUnknown`), and a split leaf's statistics without a known count (a split leaf of
the previous release) are unknown too. If any part saw a foreign series **or cannot say**, the
coordinator drops the answers and runs the split again with the series files read by name and
time.

**Alternatives.** (a) Keep reading series files by name and time (every part reads every
series file). (b) Read by id range only when the key leaves nothing out (`without` empty), where
no series can be foreign: almost never for a `rate` under an aggregation, which leaves out
`__type__`/`__unit__`. (c) Read by id range and ignore the check, as no ingest path adds
`__type__` today. (d) Each part asks its neighbours for its strays. (e) Take a missing count as
0 (the earlier text): an old reader's own part is whole, and it was assumed to vouch for nothing
else.

**Why (measured here, native, `engine/query/examples/series_ranges.rs`, load 8 to 9).** At
1,000,000 series over 32 parts (a series file of ten row groups) the parts read 640.7 MiB of
series files and spent 36.4 s of reader CPU by name and time, 82.5 MiB and 9.9 s by id range,
with identical extracts; at 100,000 series (one row group a file) nothing changed, so (a) only
costs where splits are already expensive. (c) answers wrong for a tenant whose clients send
`__type__` (a part misses its own series whose id lies elsewhere: shown in
`tests/series_ranges.rs`, and in the query suite, `query/test/review-d54.test.ts` m-4, where
answering from the first run gives 2.40 for 9.07). The check is exact when every reader
reports: a series a part misses is seen by the reader of the part its id is in. (e) breaks that
during every deploy and rollback (contracts/COMPATIBILITY.md §1): the old reader of the id's part
is the only one that sees the series, and its silence was read as "none" (review B-1:
reproduced, 200 with 2.40 for 9.07); unknown fails closed. (d) is a second round of calls for a
case that is rare.

**Cost of it.** A split over series that carry `__type__`/`__unit__` reads twice (once by id
range, then whole); so does every split by id range while a reader or split leaf of the previous
release serves a part (during a deploy). Readers parse the labels of the series they see either
way.

**Would change if.** The split key stops leaving out `__type__`/`__unit__` (then nothing is
foreign), or series files are written per part (then the check is moot).

## D60. Robust z and seasonal windows are stored as Float64 values in ring blocks on the interval grid; readers first: this release reads the format and writes the old one, and writing it turns on in the release after one with this reader has been deployed to production

(Written 2026-11-19. **This replaces the first version of D60** of the same day, which shipped the
format's writer on together with its reader; the owner chose readers first, as
contracts/COMPATIBILITY.md §3.3 asks.)

**Decision.** `store.anomaly-state` version 2 (`ruler/src/anomalystore.ts`) keeps the state of a
robust z or seasonal anomaly rule, in the same `anomaly_state` rows, as a head (every series' labels,
last outcome and the detector's scalars) and blocks of 60 slots on the rule's interval grid holding
every series' values there as little-endian Float64 in base64, NaN where a slot holds no point.
Timestamps are implicit (slot n is the grid's phase + n · interval); a robust z point off the grid,
and a series with less than half a block of points, are written as explicit (time, value) pairs. A
tick writes the head and the block its points fall in; a block no series needs any more is deleted,
or rewritten without the series that left it. The head lists the blocks the rows hold (ranges of
block numbers) and how many series entries they hold in all; a block row missing or extra, or one
holding fewer or more entries, is refused when read (`state_unreadable`, rows kept), never read as
a smaller window (added after the review of D60, m-12, before any release wrote version 2, so the
format is still version 2). **Readers first**: this release reads versions 1 and 2
(`ANOMALY_STATE_READS`) and writes version 1; the version gate `ANOMALY_STATE_WRITE` in
`ruler/src/schema.ts` is 1, and `FORMATS['store.anomaly-state']` follows it. **Writing version 2
turns on in the release after one with this reader has been deployed to production**, by setting
that constant to 2 (a code change, so it goes out as a release, never mid-release). That release
rewrites a rule's version 1 rows as version 2 at its next tick; its save-time estimates, and so the
series caps, follow the gate (a default robust z rule: 18 series now, 55 then). EWMA, threshold and
CUSUM stay version 1. The CPU and memory models of warm-ups and backtests price the window by its
JSON size, against which they were calibrated, whatever is written.

**Alternatives.** (a) Keep JSON (version 1). (b) Float32 values: half the bytes, but scores and
explanations change. (c) Raw Float64 in a BLOB column or a new table: 8 bytes a slot instead of
10.7, but a schema change older releases cannot follow without a forward-only migration, and the
shard-move bundle (`GroupBundle.anomalyState`, strings) would change type. (d) One row per series and
block: row writes are billed, 100 a tick at 100 series. (e) Explicit timestamps always: 16 bytes a
point. (f) Compressed JSON: sizes that depend on the values, and CPU at every tick. (g) The whole
state in binary, rewritten every tick. (h) Forward-only with a schema migration (`readableFrom` its
own version). (i) Reader and writer in one release, the gate on (the first version of this
decision). (j) The gate as a Worker var rather than a constant.

**Why.** The window was the cost: about 37 bytes a point as JSON, 39.7 at the longest number
encoding, so the window was set by the storage (1,500 points, D33) and a default rule holds 18
series; every tick serialises and rewrites all of it. Float64 keeps the scores bit for bit, which (b)
does not; with base64 the size is 10.7 bytes a slot whatever the values, so the save-time estimate is
the stored size up to labels and explanations. Blocks on the interval grid make timestamps free and
the per-tick write one block for every series, the SLO rings' layout (D42), which (d) and (g) are
not. (c) would save a quarter of the bytes for a migration and a contract change; base64 inside the
existing JSON body keeps the table, the column and the bundle. (h) raises the rollback floor of the
whole ruler for one format. (i) breaks §3.3: the release before reads only version 1, so a rollback
to it would leave rewritten rules unscored until rolled forward, and the release record, which does
not carry format versions (D46), would not refuse that rollback (since D69 it carries them and
does). Readers first costs one release,
and nothing is deployed to production yet. (j) would let one deployment flip it without a release,
which is exactly the step §3.3 orders; a constant ships in a release, with the release's tests. Measured
here (workerd, 1,500 points, `ruler/README.md` part 8), what the writer brings: 48.8 KB a series as
JSON against 17.8 KB as blocks; bytes written a tick 879 KB → 12.7 KB at 18 series, 4.9 MB → 70 KB at
100; rows a tick 2 → 2 at 18 series, 10 → 2 at 100; CPU a tick 15 → 9 ms at 18 series, 92 → 43 ms at
100. Scores, alerts and state are the same as with JSON over the anomaly fixtures and a long random
sequence with gaps, evictions and replays, and the ruler's whole suite passes with the gate in either
position (tested).

**Cost.** One release in which the reader is shipped and unused but for a rollback, and the caps stay
JSON's (18 series a default rule). Version 2's reader is tested against rows this code writes with
the gate on, not against a deployed next release. Once the gate is on: a rollback below this release
(to one without the reader) leaves rewritten rules `state_unreadable` until rolled forward (since D69 the
release tooling refuses that rollback); the head (labels and last outcomes of every series) is
still rewritten every tick, 13 KB at 18 series and 70 KB at 100; a third row about once an hour when
a block leaves the window; base64 costs a third more than raw Float64; a seasonal series with few
points in a block costs a full block; more series a rule means more of them start cold (the warm-up
budget still warms about 9 at the default window, D51).

**Would change if.** The release record carries format versions (then the rollback tool can refuse a
rollback below the reader, and the gate can be checked by it); heads grow large enough to matter
(then labels move to a row of their own, written when the series set changes); or a detector's state
stops being a window of values on the grid.

## D61. Registration before writes: a shard accepts a new stream only once its registration is LOGGED, derived by the ledger from its outbox; registration runs in the background; reads and the janitor re-register a lost stream

(Switched on in production by D111, which also has a new tenant's streams, and those of a changed pool
map, registered ahead of senders: the m-4 of "Would change if" below.)

**Decision.** Variant R2 of spec/README.md "Proposed fixes", with the F16 fix and the changes
of the adversarial review (`design/reviews/registration-before-writes.md`, verdict "build R2
with changes"). A shard in registration mode `logged` accepts no write to a NEW stream (first
use, or after it lost its storage) until the tenant's ledger answers its registration as
logged (`RegisterResult.logged`); a stream that already holds acknowledged rows keeps
accepting while it is confirmed. The ledger DERIVES `logged`, and each stream's
`loggedIncarnation`, at call time from its outbox (a committed registration is logged exactly
when no pending `register_stream` change names it), never from a stored flag (B-1). An append
to an unconfirmed new stream is refused at once, `backpressure` scope `registering` with
`Retry-After` 0.5–1 s (D111: 1.5–2 s at first), nothing stored or held; the registration runs in
the background, one call per stream at a time, at most 64 per shard (four until D111), retried with
backoff from the shard's one alarm (M-1). Edge answers `registering` 503 with `Retry-After`, never 429 (M-2; edge's
change is its owner's, `shard/README.md` "Needed changes elsewhere"). A tail read naming an
incarnation the shard lost starts a fresh, newer stream, registers it and names it, so a query
can finish (F6 liveness). The janitor asks a stream's shard (`ensureStream`) when its flush
files wait for a unit, and counts a newer incarnation's files dead only once its registration
is logged (F16, F15 kept). Mode `lazy` (the default) is the append path as before; production
turns `logged` on with the Worker var `SHARD_REGISTRATION` in a second release, once every
edge maps the new scope.

**Alternatives.** R1: the registration committed (not logged) before the first write. R3:
logged before writes, and the coordinator settles a lost incarnation by taking its tail as
empty. R4: committed before writes, and the coordinator re-reads the ledger after its tail
reads when it read a shard the plan did not name. Within R2: a `logged_inc` column the ledger
maintains (the plan before the review); an append that awaits the ledger before refusing (the
plan before the review); turning `logged` on in the same release as edge's mapping.

**Why.** R1 fails: a ledger rebuild rolls a committed registration back and F6(b) returns
(the model's `R1_safety`, I4 in 15 steps; reproduced against the code in
`flush/test/registration.test.ts` by its own mutant). R3 changes the coordinator (another
component, being edited), leaves every query of a tenant refused once per plan while the
ledger names a lost incarnation, and still needs `ensureStream` for F16. R4 re-reads only
shards it read without a watermark, so a shard that has left the pool after a map change is
never read and a rolled-back registration hides its rows; closing that is a ledger round trip
on every query. R2 pays only when a stream is new, and one mechanism (the shard registering a
fresh incarnation) serves appends, reads and the janitor. A stored `logged_inc` is maintained
only by the new release, so a rollback and roll-forward leaves streams refused for ever (B-1;
its mutant is killed by the rollback test in `ledger/test/registration.test.ts`); deriving it
costs one outbox read, which holds a drain cycle of rows. Awaiting the ledger on the append
path holds payloads outside D37's bound or fills it, so one tenant's slow ledger blocks the
shard's other tenants (M-1; its mutant is killed by `shard/test/registration.test.ts`). All
five components are one Worker whose Durable Objects take new code up to 30 s late, so the
shard may send the new scope only once every edge that can run maps it: two releases
(COMPATIBILITY.md §3.3).

**Measured** (here, local workerd, load average 2.6–3.4; `shard/bench/results/registration.log`):
a new stream's first acknowledgement, the ledger draining on its own, 519–1007 ms (median 702)
with the shard's `Retry-After` and 1006–1013 ms with it rounded up to whole seconds as edge
writes it, one refusal each (n = 30 each; local R2 PUTs take milliseconds, so a lower bound);
appends per second of established streams unchanged against the release before (1, 16 and 64
clients, three runs each, within the run-to-run spread). **Modelled** for Cloudflare: 1–2 s to
the first acknowledgement (180–494 ms segment PUT, edge's whole-second `Retry-After`), against
the proposal's 0.5–1.5 s; the shard→ledger round trip is not measured. The model's results
(spec/README.md) and the review's runs are bounded-depth for safety, whole-graph for liveness
and leaks.

**Cost of it.** About a second before a new stream's first acknowledgement (a new tenant, a
new slot, a shard that lost its storage), 1–3 ledger calls per stream lifetime, one row write
per confirmed stream, one outbox read per registration call and per `loggedWatermarks` while
some stream has no logged unit. While a tenant's ledger cannot log, its new streams take no
writes (fails closed, retryable, reported after 60 s by the shard and in `logStatus`).
Streams are never retired (review m-3) and a forgotten registration is not re-registered
(m-2); both are recorded as open in `shard/README.md`.

**Would change if.** The first refused append is measured to matter on Cloudflare (then R4's
committed registration with its re-check, or registration ahead of map changes and at tenant
creation, which `ensureStream` allows, m-4); the outbox read shows in the ledger's CPU (then a
nullable `kind` column older code leaves NULL); or pool retirement or tenant deletion is built
(then a stream-retirement change in the ledger, and both creating paths fenced).

## D62. Traces and logs are read in one place under a byte budget the engine charges before each thing is made; a trace the answer names is read whole within a margin around the window, from the flush units its own pieces lie in, the same with pruning on or off; span-local calls cut to their window before de-duplication; each tail read asks only its signal's shards, by name and within its range, and checks every batch's header

(Rewritten a second time 2026-11-19 after the re-review `design/reviews/signals-end-to-end-r2.md`,
approve with changes: R2-M1 to R2-M4 and R2-m1 to R2-m5, and after the review of D72's query side,
`design/reviews/d72-shard-bounds.md` m-2 and m-3. It replaces the first rewrite, which replaced the
text the first review rejected (`design/reviews/signals-end-to-end.md`, M-1 and M-2); "Replaces" at
the end lists what changed each time. The contract changed first, in its own change:
`contracts/engine.ts` `SignalBudget` and `SignalEngine`, ABI 8 of `engine/wasm-query`.
The re-review's narrow re-check of R2-M1 to R2-M4(a) was done on 2026-11-26
(`design/reviews/signals-end-to-end-r3.md`, round 3: 0 blockers, 0 majors, 4 minors) and approves
D62: all four majors are closed and reproduced on the ABI 8 module, measured here, not on
Cloudflare. Its four minors correct statements of this entry that were too generous; they are
under "Corrections from the narrow re-check" in "What volume this serves", below. `QUERY_SIGNALS`
stays off for three other reasons, given there.)

**Decision.** The query Worker answers Tempo's and Loki's APIs (behind `QUERY_SIGNALS`,
`query/README.md` "Traces and logs") in one place: files through the leaf pool, the signal's
shard tails, one engine call.

1. **Memory is bounded by bytes the engine charges before it makes each thing.** Every span and
   log call carries the tenant's `maxDecodedBytes` (32 MiB), the Loki label calls included
   (R2-M1). The engine charges, and refuses past the budget BEFORE making the thing that would pass
   it (R2-M2):
   - each row it holds (a fixed overhead plus every string it keeps; a span's resource once per
     distinct resource of the call; 256 bytes more per span kept as a record, by trace by ID and
     the tag calls);
   - what the evaluation derives as it grows: trace extents and the ids the margin needs (2.);
     a TraceQL group's accumulator and the output series it will make (one per quantile) when the
     group is made, a histogram's output series (every point) when the group first sees its
     bucket, buckets and exact-sum partials as they grow, the series that arithmetic between
     metrics queries makes; tag-name and tag-value sets as they grow; a LogQL query's label sets
     (one per distinct set its pipeline makes: `regexp`, `label_format`, structured metadata),
     samples and points, and an estimate of the vector operations' series (they run on
     viz-promql, which the meter cannot see into: the inputs' size once more per operation above
     them, twice for `label_replace`); the label calls' streams, names or values;
   - the answer, four times its exact length (twice in WASM, once as a JavaScript string, and
     once more for the copies in between), before it is written.
   What is let go is released (a log query's entries and label sets cut by its `limit`; a metrics
   query's accumulators once its series are made). Past the budget: 422 `max_decoded_bytes`, whose
   text names what was being made and what would make the query fit (R2-m5). The peak WASM memory
   of a call is then at most the budget, plus what it was handed (files and tail), plus a constant
   measured at under 12 MiB (one file's copy while it is opened, the Parquet reader's pages, one row
   or value before it is charged, the module): measured per call type, below. The row caps,
   `maxSpans` (18,000) and `maxLogRows` (30,000), count rows HELD: checked from the fragments
   before the files are fetched (not for trace by ID: a row group holds other traces' spans, so it
   is checked by bytes) and again by the engine on the rows it holds; a span outside the call's
   bound, a span of another trace than trace by ID's (R2-M4a), and a log row no selector reads, are
   read and passed over without being held or counted.
2. **A trace the answer names is whole within a margin, read from its own pieces.** A search, a
   TraceQL metrics query that needs whole traces, and trace by ID with a time hint have a bound:
   the window widened by the tenant's `traceMarginMs` (2 h) on each side. `trace_index` is planned
   over the bound. A piece is a fragment that overlaps the bound, or a tail span that starts in
   it. A trace is found when its extent merged over its pieces overlaps the window: a piece
   overlaps the window, or it has a piece wholly before the window and one wholly after it. The
   engine finds them in passes over the pieces, reading only the id and time columns: first the
   ids of the traces with a piece in the window and of those with a piece after it; then the
   traces with a piece before the window among the latter; then the hull, hours and **ranges** of
   the found traces' pieces, cut to the bound (merged, at most 256, the closest joined beyond
   that). It holds the found traces' ids and, while the second pass runs, the ids after the
   window: not every trace of the bound (R2-M3a). `spans` is planned over the hull at the same
   ledger version, and only its row groups that overlap one of the ranges are read (R2-M3b): every
   span of a found trace that starts in the bound lies within its own unit's fragment, a piece, so
   it is read, and a long trace costs the flush units its far pieces lie in, not the hull. The
   engine drops every span whose start lies outside the bound, before de-duplication. So every
   trace the answer names is evaluated over exactly its spans that start inside the bound: all of
   them when it starts and ends within the margin of the window, wherever its spans were flushed
   or whether they are still in a tail, and with pruning on or off (off reads both tables whole
   over the bound). A trace longer than the margin is answered from its part inside it, the same
   part every time. Trace by ID without a hint is bounded by all time: the whole trace. Summaries
   are computed from the spans; `trace_index` counts are upper bounds used only to plan.
3. **Span-local calls are cut to their window before de-duplication.** Tag names, tag values and
   TraceQL metrics whose pipeline is span-local have their window as their bound: a span that
   starts outside it is not part of the data, before de-duplication, as a trace query's spans
   outside its margin are not (review of D72, m-2; chosen there as option (a)). A later copy of a
   span (same trace and span id) that starts outside the window no longer hides an earlier one
   inside it, so what lies outside the window, in a file or a tail batch read or skipped, cannot
   change the answer.
4. **Tails by signal, within the range.** A tail read asks the shards of its signal by name
   (`…/traces/{slot}`, `…/logs/{slot}`, the rest metrics), sends `signals` and the range its
   engine call selects rows in (D72: a trace query its bound, never the window alone; a span-local
   call its window; a log query its selectors' hull; a label call its range), each end floored to
   the millisecond, and checks every batch it gets back by its header: a batch of another signal
   refuses the query (503); none is read as the wrong signal or dropped. An empty range (a Loki
   `query_range` with `start == end`) reads no tail: no row can match, and a shard refuses an
   inverted range (review of D72, m-3). A shard of the release before D72 returns every batch of
   the signal; by 2. and 3. the engine selects the same rows either way.

**Alternatives.** Completeness, from the first rewrite: (a) `trace_index` over the window only;
(b) a second `trace_index` round by trace id for the traces found, over a bounded lookback; (c)
document a Tempo-like partiality; (d) no bound: every `trace_index` file of the tenant. The
margin's cost (R2-M3): (e) cap the hull's growth per trace and answer such traces in part, said in
the answer; (f) stream the extent pass as a merge of the `trace_index` files by trace id (each file
is sorted by it); (g) lower the default margin and state the traces-per-second it affords; (h) read
the margin's spans by the bloom filters on `spans.trace_id`. Memory: (i) estimate decoded bytes from
the fragments; (j) lower row caps alone; (k) charge derived structures and the answer once built
(the first rewrite, ABI 7); (l) cap series times points instead of bytes. The label calls: (m) cut
the list at a size. Span-local calls (review of D72, m-2): (n) send them no range, and keep "a
later copy outside the window hides an earlier one inside it". Earlier alternatives, still
rejected: summaries from `trace_index` alone; split execution by trace-id hash; skipping batches of
another signal silently.

**Why.** (a) is false (review M-1). (b) selects traces by "a fragment overlaps the window" and
prunes nothing on flush output, whose `trace_index` file per unit is one row group spanning the
id space. (c) gives answers the engine over the same data does not give; `traceMarginMs: 0` is
exactly the window-only answer, made deterministic. (d) costs every `trace_index` file the tenant
holds. Chosen for the margin's cost: the passes (a cheaper (f)) and the ranges, with the 2-hour
margin kept, measured below. (e) makes a trace's completeness depend on how many other traces'
rows share its flush units, which changes with load and compaction, and Tempo's search body has no
field that says which traces are partial; the ranges make (e)'s case cheap instead (one unit per
far piece). (f) with the record reader keeps a reader with its pages open on every file at once
(not measured); the passes hold 64 bytes per id after the window and nothing before it. (g) loses
completeness for traces of one to two hours with no measured need: after the change a one-minute
search answers at 72 traces a second in a window that ended hours ago (refused at about 10 before),
and a window that ends now holds no margin ids at all. (h) needs a round of range reads of each
span file's bloom filter before the span read; the fragments already name the units a trace's
pieces lie in, and blooms would only prune other shards' units over the same minutes (kept under
"Would change if"). (i) is not possible with what the fragments carry. (j) leaves a fat row
unbounded. (k) let a few hundred rows grow the isolate to 0.1–0.9 GB before the refusal (R2-M2,
reproduced). (l) does not see the bytes of labels a pipeline makes. (m): Loki's HTTP API reference
(read 2026-11-19) lists no `limit` for `/labels`, `/label/<name>/values` or `/series`, so a cut list
would be a wrong answer a client cannot tell from a right one. (n) would send the whole tail again
for these calls (review m-3's cost back), and the file side is already planned by window, so (n)'s
semantics held only for rows still in a tail; with 3., files and tail agree.

**Measured** (here, not on Cloudflare: Node 22 through the binding with the re-review's own
scripts, and workerd through the Worker, `query/test/review-r2.test.ts`; peaks are WASM memory of a
fresh engine instance; `query/README.md` "Memory" has the per-call table). Before → after:
- R2-M1, `/series` over 100 and 300 streams of 31 labels of 8,000 bytes: 200 at 113.3 and 399.1 MiB →
  422 at 33.8 and 36.1 MiB (workerd: 113.3 MiB and 200 → 29.7 MiB and 422); `/labels` over the
  300 answers at 16.6 MiB, one label's 300 values at 25.6 MiB.
- R2-M2: `histogram_over_time` 8 groups × 60 buckets × 11,000 points, 513.7 → 2.9 MiB (422);
  100 quantiles, 869.8 → 2.9 MiB (422); `rate() by` 60 groups, 65 → 11.9 MiB (422, at the answer);
  tag values of 500 × 60 KB, 107.7 → 35.6 MiB (422); the LogQL `label_format` query, 200 at
  221.4 MiB → 422 at 33.9 MiB.
- R2-M3: a one-minute search at 12 traces/s, margin 2 h: 422 → 721 traces at 7.4 MiB; at 6 traces/s
  the extent call took 464 ms and 15.1 MiB before, 414 ms and 4.6 MiB after (82 ms and 2.1 MiB for
  a window ending at the data's end). One long trace at 5 spans/s: 39,002 rows in 15 span files →
  9,002 rows in 5 (its child's unit and the unit over the same minutes).
- R2-M4(a), trace by ID in a 20,000-span row group: 422 before any fetch → 200 at 3.4 MiB.
- The first review's inputs: 4.2, 4.7 and 38.7 MiB (422) as before.
- Per call type at the caps, realistic rows (the shape is training knowledge; R2-m3), peak WASM
  / charged: 18,000 spans, search 32.7 / 30.6 MiB, metrics 32.7 / 30.6 (35.8 for three quantiles
  at 15 s, refused at the default budget), tags and tag values 36.4 / 34.8–35.1 (46.6 / 30.3
  before), trace by ID 7.3 / 0.3; 30,000 log rows with per-line structured metadata, a log query
  28.1 / 25.6 (36.1 / 46.3 before label sets were let go on trim), the label calls 3.1 / 0.1.
  Every peak is within the budget plus the 1.1 to 1.2 MiB handed in plus 3.3 MiB.

**Cost of it.**
- *Reads.* Each trace query reads `trace_index` over the window and twice the margin (not measured on
  Cloudflare: the experiment is a search over a tenant with S span shards and uncompacted recent
  hours at margins of 0, 1 and 2 hours, timing files read and wall time), and decodes its id and
  time columns up to three times.
- *The margin's ceilings.* The extent call holds 64 bytes per trace with a piece after the window:
  a window that ended two hours or more ago is refused at about 72 traces a second (measured: 72
  answered at 42.6 MiB of WASM with 5.7 MiB of `trace_index` handed in; modelled beyond); one that
  ends now holds none. A found trace's far piece costs the span files over its minutes, one flush
  unit per span shard; many long traces spread over the margin approach the hull, and a search is
  then refused with a text that says the margin, not the window, does not fit.
- *A trace longer than the margin* is answered in part, deterministically.
- *Row caps.* Tenants with more than about 18,000 spans or 30,000 log rows in a query's window are
  refused until split execution exists. Above 18,000 realistic spans little is left for an
  answer: a three-quantile query over 18,000 spans is charged 35.8 MiB and refused.
- *Trace by ID* decodes every span of the row groups it reads (an hour's, or a unit's) and holds
  only the trace's; it is bounded by `maxFetchBytes`, not by `maxSpans`.
- *Without a hint* (R2-M4(b), modelled from D68's layout and the README's 9 bytes of `trace_index`
  per span): every `trace_index` file of the retention is planned; an uncompacted flush file is
  read whole (one row group across the id space), a compacted one by the row group (at most 2 MiB)
  whose id range holds the id. Uncompacted, `maxFiles` (2,000) is reached after about 14 days at
  one span shard and the 10-minute seal (144 files a day), and `maxFetchBytes` (16 MiB) at about
  1.86 M spans retained. Compacted, each day costs up to one 2 MiB row group, so a tenant above
  about 2.7 spans a second (2 MiB of `trace_index` a day) is refused past about 8 days of
  retention, one at 1 span a second past about 20. The refusal says to send `start` and `end`.
- *The retention edge* (R2-m1): a `trace_index` file leaves with the day of its fragments' first
  start, so it can leave before spans of its unit that started after midnight. A trace found only
  through fragments of the expired day is not found by a search, a whole-trace metrics query or
  trace by ID, although some of its spans remain; span-local metrics and the tag calls still see
  those spans.
- *Tails.* Since D72 a span or log query takes the tail inside its range; a backlog of more than
  `maxFetchBytes` inside one range (five hours of spans for a one-hour search) is still refused.
- *Charges are estimates.* They were set at or above the growth measured on these shapes; a shape
  whose overhead per string is larger could hold more than it is charged, and the LogQL vector
  operations are charged by an estimate (above).
- Without this release's ABI 8 module the query refuses (`EngineLoadError`, 500).

**What volume this serves** (spike S10, `spikes/s10-signals-trial/README.md`, **measured on
Cloudflare, 2026-11-19**, on the ABI 7 build, before the passes and ranges above). The memory budget
held: the query isolate peaked at 70.8 MiB, the fat shapes were refused 422 `max_decoded_bytes` at
40 to 45 MiB or answered at 4.8 to 6.0 MiB, and a search of 17,402 spans answered at 31 MiB of WASM.
The caps did not: at about 690,000 spans in five minutes every trace query was refused, trace by ID
included. A search's `trace_index` over the window and both margins was 20.1 MB, and trace by ID
then read every `spans` file of the trace's hour, 18.0 MB, both over `maxFetchBytes` (16 MiB); a
10-second rate was over `maxSpans` (235,913 rows in the row groups in range). A margin of 0 did not
help: each flush unit's files covered about a minute of start times and so overlapped any window.
At S10's 69 bytes of `spans` and 27 of `trace_index` per span (measured there), **the design serves,
in one query**:
- trace by ID up to about 240,000 spans in the trace's hour (S10's figure, modelled from its bytes)
  on ABI 7; on ABI 8 the span read is cut to the files whose start times overlap the trace's own
  pieces, so the bound becomes the span bytes of the flush units overlapping those minutes, not the
  hour (modelled: not run on Cloudflare; for S10's load, whose units each covered about a minute of
  five, roughly a fifth to a half of 18.0 MB);
- a search while `trace_index` over the window plus four hours stays under 16 MiB less the tail:
  about 620,000 spans in those hours (S10's figure; unchanged by ABI 8, which reads the same
  `trace_index` and holds less of it);
- a search or span-local metrics query while the span row groups overlapping its window, or its
  traces' pieces, hold at most 18,000 spans and 16 MiB: about 5 spans a second over a one-hour
  window, more for shorter windows only once a flush unit's row group covers less time than the
  window.
Above that a trace query is refused (422), never misanswered. This is a ceiling of reading one
place, not of memory.

**Corrections from the narrow re-check** (round 3, 2026-11-26, `reviews/signals-end-to-end-r3.md`;
measured here on the ABI 8 module, not on Cloudflare). All four round-2 majors are closed. Four
statements above are too generous, and each stands corrected here:
- *The peak bound* (r3-m1). "Budget, plus what was handed, plus under 12 MiB" does not hold for fat
  rows in flush's 16 MiB row groups: the reader's pages for one such row group exceed the constant.
  Measured 70.8 MiB where the bound says 53.8, and 57.5 where it says 47.3. The constant is "up to
  one row group's decoded pages (16 MiB at flush's cut)". The isolate still fits, with a thinner
  margin; cutting flush row groups at 2 MiB, as compaction does, restores it (follow-up 2).
- *The log ceiling for `logfmt` without `keep`* (r3-m2). `sum by (level) (count_over_time({…} |
  logfmt [1m]))` over lines that carry a unique field makes one series per line, and is refused at
  about 6,000 rows in the window (1.7 lines a second over an hour), not 30,000. The charge is real
  memory (35.1 MiB at 10,000 rows with no budget). The same query with `| keep level` answers at
  30,000 rows in 14.1 MiB.
- *The margin's id meter* (r3-m3). The first pass holds 64 bytes for each trace with a piece wholly
  in the 2 h after the window, so at most about 520,000 traces there, roughly 73 traces a second.
  It binds before the 16 MiB fetch ceiling only where `trace_index` is small per trace, as with
  single-span traces: refused at 100 such traces a second with about 8 MiB of `trace_index`.
- *A span re-sent with a moved start* (r3-m4). Span-local calls cut to their window before
  de-duplication and trace queries cut to their bound, so for one window they can count different
  copies: metrics and tag values the earlier copy, search the later one (and so no trace). Only a
  sender that changes a span's start between retries reaches it (`contracts/TRACES.md`, "What a
  merge does not resolve").

`QUERY_SIGNALS` stays off until S10's realistic and fat shapes are re-run on Cloudflare with ABI 8,
Grafana has run against a staged gateway, and the owner accepts these ceilings for the tenants in
question.

**Follow-up design (not built; for D62's owner to schedule).** What removes the ceiling, in order:
1. *Trace by ID by trace id within the hour.* `spans` files carry a bloom filter on `trace_id` per
   row group (TRACES.md; written by flush, never read). Plan: fetch each candidate file's footer and
   its row groups' bloom filters (one coalesced range read per file, at most six in flight per leaf),
   keep the row groups whose filter may hold the id, fetch only those. `maxFetchBytes` then bounds
   the bloom bytes plus the trace's row groups, not the hour. Flush and compaction should also cut
   `spans` row groups smaller (2 MiB, as compaction does) so a hit costs a small group. Needs an
   engine call that reads a bloom filter from a byte range (`viz_storage` has the writer).
2. *Searches page `trace_index` within the bound.* The extent pass already holds ids only; make it an
   engine session (as `gatherNew`/`gatherAdd` are for PromQL) that takes `trace_index` files in waves
   under a per-wave byte cap, so the 16 MiB applies to a wave, not to the bound; the passes then run
   over waves (pass 1 and 2 over all waves, pass 3 over the waves again). The found traces' spans
   are then read by ranges as now, also in waves if the engine call can take spans incrementally
   (it holds the traces under the byte budget anyway).
3. *Span-local calls and searches over busy hours.* Smaller row groups at flush (time-cut), or split
   execution by trace-id hash once the engines have exact partials (D62's earlier alternative), so
   `maxSpans` applies per part.
4. The log pre-check counts whole row groups (S10): count by stream list and time inside the group
   where the fragment has a stream list.
None of this changes answers: each reads a subset that still contains every row the engine selects.

**Would change if.** `trace_index` gains an id-sorted, bloom-filtered layout at flush (then a second
round by id over a longer reach, and a hintless trace by ID that stops at the newest day holding the
trace); the engines gain exact partials (split execution); projection by the plan's columns cuts the
memory per span (larger row caps, and tags that hold names only); Cloudflare shows the margin's reads
cost too much (a smaller default margin, or (h)); a tenant's long traces make most searches read
most of the margin (then (h), bloom filters, before the margin shrinks).

**Replaces.** The second rewrite (2026-11-19, re-review R2) replaced, of the first rewrite:
- "a metric query's series are charged per point; the answer is charged four times its length"
  (the series' buckets, quantile outputs and labels were not charged, and the answer only once
  written: R2-M2) by 1.'s charges before each thing is made;
- the label calls' having no budget (R2-M1) by the budget and an exact answer charge;
- "the engine merges, per trace, every fragment and tail span" (an extent per trace of the bound:
  R2-M3a) by the passes, and "`spans` is planned over that hull" (R2-M3b) by the ranges;
- "the engine checks the row caps on the rows it holds" for trace by ID, which counted every span
  of the row groups (R2-M4a), by the trace's own spans, and its pre-fetch row check by bytes;
- "Memory is bounded by bytes" and the README's "at most the budget plus what was fetched" by the
  peak stated in 1., measured per call type;
- for tag names, tag values and span-local metrics, "a later copy hides an earlier one whether or
  not it is wanted" by 3. (review of D72, m-2);
- "A span or log tail is read whole, whatever the window" by 4. (D72).
The first rewrite (the first review) replaced "Every trace the answer can name is then complete"
by "complete within `traceMarginMs`", the caps' bound on rows and compressed bytes by the engine's
decoded-bytes budget with resources held once, `maxSpans` 40,000 and `maxLogRows` 60,000 by 18,000
and 30,000 counting rows held, and trace by ID with a hint over the hint alone by the hint and the
margin; the Loki and Tempo compatibility points (m-4) are in `query/README.md` ("Grafana").

## D63. Span and log files enter the ledger as metric files do: one unit per segment, millisecond bounds, a `spans` key under its hour; `Table` keeps its meaning and the ledger's tables are `LedgerTable`; a tail read chooses batches by signal and returns span and log batches whole

(Written 2026-11-19, stage 2 of traces and logs, the write side. The read side is D62.)

**Decision.** Flush chooses the encoder by the batches' signal byte and reports a span or log
segment as ONE unit, exactly as a metric segment: `spans` files (one per hour of start time,
keyed `…/day=D/hour=HH/`) with `trace_index` files (one per day), or `logs` files (one per day).
The ledger lists them with `minTs`/`maxTs` in milliseconds, the floor of the files' nanosecond
bounds, so plans, precedence, `replace` and `expire` are unchanged; it admits a `spans` key only
under the hour its `[minTs, maxTs]` lies in. In `contracts/ledger.ts` the table names a ledger
lists are a new union, `LedgerTable`; `Table` stays the metric pair (and
`LedgerChange.removedFiles` stays typed `Table`, with a note) until the publisher reads the new
tables. A filtered tail read takes `signals` (the header byte); the time range and series fields
select metric rows only, and a span or log batch it admits is returned whole. (Replaced in part by
D72, 2026-11-19: the time range also skips a span or log batch whose bounds, recorded at append,
lie outside it; an admitted batch is still returned whole, and the series fields still keep
nothing of one.) Retention reads
`trace_days` and `log_days` from the record control already writes, 30 days each when absent,
and expires them in ledger requests of their own after the metric one.

**Retention, revised 2026-11-19 after review B-1 and m-1** (`design/reviews/signals-end-to-end.md`).
This replaces two parts of the first D63: a present but unreadable `trace_days` or `log_days`
refused the whole record (metrics included), and control's "shorter" check compared only the
fields a new value named, so a PUT that left a field out dropped it to the default unconfirmed.
Now: (1) the janitor reads each signal field on its own. One that is present but not a positive
integer stops that signal only: its tables expire nothing until it is fixed, the metric tables and
the other signal expire as usual, and the run reports the field as `refused` (looked at hourly,
shown in the maintenance marker, as a refused record is). A bad `metric_samples_days` still refuses
the whole record (review R-1). (2) Control's `PUT /settings/retention` stays a replace, like every
section's. A shortening is judged on what the readers keep, before and after, with each absent field
at its reader's default: 30 days for spans and logs (the janitor's `DEFAULT_SIGNAL_DAYS`); a rollup
tier, which has no reader yet, counts as shortened when it was set and is left out. So a PUT that
leaves out `trace_days` or `log_days`, or sets one below the default for the first time, needs
`confirmShorter` like any other shortening, and the refusal names the fields left out (`leftOut`).

**Alternatives.** Time: (a) nanoseconds in `FileEntry` as decimal strings or a second pair of
fields. Units: (b) one unit per hour of a span segment. Types: (c) widen `Table` in place;
(d) make `FileEntry` and `LedgerChange` generic over the table. Tails: (e) filter span and log
rows by time inside the shard; (f) a `signals` field only, other fields refusing span batches.
Retention: (g) traces and logs inherit `metric_samples_days` when the record does not name them.
Control's check (revised): (h) merge the fields a PUT leaves out from the stored value, so PUT
becomes a patch for this section; (i) merge and compare effective policies both. A bad signal field
(revised): (j) refuse the whole record (the first D63); (k) read it as the default.

**Why.** (a) A Unix nanosecond does not fit a JS number, and every reader of the ledger (query's
planner, compaction's pairing, the publisher) would need a second time model; the floor is exact
for overlap (a millisecond range `[a, b]` covers nanoseconds `[a·10⁶, b·10⁶ + 999,999]`), and
`query/` had already planned in milliseconds (`msRange`). (b) would break "everything one sealed
segment produced is admitted atomically" and the watermark's contiguity for no gain: a unit's
files are few (at most 26 for a segment across the 24 h accept window). (c) is what the change
means, but the publisher maps every `Table` (`Record<Table, TableDef>`), so widening it failed
the publisher's typecheck and, through their imports of its sources, compact's and the janitor's
(tried); the publisher is not this change's to edit. `LedgerTable` fails none, and
`removedFiles` is the one field the publisher's log reader pushes into its own `Table`-typed
list. (d) carries the same lie as the note, with more
machinery. (e) means rewriting span and log batches (variable-length columns, entry tables) on
the shard's thread for a filter the reader applies anyway; whole batches keep the shard opaque to
them, as it is on append. (f) would make an older caller's metric filter throw on a span batch,
as before: keeping nothing is the answer a series filter gives a batch with no series. (g) ties
the volume a tenant keeps of its largest signals to a number chosen for metrics (a tenant keeping
metrics for 400 days would keep logs as long); control already writes separate fields. (h) alone
leaves a hole of the same kind: a signal set for the first time below the 30-day default has no
stored field to compare with, so it shortens what the janitor keeps with nothing asked (reproduced
before the fix: a stored `{metric_samples_days: 45}` took `trace_days: 7` unconfirmed). It would
also make retention the one section whose PUT is a patch, leave no way to return a field to its
default, and change the documented behaviour of an existing route. The effective comparison closes
both holes alone, so (i) adds the patch for no safety; a caller that leaves fields out gets a 422
that names them. (j) let one optional field stop metric expiry, against this entry's own "the
metric expiry never depends on them". (k) is R-1's mistake again: the default can be shorter than
what was meant.

**Measured** (here, workerd, load average 8; `flush/README.md`, "Spans and logs"): a ~3.3 MB
segment flushes in 134–388 ms (spans) and 86–218 ms (logs); 94 bytes in R2 per span (with its
trace_index share) and 158 per log record for the test workloads. End to end through edge and
three OTLP corpora: every row and every TraceQL (60) and LogQL (36) answer identical to the
in-memory engines' (`stack/README.md`, "Traces and logs end to end").

**Cost of it.** `removedFiles`' static type is narrower than what the ledger writes until the
publisher is updated (readers check it at run time, as the publisher does). A span or log read
gets every batch of its signal above the watermark, whatever its time range (until D72, and until
the query sends a time range). `INGEST_SIGNALS`
must stay off in any deployment with a publisher until the publisher reads these tables (it
stops a tenant at the first change naming one). (Since 2026-11-19 the publisher reads them and
`removedFiles` is typed `LedgerTable`: D64, which also gives the rule for turning the flag on.)
Control holds its own copy of the readers' defaults (`DEFAULTS.retention` in
`control/src/ops-settings.ts`), not the janitor's constant: importing the janitor's source would
bring compaction and flush into control's Worker, and `contracts/` has no type for the record yet
(control README, "Contract issues"). A control test runs random PUT sequences, with days on both
sides of the default, through the janitor's own `readRetention` and `parseRetention`, and fails if
the two disagree on any shortening. A partly unreadable record expires metrics and the readable
signal, so `refused` no longer always means "nothing expired" (`beforeDay` says which).

**Would change if.** The publisher reads the span and log tables (then `removedFiles` and
`Table` are retyped, and `Table` may become the full union); span tails grow large enough that
per-batch time bounds at append pay (then (e) at batch granularity: done, D72, after review m-3); or tenants ask for traces
and logs to follow their metric retention (then (g), or a control-side default). The retention
record gets a type in `contracts/` with its defaults (then control and the janitor import them and
the copy goes); the rollup tiers get a reader (then its default replaces "left out counts as
shortened"); or operators want partial updates (then a PATCH of its own, not a change to PUT).

## D64. The publisher reads the span and log tables and does not publish them yet: it records them per tenant, releases their removed files to the janitor, and never stops a tenant for them; `INGEST_SIGNALS` goes on only once this publisher release is the oldest a rollback can reach

(Written 2026-11-19. Step 1 of publishing traces and logs; publishing them as Iceberg tables is
the next step, not done: `publisher/README.md`, "Not implemented". **Since D67 the release after
this one publishes them**: its record and its release of removed files are replaced there by the
tables' Iceberg state and the snapshot rule. The rollout rule below stands: this release stays the
oldest viz-publisher a rollback may reach once `INGEST_SIGNALS` is on, and D67 is shown to roll
back to it. **Since D69 the release tooling enforces the rule** (it no longer rests on an operator),
widened by the review of traces and logs (M-4) to viz-query (D62) and viz-ingest (D63).)

**Decision.** The publisher's log reader knows every table the ledger lists (`LedgerTable`): it
publishes `metric_samples` and `metric_series` as before and reads `spans`, `trace_index` and
`logs` without publishing them (`PUBLISHED_TABLES`, `UNPUBLISHED_TABLES` in
`publisher/src/log.ts`, pinned there and tested equal to the contract's `TABLES`). A change, a
base or a checkpoint that names them no longer stops the tenant; a table no release knows still
does (`unsupported`, COMPATIBILITY.md §3.2). A re-base counts their files and does not stage
them; their tombstones are staged as tombstones. After the metric commits, in SQLite only, the
publisher records per tenant and table (`unpublished`, storage migration 4, `readableFrom` 1):
the ledger version through which it counted, the live files counted, where the count started
(`base`: a re-base's base or checkpoint; `log`: the first change it read that named the table),
and when the table was first and last named. Each publish reports the counts per tenant;
`unpublished()` returns the records; `status(table)` answers `published: false` with the tenants
and files counted. The files of those tables that a change removes, and a re-base's tombstones of
them, are recorded as removed before they were ever published and released to the janitor
`deleteGraceMs` later, as such metric files already are; not while the cell holds an object under
`{cell}/iceberg/{table}/` (only a newer publisher, one that publishes the table, writes there).
`LedgerChange.removedFiles` is typed `LedgerTable` (contracts/ledger.ts). Metric publication is
unchanged: the same Iceberg bytes.

**The rollout rule.** The publisher is the reader that must act on every file of the ledger's
log, so it goes first and `INGEST_SIGNALS` (edge, the writer of span and log changes) goes last
(COMPATIBILITY.md §3.3):

1. Deploy viz-publisher at this release. It is additive (migration 4 has `readableFrom` 1; it
   writes no new format; its Iceberg output is unchanged), so the release before stays a
   rollback target, and nothing in the release tooling stops a rollback to it (D46 judges
   storage, not the log tables a release reads).
2. Set `INGEST_SIGNALS` in a deployment with a publisher only after viz-publisher at this release
   or later has served there and the operator treats it as viz-publisher's rollback floor: from
   then on a rollback of viz-publisher may only go to this release or later. Without a publisher
   bound, the flag needs no publisher release at all.
3. If viz-publisher is rolled back below this release while any tenant's log names a span or log
   table: the release before opens this storage, publishes every tenant up to its first change
   naming one, and stops it there, metrics included (`unsupported`, retried every `retryMs`), and
   releases none of that tenant's files, so the janitor deletes nothing of it. Stuck, not lost
   (COMPATIBILITY.md §9); rolled forward, this release catches up. Turning the flag off does not
   unstick it: the changes are in the log already. Shown with the release before frozen beside
   this one (`publisher/test/n1/`, `test/signals.test.ts`, "releases N and N-1 side by side").

**Alternatives.** (a) Publish the tables in this release (Iceberg tables with hour partitions
from `start_time`, contracts/TRACES.md, LOGS.md). (b) Pass over their changes with no record
(the least D63 asked for). (c) Record every span and log file (a `live` row each). (d) Release
none of their removed files until they are published. (e) Make this release forward-only
(migration 4 `readableFrom` 4), so the release tooling enforces the floor. (f) Keep stopping at
any table the publisher does not publish (as before).

**Why.** (a) is the larger change (nested schemas, a partition transform the metric tables do
not use, per-table manifest schemas, a re-base of every tenant on the upgrade, and readers shown
to read all of it), and the flag waits on the publisher only for this much: never stopping a
tenant. (b) makes span and log data invisible: neither published nor said to be unpublished. (c)
pays a row write per file for tables that are not published; counts say what is unpublished. (d)
holds those files for ever with a publisher bound (the janitor's purge deletes only what the
publisher releases), and past 10,000 held-back tombstones at the head of the ledger's answer the
purge stops reaching the tenant's metric files as well (`janitor/src/janitor.ts`, the `held`
window); no snapshot of this publisher can reference them, which is exactly the rule for metric
files removed before they were published. (e) would make a rollback below this release refuse
the publisher's storage for every tenant, and the janitor's purge fail closed for the whole cell,
to protect tenants whose logs name tables a rollback target cannot read; the rollback that (e)
refuses costs, without it, only those tenants' publication, retried until rolled forward. (f)
makes `INGEST_SIGNALS` unusable wherever a publisher runs.

**Measured** (here, workerd; `publisher/README.md`, "Tables it does not publish"): with the
same fixed ids and clock, the Iceberg objects published from a log with span and log changes,
from the same log with them removed, and by the release before from the log without them are
byte-identical, at two stages (units, expiries of logs and metrics, a compaction). The readers'
export (PyIceberg 0.12.0, DuckDB 2.0.0) reads 504 checks, 0 failed, with the eight content hashes
of the metric tables as before. A publish costs one R2 list more per span or log table only when
it reads a removal of one (the check for a newer publisher's table); none for a metric-only log.

**Cost of it.** One SQLite table, a row per tenant and span or log table, written by a publish
that reads a change naming one (at most three rows a tenant). A count that started at a cursor
(`origin: log`) misses files added before it if this publisher has lost its storage since (it
then restarts at the cursors restored from R2) until the tenant's next re-base; a release before
this one never passes such a change, so nothing else is missed. A removal read while a newer
publisher's table of that name exists is never released by this release. The rollout rule rests
on an operator, not on the release tooling. Span and log data reach no Iceberg reader yet.

**Would change if.** The publisher publishes the tables (then the record is replaced by their
Iceberg state, their removals are released by the snapshot rule, and every tenant is re-based once
for the new tables' cursors); the release tooling learns per-format floors (then step 2 of the
rule is enforced); or counts must be exact across a publisher storage loss (then a re-base of
every tenant after a resync).

## D65. A `logs` file's token filter lives inside its Parquet object, between the last row group and the footer; its place is in the fragment (`tok`) and the file's metadata

(Written 2026-11-19, with compaction of the span and log tables, D68. Replaces the placement
`contracts/LOGS.md` §6 gave before, which was never built; the filter's bytes are unchanged.)

**Decision.** Compaction writes a `logs` output's token filter (`VZT1`, contracts/LOGS.md §6)
into the output's own Parquet bytes: after the last row group's column chunks and bloom filter,
before the page indexes and the footer metadata, through the `parquet` crate's
`SerializedFileWriter::write_all` (which keeps the writer's offsets right). Its offset and
length are in the index fragment (`"tok":[off,len]`) and in the footer's key-value metadata
(`viz.token_filter`). The fragment's `foot` then starts where the filter ends. A file with more
than 2^19 distinct tokens gets no filter (the builder holds about 33 bytes a token).

**Alternatives.** (a) The settled text: a separate object `….tokens` next to the file, with its
size and SHA-256 in the ledger. (b) The filter as a footer key-value entry. (c) The filter before
the first row group. (d) A filter in the ledger's index fragment.

**Why.** (a) needs every deleter to know the second object: the orphan sweep keeps any key it
cannot parse for ever (`unknown_name`), and purge deletes only keys the ledger removed, so every
`.tokens` object would outlive retention, holding the tokens of expired log lines; the ledger has
no field for its size or hash (`contracts/ledger.ts`, not this change's to edit) and would need a
format change and its readers first (COMPATIBILITY.md §3.3); D30's adoption and sweep rules would
need restating for a pair of objects; and a merge would cost a third PUT. Inside the object it is
covered by the object's hash, written by the PUT the step already makes, and deleted with the file
by rules already proven. (b) Every reader reads the footer; a filter of hundreds of kilobytes
there taxes every read of the file, including the ones that never use it. (c) needs all of the
file's tokens before its first row group is written, which a streaming merge does not have. (d)
Fragments are capped (ledger state is 16 MiB a tenant) and the filter grows with distinct tokens.
Parquet readers locate everything through the footer, and writers already put bloom filters and
page indexes between row groups and the footer; PyArrow 26.0.1 and DuckDB 2.0.0 read every merged
file whole (`engine/storage/README.md`).

**Cost.** A reader that wants only the filter first needs the fragment (or the footer) to find it.
A file's bytes grow by its filter (measured in `engine/storage/README.md`, "Compaction of spans and
logs"). `foot` no longer starts at the last row group's end for these files; readers before this
change never read the bytes between, so they are unaffected.

**Would change if.** A Parquet reader viz must support refuses bytes no footer field references;
filters are wanted for files that are never compacted (flush files); or the ledger gains per-file
side objects for other reasons.

## D66. Control refuses every pool map edge would refuse, with edge's own function (`validBasePool`: `POOL_NAME`, and no `/traces` or `/logs` suffix); a tenant's dedicated pool is `dedicatedPool(tenant)`; tenant ids stay as they are

(Rewritten 2026-11-19 after review M-5, `design/reviews/signals-end-to-end.md`. It replaces the
first D66, which checked only the derived suffixes and accepted the dedicated pool `tenant/<id>`
verbatim: for a tenant id with `_`, which `TENANT_ID` allows and `POOL_NAME` does not, control
published a map edge refuses, and every write of that tenant, metrics included, was a 503.)

**Decision.** `PUT /settings/pool` refuses (422 `invalid`, field `pool`) any pool that is not a
valid base pool by `validBasePool` (`shard/src/pool.ts`): a valid pool name (`POOL_NAME`: segments
of `[A-Za-z0-9-]` joined by `/`, at most 120 characters) that does not end in `/traces` or
`/logs`, the suffixes of the derived span and log pools (`DERIVED_SIGNALS`). The function moved
there from `edge/src/route.ts`, and edge reads every map with it (`parseMap`), so control and
edge cannot disagree. A tenant's dedicated pool is D38's `dedicatedPool(tenant)`: `tenant/<id>`
with `_` written `-`. Control offers and accepts only that one; asked for `tenant/<id>` verbatim
with a `_`, it refuses and names the right pool. A shared pool (`DEFAULT_POOL`) that breaks the
rule is refused too, with a fix for the operator. A tenant whose id is `traces` or `logs` can still
be created and uses the shared pool. Its dedicated pool breaks the suffix rule and is refused, as
edge would refuse it (503 for every signal: `contracts/BATCH.md`, "Streams per signal"; D57, D63).

**Alternatives.** (a) Refuse the tenant ids `traces` and `logs` at `provision` (a change to
`TENANT_ID`'s meaning in `contracts/ledger.ts`, which every component checks). (b) Give such a
tenant a dedicated pool under another name (for example `tenant/<id>-t`). (c) Do nothing in
control, and let edge's refusal show. (d) Control's own copy of the rule (the first D66). (e) No
dedicated pool for tenant ids with `_`. (f) An injective naming of dedicated pools: escape `-` as
well as `_`, or write `_` as `/`.

**Why.** The narrower rule: (a) would refuse two names that work everywhere on the shared pool,
and a tenant created before the rule would still exist; the pool rule refuses exactly the maps
edge refuses and nothing else, at the moment one is written. (b) needs a second naming rule for
dedicated pools that every operator and reader must know, for two names. (c) publishes a map
that turns every one of the tenant's writes into a 503, with nothing in the response that says
why. (d) drifted at once: the copy checked the suffix and not `POOL_NAME` (M-5), which is what
one function shared by the writer and the reader prevents. (e) refuses for a reason the data path
does not have: `dedicatedPool` already names those tenants' pool. Two ids that differ only in
`_` and `-` then share their dedicated objects, which D38 recorded as safe: streams and epochs
are per tenant, and keys lie under each tenant's own `tenant=` prefix. (f) either renames every
existing dedicated pool whose id has a `-`, or produces names that break the rule (`_` as `/`
turns `a_traces` into `tenant/a/traces` and `a__b` into an empty segment).

**Cost of it.** Tenants `a_b` and `a-b` share their dedicated shard objects, so a noisy one slows
the other, as in a shared pool. A map published by an earlier control that breaks the rule is
not withdrawn: edge refuses it, and replacing it is a pool change (409 until the drain-and-handover
protocol of DESIGN §4.1 exists). None is known to exist. Edge's and the stack's mutants of the rule
must name `shard/src/pool.ts` now (`edge/scripts/mutants.mjs`, `stack/scripts/mutants.mjs`).

**Would change if.** Dedicated pools get another naming (then `dedicatedPool` changes and control
follows it), another derived pool suffix is added (`DERIVED_SIGNALS` carries it to both sides),
or the drain-and-handover protocol exists (then a stored map that edge refuses can be replaced).

## D67. The publisher publishes `spans`, `trace_index` and `logs` as Iceberg v2 tables of their own: every nested field has a pinned id and a nested name mapping, `spans` is partitioned by `hour(start_time)` with the value taken from the key's hour level, every tenant is re-based once on the upgrade, a few per publish, and the metric tables' bytes do not change

(Written 2026-11-19. Step 2 of publishing traces and logs; step 1 was D64, whose release read the
tables without publishing them. Replaces D64's "record and release": `publisher/README.md`,
"The span and log tables". Amended the same day after review M-6 of the spans-and-logs review: the
upgrade's re-bases, and everything else a publish does in proportion to the cell's tenants, are
bounded per publish (`publisher/README.md`, "Bounded work per publish"). This replaces the earlier
text, under which the first publish after the upgrade re-based every tenant in one invocation.
Amended again 2026-11-26: (l), a tenant's re-base kept across invocations, is now done (D55's
amendment), and so is a lost table's rebuild a manifest at a time; this replaces the text that left
one tenant, or one table's rebuild, whole in one invocation. Corrected 2026-11-26 after the review of
that change: the text below names "D64's release" as the upgrade's source and "the rollback floor".
D64 was never deployed, nor was the state before re-bases in steps (`test/m6/`). Production runs the
release before D64 (`test/n1/`, main at PR #8, storage version 3, `INGEST_SIGNALS` off): the first
release of this tree upgrades it 3 → 7 in one step, and it too has no cursor of the span and log
tables, so every tenant is re-based once as below; a rollback of the publisher alone lands on it, and
it opens version 7, ignores the new tables and re-bases whole (`publisher/test/steps-review.test.ts`).
D64's rollout rule applies only once `INGEST_SIGNALS` is on.)

**Decision.** `PUBLISHED_TABLES` is every `LedgerTable`, in commit order `metric_samples`,
`metric_series`, `spans`, `trace_index`, `logs`; each is one Iceberg v2 table per cell with its
own metadata, snapshots, cursors per tenant, expiry deadline and sweep, under
`{cell}/iceberg/{table}/`. Schemas match the Parquet files of contracts/TRACES.md and LOGS.md
column for column (required where the files are, `fixed[16]`/`fixed[8]` ids, `timestamptz`
`start_time`, maps with required values, lists of required structs and of ints), with `tenant`
(and `day` for `trace_index` and `logs`) first, optional, filled from the partition tuple, as for
metrics. Field ids are pinned in `publisher/src/iceberg.ts` (`SIGNAL_DEFS`): the files' columns
1..N in file order, then the partition columns, then every map key and value, list element and
struct field in order of appearance; `schema.name-mapping.default` maps every one of them,
`element`, `key` and `value` included (spec, "Column Projection"), because the files carry no
field ids. Partition specs: `spans` `identity(tenant)` and `hour(start_time)` (field
`start_time_hour`, an int of hours since the epoch); `trace_index` and `logs` `identity(tenant)`
and `identity(day)`. A `spans` file's hour is read from its key (`…/day=D/hour=HH/`, under which
the ledger admits it only if its `[minTs, maxTs]` lies in that hour) and checked against
`minTs`/`maxTs` when it is planned: a file that disagrees stops its tenant (`inconsistent`).
Statistics: value and null counts only for required top-level primitive columns; bounds for the
time columns from `minTs`/`maxTs` widened by the last millisecond, for `service_name` and
`trace_id` from the index fragment, never reading its 64-bit integers as numbers. Removals are
released by the snapshot rule, as metric files are. After an upgrade from D64's release every tenant
is re-based once (D55; the new tables have no cursor), spread over publishes: a publish starts at
most 100 re-bases (`maxRebasesPerPublish`) and no further one once those it started have staged
100,000 files and tombstones (`maxRebaseFilesPerPublish`), always at least one, least recently started
first (storage migration 6, `rebase`, written before a re-base reads anything, so one cut off with its
invocation goes to the back); each publish commits what it re-based. A tenant waiting for its re-base
is read from the cursors it has, so its metric tables keep being published; the alarm continues
after `continueMs` (1 s), and before publishing sets its own deadline `retryMs` ahead (a lease that an
invocation cut off by the platform keeps). A publish reads at most 1,000 tenants
(`maxTenantsPerPublish`), longest waiting first, a tenant read and not finished going behind. After a
lost storage, a table whose metadata R2 has is rebuilt from it, one per publish, before any tenant is
read, so no tenant is re-based for a table R2 holds its cursor for. The metric tables move on from
their cursors and are committed only if their files changed. D64's `unpublished` records are
left alone. The alarm's deadlines and orphan sightings of the new tables live in tables of their own
(storage migration 5, additive), because the D64 release, the rollback floor, re-arms at the earliest
row of `due` and `orphan` and would wake for ever on rows of tables it does not publish. New golden formats `iceberg.signal-metadata` and `iceberg.signal-manifest`;
`viz.format-version` stays 1, so a metric table's `metadata.json` is unchanged.

**Alternatives.** Partitioning `spans`: (a) `identity(day)` plus an optional `hour` int column
filled from the partition tuple, like `day`: a reader would prune only on a predicate over that
column, not over `start_time`; (b) `day(start_time)`: a day's 24 hours in one partition, and
readers filtering an hour read them all. The hour's source: (c) `floor(minTs / 1 h)`, equal to the
key's hour under the ledger's rule, but `live` keeps no `minTs`, and a rewrite or a resync would
need it (a storage migration on `live`, which the release before cannot read back through its
resync's column-less `INSERT … SELECT`). Ids: (d) nested ids right after their parent; (e) field
ids written into the Parquet files instead of a name mapping (contract issue 4: `engine/storage`'s,
not this component's). Counts: (f) per-column counts read from each file's footer at publish (a
range read per file). The upgrade: (g) start the new tables' cursors from D64's `unpublished`
records: they hold counts, not files; (i) every re-base in the first publish (the text this
amendment replaces); (j) a higher `limits.cpu_ms` alone (up to 5 minutes, Cloudflare's documentation);
(k) a commit after every re-based tenant; (l) a tenant's staged state kept across invocations;
(m) a tenant waiting for its re-base not read at all until then. Removals: (h) keep D64's immediate release: wrong once a
snapshot can reference the file.

**Why.** `hour(start_time)` is the partitioning contracts/TRACES.md and DESIGN §5.1 name, and the
one a reader can prune with from a time predicate: measured, PyIceberg 0.12.0 and DuckDB 2.0.0
(iceberg extension `4c0c0874c4`) plan or read only the files of the hour asked for. The key's hour is
exact for every file the ledger admits and needs no storage; the plan-time check refuses a log that
breaks the rule rather than publishing a wrong partition. Field ids in a fixed table, golden-pinned
and checked never to be reused, keep a column's id across releases whatever a later schema adds.
Re-basing on the upgrade reuses D55's bounded-memory path, which every tenant takes anyway after a
storage loss; nothing new is written for it. (i) adds the cell's re-bases up in one invocation, which
has 30 s of CPU by default (Cloudflare's documentation, read 2026-11-19): about 340 s for 100 tenants
of 100,000 files by the times measured here (modelled), and a publish cut off was retried from
nothing, so the alarm could fail for ever and stop metric publication for the whole cell. (j) moves
the wall without removing it, and is still the answer for one tenant too large for an invocation.
(k) loses less in a cut-off but writes a snapshot per tenant per table; a publish commits what it
re-based instead, and the cap bounds what one cut off loses. (l) is done since 2026-11-26 (D55's
amendment): measured on Cloudflare, 2026-11-19, S11, one tenant's first publication reaches the 30 s
limit near 300 MiB, so a cap on the number of re-bases alone was not enough; a tenant larger than
the budget goes on in steps under the same cap. (m) is simpler but holds every waiting tenant's
metrics back for the whole queue, which D64's release did not. The started mark keeps a re-base that
cannot finish, or keeps failing, from being taken first every time and holding the queue. Metric commits first, and unchanged code paths for
them, keep metric publication byte-identical, which the counterfactual below requires.

**Measured** (here, workerd, `publisher/README.md`): with the same ids and clock, the metric tables'
Iceberg objects are byte-identical whether published by this release from a log with span and log
changes, by this release from the same log without them, by D64's release from the log as written,
or by the release before D64 from the log without them, at two stages. Real span and log files from
the stack's write path, four stages: PyIceberg and DuckDB read every row and column of every file
as pyarrow does, under a schema equal to the files' (1,542 checks, 0 failed; PyIceberg reads a null
list as empty, counted), prune by
tenant, hour and day, and give rows that viz-storage's readers read identically and on which
viz-traceql and viz-logql answer identically (1,786 checks, 960 TraceQL and 576 LogQL answers, 0
different). A first publication of 10,000 `spans` files took 0.8–1.4 s of commit and 399 kB of
metadata, 10,000 `logs` files 0.8–1.2 s and 253 kB (four runs, load average 8.5–13.6). The capped
upgrade (`publisher/bench/upgrade.bench.test.ts`, load average 9–10.6): a publish at the cap, 100,000
staged files of which 50,000 span and log files added, took 3.3–3.8 s of workerd CPU and 4.8–9.5 s of
wall time; a 300,000-file tenant re-based alone 10.3 s of CPU; a table rebuilt from R2 about 30 µs of
CPU per file. In workerd tests, a cell of five tenants capped at two tenants' staged files is
upgraded over three alarm runs, each within the cap, and ends with every table as one uncapped
publish leaves it (live data files with partitions, counts and bounds, totals, cursors, metadata);
waiting tenants' metric files are committed meanwhile; an invocation reset in the middle of a re-base
loses nothing committed, keeps the alarm, and the next run takes the tenants never started; 12
mutants of these rules killed. Not measured on Cloudflare.

**Cost of it.** A publish that moves a tenant's cursors without a commit costs one R2 HEAD per
table (up to five, three more than before) to check that no other writer is ahead. A `spans`
`metadata.json` is about 9.8 kB with one snapshot (2.6 kB for a metric table: the schema has 70
field ids and the name mapping all of them), and each of its manifests carries a 7.8 kB header.
The upgrade re-bases every tenant once: about two `stage` row writes per live file of every table,
spread over about (the cell's files ÷ 100,000) publishes a second apart, each a commit (and a
retained snapshot, about 1 kB of `metadata.json` each for 24 hours) of every span and log table;
until a tenant's turn its span and log tables are not published. Storage migration 6, additive. A
publish with a tenant to re-base GETs the version hint of each table SQLite has no metadata for (up
to five). A lost storage takes a publish per table before tenants are read again, more for a table
larger than the budget: a rebuild reads at most the budget's manifest entries per publish (about
30–36 µs of CPU per entry here, 1.3 s at most per publish at a budget of 25,000; before, the whole
table, so about 1,000,000 files per table before it alone reached 30 s, modelled). A re-base larger
than the budget is a few more publishes, a second apart, and its stage and manifests written ahead
are kept meanwhile (storage migration 7, additive). A publish still gives up after six conflicts (one per table plus one:
with three, before the rebuild came first, the first publish after a loss threw at the fourth
table), which now serves a lost storage whose version hints are gone too.
External readers that ignore the name mapping, or the projection rule for identity partitions, see
nothing or nulls; PyIceberg 0.12.0 shows a span without events as an empty list rather than null.

**Would change if.** `engine/storage` writes Parquet field ids (then the name mapping is a
fallback only); a promoted attribute is added (a schema change: this release refuses metadata with
a schema id it did not write, so that needs a release that evolves the schema); compaction of
`spans` ever merges across hours (then the hour comes from the files' bounds, not the key); or
readers that matter turn out to ignore the name mapping. For the caps: a capped publish's CPU,
measured on Cloudflare, far from the limit (then larger caps) or near it (smaller ones, or
`limits.cpu_ms`); the parts of a re-base still whole in one invocation (a base staged whole, the
commit of a re-base in steps) near the limit by themselves (D55, "Would change if").

## D68. Spans, `trace_index` and logs are compacted by the metric step, each table on its own: spans per hour and never across one, `trace_index` and logs per day; merges stream their inputs and cut row groups at 2 MiB

(Written 2026-11-19. Contracts: `contracts/TRACES.md` and `LOGS.md`, "Compaction"; the token
filter's place is D65.)

**Decision.** `compactStep` (compact/) looks at the metric tables first and, when they have no
job, at `spans`, `trace_index` and `logs` in turn, each with the metric policy (open-hour level-1
merges, closed-day level-2 merges, 8 inputs and 16 MB a step, the step deadline), the metric
keys (`L{level}-{span}-{inputs16}-{hash8}`), D30's inputs record, one `replace`, and nothing ever
deleted by a step. A unit of the policy is one file; nothing pairs the trace tables (a fragment
names hours, never files). `spans` files stay hour-pure: an open hour's bucket is the file's hour,
a closed day's spans become level-2 files of their hour (written as "one level-2 file per hour";
since D82's rows price, mostly one level-1 file lifted per step, several per hour), and an output's key is under its hour and
named after it at both levels (`hour=HH/L2-hHH-…`). The engine merges them (`engine/storage`
`merge_signal_files`, engine/wasm ABI 4 `mergeSignalFiles`): `spans` rows equal on
`(trace_id, span_id)` and `logs` rows equal on their row key keep the later input's, `trace_index`
rows of one trace are merged as the contract merges fragments (the later input's root on a tie,
at most 64 services). Each input is read row by row and the output written one row group at a
time, in 1 MiB chunks the binding copies out one by one, with row groups cut at 2 MiB of data
(flush keeps 16 MiB). An engine without the merge compacts metrics only.

**Alternatives.** (a) Pair `spans` with `trace_index` like a metric pair (one job, both tables,
one `replace`). (b) Merge spans per day like metrics (files no longer hour-pure). (c)
Re-aggregate `trace_index` from the merged spans (exact counts, no over-count of retried spans).
(d) Decode whole inputs into memory and re-run flush's encoder over them. (e) Keep 16 MiB row
groups and lower the step budget for these tables. (f) A separate compactor for traces and logs.

**Why.** (a) would tie two partitionings (hour and day) into one job for no reader's benefit:
nothing reads the two tables as a pair, and both are expired by each file's own day. (b) breaks
the hour partitions the key, the ledger's `spans` admission rule, the publisher's `hour(start_time)`
partition (D67) and the read path's hour hull rely on. (c) needs every span of a trace, which lie
in up to 24 hour files and other days: a step would read most of a day. Query summaries are
computed from spans already (D62); the fragments' extents and hours, which queries use, are exact
either way. (d) and 16 MiB groups were measured: a merge at the step budget peaked at 193 MB of
WASM memory (spans) with whole output row groups of 16 MiB decoded, 87 MB for one 1.9 MB input;
with streamed inputs, 2 MiB groups, interned span entries, a chunked output and a token builder
of about 12 bytes a token, the largest step peaks at 62 MB (spans) and 81 MB (logs, 16 MB in,
22 MB out with its filter), against metrics' 70 (`engine/storage/README.md`, "Compaction of spans
and logs"). (e) was not wanted: the task fixed the step budget; and smaller row groups cost only
fragment bytes. (f) would duplicate D30's machinery and its proofs.

**Cost.** More row groups per merged file (49 in a 16 MB spans file instead of 7; about 130 bytes
of ledger state each). The isolate holds the inputs and the output on the JS side besides the
WASM peak: about 81 + 16 + 22 MB for the largest logs step (modelled; not measured on
Cloudflare). A span id re-sent with a start in another hour is two rows in two hours' files,
which no merge brings together; after a merge of one hour a reader's precedence order between the
two can change (`contracts/TRACES.md`, "Compaction"). The token filter adds about a quarter to a
logs file whose lines carry unique ids (25% measured on the benchmark's lines). Merges are
CPU-bound at about 5 MB/s (spans) and 9 MB/s (logs) natively here, so a step at the budget takes
3–4 s natively and 4–6 s in WASM (measured here, not on Cloudflare).

**Would change if.** A Container takes merges over the Worker budget (then 16 MiB row groups and
larger steps); the binding streams the output to JS during the merge (then the WASM peak drops by
the output); `trace_index` must count retried spans once (then (c), at the cost above); or reads
need traces across hours together (then hour-pure spans would be revisited with the publisher's
partition).

## D69. Release records carry format versions; `INGEST_SIGNALS` puts a rollback floor under every Worker that reads what it lets in, enforced at deploy and rollback; each run marks its uploads; a rollback across the OAuth key's creation or rotation is refused before anything moves

(Written 2026-11-19 for the owner's ask that "care goes into how the system can be updated or
redeployed in place". Closes three open risks of `deploy/README.md`: D64's floor, m-13 of the review
of D60, m-11 of the review of D53; widened by the review of traces and logs, M-4 and m-5; and folds
in spike S9, measured on Cloudflare. Code: `deploy/lib/formats.mjs`, `deploy/lib/floors.mjs`,
`deploy/lib/secrets.mjs`, `deploy/release.mjs`, `deploy/configure.mjs`, `deploy/workers.json`.
Revised the same day after its adversarial review, `design/reviews/d69-deploy-safety.md` (approve
with changes): points 1 to 4 below are rewritten where the review found the code or the text short,
and point 5 is new; each change says "review of D69". The entry as first written is in git.)

**Decision.**

1. **Format versions** (contracts/COMPATIBILITY.md §6 already asks for them; D46 left them out).
   `workers.json` names, per Worker, the `FORMATS` maps its components keep (§3.1) and the read
   lists they keep (`READS` maps; `reads_of` for one format, the ruler's `ANOMALY_STATE_READS`).
   `lib/formats.mjs` reads them from the sources as schemas are read (esbuild, a `vm`): for each
   format, the version the Worker writes and the versions it reads, a Worker reading what it writes
   unless a list says more, two lists intersected, a Worker that writes what it does not read
   refused. They go into the manifest, the release record (`formats: { worker: { format: { writes,
   reads } } }`) and every version's `VIZ_FORMATS` var. **Every deployed Worker declares what it
   reads, completely** (review of D69, M-1 (c)): its components' read lists and version constants
   (edge's `KEY_RECORD_VERSION`; `contracts/control.ts`'s `CONTROL_SERVICE_VERSION`;
   `contracts/oauth.ts`'s `OAUTH_VERSION`), and, where its code reads a format with no version of its
   own (control's KV records in edge, shard routing and query; the API key's and the OAuth
   credential's layouts), `reads_v1` in `workers.json`, version 1 only, with where; a Worker that reads
   none declares `{}`; configure refuses a deployed Worker without a declaration, and the record and
   var say `complete`. A test bundles each Worker as wrangler does and fails if its sources read one of
   control's KV records, the two layouts or control's RPC answers without declaring it. What a release
   reads of a format is then judged **per Worker**: a Worker that declares nothing (a version without
   the var, a record without its entry) reads version 1 of every format; a declaration from before
   they were complete (D69's first records and vars) reads version 1 of every format it does not list;
   a complete one reads exactly what it lists. A release that writes a version that some Worker
   serving now does not read is **forward-only** (kind `format`; no automatic rollback); every Worker
   the deploy reads is asked, not only those declaring the format. A rollback is **refused** when a
   Worker it restores does not read a version that (a) any version newer than the target's, of a
   restored Worker that writes formats, wrote (the gate of D60, `store.anomaly-state` 2, is the case
   at hand), or (b) **a Worker the record leaves out** wrote or writes: it keeps serving, so every
   version Cloudflare keeps of it since its version in the record (all of them when the record does
   not name it), its serving one always, is judged against the restored Workers (review of D69, M-1:
   before, a record without viz-control, the README's own way round the rotation refusal, put
   viz-ingest's janitor back to a `kv.settings` reader of version 1 while viz-control kept writing 2).
   A record entry of a Worker left out is no reader. `release.mjs rollback --only` names the Workers to
   restore from a whole record. **Old records** (no `formats`) are taken to read version 1 only (§3.1
   "absent means 1"; §6 Bootstrapping), the side that refuses more. A version that declares no formats,
   of a Worker that writes them, is refused as unknown, as D46 does for schemas.
2. **Rollback floors raised by a switch.** `workers.json` `rollback_floors` has one rule today,
   `signal-data`: once a version of viz-ingest whose `INGEST_SIGNALS` names anything has existed,
   viz-publisher must be at its floor (`publisher.Publisher` schema 4, D64; D67's migration 5 is
   additive), viz-query at its floor (D62: it asks each signal's shards by name and checks every
   batch's header), and viz-ingest at its floor (D63: flush, the ledger and the janitor flush, list
   and expire span and log files). A floor is expressed one of two ways: by the Worker's **storage
   schema version**, when one marks it (the publisher's, in every version's `VIZ_SCHEMAS` since D46,
   so versions and records from before this change are judged with no new data), or by
   **evidence**: exports the code at the floor has (`query/src/shards.ts#checkSignal`,
   `#signalOfShard`; `janitor/src/janitor.ts#DEFAULT_SIGNAL_DAYS`, `contracts/ledger.ts#TRACE_TABLES`,
   `#LOG_TABLES`), checked by configure, which then stamps every version of the Worker with
   `VIZ_FLOORS`; an unstamped version is below the floor. "Has existed" means: is among the versions
   Cloudflare keeps (the 100 newest); the switch is seen as a binding of any type with its name, a
   plain or JSON var, or a secret, whose value cannot be read (review of D69, m-2). Refused (exit 3,
   before anything is uploaded or moved): a release with `INGEST_SIGNALS` on, unless each of the
   three, in this release **and as it serves now**, is at its floor, a floor Worker this release does
   not deploy judged as it serves (review of D69, m-3) ("every release a rollback could reach": the
   serving one, which deploy.sh's automatic rollback and phase 2's restore put back without asking,
   and this one; an older one is reached only through `release.mjs rollback`, which refuses it from
   the moment this release's viz-ingest is uploaded; asking every version Cloudflare keeps to be at
   the floor would hold the switch off for about 100 releases); a release with one of its own below
   its floor while any viz-ingest version Cloudflare keeps set the switch (older code in a new
   commit); a release while viz-ingest's serving or newest version carries the switch as a secret
   (every upload inherits it, whatever the release's config says: review of D69, m-2); a rollback, of
   the whole release or of any Workers a record names (the others judged as they serve), that would
   leave one below its floor while any kept viz-ingest version set the switch. The record says what
   each floor saw. With the switch on, one floor Worker off its floor as it serves refuses every
   release; the way out is restoring that Worker alone (`--only`), not turning the switch off (review
   of D69, m-8).
3. **Each run marks its uploads** (m-11). Every version a run uploads or deploys carries
   `VIZ_DEPLOY_RUN` (`--var`), a UUID per run. `versions secret put` patches whatever version is
   newest when Cloudflare applies it, and the keyed version keeps that version's vars: before the
   put the newest version must be this run's upload and carry its mark; after it, the keyed version
   must carry this run's mark. For a viz-control uploaded in phase 1 (every release once it exists)
   that refusal comes before anything is promoted (exit 3). For one that goes out with `wrangler
   deploy` in phase 2 (new, or applying a migration) there is no version before phase 2: the same
   refusals come after the Workers before it were promoted and while viz-control serves its deployed
   version without the key, so the release fails in phase 2 (exit 1), and the messages say so
   (review of D69, m-5: they said "nothing is promoted").
4. **Generated secrets and rollbacks** (measured on Cloudflare, S9). A rollback whose target version
   lacks the key that a newer version carries (across the key's creation) is refused before any
   Worker moves, naming what it breaks, unless `--accept-secret-loss OAUTH_CLIENT_KEY`. One across a
   rotation (a newer version made by the deploy's put, by its message) is refused always. A failed
   promotion leaves a viz-control whose key it created or rotated on that version. A version just
   created is read again, backing off from 250 ms, for up to 60 s of wall-clock time (D106), and an upload
   until the key it inherited shows, not only until it exists (review of D69, m-7); an empty
   `VIZ_FRESH_READ_MS` is the default, and every Cloudflare API request times out after 30 s and is
   retried. The secret list is not evidence. A key set but missing from the upload has no way out but
   rotation, and the refusal says so (review of D69, m-6; "Known risks").
   The phase-2 restore after a failed promotion also no longer crosses a forward-only release
   (schema or format) for a Worker already promoted: it was a rollback no check judged.
5. **Only main is deployed, with main's own tooling** (review of D69, M-2). Every refusal above lives
   in the tooling of the commit that runs it, and "redeploy an older commit" (the README's advice, the
   workflow's own when no record exists) ran that commit's `deploy/`: for a commit from before D69, no
   floor, format or key check at all (the review deployed a viz-query from before D62 over span and
   log data with `b322599`'s tooling). The Deploy workflow now refuses any ref but `refs/heads/main`
   as the first step of both jobs that hold the Cloudflare credentials; the `production` environment
   allows deployments from main only (a repository setting, in `deploy/README.md`'s one-time setup),
   which is what stops an older commit's workflow, since it has no such step. Older code goes out
   again either as a recorded release (`rollback_to`, judged by main's tooling) or as a new commit on
   main that restores it, which main's tooling judges like any release. `deploy.sh` run by hand from an
   older checkout cannot be refused from here.
6. **A second switch: `OAUTH_PUBLIC` holds viz-control at D70's third round** (added 2026-11-26 for
   the second review of D70, m-3; `deploy/workers.json` rule `oauth-public`). Rolling viz-control back
   to `3cbabb8` or earlier (PR #8, what production first served, among them) once OAuth is public
   would mint credentials without an expiry the Worker can see and bring B-1 back; to a release with
   D70's second round but not its third, R3-B1 (a thief's way round reuse detection).
   - **What raises it**: the first viz-control version that carries `OAUTH_PUBLIC`, a plain var that
     `configure.mjs` sets to `"1"` on every production viz-control that passes D70's gate (all six
     Rate Limiting bindings, each with an allocated id) and on a stage only when asked
     (`--oauth-public`); no component or `VIZ_STAGE_VARS` may set it. In production that is every
     release from this change on, which is every release that carries or will carry
     `OAUTH_CLIENT_KEY` (the deploy creates the key wherever it is missing, D53). The key itself is
     not the switch: point 2 refuses a secret as a switch (its value cannot be read).
   - **The floor**: viz-control by evidence: `contracts/oauth.ts#CREDENTIAL_LAYOUT`,
     `#DEAD_INACTIVE_REASONS`, `control/src/deadlist.ts#recordDead` (D70's second round) and
     `control/src/ratelimit.ts#LISTED` (its third); configure stamps every viz-control version
     `VIZ_FLOORS` naming `oauth-public`. The writer is its own floor Worker.
   - **Over a viz-control serving below the floor: forward-only, not refused**
     (`"serving_below_floor": "forward-only"`, a rule option; `signal-data` keeps the default,
     `refuse`). Point 2 refuses a switch-on while a floor Worker serves below its floor, and its
     remedy is "release it at its floor without the switch first". For `signal-data` that is
     possible: a person sets the switch. For `oauth-public` it is not: production's configure sets
     the switch on every release, so over an unstamped viz-control every release would be refused,
     for ever. That is production as deployed on 2026-11-19 from main at fb77292 with that commit's
     tooling (before D69): viz-control serves OAuth with its key, no rate limits and no stamp. Such a
     release goes out marked FORWARD-ONLY for viz-control (kind `floor` in `forwardOnlyBecause`):
     `deploy.sh` does not roll it back automatically and a failed promotion does not put that
     viz-control back, the two ways back the refusal guarded; and from the moment this release's
     viz-control is uploaded, `release.mjs rollback` refuses the older one as any rollback below a
     floor. The serving version is no worse than what serves already; the mark prevents going back
     to it after credentials of the new layout were issued. A floor Worker the release does not
     deploy is still judged as it serves and refused.
   - Otherwise point 2 applies unchanged: once a kept viz-control version had the switch, a release
     or a rollback that would leave viz-control below its floor is refused (exit 3), and so is a
     release while the switch is a secret on viz-control.
   - With it, D70's gate (`deploy/README.md`, "Rate limits in front of OAuth"): configure refuses a
     production viz-control without the six bindings, and `placement` on viz-control and viz-mcp;
     `lib/secrets.mjs` does not create or rotate the key on a version without them; a manifest with
     placeholder ids (`--ids-optional`) is not deployed.

**How the floor is expressed: the alternatives.** (a) In the publisher's own spec: make migration
4 forward-only (`readableFrom` 4): rejected in D64 (e), it refuses every tenant's storage on a
rollback to protect only those with span or log changes, and says nothing for viz-query, which keeps
no storage. (b) A constant in each component (`READS_SIGNAL_DATA`) read like `FORMATS`: the cleanest
end state, but it needs edits in publisher/, query/ and the write path that this change does not own,
and versions from before it would be unmarked either way. (c) A format version (`ingest.signal-data`
2 written by viz-ingest when the switch is on, read by the floor Workers): the generic rollback rule
judges versions since the target of the target's Workers, which misses the cross-Worker case of a
record naming only viz-query; and the writer's version is a var, not a code constant. (d) A floor
release recorded in KV or R2: D46 (c)'s objections. (e) Schema versions alone: viz-query has none and
D63 changed no schema of viz-ingest's. Chosen: the rule in `workers.json` (writer, switch, Worker,
floor, why), judged by schema where one marks the floor and by an evidence stamp otherwise.

**Which of the review's two shapes (M-4).** It offered: refuse a rollback below the release that
first set `INGEST_SIGNALS`, or mark that release forward-only for those Workers. Neither as such; the
floors are per Worker. Since a release that sets the switch is refused unless every floor Worker is at
its floor in it and as it serves, the first release with the switch on is at or above every floor, so
"below that release" is at least as strict as "below the floor" and is stricter only for rollbacks
that are safe: to a release whose Workers are all at their floors with the switch off (the release
just before the switch, whose automatic rollback this keeps), and the publisher from D67 to D64, which
`publisher/test/signals.test.ts` shows is served. Marking forward-only would also stop deploy.sh's
automatic rollback of the release that sets the switch, although its target is at every floor; and
in this tool a forward-only mark is not what a rollback reads (it reads the versions), so a floor has
to be judged from the versions anyway.

**m-5 (D64 must ship as its own release).** The floor is "schema 4 or later", whatever served. If D64
and D67 reach a deployment in one release, no publisher at exactly 4 ever serves there: the oldest
reachable publisher once the switch is on is the first with D67, the D67→D64 rollback shown by the
publisher's tests does not exist there, and nothing is lost by that. The tool cannot make D64 ship
alone (it deploys whatever commit it is given, and both are on the same branch now); D64 serves first
only if a release of a commit that has D64 and not D67 is deployed, and nothing in production has
been. `deploy/README.md`, "Rollback floors", says so.

**Alternatives the review of D69 raised.** Formats across Workers (M-1): (l) judge only the serving
version of a Worker a record leaves out (the review's suggestion): misses one rolled back since, whose
newer kept versions wrote what its serving one no longer does; (m) refuse records that leave Workers
out: loses the only way round the rotation refusal and the one-Worker way out of m-8; (n) keep "a
Worker that does not declare a format does not read it" (D69's): edge, shard routing and query read
control's KV records without declaring them, so no rollback or release ever asked them; (o) have the
components declare their reads: the end state, but it needs edits in edge/, query/, stack/ and
contracts/ that this change does not own; until then `workers.json` declares them and a test holds it
to the bundled sources. Older commits (M-2): (q) run main's tooling on the older commit's components
in one checkout: `workers.json` from main names sources, evidence exports and Workers an older commit
may lack, so configure would refuse many commits for reasons that have nothing to do with safety, and
the gateway (in `deploy/`) would come from main; (r) refuse a commit that does not descend from the
floors' commit (`git merge-base --is-ancestor`): it depends on history's shape (a squash merge into
main loses the development branch's commits), and a descendant may still lack later fixes, this
review's among them; (s) a release-safety level in the tooling that the workflow compares with
main's: right only if every change that refuses more bumps it by hand. Chosen: main only, older code
back through a commit on main. Floors: (t) carry the switch's evidence forward in every later
version (m-1) and (u) re-check the floors before each restore step (m-4): not built, recorded as
known risks with the review's scenarios.

**After the review's second round** (`design/reviews/d69-deploy-safety-r2.md`, approve with changes;
2026-11-26):
- **M2-1, a release from before format records gets its real reads.** fb77292's record and versions
  declare no formats, so point 1 took them to read version 1 of everything, and after the first release
  every rollback to fb77292, `--only` any Worker included, was refused by `r2.dead-letters`, which
  fb77292's own ingest writes at 2 and reads at 1 and 2. `deploy/records/<sha>.formats.json`, made by
  `deploy/scripts/record-formats.mjs` from that commit's own sources (`git archive`: its `FORMATS` maps,
  `READS` lists and version constants, read through this tree's declarations), now stands in for the
  missing declarations: for that record, and for any version that declares nothing and carries that
  release's `VIZ_RELEASE` (else its tag). Today one, fb77292. Every format version this tree writes is
  one fb77292 reads, so the first release is forward-only by point 6 alone, and every Worker but
  viz-control can be rolled back to fb77292 alone. Alternatives: deriving a recordless target's reads
  from its commit at rollback time (the rollback job would need the history and esbuild over an old
  tree on every rollback); keeping "version 1" and documenting it (refuses the one per-Worker way back
  the owner has on a release with no automatic rollback). Chosen: a file per such release, checked in,
  made by a script, and its use tested (the upgrade test, RV2-1, and a unit test of the file).
- **m2-1, what the account scan cannot read.** Before, one unreadable Rate Limiting binding of any
  script stopped every deploy. Now an id that cannot be a decimal number is ignored (it can equal no viz
  id); anything else is a doubt, under which ids this deployment's viz-control already binds are kept
  and no new id is taken (refused, naming the script); viz-control's own unreadable binding is not a
  doubt (its ids from `resources.json`, else the deterministic pick). Alternative: an explicit override
  naming a script to ignore, recorded: it would take an id that cannot be proven free, which the
  allocation must never do. Chosen: skip with a warning only where nothing new is taken.
- **m2-2**: COMPATIBILITY §6 states the `forward-only` option. **m2-3**: the credential layout's early
  expiry rate is corrected in `contracts/oauth.ts` and D70. **m2-4**: the README's owner notes put the
  environment rule first, before the merge.
- **M2-2** (the Rate Limiting binding's shape and acceptance on Cloudflare) needs a stage trial,
  `spikes/s13-upgrade-trial/`, prepared and not run here.

**Alternatives for point 6.** (v) The key as the switch (`"on": "present"`, which `control/README.md`
names): `deployFloorProblems` would skip its secret refusal for one rule, and a switch would have two
meanings. (w) Refuse over an unstamped serving viz-control, as point 2 does, with a one-off configure
flag for production that leaves `OAUTH_PUBLIC` off for one release: the first release over the
2026-11-19 production would fail in CI until someone ran a release by hand from a workstation, and
the flag would be a standing way to release a public OAuth without raising the floor. (x) Mark every
switch-on over a below-floor serving Worker forward-only, for both rules: for `signal-data` the
refusal costs one release without the switch and keeps the automatic rollback of the release that
sets it, so there is no reason to give that up. (y) Raise the floor only from the first release with
the rate limits whose viz-control already had the key (the lead's example): the same releases in
production, since every production release from this change has both; the var says it without a
second condition. Chosen: the var, set by configure, and forward-only over an unstamped viz-control
for this rule only. This replaces `control/README.md`'s "a release setting it while the serving
viz-control is unstamped is refused", which would have stranded production.

**Alternatives for the rest.** Formats: (f) record only the formats whose read and write sets differ
(the gate): a later bump of any other format would go unjudged; recording every `FORMATS` map, with a
test that no map in a deployed component is left out, costs a var of under 1 KB per Worker. (g)
Treat an old record as reading every version: a guess in the unsafe direction. (h) Refuse old records
outright as D46 does: it would also refuse the rollbacks that are safe today. Run marks: (i) put the
mark in the tag or message: `versions secret put` overwrites both on the keyed version, so they cannot
say which upload it was built on. (j) A lock in KV: another store, eventual. Secrets: (k) force the
rotation rollback through the API (`?force=true`): the old key serves only until the next release
takes the rotated one back (S9), and the clients registered after the rotation break meanwhile.

**Why.** Each refusal is computed from what Cloudflare keeps for every version (vars) and from the
release record, as D46's, so the evidence lasts as long as a rollback is possible and needs no store
of its own; each happens before anything is uploaded or moved. Per-Worker floors refuse exactly the
states the reviews reproduced (a pre-D62 query handing span batches to a metrics read; a pre-D64
publisher stopping tenants; a pre-D63 write path stalling flush and retention) and allow every
rollback that keeps each Worker at its floor.

**Verified** (here, nothing deployed, the Cloudflare API not called; fakes of wrangler and the API that
model S9's measurements: `deploy/README.md`, "How it was verified"): 36 new tests; of the 35 tests in
the two files that drive the real deploy, plan and rollback, 23 fail against the release tool as it
was before this change (the rest are the earlier secrets tests and a negative control; the other 13
new tests are unit tests of new functions); mutants in a scratch copy: release 41 of 41 killed, secrets 31 of 31 (first runs 40 of 41 and 30 of
31; each survivor was fixed by a test or a corrected mutant, as listed there). After the review of
D69: its reproductions are regression tests (`deploy/test/review-d69.test.mjs`, 12, and
`deploy/test/workflow.test.mjs`, 2); against the tool as the review read it, 13 of the 14 fail (12
on their assertions, one, the API timeout, by hanging until the event loop drained), and the one that
passes is RV-3's half that already held (the current tool refuses the release `b322599` would make);
all pass now. Mutants in a scratch copy: release 60 of 60 killed (19 new), secrets 38 of 38 (7
new), each a named test failing (`deploy/README.md`, "How it was verified").
Point 6 (2026-11-26; against fakes, nothing deployed): 25 new tests, among them the first release
over production as fb77292's tool left it (`deploy/test/upgrade-production.test.mjs`): not refused,
forward-only by format and by this floor, the key kept, the way back to fb77292 refused; with
`serving_below_floor` removed, the same release is refused at its plan. Mutants: release 29 of 29 new
killed (after one unreachable check was removed and one test strengthened), the 60 earlier ones again
(60 of 60, one pattern rewritten), secrets 46 of 46 (8 new; two patterns rewritten), and the
gateway's 30 of 30 (2 new, for `/api/echo`).

**Cost of it.** Configure bundles more source (the `FORMATS` maps). A rollback reads one more version
per format-bearing Worker per version since its target; a rollback below a floor, and a release
whose Worker is below one, read the writer's versions until one with the switch (up to 100). The
first release with format records over a deployment without them is forward-only (viz-ingest writes
`r2.dead-letters` 2, which a release without records is taken not to read), and rollbacks to records
from before this change across a viz-ingest upload are refused; nothing is in production, so that is
paid on stages only. The switch needs a release with this change (stamps) to have served first.
Since the review of D69: a deploy and a rollback read the live state of every Worker in
`workers.json` (one deployment read and one version read each); a deploy reads viz-ingest's version
list and one or two versions for a secret switch; a rollback that leaves a Worker that writes formats
out reads its versions since the record (up to 100); and the first release with complete read
declarations over a deployment with D69's is forward-only again, as is a rollback to a D69 record
across a viz-ingest upload (stages only).
Evidence is a guard against a declaration outliving its code, not proof of behaviour: the floor of
viz-query and viz-ingest rests on the declaration in `workers.json`, added with this change, after
D62 and D63. A forced rollback outside the tool (wrangler, the dashboard) is not checked.

**Would change if.** Components declare their own floors or read versions (then `workers.json`
points at them, and evidence and `reads_v1` go); a further switch appears (another rule; point 6 is
the second); OAuth can be turned off in production (then `OAUTH_PUBLIC` follows that setting rather
than every gated release); Cloudflare
keeps deployment history the tool can read (then "the switch was on" need not be found among
versions, and m-1 goes); the key can be rotated with overlap (D53); GitHub lets a repository refuse a
ref for every workflow file, old ones included (then the environment rule is not the only guard of
point 5); or an upload can inherit a secret from a version named by id through wrangler (then m-6 has
a way out that keeps the key).

## D70. OAuth is rate-limited in two layers: Cloudflare's Rate Limiting binding before any object, counting each presented credential and then its tenant (a fuse near one object's capacity), a wider key only while every narrower one was checked, and a network only where no genuine credential is involved, failing open within 100 ms; codes and tokens carry an expiry the Worker checks under their tag; a credential its object has called dead is listed and refused before any limit; and an exact per-grant refresh limit in the tenant's object

(Written 2026-11-19 for the review of D44, M-2: "a rate limit in front of `/oauth/token`,
`/oauth/revoke`, `/oauth/register`, `/oauth/authorize` and OAuth bearers before public exposure".
Rewritten the same day after its adversarial review, `reviews/d70-rate-limits.md`, which rejected
layer 1 as first built (B-1, M-1, M-2, m-1 to m-8), and again after its second review,
`reviews/d70-rate-limits-r2.md` (approve with changes: R2-M1, R2-M2, m-1 to m-4, n-1, n-2). **Revised
on 2026-11-26 after its third look, `reviews/d70-rate-limits-r3.md`, which rejected the second
rewrite until R3-B1 was fixed. This replaces the version written after the second review**, which:
- counted a rotated refresh token of a live grant as dead when another client revoked it, so a
  thief could list the owner's copy, the owner's next refresh was refused in the Worker, reuse
  detection never ran and the stolen grant stayed live (R3-B1, reproduced); and the same path told
  an unauthenticated caller whether a refresh token was live (R3-M1, reproduced);
- read the list before any rate limit, so someone cycling more dead credentials than an isolate
  remembers forced one KV read per request (m-1);
- switched the list off for a whole isolate for 10 s after one slow KV read (m-2).

**Production has served OAuth without these limits since 2026-11-19**, when the owner deployed
`main` at PR #8: control's OAuth endpoints are public at `vis.bitcru.sh`, with the tag and the
object's own checks (reuse detection included) but with no layer 1, no expiry check in the Worker
and no list. The rule this decision was written for, "required before public exposure" (review of
D44, M-2), **was not met**. This change, with the deploy's gate (`control/README.md`, "Needed changes
elsewhere"), is the remedy; until it reaches `main`, the exposure stands as the first review found it.

The version written after the first review:
- asked the tenant fuse alone whenever the credential's own limiter was absent, failed or skipped,
  so one dead credential spent the fuse again for as long as the narrow binding was down (R2-M1);
- kept no record of credentials found dead, so refresh tokens collected at the per-grant limit
  stayed good for spending the token fuse for 30 days, revocation of their grant included, and it
  said wrongly that a client "could spend the fuse with live tokens anyway" (R2-M2);
- gave the whole request one 100 ms budget, so a slow narrow check got a healthy fuse blamed and
  skipped (m-1), and counted a genuine but expired credential against its sender's network (m-2).
The first version keyed the token endpoint per presented `client_id` and then per tenant, and
revocation per tenant only, with tenant budgets of 5 and 50 a second, every request counted by
network and 1 s per check; one dead credential of a tenant could refuse all of that tenant's OAuth
in a location. The keys, the fuses, the expiry, layer 2, the refusal and the contract status stand
as rewritten after the first review.)

**What needs limiting, from the code** (costs measured here, `control/test/oauth-cost.test.ts`:
local workerd, sequential, three runs; `control/README.md` has the table). Since the tag (D44) a
made-up credential reaches no object. Registration (0.18–0.41 ms), the authorization page
(0.23–0.52 ms) and a forged code (0.16–0.33 ms) cost the Worker alone and write nothing; anyone can
send them. What reaches a tenant's object is a credential this deployment made:
- a code exchange or a refresh: 4.3–8.4 ms, 9 rows and 2 `setAlarm`, so about 11 billed row writes
  each;
- a revocation: 1 to 18 rows;
- an introspection: 0.9–1.5 ms, no write;
- a **replay** of a spent, rotated or revoked credential: 0.75–2.1 ms, one object request, no write
  (since the list below, only until the Worker has heard the object call it dead: then 0.0–0.25 ms
  in that isolate and 1.0–1.2 ms with one KV read in another, measured here).

A credential's tag never expired, and anyone may hold dead credentials: a former client, a debug
log, a code left in shell history (first review, B-1). And anyone holding one *live* refresh token
of a grant can make more: rotating it at the per-grant limit yields 6 a minute, every one of them
tagged and unexpired for 30 days, whether they are the grant's own client or a thief of an idle
grant's token (second review, R2-M2). An approval (17 rows, 2 alarm writes, 1 KV write) needs a
person's admin key and was already bounded exactly (20 a tenant an hour).

**Decision.**

- **Credentials carry their expiry** (`contracts/oauth.ts`, layout 2 of format version 1). The 27
  characters before the tag are now the marker `e`, the expiry, and 22 characters from a CSPRNG
  (about 131 bits). The expiry is in whole minutes since 2026-11-01, rounded up, so it is never
  earlier than the expiry the tenant's object stores. The tag covers it, as before.
  - `/oauth/token`, `/oauth/revoke` and introspection refuse a tagged credential once its expiry and
    60 s more have passed. They answer as the object would (`invalid_grant`, 200, `inactive`
    `expired`), before any limit counts the request and before any object is asked. Such a
    credential is genuine and its HMAC is already paid, so it is **not counted against its sender's
    network either** (second review, m-2; before, the token endpoint and revocation counted it
    there, so a broker presenting users' month-old tokens could be answered 429 instead of
    `invalid_grant`).
  - Codes die in the Worker 10 minutes after issue and access tokens after an hour. A former
    client's stock of dead credentials shrinks to its refresh tokens (30 days) and to the access
    tokens of its last hour.
  - The shape and the tag are unchanged, so every earlier reader of version 1 reads layout 2: the
    previous release's control and the agent surface's `parseCredential` see 27 opaque characters.
  - Layout 1 credentials, issued by the previous release, carry no expiry. They go to the object as
    before until they expire there. Both skews are tested (`test/ratelimit-review.test.ts`). None
    had been issued in production.
- **A credential its tenant's object has called dead is listed, and refused before any limit**
  (`control/src/deadlist.ts`; second review, R2-M2; the owner's choice over accepting the
  residual).
  - *When.* The object says so, and its contract makes each a promise (`contracts/oauth.ts`
    `DEAD_INACTIVE_REASONS`): `invalid_grant` on the `refresh_token` grant (unknown, expired,
    rotated, of a grant that ended or can no longer issue, or presented by another client, which
    ends the grant); introspection's `inactive` `unknown`, `expired` or `revoked` (never `suspended`
    or `audience`, which can come back); and revocation's new `dead: true` (an additive field of
    `RevokeResult`: the token was unknown or of an ended grant, an unrotated one had expired, or this
    call ended it; false for any token of a live grant another client presented). Revocation had to
    say it: it answers 200 either way (RFC 7009), and a stock replayed there would otherwise never be
    listed.
  - *The rule that bounds when* (third look, R3-B1): **nothing is listed whose later presentation
    must still reach the object.** Rotation detects theft only because the other holder of a rotated
    refresh token presents it again and the object ends the grant; a listed copy would be refused in
    the Worker first. So a rotated token of a live grant is never dead. Each place that lists keeps
    the rule: at the token endpoint, `invalid_grant` follows either no row (nothing a later
    presentation could detect either), or a grant that has ended or cannot issue (a rotated token
    presented there has just ended its grant by reuse detection), or a token this request spent with
    nothing issued, which leaves the grant without any unrotated refresh token for another holder to
    hold; introspection lists access tokens, which reuse detection does not watch; revocation lists
    only what the call ended or what was already ended (a rotated row past its own expiry included:
    inside the Worker's 60 s grace it still reaches reuse detection, so it is not dead either). The
    version this replaces counted "rotated" as dead at revocation by another client, which broke it.
  - *Where.* In the isolate at once (a map of hashes to expiries, at most 10,000, oldest dropped
    first), and in `CONFIG`, the viz KV namespace control already binds, under a prefix of its own:
    `oauth-dead:<tenant>:<SHA-256 of the credential, hex>` → `{"v":1,"reason":…}` (format
    `kv.oauth-dead` 1), with KV's absolute `expiration` set to the credential's encoded expiry plus
    the Worker's 60 s of grace. Nothing outlives what the expiry check refuses anyway. Nothing is
    written for layout 1 (no expiry to bound it) or with less than KV's 60 s minimum left.
  - *Check.* At `/oauth/token` (refresh tokens; codes die within 12 minutes and each needs a
    person's approval), `/oauth/revoke` and introspection, after the tag, the expiry and **the
    credential's own rate limit**, and before its tenant's fuse and the object (third look, m-1): a
    listed credential is answered as the object answered (`invalid_grant`, 200, `inactive` with the
    recorded reason), counted against its own allowance like any credential and against nothing
    else, its network included. So no one forces KV reads faster than 5 a minute per credential per
    location (1,200 at introspection), however many dead credentials they cycle, and a listed and a
    live token answer the same counts (R3-M1). The list is consulted whatever the narrow limiter's
    verdict but a refusal: it does not fail with a limiter.
  - *Reads.* The isolate's map first, then one KV read; a credential KV does not list is remembered
    as such for 60 s, so a live token costs at most one read per isolate a minute. A read has 100 ms.
    A read that overruns affects **its key only**: that credential counts as not listed for 60 s in
    the isolate, and every other key is still read (third look, m-2: a cold key is slow, and anyone
    can make keys cold with fresh credentials, so a timeout must not switch the list off). A read that
    throws is KV failing, which no request can cause: it is logged once and KV reads are skipped for
    10 s in that isolate (its own map still applies). `/healthz` says
    `OAUTH_DEAD_LIST: bound|absent|skipped`.
  - *Writes.* One per dead credential per isolate: an isolate that has recorded or read one as dead
    never asks the object about it again. Every write is of a credential this deployment minted and
    its object already paid rows for, so writes are bounded by what layer 2 lets be minted, never by
    unauthenticated requests. The write goes through `waitUntil`, off the response's path; a failed
    write is logged once and not retried (the next isolate that meets the credential writes it).
  - *Consistency.* KV is eventually consistent: a write may take about 60 s to be seen in other
    locations, and a location that read a key as absent may answer from that for up to 60 s
    (training knowledge; not measured here). Until a location sees it, each of its isolates may ask
    the object once more, then learns the answer itself. What an attacker gets from that window is
    below.
  - *What it shows.* The grant view gains `refreshesLastDay` (contracts/oauth.ts `OAuthGrantView`, an
    additive field), counted from the refresh-token rows reuse detection already keeps a day: about
    24 for a client refreshing hourly, up to 8,640 for one rotating at the limit, which is how a
    stock is collected. A revocation's audit entry keeps the last count. The keys under
    `oauth-dead:<tenant>:` count the dead credentials a tenant's stocks have replayed.
- **Layer 1, approximate, before any object: the Workers Rate Limiting binding**
  (developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/, read 2026-11-19, page
  modified 2026-11-12). Six bindings, period 60 s each. The limits are deploy configuration,
  proposed here (`control/README.md`, "Needed changes elsewhere"):

  | Binding | Key | Proposed limit per 60 s, per Cloudflare location | Where | What it bounds |
  |---|---|---|---|---|
  | `OAUTH_RL_SOURCE` | client network: IPv4 address or IPv6 /64, from `CF-Connecting-IP` | 120 | `/oauth/register` (POST) and `/oauth/authorize` (GET, HEAD) before the body is read; `/oauth/token` and `/oauth/revoke` only for a request without a genuine credential (malformed, or no tag). Since 2026-12-24 each of the three has a count of its own (below) | one network's Worker CPU: 2 a second for each use, 6 in all |
  | `OAUTH_RL_SOURCE_48` | IPv6 /48 | 1,200 | the same, after the /64, for each use | one host's routed /48 (65,536 /64s): ten networks' worth |
  | `OAUTH_RL_CREDENTIAL` | the presented code, refresh token or access token (SHA-256 prefix), tagged, not expired, not listed dead | 5 | `/oauth/token` and `/oauth/revoke` | one credential's object requests: a code or token is presented once, plus retries |
  | `OAUTH_RL_TENANT` | its tenant | 6,000 | the same, after the credential | a fuse: OAuth token traffic on one object, 100 a second |
  | `OAUTH_RL_BEARER` | the access token (SHA-256 prefix), tagged, not expired, not listed dead | 1,200 | introspection (`OAuthIntrospection`) | one agent's `/mcp` requests: 20 a second |
  | `OAUTH_RL_BEARER_TENANT` | its tenant | 30,000 | introspection, after the token | a fuse: introspection on one object, 500 a second |

  - **A network's requests are counted for each use** (added 2026-12-24): registrations, the authorization page, and what
    `/oauth/token` and `/oauth/revoke` refuse by themselves, so that one cannot spend another's. And what a page of another site asks of
    `/oauth/authorize` other than as a window that a person sees (`Sec-Fetch-Site`, `-Mode`, `-Dest`) is answered with 403 before it is counted.
    *Alternatives:* one count for all three, as before; a count for each kind of sender too, which was in the first version of
    this change and which its review turned down, because only a browser is bound to what these headers say and a program could choose
    among as many limits as there are senders; that and a total beside it, which needs one more binding with a larger limit, for
    something the 403 already does. *Would change if* the authorization page came to ask for what it shows by itself, which would be a use of its own.
  - **The narrower key is asked first**, and a refused call does not count. So one credential
    spends its own allowance and at most that much of its tenant's fuse a minute, in each location.
    A request refused by a fuse has still been counted against its credential.
  - **A wider key is asked only while every narrower one was checked** (second review, R2-M1). When
    the credential's (or bearer's) binding is absent, has failed or is skipped, the request is not
    counted against the tenant's fuse either: the chain fails open together. **While a narrow limiter
    is down, its fuse counts nothing** for the requests of that isolate (10 s per failure), and the
    object takes what it would take without layer 1: dead credentials once each (the list then
    refuses them), live ones as often as they are sent, and layer 2 still bounds writes exactly.
    Asking the fuse alone, as the version this replaces did, let one dead credential spend it
    (reproduced: one hang or one throw of the credential binding, then one dead refresh token 13
    times, and the tenant's live client got 429). The same holds for the source keys: no /48 count
    without the /64's.
  - **Spending a fuse takes many distinct credentials that stay countable**: the fuse divided by the
    per-credential limit, 1,200 at the token endpoint and 25 at introspection, each of them live or
    dead but not yet known dead where it is sent.
  - **No per-client key.** The first version's was keyed on text the request chose (R1). A key on
    a `client_id` whose MAC verifies would be no better: client ids are public, so any dead
    credential sent with the victim's id would spend that client's allowance (R1b).
  - **The fuses are sized** to protect the object, not to meter clients:
    - The token fuse is 20 times the most live traffic layer 2 lets a whole tenant make: 6 refreshes
      a minute times 50 grants, 300 a minute from all locations together. 100 a second is 8–21% of
      one object busy with replays at 0.75–2.1 ms each (measured here).
    - The bearer fuse is 10 times 50 grants calling `/mcp` once a second (review m-5). It is 45–75% of
      the 670–1,100 introspections a second one object served here (0.9–1.5 ms each).
    - Per bearer, 20 a second leaves room for an agent's parallel tool calls (m-5).
    - **Per location, not per object** (second review, m-4; modelled). Each location has its own
      fuse, so the fuses protect the object against a flood in one location. Two locations at the
      bearer fuse are 90–150% of one object's introspection rate, which saturates it; five locations
      at the token fuse are 38–105% of its replay rate, and fourteen exceed it at any of the measured
      speeds. Who can drive that: at introspection, a client holding 25 live access tokens per
      location (about 4 minutes of refreshes), while it is approved and for about two minutes after;
      at the token endpoint, since the list, only a stock of dead credentials in the minutes after
      its first replay (below), because a tenant's live credentials cannot reach the token fuse (per
      grant at most 6 refreshes, 5 retries of one refused and 6 access tokens revoked a minute: about
      850 a minute per location for 50 grants, 14% of it).
    - These ratios are modelled, not measured on traffic.
  - **Networks.** A genuine credential is never counted by where it comes from (review M-1), expired
    or listed dead included (m-2). Every MCP client hosted on Cloudflare Workers arrives from one
    address. Brokers concentrate all their users' refreshes behind a few egress addresses.
  - **The Workers address is not counted at all**, at any endpoint. Every cross-zone Worker
    subrequest arrives from `2a06:98c0:3600::103` (developers.cloudflare.com/fundamentals/reference/
    http-headers/, read 2026-11-19, page modified 2026-11-15; verified there). Counting it would let
    anyone with a Workers account refuse every Worker-hosted client. Its requests then cost a billed
    request of the gateway's and this Worker's CPU, never an object or a row: registration and the
    authorization page store nothing. (What a sender pays does not bound that: one paid invocation of
    its Worker can make many subrequests, training knowledge. The source limit never saved the
    request charge, so what the exemption gives up is CPU: second review, n-1.)
  - **IPv6 is counted by /64 and by /48** (m-6). A tunnel broker hands one host a routed /48, which
    is 65,536 /64s; a /56 home allocation is 256 of them (training knowledge). One host with a /48
    gets 1,200 a minute, not 7.8 million.
- **Every binding check fails open**, for every endpoint, when the binding is absent, throws, does
  not answer `{ success: boolean }`, or has not answered in time.
  - **Time**: a request's checks have 100 ms, **split evenly between them**: 50 ms for a credential
    and 50 for its fuse, all of it for an IPv4 source (second review, m-1). A binding that has not
    answered within its own share has failed, is logged, and is skipped by that isolate for 10 s; a
    slow check can no longer spend another's time and get a healthy binding blamed (reproduced
    before: a credential check of 80 ms left the fuse 20, which then "failed"). The share is a timer,
    not arithmetic on `Date.now()`, which in Workers advances only at I/O (n-2).
  - **Brownout cost** (m-1): the review measured a refresh at 3,035 ms and an introspection at
    2,005 ms with hanging limiters. Now one request per binding, per isolate, every 10 s, waits up to
    its share. Measured here (local workerd, limiters that never answer), with the version this
    replaces: the first two refreshes 105–129 ms, then 14 ms; introspections 104–105 ms, then 2 ms.
    With the share and the chain failing open together (measured here, three runs): the first
    refresh 59–64 ms, then 3–7 ms; the first introspection 56–58 ms, then 2–3 ms.
  - **Logs**: an absent or failing binding is logged once per isolate, never per request (m-2), an
    absent one whether or not a request came to ask it. `/healthz` lists each limiter as `bound`,
    `absent` or `skipped`, the list of dead credentials the same way, and whether `OAUTH_CLIENT_KEY`
    is set.
  - **Why open, per endpoint.**
    - Registration and the authorization page store nothing and reach no object. A closed failure
      would refuse onboarding and protect nothing.
    - At the token endpoint, revocation and introspection, the tag, the expiry and the list still
      keep made-up, expired and known-dead credentials from every object, and layer 2 still bounds
      writes exactly. What an open failure lets through is object requests from holders of genuine
      credentials not yet known dead, for as long as the fault lasts.
    - A closed failure would end every agent's access within the hour its access token lasts. It
      would also block revocations, which a client sends to end access.
  - **The exact limits** in layer 2 cannot fail open: they are statements in the request's own
    transaction.
  - **The deploy enforces that the bindings exist**, not the Worker (done 2026-11-26,
    `deploy/README.md`, "Rate limits in front of OAuth"): `configure.mjs` refuses a production
    viz-control without all six (naming the missing ones), with a period other than 60, a limit that
    is not a positive integer, a name `src/ratelimit.ts` `LIMITERS` does not list, or a namespace id
    that is a placeholder, outside viz's range or shared; `lib/secrets.mjs` does not create or rotate
    `OAUTH_CLIENT_KEY` on a version whose generated config lacks them; a stage leaves them out only
    with `--oauth-without-rate-limits`, which its release record says. `deploy/resources.mjs` gives
    each deployment ids of its own from 7000–7999, never one another script of the account binds.
- **Layer 2, exact, in the tenant's object, where rows are written:** at most 6 refresh tokens per
  grant in any 60 s (`OAUTH_LIMITS.refreshesPerGrantPerMinute`, the code exchange's included).
  - It is counted from the `oauth_tokens` rows the object already keeps: no new state, one read.
  - It is checked after reuse detection and before the presented token is spent.
  - With the approvals, clients and live grants D44 bounds, this is what bounds writes, from any
    number of locations, the list's KV writes included.
  - **Worst case per tenant** (m-7; modelled, list prices as training knowledge): 50 grants × 6
    refreshes a minute × about 11 billed rows is 3,300 row writes a minute. That is about 4.75
    million a day, about $4.75 a day per tenant, plus about 432,000 rotated refresh-token rows kept a
    day. Per grant it is $0.10 a day. Only the tenant's own approved clients, or a thief of one of
    their live refresh tokens, can drive it.
- **Refusal**: 429 with `Retry-After`, `Cache-Control: no-store`, the endpoints' CORS headers, and
  `{ "error": "too_many_requests", "error_description": … }`.
  - `Retry-After` is 60 for a binding, which does not say where in its window it is. For the
    per-grant limit it is the exact time.
  - The authorization page answers a plain-text page with the same code.
  - No credential is spent, and nothing in the object changes. A request the token endpoint or
    revocation refused by itself has had its body read.
  - RFC 6749 §5.2 has no rate-limit code. `too_many_requests` is what the MCP TypeScript SDK's own
    authorization server sends with 429 on these endpoints. That SDK's client maps it to
    `TooManyRequestsError` and keeps its credentials (verified in `@modelcontextprotocol/sdk`
    1.32.2): an unknown code becomes a `ServerError`, after which that client starts a new
    authorization, and `invalid_grant` makes it discard its tokens.
  - **The Python SDK** (`mcp` 2.3.0, `_handle_refresh_response`; read by the review and again
    here) discards its tokens on any refresh answer that is not 200. For its clients no refusal code
    is safe: any refusal of a live refresh means a person approves again. That is why the limits are
    set so that only the client itself, or someone holding many of the tenant's credentials that
    stay countable, can make the Worker refuse a live refresh.
  - Introspection answers the status `rate_limited` with `retryAfterMs` (`contracts/oauth.ts`,
    additive within version 1). The agent surface maps it to 429 with `Retry-After`.
- **Not limited**: the RFC 8414 metadata (static, `max-age=300`), CORS preflights, and requests with
  a method an endpoint does not serve (m-3: the first version counted a preflight of the
  authorization page).
- **Assumed**: viz-control and viz-mcp run without Smart Placement (m-8). With placement their
  invocations gather in a few locations, and the per-location budgets become nearly global, the
  fuses with them. A control test checks both Workers' `wrangler.jsonc`, and the deploy's
  `configure.mjs` refuses `placement` on both (done 2026-11-26).
- **Rollback floor** (second review, m-3; OAuth is public already, since PR #8): rolling viz-control
  back to a release before the first rewrite (`3cbabb8` or earlier, PR #8 among them) would mint
  credentials without an expiry and serve without layer 1; one with the second rewrite but not this
  revision would bring R3-B1 back, a thief's way round reuse detection. D69's `rollback_floors` holds
  viz-control at this revision from the first release that carries it (done 2026-11-26: rule
  `oauth-public`, its evidence `LISTED` with the three of round 2, the var `OAUTH_PUBLIC` set by
  configure on every production viz-control; D69, point 6, also says why that first release, over
  PR #8's viz-control, is forward-only rather than refused).

**What an attacker can still do** (modelled unless marked):
- **Someone holding dead credentials of a tenant that have not expired** (a former client's; a
  stock collected while a grant was live, by its client or by a thief of an idle grant's refresh
  token, R2-M2) gets each of them to the object **once in each isolate that has not learned it is
  dead**, and at most the per-credential limit a minute per location (5 at the token endpoint and
  revocation, 1,200 at introspection). In the isolate that hears the object's answer the
  credential is refused at once; elsewhere once KV shows it, about a minute (training knowledge),
  plus up to a minute in an isolate that had read it as not listed before it died.
  - So a stock of N dead refresh tokens can spend at most 5N of each location's token fuse in the
    minute it is first replayed, and at worst as much again in the next, **once**. More exactly
    (third look, m-3): each credential reaches the object at most once per isolate that has not met
    it, so a stock of N trips a location's fuse (6,000 a minute) only if at least 6,000 ÷ N isolates
    there meet the whole stock within the minute: **at least 5 isolates for a stock of 1,200**, and a
    single isolate needs a stock of 6,000 (16 h 40 min of rotating at the cap). After about a minute
    the KV record refuses the stock in every location: a burst of about a minute per stock. Tripping the token
    fuse (6,000) takes N ≥ 1,200, which is 3 hours 20 minutes of rotating at layer 2's limit, and
    lasts one or two minutes in each location replayed at the same time; then the stock is spent.
    Tripping the bearer fuse takes 25 dead access tokens less than an hour old, for the same one or
    two minutes, once. (Before the list it lasted 30 days for refresh tokens, revocation included,
    and repeated every minute: reproduced, N1 and N1b.)
  - The effect, while it lasts, is that the tenant's refreshes and revocations (or `/mcp` calls) in
    those locations are refused. TypeScript-SDK clients keep their tokens; Python-SDK clients need a
    person to approve again.
  - **The token-fuse lever needs a stock.** The version this replaces said a client "could spend the
    fuse with live tokens anyway". That holds for the bearer fuse (25 live access tokens, about 4
    minutes of refreshes, while approved), not for the token fuse: a live client presents each
    refresh token once and holds one unrotated refresh token per grant, so a tenant's 50 grants
    present at most about 850 a minute per location (above) against 6,000. The lever existed only
    through a stock, which outlived revocation by 30 days and which anyone holding one live refresh
    token of an idle grant could build (second review, R2-M2).
  - **The tenant's remedy**: a person revokes the grant. `refreshesLastDay` in the grant view shows
    a grant rotating far faster than its client needs while the stock is being built; after the
    revocation the stock is good for the one window above. Rotating `OAUTH_CLIENT_KEY` still ends
    every tenant's credentials at once, and is now never needed for this.
- **While a narrow limiter is down in an isolate** (a fault, or a `limit()` call slower than its
  share), that isolate's requests count against no fuse (R2-M1, above). Dead credentials reach the
  object once each and are listed; live ones reach it as often as they are sent. **While the list
  cannot be read as well**, dead credentials not already in the isolate's memory reach the object as
  often as they are sent, for that isolate's 10 s skips. Both are fail-open residuals: a limiter or
  KV fault costs protection of the object, never a refusal.
- **Layout 1 credentials** (none in production) carry no expiry and are not listed. Until they
  expire they still spend their allowance and the fuse, as before.
- **A host with many /48s, or many hosts**, gets 1,200 registrations and authorization pages a
  minute per /48 and 120 per IPv4 address. **Worker-hosted senders** are not counted at all. Either
  way this costs the Worker's CPU (0.2–0.5 ms each), never an object or a row.
- **A Worker in the same zone** (`bitcru.sh` holds unrelated hostnames) sets `CF-Connecting-IP` from
  its own `x-real-ip` (the headers page; verified there) (m-4 of the first review). It can therefore
  evade the source limit, or spend a chosen network's registration and authorization budget, such
  as a broker's egress.
  - Neither the gateway nor control reads `x-real-ip` (checked in `deploy/gateway/src` and
    `control/src`).
  - Since M-1, genuine credentials are not counted by network, so this cannot refuse a refresh.
  - A future internal caller by service binding sends no `CF-Connecting-IP` and shares one key,
    `none`.
- **A flood spread over N locations** gets N times every per-location limit ("Other Cloudflare
  locations maintain separate counts"; "Requests can exceed your configured limit before those
  updates arrive"), and N fuses on one object (m-4, above). NAT and carrier-grade NAT share one
  network's budget at the two endpoints that count networks.

**What the list costs** (modelled; Cloudflare list prices as training knowledge, not read here: KV
$0.50 a million reads, $5.00 a million writes, $0.50 a GB-month stored; settled only by
Cloudflare's analytics on a stage):
- **Per tenant, in ordinary use**: one KV read per refresh (about 24 a day per client refreshing
  hourly) and at most one per isolate a minute per access token in use at `/mcp`: for a client
  working all day through 1 to 10 isolates, 1,440 to 14,400 reads a day, $0.02 to $0.22 a month; for
  a tenant of 50 such clients $1 to $11 a month, and a fraction of that for agents used an hour a
  day. Writes only for revocations by clients and for replays of dead credentials: a few a month,
  under $0.001. Records are about 170 bytes and live at most 30 days: storage is negligible.
- **Per attack**: a stock of N dead credentials replayed costs about N writes, one at each
  credential's first answer, and more only from isolates that hear the object before KV shows them
  the record: at worst 5 per refresh token per location (its per-credential limit). N = 1,200 is
  $0.006, and at worst $0.30 over 10 locations. Reads: one per
  credential per isolate that meets it, for example 120,000 ($0.06) for 1,200 credentials over 100
  isolates.
- **The ceiling**: every write is of a credential minted under layer 2. A tenant's 50 grants rotating
  at the limit mint 600 credentials a minute (an access and a refresh token per refresh); if every
  one were later replayed dead, at one write each, about 864,000 writes a day, $4.32 a day, beside
  the $4.75 of rows the minting itself costs; per grant, $0.09 a day beside its $0.10. A replay
  spread over many locations at once multiplies the writes by at most the per-credential limit in
  each (above).
- **Latency** (not measured on Cloudflare): one KV read on each refresh and on the first `/mcp`
  request per isolate a minute per token. Locally a refusal read from KV took 1.0–1.2 ms a request
  (`oauth-cost.test.ts`, three runs); a cold read on Cloudflare is the number to measure.

**Alternatives, with what each costs and what an attacker can still do** (cost per request
modelled: Cloudflare list prices as training knowledge, Workers $0.30 a million requests, Durable
Objects $0.15 a million requests and $1.00 a million rows written; a service-binding call is not
billed as a request).

- (a) **The binding alone**, keyed as above. Cost: the page names no price and says a check "uses a
  locally cached count"; modelled $0 to unknown, 0.01–1 ms. Measured here only through miniflare,
  whose binding is a SQLite-backed object: 2.1–4.0 ms for a registration with the source limit asked,
  against 0.18–0.41 ms without, and 0.62–0.99 ms for one it refuses. That is an upper bound for
  local workerd, not Cloudflare. Still possible: per location and approximate (above). Every refused
  request is still a billed Worker request. Its `namespace_id` is account-wide in an account with
  unrelated Workers.
- (b) **A Durable Object counter** (exact, global). Cost per check: $0.15–1.15 a million (a request,
  and a stored row if every count must survive), on every request; 1–10 ms in the object's region,
  50–300 ms from another continent. A counter object is single-threaded, so a flood moves to it.
  Rejected as the first layer; kept where it is free, inside the tenant's object (layer 2).
- (c) **A WAF rate-limiting rule on the zone** (`vis.bitcru.sh` only): the only layer that saves the
  request charge. But it counts by IP and the like and cannot see a credential, and it is outside
  the release. Recommended in addition, by hand, as the volumetric layer; not built.
- (d) **A binding keyed by tenant before the tag check**: it hands any tenant's budget to whoever
  writes its name into a made-up credential. Rejected.
- (e) **Fail closed** on a limiter fault, for all or some endpoints: rejected above.
- (f) **Per presented `client_id`**, then per tenant at 5 and 50 a second (the first version): any
  one dead credential spends the tenant's budgets (R1, R2, R3) or a named client's (R1b), at 5
  requests a second. Replaced.
- (g) **Per `client_id` whose MAC verifies**: still spent by any dead credential sent with the
  victim's public client id (R1b). Rejected.
- (h) **No tenant keys at all** (the first review's option (b), first half). An attacker holding
  many unexpired dead credentials then loads the tenant's object without bound. A month of one
  client's refresh tokens at 5 a minute each is 60 replays a second, 4.5–13% of the object per
  location at 0.75–2.1 ms each, and all of it from enough locations. That slows the tenant's whole
  control plane, not only its OAuth. Fuses near capacity refuse only when the object would be loaded
  anyway. (Since the list, such a stock is good once; the fuses stay for live floods and for the
  window.)
- (i) **A per-location cache of credentials found dead in the Cache API** (the first review's
  option (a)). Not built: the Cache API page (read 2026-11-19) says nothing of a Worker reached only
  through service bindings, as viz-control is; and a per-location cache is filled once per
  location, where KV is filled once. KV was chosen instead (above).
- (j) **Per-isolate memory alone**: free, but an isolate is a small share of a location, and a new
  isolate knows nothing. Used as the list's first level, with KV behind it.
- (k) **A new credential version** (`vza2`, …): a release that reads only version 1 would refuse it.
  On a rollback, or during a gradual deployment, the previous control release and the agent
  surface's `parseCredential` would refuse it, and clients discard tokens refused as `invalid_grant`
  or 401. So it needs readers first, which is two releases (COMPATIBILITY.md §3.3).
  - Layout 2 within version 1 needs neither: the previous release's checks accept layout 2
    (tested).
  - The cost: 22 random characters instead of 27, which is 131 bits instead of 160. RFC 6749 §10.10
    asks for at most 2^-128, and the 16-character tag, which only `OAUTH_CLIENT_KEY` makes, adds to
    it for anyone without the key.
  - A layout 1 body begins with `e` one time in 62 and is then read with an expiry uniform over 28
    years. So about 1 in 11,600 layout 1 credentials could be refused as expired early by 2026-12-26
    (1/62 × the share of 62^4 minutes already past then; corrected from "1 in 13,000" by the review of
    D69, round 2, m2-3). Production has issued layout 1 since 2026-11-19 (fb77292), so this applies
    to whatever it issued before the first release with layout 2: such a client is approved again by a
    person. Accepted, against a reader that stops trusting an expiry beyond the layout's start plus 30
    days, which would need a control change.
- (l) **An issue time instead of an expiry**: every reader would need the lifetimes, which a later
  release may change. Rejected.
- (m) **A 1 s timeout per check** (the first version): a brownout added 3 s to each refresh and 2 s
  to each `/mcp` request. Replaced, first by one 100 ms budget a request and the skip, then by an
  even share of it per check.
- (n) **One 100 ms budget a request, shared in order** (the version this replaces): a slow narrow
  check left the next binding the remainder, which then timed out and was blamed, skipped and shown
  `skipped` though it had answered in 30 ms (second review, m-1, reproduced). The reviewer's other
  option, keep the shared budget and blame only a binding that overran a fair share, keeps the
  `Date.now()` arithmetic (n-2) and the remainder logic for no gain over an even split. Replaced.
- (o) **The fuse asked when a narrower key is unchecked** (the version this replaces): R2-M1.
  Replaced by the chain failing open together. Cost of the change: while a narrow binding is down,
  the fuse protects nothing in that isolate (above); it protected the object then only by refusing
  the whole tenant.
- (p) **A per-tenant "not before" in KV**, compared with the issue time the encoded expiry implies,
  set by a person (the second review's option (b)). One key a tenant, no writes driven by any
  request, and it ends every stock at once, also one never replayed. Not chosen: it needs a person to
  notice first, and the first sign is the tenant's clients refused, by when Python-SDK clients have
  discarded their tokens; it ends every live grant of the tenant with the stock, so every client is
  approved again; and it makes the Worker derive issue times from the lifetimes, which (l) rejected.
  The list needs no one, ends only dead credentials, and leaves each stock one window. Kept as the
  emergency switch to build if a stock is ever seen used in a way the list does not stop.
- (q) **Accept the residual**, with D70's justification corrected (the second review's third
  option). The owner chose the list instead.
- (r) **List every refresh token at rotation**, not at its first replay: nothing farmed would ever
  reach an object, not even once. But every refresh would cost a KV write (about $0.0036 a month
  per client refreshing hourly), and a client rotating at the limit would drive writes directly, 6 a
  minute per grant, where listing on the object's answer writes only for credentials someone
  replays. Not chosen.
- (t) **List a rotated refresh token of a live grant** when another client revokes it (the version
  after the second review): R3-B1, a thief suppresses reuse detection and keeps a stolen grant; R3-M1,
  a liveness oracle. Replaced by the rule above.
- (u) **Read the list before any rate limit** (the same version): someone cycling more dead
  credentials than an isolate remembers (10,000) forces a KV read per request at their own rate, and
  a listed token answers differently from a live one. Replaced: the credential's own limit first.
- (v) **Skip the list for the isolate after a slow read** (the same version): a cold key, which
  anyone can make, switches the list off for 10 s. Replaced: a slow read affects its key only.
- (s) **Count a genuine expired credential on a key of its own** (the second review's other option
  for m-2): it keeps a network budget for something that reaches no object and costs one HMAC, the
  same as a forged one, which the source key already counts when no tag verifies. Not chosen.

**Why.** The properties that matter are exact:
- no made-up credential reaches an object (the tag);
- no expired credential does either (the expiry under the tag);
- a credential its object has called dead does not again, beyond one request per isolate until the
  list reaches it (the list);
- what a tenant's object stores is bounded inside it (approvals, clients, grants, refreshes per
  grant).

What remains is cost, which is approximate by nature, and the cheapest approximate counter is the
binding. Keying the narrow limits on the credential itself means each credential spends only its own
allowance, and asking a wider key only after the narrow one keeps that true when a binding is down.
So a tenant's OAuth can be refused in a location only by someone holding many of its credentials
that stay countable: at introspection a client it approved, and at the token endpoint a stock of
dead ones, once. The fuses then refuse only where one object would be loaded anyway. Counting
networks only where no genuine credential is involved keeps shared egress addresses, Cloudflare's
own and brokers', from refusing anyone's refresh. The expiry inside version 1 gets the Worker its
check without the two releases a new version would take. The list closes what the expiry leaves
open without a person and without touching live credentials, and its writes follow what the
object answers, never what a request asks.

**Would change if.**
- **Bindings, KV and the Cache API**:
  - `limit()` is measured on Cloudflare above about 25 ms, half the share (then a larger budget, or
    the checks in parallel);
  - a cold KV read, or KV's propagation between locations, is measured much slower than assumed
    (then the list's window and per-request cost above are restated; the experiment: put a key in
    one location and time its first visible read in others, and time absent-key reads from several
    locations);
  - a stock is seen used in a way the list does not stop (then (p) as an emergency switch);
  - the binding is billed per call at a price that matters;
  - the per-location counts are measured to let a flood that matters through (then a WAF rule in
    front, or an exact counter for the fuses).
- **Platform and clients**:
  - Cloudflare changes the address of Worker subrequests, or documents more of them;
  - viz-control or viz-mcp is given Smart Placement (then the fuses become nearly global and must be
    raised, or the placement refused);
  - MCP clients converge on another rate-limit code, or the Python SDK stops discarding tokens on a
    429.
- **viz itself**:
  - a version 2 of the credential is needed for another reason (then the expiry moves into it and
    layout 1's reading ends);
  - viz moves to a plan or product where zone rules are managed with the release (then (c) carries
    the source limit);
  - a sign-in replaces approval by API key (the authorization page becomes a form and may need its
    own limits).

## D71. Edge counts what it builds while decoding: an item (span, resource and scope, log record, data point) of more than 65,536 key-value entries and array elements is refused at the limit, not built; a request decodes into at most 16 MiB and a JSON body has at most 2^20 structural characters (413 otherwise); a body is at most 8 MiB decompressed

(Written 2026-11-19 for the review of spans and logs end to end, M-3: "count attributes, array
items and value bytes while decoding, and refuse at the limit before materialising. Lower
`maxDecompressedBytes`. Measure in workerd." The review reproduced 117 MiB of heap growth from a
2 MiB traces body that gzips to 2,076 bytes, and found the same flaw on `/v1/metrics`, which was
live on `main`: 179 MiB for a 4 MiB metrics body, by its own repro. The metrics part of this
entry therefore reached `main` first, in pull request #8, under a title that named metrics only;
the span, log and Loki paths, and this full entry, came with pull request #9.)

**What was wrong, measured here** (`edge/bench/memory.mjs`: local workerd 2026-11-17, V8 heap
from `--trace-gc`, peak = the largest heap any GC saw, one run per case; Node 22 alongside). Every
decoder built every key-value entry and array element of an item as JavaScript objects and
checked the limits afterwards, so a body of two-byte entries cost 25 to 40 bytes of heap per byte:
a 4 MiB resource of empty `KeyValue`s peaked at 139 MiB in workerd (245 MiB in Node), a span of
empty attributes at 159 MiB, OTLP logs and metrics alike (113 to 124 MiB), a Loki entry of empty
metadata at 120 MiB, JSON of empty attributes at 76 to 135 MiB (one run each; an earlier run of
the same bodies differed by up to 12%). At the old default of 32 MiB
decompressed, which a 32 KB gzip body reaches, that is about 1.2 GB (extrapolated). Found while
fixing it: a resource's labels are copied into every series of it, so a valid 157 KiB OTLP
metrics body (one 96 KiB resource, 2,000 points) built a 498 MiB series table (Node, ArrayBuffers;
2.1 GB at 350 KiB), live on `main`; 4 MiB of empty `ScopeSpans` took 17 to 20 s to decode in Node (each scope
re-encoded its resource); offset arrays grew with every child message; each accepted span or log
record was a JavaScript object of about 290 / 100 bytes (30 / 19 MiB retained for 107,546 minimal
spans and 200,000 minimal records); a 4 MiB span name grew the row buffer to 12 MiB; a data point's
attribute names were matched with `indexOf` (quadratic: 0.5 s for 229 KiB).

**Decision.**

- **Values per item, counted before building** (`edge/src/meter.ts`). Every key-value entry and
  every array element, at any depth, as received, is counted against its item before it is
  built: a span with its events and links, a resource with one scope (spans), a log resource, a
  log scope, a log record, a Loki entry or label set, a metric resource, a data point. At 65,536
  the item is refused on its own (OTLP `partial_success`, Loki 400; a metric point as "label set
  too large to fit one batch"), its remainder is read only to check the wire (lengths, wire
  types; until D116 nesting and UTF-8 for metrics too), and the rest of the request is decoded as before. Events and
  links past the 128th are read and not built. Remote Write needs no count: its labels are read
  into a fixed scratch as byte ranges. Contract: `contracts/BATCH.md`, "Decode limits".
- **Per request: 413, nothing appended**, when the decoded series table (metrics) or entries and
  rows (spans, logs) pass `maxDecodedBytes` (16 MiB), or a JSON body has more than
  `maxJsonTokens` (1,048,576) structural characters, counted before `JSON.parse`.
- **`maxDecompressedBytes` 32 → 8 MiB.**
- **Shape of the decoders:** a protobuf level is read twice (what its children need, then the
  children) instead of keeping an offset per child; a resource is encoded once for all its scopes
  and an entry is found again by resource and scope bytes; rows are bytes in one buffer (no
  object per row), the buffer doubles only up to the decoded limit; a request's body is released
  once decoded; a point's attribute names are found in a `Map`. Decoded batches are identical
  (`edge/bench/differential.mjs`: 1,294 requests against the tree before, 605 metrics requests
  against `main`).

**After, measured here** (same harness): the same hostile 4 MiB protobuf bodies peak at 0.1 to
6.0 MiB in workerd (the worst, 65,536 nested key-value lists in one span) and every protobuf body
measured at 6.9 MiB or less; hostile JSON is 413 before parsing, and JSON just under the token
limit peaks at 28.2 MiB (the worst JSON shape found); the metrics fan-out is 413 at 16 MiB; 2
million empty scopes, spans or records take 29 to 465 ms in Node (wall time). Realistic bodies of 8,200
items peak at 1.4 to 3.2 MiB (protobuf) and 8.1 to 17.1 MiB (JSON) in workerd, against 3.1 to 7.6
and 8.3 to 28.6 before. `edge/README.md`, "Memory per request", has the table and the model.

**Why 8 MiB.** Realistic batches of 8,200 items measured here are 0.4 MiB (Loki, snappy) to 3.4 MiB
(traces) as protobuf and 1.6 to 7.1 MiB as JSON; they decode into 1.9 to 3.7 MiB. Clients' defaults
(training knowledge, not verified here): the OpenTelemetry Collector's batch processor sends 8,192
items (`send_batch_size`) and does not cap a batch unless `send_batch_max_size` is set; SDKs export
512 spans or records at a time; gRPC's default largest message is 4 MiB; the Collector's HTTP
server refuses bodies over 20 MiB by default; Prometheus sends 2,000 samples (625 KB measured here)
and Promtail and Alloy 1 MiB of log lines. 8 MiB holds the Collector's default batch twice over as
protobuf and once as JSON spans; the README's earlier advice was 8 to 16 MiB.

**Why 65,536 values.** It bounds an item's objects to what was measured above (6.0 MiB at worst)
while every item real senders make has tens to a few thousand values; items with more were valid
but absurd (a log body that is an array of 100,000 numbers). An item of exactly 65,536 values can
still be stored, and is, in the tests, for each signal.

**Why 16 MiB decoded.** About four times the realistic batches above (3.7 MiB for 8,200 spans); a
Kubernetes resource of about 25 attributes (about 1.4 KiB a series, modelled) makes 8,192 points
about 11.5 MiB. It is what stops a resource's copies: the 157 KiB body above.

**Alternatives.**

- *Count after building* (as before): the measurements above.
- *A byte budget per item* (a lower bound of the stored size against the 256 KiB row and entry,
  64 KiB metadata and series limits) instead of a count: exact for well-formed input, but one
  lower bound must hold for five mappings (typed attributes, canonical JSON, plain JSON, flattened
  log metadata whose names are shorter than their keys, metric labels that drop empty values), and
  it still needs a count for entries that map to nothing. Would change if the count refuses items
  real senders make.
- *Build nothing: write each mapping straight from the wire*: the least memory, but every mapping
  re-implemented over the wire, the live metrics one included. Would change if 6 MiB per item is too
  much.
- *Refuse the whole request (413) for an item over the limit*: simpler, but one bad span would drop
  a sender's batch, against the per-item refusals the contract and OTLP's `partial_success` define.
- *One budget per request*: a large honest request would be refused for the sum of its items; the
  body and decoded limits already govern a request's size.
- *A streaming JSON parser* counted like protobuf: no pre-scan, more code; `JSON.parse` is native,
  the pre-scan costs about 3 ms per MiB (Node).
- *Resource attributes in `target_info`, not copied into every series*: removes the metrics
  fan-out at its source, but changes every OTLP series's labels, which queries and dashboards
  already use.
- *`maxDecompressedBytes` 16 MiB*: holds JSON batches of 16,000 spans, at twice the memory (modelled);
  *4 MiB* would refuse a default Collector batch of spans as JSON (7.1 MiB measured).

**Would change if.** Cloudflare measurements of isolate memory per request differ from these local
ones (`design/VERIFICATION.md` §4: run the hostile and realistic bodies against a deployed edge and
read the isolate's memory from Workers analytics); senders' bodies seen on Cloudflare are larger
than 8 MiB, or metrics with wide resources reach 16 MiB decoded (then resource attributes go to
`target_info` instead of every series, or the series table becomes chunks); OTLP clients learn to
split on 413; a real sender's item passes 65,536 values. The first of these was run for memory
(S10, `spikes/s10-signals-trial/`, measured on Cloudflare 2026-11-19): 35 of 35 bodies were
answered as locally and the isolate stayed at 16–78.5 MiB per request. What the limits do not
bound is CPU: a 4 KB gzip body of 4 MiB of empty spans cost 1.4–3.4 s of CPU there, about twice
that at the 8 MiB limit (modelled), under the 30 s limit but a large amplification for any key
with `write`. Open; a CPU bound on decoding would change this entry.

## D72. A shard records each span and log batch's time bounds when it appends it, in the batch's row and in a partial index of them; a filtered tail read with a time range skips, deciding from that index, a span or log batch whose bounds lie outside it, and keeps every batch without bounds

(Written 2026-11-19 by the shard engineer, after review finding m-3 of
`design/reviews/signals-end-to-end.md`. It replaces one part of D63, "the time range and series
fields select metric rows only, and a span or log batch it admits is returned whole", which was
D63's alternative (e) at batch granularity, named in its "Would change if". **Revised 2026-11-26**
after its adversarial review, `design/reviews/d72-shard-bounds.md` (approve with changes): the
storage of the bounds (M-1: the decision, as first built, read every skipped batch's payload from
storage, and this entry claimed it did not), a per-call bound on batches considered (M-1, D48's
budget), the walk's refusal of layouts it does not know (m-1), its measured cost (m-4), and
`page_limit`'s `last` (n-1). Migration 3 had not shipped, so its layout was changed in place.)

**Decision.** At append, the shard reads a span batch's `start` column, or a log batch's `ts`
column, by walking the entry table's length fields (no decoding, no strings), and stores the floor
in milliseconds of the smallest and largest value in two new nullable columns of the batch's row
(`batch.min_ts`, `batch.max_ts`), which a **partial index** `batch_time (tenant, seq, min_ts,
max_ts) WHERE min_ts IS NOT NULL AND max_ts IS NOT NULL` also holds (schema 3, additive,
`readableFrom` 1). The walk accepts only the layout `contracts/BATCH.md` defines: `flags` and
`reserved` zero, at least one entry, zero padding around the `entry` column; anything else, a metric
batch, an empty one and one the walk cannot follow get NULL (and so no index entry), and the append
is never refused for it. A filtered tail read with `minTs`/`maxTs` that admits span or log batches (no `signals`, or
2 or 3 listed) skips, in its SQL, a batch whose bounds lie wholly outside them, deciding from the index (`INDEXED BY batch_time`, a correlated
`NOT EXISTS`, `shard/src/tail.ts` `TIMED_TAIL_SQL`), never from the row: a skipped batch's payload
is not read from storage. A batch with NULL bounds has no entry and is always kept. A read that admits
only metric batches runs the statement from before D72 and consults no bounds (re-check
r2-m-2). One call
considers at most `TAIL_SCAN_MAX_BATCHES` (32,768) batches, skipped ones included, and examines at
most `TAIL_SCAN_MAX_BYTES` (32 MiB) as before, so D48's budget again bounds what one call reads; a
page may then hold no batch and continue. A `page_limit` says, as `last`, whether no later batch up
to `through` can be kept by its bounds. Everything else of D48 stands: pages, cursors (the range is
in the filter they are bound to), `through`, the fence, refusals; a kept span or log batch is
returned whole. The contract text is `contracts/BATCH.md`, "Tail reads of spans and log records by
time". The batch format does not change.

**Alternatives.** Where the bounds come from: (a) The bounds in the batch header, written by `edge`
(a new `VZB1` field, or the reserved bytes): a format change readers must know first (two releases,
COMPATIBILITY §3.3), and a shard that trusts what edge wrote, where now it derives the bounds from
the column every reader decodes. (b) The bounds as arguments of `append`, from `edge`, as
`seriesIds` are: a contract change on the ingest path and a trusted value no reader can check.
Where they are kept (review M-1; measured, below): (c1) **in the row only, as first built**: `ADD
COLUMN` puts them after the payload, so testing them walks every overflow page of it. (c2) A full
covering index, every row: the smallest reads, but a row write on every append, metric ones too,
for bounds they never have. (c3) A table of bounds, one row per bounded batch: the same reads and
append cost as the partial index, plus a row on discard, and a table the release before does not
know, so after a rollback its deletes leave rows behind; the index is maintained by SQLite for
every writer. (c4) The bounds before the payload, by rebuilding `batch`: no extra row write, but a
migration copying up to `shardMaxBytes` (512 MiB) of payload in the constructor of every shard, and
it reads more than the index (below). SQLite cannot reorder columns without a rebuild. Other: (d) A
new filter field in nanoseconds (decimal strings) instead of the existing `minTs`/`maxTs`: exact to
the nanosecond, but the stored bounds are milliseconds either way (a nanosecond does not fit a JS
number or, safely, the SQL API's integers) and the floor is exact for overlap (D63), so it would add a
second time model and a second canonical form for cursors for no batch kept or skipped differently.
(e) Filter rows inside span and log batches (D63's (e) as written): rewriting batches with entry tables
and variable-length columns on the thread that acknowledges writes, for rows the reader filters anyway.
(f) Backfill the bounds of stored rows: a migration over an unbounded table (COMPATIBILITY §2.2) for
rows that leave the tail within minutes; NULL is the safe reading of "unknown".
(g) The same columns for metric batches (their `ts` column can be found from the end of the batch):
it would let a metrics read skip batches without scanning their series tables, but D48 measured
that a metric batch spans most of a tail's times, and the rows are filtered anyway; not done here.
(h) Count skipped batches against the byte budget at a nominal size instead of a batch cap: the
same bound with an invented constant. (i) Bound the walk (no bounds past some number of attributes,
m-4): it would only switch skipping off for senders with many resources; the walk is linear and paid
once per append, so it is documented instead.

**Why.** Review m-3: a span or log query read the signal's whole tail whatever its window, and the
tail's bytes count against `maxFetchBytes` (16 MiB), so a tenant with four or more span or log
shards near the seal size was refused 422 on every trace or log query (modelled). The bounds come
from the bytes every reader decodes, so they cannot disagree with the rows; skipping is only ever by
bounds the shard computed itself from a layout it knows, and a batch it knows nothing about is kept,
so the only effect of a wrong or missing value is a read that returns more, never less. The partial
index is chosen because it reads as little as any layout to decide (16 to 20 KB to skip 48 batches,
against 33 MB) while adding the row write only to the appends that have bounds, and because SQLite
keeps it true for every writer, the release before included.

**Correctness for traces.** A query that needs every span starting in the nanosecond bound
`[lo, hi]` (the window widened by `traceMarginMs`, D62) passes `floor(lo / 10⁶)` and
`floor(hi / 10⁶)`, as `msRange` already computes. For a span at `t ∈ [lo, hi]`, `floor(t / 10⁶)`
lies in that range and in its batch's bounds, so the batch overlaps and is returned. Tested over 200
random nanosecond bounds against six hours of spans, with bounds on and next to span starts and
millisecond edges (`shard/test/bounds.test.ts`), and killed when either comparison is off by one;
and against 284 batches built by edge's own encoders (`shard/test/bounds.edge.test.ts`, adopted
from the review).

**Measured, first build** (here, local workerd, 2026-11-19, three runs at load average 3.0 to 3.9;
`shard/bench/results/signaltail.txt`). Eight hours of tail, one batch per ten minutes of start time,
48 batches: spans 18.74 MB, logs 16.79 MB. Bytes a one-hour query takes from the shard: spans, the
read query made then, 18,736,064 (over the 16 MiB budget: refused); a span-local hour, 2,343,888
(6 batches); a search with the 2-hour margin, 11,719,440 (30 batches); an hour a day before the
tail, 0. Logs: 16,791,072 (over the budget), 2,100,928 for the hour, 0 a day before. In each case
the read held, byte for byte, every batch in which the engine's flush finds a row inside the bound.

**Measured, the layouts** (review M-1; here, local workerd through a Durable Object,
`shard/bench/skipread.node.mjs`, 2026-11-26, three runs, identical in bytes; every layout returned
the same batches for every read). Bytes are what the workerd process read from SQLite's file during
one read after its page cache was filled with other pages; times in whole milliseconds cold, and
the mean of a loop warm. Tail of 48 batches of 0.4 to 1 MB (33.7 MB) plus two unbounded:

| Layout | Rows written per append (bounded / unbounded) | Skip all 48: read, cold, warm | One hour (8 kept) | Everything |
|---|---|---|---|---|
| (c1) in the row, after the payload (as first built) | 3 / 3 | **33,004 KB**, 7–10 ms, 5.3–7.4 ms | 37,532 KB | 65,870 KB (each page twice) |
| **partial index, chosen** | **4 / 3** | **20 KB**, <1 ms, 0.05–0.09 ms | 4,568 KB | 33,006 KB |
| the same with `payload IS NOT NULL` in the WHERE | 4 / 3 | 140 KB | 4,668 KB | 33,006 KB |
| (c2) full covering index | 4 / 4 | 16 KB | 4,564 KB | 33,002 KB |
| (c3) table of bounds | 4 / 3 (and 2 rows on discard, not 1) | 20 KB | 4,568 KB | 33,007 KB |
| (c4) bounds before the payload (rebuilt) | 3 / 3 | 136 KB | 4,664 KB | 33,002 KB |

With 2,000 batches of about 200 B (payloads inside the B-tree leaves), skipping all of them read 580
KB as first built, 176 KB chosen, 108 KB with (c2), 580 KB with (c4); but took 1.3 ms warm chosen,
against 0.3 to 0.7 ms as first built (the correlated lookup per batch, about 0.65 µs): for tails of
tiny batches the chosen statement reads less and costs about 1 ms more per 2,000 batches. Discard
and fingerprint expiry write one row each in every layout but (c3).

**Measured, end to end** (here, local workerd, 2026-11-26, the eight-hour tail above, this change
against the first build from a scratch copy, alternating, two runs each, load average 8 to 11 from
other builds): an hour a day before the tail 4–9 ms → 1 ms; the hour 6–10 ms → 3 ms; the hour with
the margin 20–26 ms → 15–18 ms, the RPC included. Appends of the same 96 batches (35.5 MB), this
change against the release before D72 (frozen): 582–737 ms against 455–1,004 ms, no difference
beyond the spread at that load. The walk alone, Node 22 (`shard/bench/walk.node.mjs`, three runs):
10 to 25 µs for a 0.4 to 1 MB batch of a few resources or streams, **1.27–1.49 ms** for the worst
shape edge builds (1,289 resources of 128 attributes in 1 MiB, a span each), 0.19–0.23 ms for 12,465
one-label log streams; shapes edge never builds up to 2.4 ms per MiB. The first build claimed 7.5 to
35 µs (review m-4): that held only for batches of few entries.

**Cost of it.** Billed: **one more row written per span or log append** (3 to 4; a batch's life,
with discard and expiry, 5 to 6 rows), none per metric append; at Cloudflare's list price of $1.00
per million rows written past the 50 million a month included, **$1.00 per million span or log
appends** (modelled: e.g. a sustained 100 span or log appends a second is 259 million a month, $259
more). The row counts are the cursor's `rowsWritten` measured here; on Cloudflare not measured
(experiment: the same appends on a deployed shard, rows written read from the analytics API).
Rows read are billed too. Deciding from the index costs a ranged read 2 rows per batch it
skips and 3 per batch it keeps, where a read before D72 read 1 per batch (the cursor's
`rowsRead` in local workerd, `shard/test/bounds.recheck.test.ts`: 400 and 599 rows for 200
span batches skipped and kept, against 200; Cloudflare's count and bill are not measured). So
only a read that can skip something pays it: a read with a time range that admits spans or
logs. A read that admits only metric batches, which every metrics query sends, runs the
statement from before D72 and reads 1 row per batch as before (re-check r2-m-2; as first
reviewed every ranged read ran the index statement, which doubled the rows read of every
metrics query: 400 against 200). Modelled at the list price of $0.001 per million rows read
past 25 billion a month: $1 to $2 per billion span or log batches considered by ranged reads. The
index's storage, tens of bytes per bounded batch of the tail, is negligible. CPU: the walk, up to
about 1.5 ms per 1 MiB append for the worst shape edge builds, on the object's thread, paid by the
sender's own bytes. A call of a read with a range reads at most 32 MiB of payload plus up to 32,768
index entries (about 3 MB and 21 ms at most, modelled from the measurement above). Rows written
before this release, or by the release before it after a rollback, are read whatever the range until
they leave the tail. A query whose bound covers the tail still takes all of it: the 2-hour margin
makes a one-hour search read five hours, so a backlog of more than about 16 MiB within any five
hours still refuses a search (modelled: 11.7 MB for five hours here). Skipping changes an answer
that depends on rows outside the range (a later copy of a span outside it hides an earlier copy
inside it only if read; review m-2): a reader must drop rows outside its range before
de-duplicating (BATCH.md; query's side). `last` on `page_limit` is read by query (`query/src/tail.ts` `readPages`, which sets
`overLast` from it; `query/src/coordinator.ts` keeps it), so a 422 for a tail whose later
batches are all skipped gives the exact size (`query/test/review-r2.test.ts`, "n-1"). Not measured on Cloudflare.

**Would change if.** A query needs another time than a span's start or a log's `ts` (then that
column's bounds too); senders' late spans make most batches span hours, so bounds skip little (then
per-batch metadata finer than a hull); filtered metric reads show on the shard's CPU (then (g));
rows read show in the bill (then (c2), the full covering index, which
`shard/bench/results/skipread.txt` measured at 1 row read per batch, at the price of a row written on
every append); the extra row write shows in the bill (then (c4) at a release that can afford the rebuild, or bounds
only for shards that are read with ranges); the walk shows on a shard's CPU (then (i)); Cloudflare's
SQLite reads or bills differently from workerd's here (the experiments above).

## D73. "Colour the eight largest" is offered only when pressing it would change a colour

**Decision** (2026-11-19, the lead; built in design system v9). A chart offers "Colour the eight
largest" only when one of the eight largest series on screen is not coloured. The review rubric
(`design-system/project/review.md`) and the Chart rules say so, and a property check (P8) tests it.

**Alternatives.** (a) Offer it wherever a series on screen is in Other, as the rubric said through
v8: the v8 review found it offered at load, where pressing it changes nothing and nothing says why.
(b) Keep offering it and add a note, "the eight largest are coloured": one more line of text on
every chart for a control that does nothing.

**Why.** The design system's feedback rule, every response meaningful, outranks a rule about where
a control appears: a control that can do nothing is not offered.

**Would change if** people look for the control to confirm that the largest are coloured (then (b),
as a state of the legend, not a button).

## D74. viz-gateway serves the web app: hashed assets and the icon as its own Workers Static Assets, by exact path, without invoking the Worker; the documents from the Worker, out of a variable; every other path, an unknown API path and a missing asset included, the JSON 404; a release carries the build it was made with, verified before upload, and the earlier builds' files a page already open may still ask for

(Written 2026-11-26. The owner's leaning was "Static Assets, the Worker first only on non-asset
paths"; this is that in cost and in who answers what, but not in configuration: the obvious
configuration of it, `run_worker_first: ["/*", "!/assets/*"]`, was observed to answer a missing
asset with a 404 that carries the asset's caching, see (b). Code: `deploy/lib/app.mjs`,
`deploy/app.mjs`, `deploy/gateway/src/index.ts`, `deploy/configure.mjs`, `deploy/release.mjs`,
`deploy/smoke.mjs`, `deploy/deploy.sh`, `deploy/workers.json`. Not deployed: every platform fact
below is labelled read (Cloudflare's documentation, 2026-11-26), observed (local workerd, wrangler
4.164.0) or not verified; `deploy/README.md`, "The web app", has the table.

Revised 2026-11-27 after its adversarial review (`design/reviews/d74-gateway-app.md`, approve with
changes). This text replaces the first one in four places: point 3 no longer says "the build was
made here, not handed in" (the build is made by a job that holds no secret and handed over,
verified); point 2's entity tag and the build hash cover the headers; point 4 has a bound in
time; point 6 is new. Alternatives (g) and (h) record what was weighed for the two.

Noted 2026-11-28, when D74 was assembled with D75 for `main`: the app is served on `viz.bitcru.sh`
only; on `vis.bitcru.sh` its documents are a 308 to viz and its files are answered by the asset layer
(D75, "The web app on vis.bitcru.sh"). Point 6's premise changed: D74 now reaches production over
5255b39, which already carries the `oauth-public` floor, so that release is not forward-only for that
reason; the rule itself stands, for the reason it gives first: how Cloudflare serves all this has been
seen only locally.)

**Decision.** `app/serve.json` is the specification of how the app's build is served; the gateway
serves by it and by nothing else.

1. **Who answers.** viz-gateway's version holds the build as its static assets, routed asset-first
   by exact path: `assets: { directory, html_handling: "none", not_found_handling: "none",
   run_worker_first: false }`, no binding. A path that is a file of the build (everything under
   `/assets/`, and `/favicon.svg`) is answered by Cloudflare without invoking the Worker, with the
   headers of a generated `_headers` file (`Cache-Control: public, max-age=31536000, immutable`
   and `nosniff` for assets, the content type set per extension from serve.json rather than left to
   the uploader). Every other path invokes the Worker, which routes exactly as before: the API first
   (`routeOf`), then the app's documents (the `documents` of serve.json: `/`, `/explore`, `/help`,
   `/settings`, …; GET and HEAD only), then the JSON 404 it always gave. So an unknown API path, a
   hashed asset this version does not hold, `/index.html`, `/explore/` and a POST to a page are all
   that 404, `no-store`, never the document. **The API has a part of the path space of its own**
   (`deploy/gateway/src/api-roots.json`: `/api/`, `/v1/`, `/loki/`, `/oauth/`, `/.well-known/`,
   `/mcp`, `/healthz`): the gateway routes nothing outside it and serves no document inside it,
   and the deploy reads the same file to refuse a serve.json whose asset prefix, files or
   documents lie inside it. "The API first" would otherwise hold for documents only: the asset
   layer answers a path that is a file before the Worker runs.
2. **The document is not an asset.** `index.html` is never uploaded. The Worker serves it from a
   variable, `VIZ_APP` (`{ v, build, etag, documents, headers, document }`, about 1.6 kB of the
   5 kB a variable holds), which `configure.mjs` writes from serve.json and the build. The asset
   directory then holds nothing but public files, so no path, however encoded, reaches anything
   else through the asset layer; the document always carries serve.json's document headers (the
   Content-Security-Policy, `no-cache`, `nosniff`, `X-Frame-Options`, the rest) because only the
   Worker can send it, and the Worker refuses to serve a `VIZ_APP` without a policy, with a
   cacheable document, or naming a path in the API's part of the path space. It adds an `ETag` (a
   hash of the document's bytes and of the headers it is sent with, so a release that only changes
   the policy is revalidated to a 200 with the new headers) and answers a matching `If-None-Match`
   with 304. A gateway without the variable (another harness, a version from before this) has no
   app and answers as it always did.
3. **A release carries its build, and the build is made where no secret is.** The build runs
   third-party code (npm install scripts, Vite and its plugins), so it is a step of its own:
   `deploy/app.mjs handover` exports the app's sources (what git tracks or does not ignore under
   `app/` and the directories `deploy/workers.json` says it needs, `design-system/` and
   `dashboard/src`, less what no build reads) to a directory outside the checkout,
   builds there with the app's own `npm run build`, reads the result by serve.json's rules
   (anything they do not cover is refused), and writes the build with a description: release,
   source hash, commit, how dependencies were installed, every file's SHA-256. In the deploy
   workflow that runs in a job that is given no secret and no environment; the job that holds the
   Cloudflare token receives the result as an artifact and runs none of it. `deploy/app.mjs build
   --from` there takes it as data: it hashes its own checkout's sources (git and SHA-256 of file
   bytes; no code of the app runs), refuses a build whose description is not of this release, of
   that source hash and of this serve.json, or whose files are not, one by one, what the
   description names, then stages the upload directory and writes the stamp. `configure.mjs`
   takes the build only if the stamp is of this release and target, the sources and serve.json
   are unchanged since, and the directory uploaded is the one stamped and what was stamped;
   `release.mjs` checks the same again, and that the generated config uploads exactly that
   directory with exactly those variables, before anything is uploaded (exit 3).
   **What "handed in" means for production**: a build is taken only with a stamp whose source
   hash is the hash of this checkout's sources at the release's commit, whether it was made by
   this tool in place (`export`) or handed over and verified (`handover`); a bare `dist/`
   (`prebuilt`), which nothing ties to the sources, is refused. Production, when the release is a
   commit, also demands that git can read the checkout (it fails closed where git cannot: no
   work tree, another owner), that the checkout is that commit with unchanged app sources, and
   that dependencies were installed from the lockfiles, not linked. A stage may go without the
   app only when configured `--without-app`, and its record says so. The release record names the
   build (hash, document hash, files, kept files, sources, how it came and was installed).
   The build hash covers the document, the files and serve.json's rules, so two releases that send
   different headers are two builds. Removing the credentials from the build's environment, which
   `deploy.sh` also does for a local deploy, is not this boundary and is not called one
   (`deploy/README.md`, "Who can read the Cloudflare token").
4. **A page opened before a deploy.** A version serves only its own assets (read). So each release
   also carries the hashed files of the previous `keep_builds` (3) builds that the new build no
   longer has: read from the serving version's `VIZ_APP_FILES` variable, fetched from the
   deployment itself, kept only if their SHA-256 is the recorded one, aged and dropped after three
   later builds, or `keep_days` (30) after they stopped being a current build's, whichever comes
   first (judged at each release). A file that cannot be had is dropped and named, never a
   failure; the operator can keep none in a release (`VIZ_APP_NO_CARRY`, the workflow's
   `app_drop_kept_files`), which is how a known-bad build's files stop being served. A build whose
   own file list does not fit the variable (about 50 files) names none, and says so loudly: the
   next release can keep nothing of it. What the gateway cannot do, and what the app must then do,
   is in `deploy/README.md`, "Update in place" and "Needed changes in app/".
5. **Rollback (D69 unchanged).** A version's assets and variables come back with it, so a rollback
   of viz-gateway restores the app that version served, or none. No check is added or removed: the
   gateway writes no recorded format and has no schema or floor. `release.mjs rollback` says which
   build, or none, the restored gateway serves; a rollback of viz-gateway alone to fb77292's
   version (no assets, no variable) is allowed and leaves every page and asset path the JSON 404
   until a release with the app serves again, the API untouched. The app is a caller of the API in
   the last Worker promoted and the first rolled back, as D69's order wants.
6. **A stage goes before the first production release with the app, or the owner says why not.**
   How Cloudflare serves all this was seen in local workerd and read in documentation, and the
   first production release with the app is forward-only (D69's `oauth-public` floor), so a failed
   app check there rolls nothing back. `release.mjs`, for production, when the viz-gateway serving
   now has no app, refuses the release before anything is uploaded unless
   `deploy/records/app-stage-evidence.json` holds a complete entry (a stage's release, its passed
   smoke test with the app checked, five by-hand checks each passed with a note, who vouches) for
   this release's serving fingerprint: a hash over the gateway's source, the asset configuration,
   the generated `_headers`, the document's headers and wrangler's version. The owner may override
   with a reason, which is logged and recorded in the release. The entry is a person's committed
   statement bound to the code by a hash; the tool cannot prove the stage existed. What makes it
   more than a sentence is that the default is now a refusal.

**Alternatives.**

(a) *Static Assets with the Worker first on every path* (`run_worker_first: true`, the Worker
fetching each file through the binding). Exact control of every answer, and the simplest to
reason about. Rejected on cost and on the critical path: every asset of a first load is a billed
Worker request plus a binding call (7 files today; modelled at list price, $0.30 per million
requests past the 10 million included, up to $2.10 per million first loads against $0 for (b′)),
and each waits for a Worker invocation. Would be taken if the asset layer's answers ever differ
from serve.json in a way `_headers` cannot fix.

(b) *The Worker first except under the asset prefix* (`run_worker_first: ["/*", "!/assets/*"]`,
the document fetched through the binding). The same cost as the decision. **Rejected on an
observation**: a request that matches a negative pattern goes to the asset layer whether or not
the file exists, and a missing file is then answered by Cloudflare, not by the Worker, as an
empty 404 **with the `_headers` rules of the path attached**: `Cache-Control: public,
max-age=31536000, immutable` on a 404 (observed locally, 2026-11-26; the documentation says such
paths "follow the default asset-first routing behavior", which reads as if the Worker were
invoked). A browser that asked a not yet updated location for a new build's chunk, or an old
page asking for an old chunk, would keep that 404 for a year. It also needs `index.html` among
the assets, where a path that normalises to it is served without its policy unless the Worker is
first there too.

(c) *Assets first with `not_found_handling: "single-page-application"` and `_headers`.* The
cheapest: documents are free too. Rejected: every unknown path a browser navigates to, API paths
included, gets `index.html` with 200 (read: navigation requests are served the fallback without
invoking the Worker), which is exactly what must not happen; serve.json lists four documents, not
"anything". A variant with one HTML file per document and no fallback keeps the JSON 404 but
answers `/explore/` and `/index.html` with redirects and a POST with 405, and leaves the policy to
a file format with a line limit; it saves one Worker request per navigation ($0.30 per million,
modelled), against a page load that then makes several API requests through the same Worker.

(d) *A separate `viz-app` Worker* on the same hostname. Two Workers on one custom domain need
routes by path, a second release unit and a second rollback target, and the API-before-app
precedence would live in route patterns instead of one function with tests. Nothing is gained:
static assets are free on either Worker.

(e) *Every file embedded in the script.* No asset layer at all, but 1.1 MB of script (measured:
today's build), every asset a billed request, and the script re-parsed for it. Only the document
is embedded, as data in a variable.

(f) *The hashed files in KV or R2, shared by all versions.* Would make every version able to
serve every build's files, which is the one thing Static Assets cannot do (4, and the seconds of
propagation). Rejected for now: a store to fill before each promotion and to empty some day, a
read on a path that is free today, and the six-connection and R2 latency rules to respect; kept
as what would replace point 4.

(g) *Where the build runs* (review, M-1). *In the deploy job, with the credentials removed from
the build's environment*: what was first built. Rejected: a process of the same user reads an
ancestor's environment (reproduced by the review with a dummy value) and can rewrite files a later
step runs; the variable's absence is not isolation. *The `app` job of the checks hands over its
build*: the job is a matrix entry that builds in place, for tests; a release build wants the
export and its description, and a job that is nothing else. *The deploy job rebuilds inside a
sandbox* (a container without network or mounts): more machinery than a second job, and still on
the runner that holds the token. Chosen: a job with no secret, its output verified as data. What
that does not buy: the app's locked dependencies still decide what the page is, and the deploy
tooling's own locked dependencies still run beside the token (installed without install scripts,
in a step without secrets).

(h) *What makes a stage precede production* (review, M-2). *A sentence in the README*: what there
was; enforced by nothing. *The workflow deploys a stage itself before production*: every release
would create, check and delete seven Workers, a bucket and queues, for a rule that matters once;
and the five by-hand checks are not automatable. *Evidence required at every change of the serving
fingerprint*: honest, but every new API route in the gateway would need a stage, and the override
would become routine, which is theatre. Chosen: the first release only, a committed entry bound to
the fingerprint, an override that leaves a record.

**Why.** The two requirements, minimum cost and "an unknown API path stays a JSON 404", are both
met by letting Cloudflare answer only what cannot be anything else: an exact path of a file of
the build. Everything that needs a decision reaches the code that has the tests. Keeping the
document out of the asset directory removes the class of path tricks instead of enumerating them,
and makes the policy a property of the only code that can send the page. The build is tied to the
release by hashes checked where the upload happens, because a generated directory outlives the
run that made it and a stale one would otherwise be released silently.

**Cost of it** (modelled at Cloudflare's list prices, read 2026-11-26; not measured on
Cloudflare). Asset requests: $0 ("Requests to static assets are free and unlimited"; unless
Workers Caching is enabled for the Worker, which bills cached asset responses as requests: it is
not). Documents: one Worker request per navigation or reload, $0.30 per million past the included
10 million, and well under a millisecond of CPU (a set lookup and a response from memory; not
measured). Storage of assets: $0. The release: one more `npm ci` and build per deploy (measured
here: 4.8 s for the export build with a warm npm cache, on the shared machine at load 1 to 2;
on a GitHub runner not measured, modelled 30 to 90 s with a cold cache), and up to
`keep_builds` builds' changed files fetched from the deployment (a few requests). The experiment
that settles the request counts: N loads of the app on a stage, then Workers requests and asset
requests of `viz-<stage>-gateway` read from Cloudflare's analytics API for that window.

**Would change if.** The document outgrows a variable (`configure` refuses at 4,500 bytes: then a
text module bundled into the script at configure time, or the binding with the Worker first on
the document's own path only). Cloudflare's asset layer is seen, on a stage, to answer anything
differently from the local run (a content type, a method, a normalised path): then (a) for the
affected paths. Version skew at promotion or a page older than three builds shows in real use
(broken chunk loads in the app's error reports): then (f), or a release in two promotions (files
first, document second) as Cloudflare's guide describes. The app gains a login flow or
per-tenant pages: the document stops being one static file and the Worker serves it from code.
A second front end appears: then (d) per front end. `app/serve.json` gains a rule: `deploy/lib/app.mjs`
refuses it until the gateway serves by it.
The build grows past what `VIZ_APP_FILES` names (4,500 bytes: about 50 files; 7 today; one chunk
per route would pass it): the deploy then says loudly that the next release keeps nothing of the
build, and the list must move out of a variable (a manifest file among the assets that the deploy
reads back, or (f)).
An app release fixes a security defect: a gateway rollback restores the older app with no "not
below build X" check, which is right until then; that release would add a floor for the build,
as D69 has for formats, and the kept files of the defective build would be dropped with
`app_drop_kept_files`.
The stage rule (6): a change to the asset configuration or to how the document is served proves
risky after the first release (a smoke test fails in production on such a change): then evidence
is required whenever the serving fingerprint differs from the serving version's, which needs the
fingerprint recorded in `VIZ_APP_FILES`. The override is used without a reason that holds: then
the rule is theatre and should be replaced by the workflow deploying a stage itself. GitHub
offers the build job's output with provenance the deploy job can verify (artifact attestations):
then the handover's description becomes a signed statement instead of a self-description.

## D75. viz.bitcru.sh is the address; vis.bitcru.sh stays on the gateway for a transition, serving the data paths as before with deprecation headers and answering everything else with a 308 to viz; OAuth has one issuer, viz

(Written 2026-11-28. Decided by the lead on the owner's word, "viz pls": the product is served at
`viz.bitcru.sh` instead of `vis.bitcru.sh`. The entries that name `vis.bitcru.sh` (D44, D53, D69,
D70 and the reviews of them) describe what was decided and measured then, and are left as they are.)

(Amended 2026-12-10 by D102: on vis, `/mcp` and its protected resource metadata are now served, not
redirected, and name the resource `https://vis.bitcru.sh/mcp`, for which control also issues tokens,
under the one issuer viz. Points 2 and 3 below, and the paragraph on OAuth clients configured with the
vis URL, describe the release before that.)

**Decision.**
1. **viz.bitcru.sh is canonical.** `deploy/workers.json` `domain` is `viz.bitcru.sh`: viz-gateway's
   first Workers Custom Domain, and `https://viz.bitcru.sh` is `PUBLIC_URL` of viz-control (the OAuth
   issuer and its endpoints), of viz-mcp (the resource, `https://viz.bitcru.sh/mcp`) and of the
   gateway, and `APP_URL` of viz-mcp (its deep links). `configure.mjs` sets `PUBLIC_URL` and `APP_URL`
   wherever a component declares them, from the deployment's one origin, never from a component.
   Every link the system builds uses it: OpenAPI `servers` (control, ruler), problem `type` URIs
   (control, mcp), mcp's links, the components' defaults.
2. **vis.bitcru.sh stays attached to viz-gateway** as a second custom domain
   (`domain_aliases`, with the date it was deprecated, 2026-11-28T00:00:00Z), and the gateway decides
   by host (`deploy/gateway/src/index.ts`; configure gives it `PUBLIC_URL` and `VIZ_HOST_ALIASES`):
   - the **data paths**, ingest (`/api/v1/write`, `/api/v1/push`, `/v1/metrics`, `/v1/traces`,
     `/v1/logs`, `/loki/api/v1/push`), the Prometheus, Tempo and Loki reads, and the ruler's
     Prometheus reads (`/api/v1/rules`, `/api/v1/alerts`, which a Grafana Prometheus data source asks
     of the URL it queries), are served on vis exactly as on viz, with no redirect, and every answer
     carries `Deprecation: @1795824000` (RFC 9745 §2.1: a Structured Field Date, the time vis was
     deprecated; no `Sunset`, since no end date is set) and `Link: <https://viz.bitcru.sh<path>>;
     rel="successor-version"` (the path without its query);
   - **everything else** on vis, OAuth and its metadata, `/mcp` and the agent API, control,
     monitors, `/api/v1/bootstrap`, `/healthz` and any other path, is a **308** to the same path and
     query on viz, with `Cache-Control: no-store`. `/healthz` is redirected because it is no sender's
     path: an uptime probe follows a GET redirect, the smoke test checks viz directly, and keeping
     vis to the data paths makes the traffic left there exactly the senders still to move.
   - a host that is neither (a test, a stage's workers.dev URL) is served as canonical: production
     routes only its custom domains to the gateway (no workers.dev, no preview URLs), and what names
     the issuer is `PUBLIC_URL`, not the Host. Aliases configured but unreadable: a host that may be
     an alias gets 500, not a guess.
3. **One issuer.** OAuth is answered on viz only. Control issues tokens for
   `https://viz.bitcru.sh/mcp` only, and now also refuses, with `invalid_grant`, to refresh a grant
   or exchange a code approved for another resource (`control/src/ops-oauth.ts`), so a client
   approved under vis authorizes again instead of refreshing into tokens the resource refuses.
4. **The tooling holds both hostnames and touches no other.** `configure.mjs` gives the gateway, and
   only it, one `routes` list, viz first, then vis: wrangler replaces a Worker's whole set of custom
   domains with the list it deploys (`override_scope: true`) and, run without a terminal, takes over
   another Worker's hostname or an existing DNS record (`override_existing_origin`,
   `override_existing_dns_record`; wrangler 4.164.0's `publishCustomDomains`, read here). So before
   anything is uploaded `release.mjs` reads the account's custom domains (`GET /workers/domains`) and
   refuses a release whose gateway config would detach a hostname the gateway holds, take one that
   another Worker holds, or differs from the manifest's hostnames (`lib/domains.mjs`). Rollback
   restores versions only and never applies triggers, so it changes no hostname.
5. **Stages** are on workers.dev only, as before; their `PUBLIC_URL` and `APP_URL` are now their
   gateway's workers.dev URL (finding S13-1: a stage advertised production's issuer). The account's
   workers.dev subdomain is read from the API at configure time (as `smoke.mjs` reads it) and is
   never written into the repository.
6. **The transition ends only on the owner's word.** Removing vis is a change of its own: the entry
   leaves `domain_aliases`, and `lib/domains.mjs` is changed to allow that one detachment.

**What it means for those who use viz.**
- **Data senders and data sources on vis keep working**, unchanged, with the two headers telling
  them where to go. API keys are not bound to a host: the same keys work on viz.
- **A script that calls control, monitors or the agent API on vis gets a 308.** Most HTTP clients
  drop `Authorization` when a redirect changes host (Go's `net/http`, curl `-L`, the Fetch
  standard; training knowledge), so it then gets 401 from viz: it must change its base URL.
- **OAuth clients registered against vis must reconnect.** Read from the code and its tests
  (`control/test/moved.test.ts`): their client id still verifies at viz's `/oauth/authorize`
  (a signed registration names no issuer, and `OAUTH_CLIENT_KEY` is kept), but a request naming
  `resource=https://vis.bitcru.sh/mcp` is `invalid_target`; an access token issued under vis is
  `inactive`, reason `audience`, at viz's `/mcp` (401 `invalid_token`, "The access token was issued
  for another resource"); its refresh token is `invalid_grant` (nothing spent); a code approved before
  the switch is `invalid_grant` at exchange. A client configured with `https://vis.bitcru.sh/mcp` is
  redirected there, and its discovery cannot succeed: the metadata it is sent to names viz as
  resource and issuer, which RFC 9728 §3.3 and RFC 8414 §3.3 tell it to reject. It must be
  configured with `https://viz.bitcru.sh/mcp`. Old grants stay listed, inert, until they expire
  (30 days) or an admin revokes them.
- **Problem `type` URIs** now begin `https://viz.bitcru.sh/problems/`; `code` is unchanged and is
  what to match.
- A tenant's notifier `external_url` is the tenant's own value and is not rewritten.
- **During the first deploy**, viz-control and viz-mcp are promoted before the gateway attaches
  viz.bitcru.sh, so for a few minutes the issuer is viz while viz may not answer yet: an OAuth
  connection started then fails and can be retried; the data paths are not affected.
- **A rollback across this release** (to 375e9ba or earlier) leaves both hostnames attached and
  restores code that serves everything on both with issuer vis: clients connected under viz must
  reconnect again. It is not forward-only (nothing stored changes).

**Alternatives.** (a) Move at once and detach vis: every sender breaks at the same moment. (b) 308
everything on vis, the data paths too: Prometheus remote write and other senders are not known to
follow a redirect on POST, and those that do drop `Authorization` on a change of host; both fail.
(c) Serve everything on vis, with two issuers (a `PUBLIC_URL` per host): tokens for two resources,
the mix-up attacks RFC 9207 exists for, and control built for one issuer (D44). (d) Serve everything
on vis with viz as issuer: metadata fetched at vis naming viz is rejected by a client that follows
RFC 8414 §3.3, and OAuth would look served under two hosts. (e) 301 or 302: clients may turn POST
into GET; 307 says the move is temporary. (f) A zone redirect rule in front of the Worker: zone
configuration outside the repository's tooling, and it does not know which paths are data. (g) Keep
old tokens working by accepting both resources at `/mcp` for the transition: two audiences with no
end, against "control accepts only the new one". (h) Refuse an unknown host (421): no protection
gained, since only the custom domains reach the gateway, and stages and tests would need special
cases.

**Why.** Data senders are configured once and break silently; they are the ones that cannot be
moved quickly, so they keep vis. Everything else is used by people and by agents that can be told,
and one issuer is what OAuth requires to be safe. The tooling is the only thing that attaches
hostnames, so it is where detaching vis by accident, or touching another hostname, is made
impossible.

**Would change if.** The owner says vis can go, or traffic to vis is zero for N days (the owner
picks N; 14 is suggested), measured from Cloudflare's analytics for the host (the zone's HTTP
requests filtered on `vis.bitcru.sh`), not estimated: then the separate change that removes it. A
sender is found that cannot keep working on vis (then that path too is served there); a client is
found that cannot reconnect (then (g), bounded in time).

**The web app on vis.bitcru.sh** (added 2026-11-28, when D74, written on the development branch,
and this decision were assembled into one release; `deploy/README.md`, "The app on vis.bitcru.sh").
The app is served on viz only. Its page calls the API on its own origin, with the key it holds per
origin, and on vis every call that is not a data path would itself be a 308 that drops
`Authorization`: a page on vis could not work, and one issuer wants one origin. So on vis:
- **documents** (GET and HEAD of the paths `app/serve.json` lists, with any query) are not data
  paths, and get point 2's 308 to the same path and query on viz, `no-store`; never the page, never a
  304 to a revalidation, no policy. A browser that opens vis lands on viz;
- **a path of the app that reaches the Worker** but is no file of the version (a missing hashed
  asset, `/index.html`, `/explore/`) gets the same 308, and is the JSON 404 on viz;
- **a file of the version** (`/assets/<hashed>`, `/favicon.svg`) is answered by Cloudflare's asset
  layer before the Worker runs, as on viz, 200 with its headers. D74 routes asset-first by exact path
  (`run_worker_first: false`), and the asset layer knows no host: `run_worker_first` takes path
  patterns only (read: Cloudflare's documentation; observed in local workerd with `Host:
  vis.bitcru.sh`, `deploy/test/app-serve.test.mjs`). **Accepted, the one exception to point 2**: the
  files are public, content-hashed and free to serve; no page on vis asks for them (its documents
  redirect, and the page's references are relative); and a request for one still shows in vis's
  traffic, so the end of the transition is judged as before.
- Aliases configured but unreadable: a document on a host that may be an alias is the 500 of point 2,
  never the page.

Alternatives weighed for this. (i) `run_worker_first: true`, so the Worker redirects the files too
(D74 (a)): every asset of every page load on viz a billed Worker request and an invocation on the
critical path, to redirect requests no page makes. (ii) A zone redirect rule for
`vis.bitcru.sh/assets/*`: zone configuration outside the repository's tooling, as (f). (iii) Serve
the app on vis too: two origins, a key per origin, and the page's own API calls answered with 308s.
Would change if: vis's analytics show requests under `/assets/` (then (ii), or the transition's end);
`run_worker_first` gains a host condition (then the files redirect too). A stage cannot show any of
this (it has no custom domain): `deploy/smoke.mjs` checks the documents and a missing asset on vis
after every production deploy.

## D76. The chart takes a series' values in either of two forms: an array with null for a gap, or a Float64Array with NaN for one

**Decision** (2026-11-28, the lead's decision on the app-v9 review's B1; amended 2026-12-24 with D118b, when
an infinite value stopped being a gap; built in `design-system/src/chart.js`). `spec.series[k].values` is
either the first form, an array of numbers in which `null` is a gap, or a `Float64Array` in which NaN is
one. An infinite value is a value in both: it is not drawn, and the figures say it. A NaN that a query
answered cannot be told from a gap in a `Float64Array`, so the last value, the one the legend shows, can be
given beside it (`last: NaN`). The chart reads a series' window once on entry (`windowOf`): a typed series
with nothing but numbers in the window is held as a view of the caller's array, with no copy; any other
becomes an array with `null` for each step that is not drawn, the first form. Everything after that point
reads one form, so the picture, the legend, the readout and the text form are the same for the same values
in either form (`tools/test/chart-figures.test.mjs`; over 600 random results,
`design-system/reviews/chart-speed/model-equivalence.test.mjs`; in the browser,
`design-system/reviews/chart-speed/tools/identity.cjs`). The chart never writes to what it is given. The
first form stays: the system's own preview and fixture use it. The app passes its results' own arrays from
every view and copies none, because the chart takes the unit they came in (D118b).

**Alternatives.** (a) Arrays only, as before: the app copied every value of a result into a new array
before the chart copied its window again, 144,000 values twice at 200 series, after the last byte of
the answer (about 14 ms of the 100 ms budget at 4x CPU, and young-generation collection after it).
(b) Typed arrays only: every caller and the system's own demos and fixture would change at once, for no
gain where results are small. (c) Typed arrays with every test for a gap in the chart made to accept
NaN (about a dozen places): no copy even with gaps, but every one of those places is a new way for the
two forms to draw differently, and a result with gaps is the uncommon case.

**Why.** The budget ("Receives a result: paint it … 100 ms after it arrives") is spent after the last
byte, and the copy did nothing a person sees. Converting at one place, on entry, keeps one form inside
the chart, so identity between the forms is a property of one function.

**Would change if** results with gaps become common at many series (then (c), with the identity check
extended to gaps), or the chart moves its drawing to a worker or a canvas (then the form it is handed
is decided there).

## D77. A 429 stores nothing: a request of more than one batch reserves room on every shard it routes to before it appends; a body refused with 429 is refused before it is decoded while its shards would still refuse it

**Changed by D116** (2026-12-24). A full buffer is answered 503, not 429; only a tenant's own rate is
a 429. What this decision promises holds for the words and not for the status: an answer that says
`nothing was stored` stored nothing, and a refusal after a stored part does not say so. Where the
text below says 429 for a full buffer, read that. Refusing a known body before decoding it (point 3)
is unchanged.

**Decision.** (Added 2026-11-28, from S10's two findings: `spikes/s10-signals-trial/README.md`,
"A request refused at the end can be partly stored" and "A 429 costs edge a full decode", measured
on Cloudflare.)

1. **Admission before append.** `edge` builds a request's batches and their fingerprints, and when
   there is more than one batch it calls `Shard.reserve({ tenant, epoch, batches: [{ fingerprint,
   bytes }] })` on every shard the request routes to, all at once. A shard answers as its append
   would for epoch, size, registration (D61), load (D37) and room (the tenant's cap and the shard's
   fair share), for the batches together; batches it already holds or has waiting count as
   duplicates and need no room. If it admits them it holds their bytes in memory under a token,
   counted against the tenant's cap and the shard's budget and fair share (the sum of the
   batches) and against the in-flight limits as **one append of its largest batch** (its batches
   are appended one at a time; revised after the review, below), until each batch is appended
   with the token (`AppendRequest.reservation`), the token is released, an append under it is
   refused or fails, or `reservationTtlMs` (5 s) passes since its last use. Only when every shard
   granted does `edge` append, with the tokens; an append whose grant names it is not refused for
   room or load. Any refusal at reserve appends nothing, and the other grants are released; a
   slot that stops before its last batch releases its grant. A request of one batch is appended
   directly, as before: one append is all or nothing.
2. **429 means nothing stored.** `edge` tracks whether any batch of the request was newly stored
   (an `ok` that is not a duplicate, or an append whose fate is unknown). A full buffer after that,
   from any attempt (re-route, re-split, the active-series rounds), is answered **503** with the
   shard's `Retry-After`, never 429 (`contracts/BATCH.md`, "What a refusal stored").
3. **Refuse a known refusal before decoding.** In each isolate, a tenant refused 429 for a signal
   is "suspect" for 60 s; while it is, each of its bodies is hashed (SHA-256 of the wire bytes, with
   path, content type and encoding). A suspect body refused 429 is remembered with its plan (shard
   pool and epoch, and per shard the batches' fingerprints and sizes) for 5 minutes. When it comes
   back: before its `Retry-After` has passed, 429 at once with what is left of it; after, the shards
   are asked with `reserve(..., hold: false)` (nothing held) whether they would admit exactly
   those batches now: if any would refuse for room, 429 with its `Retry-After`, else decode and
   append as any request. A different pool map, an error or an unknown answer: decode. An early
   refusal keeps the tenant suspect. A sender that retries inside its `Retry-After` is refused at
   once; that is the shard's own answer, never longer.

**Revised after the review** (2026-11-28, `design/reviews/d77-ingest-reservations.md`; this
replaces the first text of point 1, which counted every granted batch and their bytes against the
in-flight limits).
- **M-1, load.** Counting a grant as all its batches and their sum held a request's whole one-shard
  total against D37's limits (64 appends, 16 MiB pending) for its whole sequence: a request of more
  than 64 batches or 16 MiB to one shard was refused 503 for ever (reproduced at default limits), and
  two ~8.5 MiB requests could no longer share a shard. D37's limits bound what an acknowledgement
  waits behind, and a grant's batches arrive one at a time and hold no payload until they do. So a
  live grant counts as one append in flight and its largest batch's bytes; room (cap, budget, fair
  share, ceiling) keeps the sum, because room is what the batches will hold once stored. While one
  of a grant's batches waits in the group it counts there too, so a request counts for at most two
  appends at a time: conservative, and simpler than tracking which grants have a batch in flight.
  Alternatives: (i) not count grants in load at all: granted appends skip the load check, so any
  number of grants could put any number of appends in flight at once; (ii) count exactly (a grant's
  slot only while none of its batches is in the group): one more counter kept in step with the group's
  settle path, to save at most one slot per large request; (iii) cap the batches a request may send to
  one shard: refuses valid requests; (iv) count `min(batches, maxInFlight)`: still lets one large
  request shut out another. Would change if edge appended a grant's batches concurrently (then a grant
  counts its concurrency), or if the double count is seen to refuse requests under load (then (ii)).
- **M-2, no grant outlives its request.** Both ends: the shard drops what is left of a grant when an
  append under it is refused (anything but `ok`) or throws, which needs no caller to cooperate; and
  `edge` releases a slot's grant when the slot stops before its last batch, which also covers a thrown
  call the shard never saw and a status this release does not know. A grant left behind costs its
  room and an in-flight slot for 5 s, and a tenant at its series limit would otherwise leave one per
  refused request.
- **m-1, m-2, m-3, n-1.** At `reserve`, a tenant holding nothing, or whose first batch fits its share,
  is admitted whole (bounded by its cap and the hard ceiling): what appending batch by batch gave its
  first batch before D77, without which a request larger than its share is never admitted while
  others keep the shard over budget. Every tenant holding anything here (buffered, in the group or
  granted) is a sharer. A grant's expiry is extended on each use, so a long sequence on a slow shard
  keeps it. A probe of a tenant the shard does not know creates no stream.

**Alternatives.** (a) As built before: append to every shard at once and answer 429 when any
refuses. (b) Two-phase append: `prepare` stores the batch rows invisible to tail reads, seals and
flush, `commit` makes them visible, an abandoned prepare is deleted by the shard's alarm. (c) Route
all of a request's items for one signal to one shard. (d) Keep partial storage but hide it until
the request is acknowledged (a variant of (b)). (e) A stateless check before the appends ("would you
take N bytes?") without holding anything. (f) Compensate: after a refusal, delete what the other
shards appended. (g) For defect 2, a per-(tenant, shard) "full until T" cache refusing every
request of the tenant before decoding, sized by nothing. (h) For defect 2, hash every body, not
only those of suspect tenants.

**Why.** Judged on AGENTS.md's Durable Object rules, the acknowledgement path, rows written and the
failure cases, against what fingerprints already guarantee (a full retry stores each batch once,
and readers de-duplicate the rest: BATCH.md "Fingerprint and idempotency").
- (a) is the defect: under S10's load the half that fitted stayed stored behind a 429.
- (b) writes every batch row twice (insert, then the commit's update: rows written are the shard's
  main billed unit), adds a round trip with the payload on it, and changes tail reads, seal,
  flush's segment reads, `load()`'s byte accounting and the alarm. And it is still not atomic
  across shards without a durable coordinator: if `edge` dies between the commits, one shard has
  committed and the other has a prepare that expires; the sender sees a failure, which is exactly
  the 5xx case (2) already covers. What (b) adds over (1) is closing the eviction window between
  reserve and append, at twice the rows and far more code.
- (c) breaks routing by sender (D57: one sender's metrics, spans and logs take the same slot; the
  active-series share is per shard, D21), puts a whole request's bytes on one shard's cap, and
  does not cover one shard refusing the second of its own batches (measured here: the single-shard
  test, below).
- (d) is (b) with a different visibility rule and the same costs.
- (e) leaves the race that matters under load: S10's four clients, concurrent, all see room, all
  append, and the last ones are refused after their other half was stored. (1) holds the room.
- (f) can delete acknowledged data: two requests carrying the same batch (a retry racing its
  original) share one row by fingerprint; if one is acknowledged and the other compensated, the
  acknowledged row goes. Never acceptable ("nothing is acknowledged and then dropped").
- (g) refuses requests that would be accepted (a sender whose own slot has room is refused because
  a neighbour's slot is full, for as long as the neighbour keeps it full), and a single sender that
  honours `Retry-After` comes back exactly when the entry expires, so it buys nothing for it.
  (3) refuses only the bytes a shard refused, and after the `Retry-After` only on a fresh answer.
- (h) costs a hash on every accepted request for nothing; (3) hashes only while the tenant is being
  refused.

What remains, said plainly. A grant is memory only (as the open group and the in-flight count are,
D37): a shard evicted or restarted between `reserve` and `append` forgets it, the append is then
admitted as one without a token, and if that refuses after another shard stored its part the answer
is 503 (partial storage, retry-safe). The same holds while a shard of a release before D77 is still
running during a deploy (no `reserve`: `edge` appends as before, and the 503 rule still applies), and
for a metered append refused because the tenant's series window is unreadable (`reserve` does not
look at series). A sender that gives up after a 503 may leave part of its request stored; after a
429 it leaves none. A grant whose request never appends (an `edge` that died) holds its room for at
most 5 s, which can refuse other requests of the tenant meanwhile. Refusing before decoding is per
isolate: a retry that reaches another isolate is decoded there once.

**Cost.** Rows written: none added (grants are memory; measured here, below). Round trips: one more
per shard, in parallel, on the acknowledgement path of requests of more than one batch, plus one on
the refusal path to release (at reserve, or by a slot that stopped early); none for one-batch
requests. Memory: per grant a map of fingerprints;
per isolate at most 1,000 remembered plans (about 1 KB each) and 10,000 suspect tenants.
**Measured here** (local workerd, `spikes/s15-ingest-atomic/README.md`): rows written per accepted
8,200-span request 24 before and after, per refused one 10 before (its stored half) and 0 after;
CPU per refused retry of the same body under a full buffer 189.6 ms before, 9.0 ms after (17.0 ms
after its `Retry-After`, the probe), a new body about the same either way (it is decoded);
acknowledgement of a multi-batch request p50 51.6 → 55.4 ms, p90 69.8 → 73.7 ms (the reserve round
trip), of a one-batch request unchanged (10.2 → 10.1 ms). **Not measured on Cloudflare** (the stage
run is planned there, not done): the round trip's cost in a colo (modelled: a few to tens of ms
against S10's 723 ms median for 8,200 spans), and the share of retries that reach the isolate that
refused them, which is all that (3) can save.

**Would change if.** Evictions between `reserve` and `append` are seen to cause 503s often enough
to matter (then persist grants, one row each, or (b)); the extra round trip shows in acknowledgement
latency on Cloudflare (then skip reserving when the last answers left ample room, accepting the
race, or carry the first batch on the reserve call); senders are seen to retry refused requests
with different bytes (then (3) buys nothing and a per-shard room hint would be needed); or a
coordinator with durable decisions appears on the write path for another reason (then real atomic
commit across shards).

## D78. The web app's first release lists Explore, Help and Settings; dashboards and monitors are built, served and unlisted until their re-review passes (listed 2026-12-05)

**Rewritten 2026-12-05, as its "would change if" asked: dashboards and monitors are listed.** The
fifth design re-review (`design-system/reviews/app-v9/rereview-r5.md`) approved monitors and
approved dashboards with changes on one major, D-M4 ("listed in the navigation once its fix is
agreed and made, no further review needed"); D-M4 is fixed (D80's amended colour-map row). The pull
request that lists them adds `'dashboards', 'monitors'` to `RELEASED_VIEWS`, and nothing in the
gateway, `serve.json`, `_headers` or the document's headers changes, so the serving fingerprint the
stage vouched for holds (recomputed on that branch: `90565874…`). The rest of this entry is the
decision as it was made on 2026-11-28.

**Decision** (2026-11-28, the owner's: "Merge the UI with Explore, Help and Settings live at
viz.bitcru.sh today, the speed misses recorded as known issues; dashboards and monitors stay hidden
from the nav until their fixes pass re-review, then follow in a second PR"). One list in the app,
`app/src/shell/released.ts` (`RELEASED_VIEWS`), says which views a person is offered: the shell's
navigation, the command palette's "Go to" commands and Help's sections name those and no others.
It holds Explore, Help and Settings. Dashboards and monitors keep their routes, their documents in
`app/serve.json` and their tests; they open at `/dashboards` and `/monitors` and nothing in the app
links to them. The pull request that releases them adds them to the list. The speed rows that are
not met are recorded in `app/README.md`, "Released in this version", with their figures and sources.
This merge is made on the owner's decision, not on an approving design review (AGENTS.md, "Design
changes", 5 and 7): the round 3 re-review rejected Explore on one speed row and rejected dashboards
and monitors (`design-system/reviews/app-v9/rereview.md`).

**Alternatives.** (a) Wait for every view to pass re-review and merge all at once: nothing of the
interface is served meanwhile, and Explore, which a reviewer found at approve level apart from one
row 2 to 5 ms over, waits on two views with blockers of their own. (b) Remove dashboards and
monitors from the build, or their documents from `serve.json`: their tests would stop running on the
tree that merges, a reload at their address would be the JSON 404, and bringing them back would
touch the build, `serve.json` and the gateway's document list, which this release keeps as the
stage served them. (c) A flag read at run time (a variable on the
gateway, a query parameter): a second way to show unreviewed views to people, and a gateway change.

**Why.** One list, read by the three places that name views, makes the follow-up a one-line change,
keeps every suite of the unlisted views running against their addresses, and changes nothing in the
gateway, `_headers`, the document's headers or `serve.json`.

**Would change if** the dashboards and monitors fixes pass re-review (then both are added to the
list, and this entry is rewritten to say so), or a person is found relying on an unlisted view's
address before then (then the unlisted views say on screen that they are not released yet).

## D79. The web app's own choices: the design system's reference chart, the key in `sessionStorage`, inline styles allowed by the policy, the device's time zone, a zoom that stays inside the result, documents at exact paths

Entered 2026-11-28 from `app/README.md`, where the app's builders recorded them while `design/` was
not theirs to edit (the automated review of pull request #12 asked for them here). Each was a choice
between real alternatives; the text is theirs, unchanged in substance.

1. **The app's chart is the design system's reference chart, not a chart of its own.**
   Alternatives: keep uPlot (canvas) and implement the Chart rules on it; write an SVG chart
   in the app from the rules' pure functions. Why: the rules (colour map, Other, D73, labels,
   readout, reserved height, text form) are 500 lines that the system tests as properties and
   audits as rendered; a second implementation is a second set of findings, and the first
   review's chart findings (M1, M2, M4, M5, M7) were all of that kind. Cost: the slower first
   paint of a result ("Speed"). The app loads it as a module with a zone, callbacks and an end of
   its own (D118a). Would change if the chart must draw what the reference does not (stacked
   charts, heatmaps), or if a typed step's 11,000 points a series prove too slow in SVG.
2. **The key is kept in `sessionStorage`**, with the identity the API gave it. Alternatives:
   memory only (a reload signs out, and a reload is how a link is opened); `localStorage`
   (survives the tab; the app before did this). Why: a link and a reload are Explore's main
   path, and a tab is the smallest lifetime that keeps them. Would change when control's
   `identify` gains its second branch (a person signing in): then a session cookie the page
   cannot read.
3. **The content security policy allows inline styles.** Alternatives: a nonce (the document
   would have to be rewritten per request and could not be revalidated to a 304); the editor
   in a shadow root, where CodeMirror uses constructed stylesheets, plus a chart that sets
   widths through the CSSOM. Why: scripts are what the policy is for, and they are strict.
   Would change if either dependency stops writing inline styles.
4. **Times are shown in the device's zone**, which the chart is told (D118a).
   Alternative: UTC everywhere, stated. Would change if the lead prefers UTC for an
   operations tool.
5. **A zoom on the chart stays inside the result**, as the Chart rules say, and a separate
   control asks the API for that range. Before, a drag asked the API at once. Would change if
   people expect the drag to refetch (the evidence: how often "Query the chart's range" is
   pressed right after a zoom).
6. **The gateway serves the document at a fixed list of paths**, not for every unknown path.
   Why: the gateway's JSON 404 for an unknown API path is part of the API's behaviour, and a
   mistyped API path must not answer 200 with HTML.

## D80. The dashboards and monitors views' choices (built and unlisted, D78)

Entered 2026-11-28 from `app/README.md`, as D79. They hold for the views as served unlisted, and are
re-examined in their re-review. **Amended 2026-12-05** by the row on the dashboard's colour map
(the last row of "Dashboards, read-only"), after the fourth and fifth design re-reviews
(`design-system/reviews/app-v9/rereview-r4.md`, D-M3; `rereview-r5.md`, D-M4); D86 and D87 are the
two other choices of those rounds. With the fifth re-review (dashboards approved with changes,
monitors approved) and D-M4's fix, the views are listed (D78, rewritten).

**Dashboards, read-only.**

| Decision | Alternatives | Why | Would change if |
|---|---|---|---|
| A dashboard's address is `/dashboards?id=<id>` | `/dashboards/<id>` | The gateway serves only the exact document paths of `serve.json`; a path per dashboard would need a pattern there and in `deploy/` | The gateway learns path patterns |
| The app fetches the spec (`view=spec`) and resolves it itself with `../dashboard/src` | Ask control for `view=resolved&var.…` on every change | A change of variable or range must not cost a round trip before the panels are asked, and the app needs the model anyway (validation, digests). The same `resolve` runs in control, so the two cannot disagree; the contract test compares `view=resolved` too | The model becomes too large for the shell (it added about 29 kB compressed) |
| One window and one step for the whole dashboard (the automatic step of a 600 px chart) | A step per panel from its width | Every panel on one grid; a resize does not ask twelve panels again | Panels as wide as the page lose visible detail |
| One limiter of six for everything the page sends, in the API client | A limiter for the dashboard only | "At most six in flight, in total" is then true for the shell's requests and Explore's too, and cannot be forgotten by the next view | HTTP/2 from the gateway and a backend budget above six |
| A kind that is not drawn is shown as its digest and says so | Hide the panel; draw the nearest kind | A dashboard that silently lacks a panel, or shows a heatmap as lines, misleads | The kind is drawn |
| Permission is the API's answer (403), not read from the stored identity | Hide "Dashboards" for keys without the scope | The identity in the tab can be older than the key's scopes; the refusal carries control's own reason | Scopes become part of a session the app can trust |
| A busy answer is the panel's error, not retried | Retry as Explore does (three times) | Twelve panels retrying together is a load the API asked not to have; kept simple for this slice | The API says how a client should spread retries |
| **A dashboard keeps one colour map by series identity, given in the panels' page order, and a panel's eight largest series are coloured on its first draw** (amends D80, 2026-12-05. It replaces the amendment drafted after the fourth design review, which gave the map in the order the panels' answers arrived; the fifth review kept its two rules and rejected that order, D-M4. The round-3 proposal, D-M2, gave the dashboard's colour first). A series' identity is its label set without `__name__`; series compete for slots only within a group of the same label names (a service, a pod, a route). **A dashboard gives slots to identities in the panels' page order** (the spec's rows, top to bottom, and each row's panels left to right), **not in the order their answers arrive**: a panel's slots are worked out from the slots that the panels above it have given, and from nothing below it. A panel whose answer comes before every panel above it has answered is drawn at once, with provisional colours; when they have all answered (or failed, or matched nothing), its colours are worked out again in page order: a chart not yet drawn takes them, a chart drawn but never on screen is drawn again with them (one chart per task, never between a scroll and the frame that shows it), and a chart a person has seen keeps what it showed. So the same dashboard, data and range give the same colours whatever order the answers come in, except where a person saw a panel before a panel above it answered. In a panel's first draw its eight largest series by the chart's own rank (the highest value in the window) are coloured and the rest are Other, as Chart's "on first load the eight largest are coloured, by size". Among those eight, a series keeps the colour the dashboard's map gives its identity when no larger series of the same panel already holds that colour; otherwise it takes the next free colour (the lowest slot no series of the panel holds, preferring one the dashboard has given to no identity of the group, then one whose identity is not in the panel). An identity without a colour on the dashboard is given the one it took. Eight hues for more than eight series means a colour can name one series in a panel and another in the panel beside it: the panel then says so under its legend ("2 colours here name other series elsewhere on this dashboard", n-d5 of the fifth review). From that first draw the panel's chart follows its own rules: a series on screen never changes colour, and "Colour the eight largest" changes that panel only | Per panel (Chart's "A view owns a map": one service had three colours on one page, D-M2); the dashboard's colour first, the rest after it (round 3: a panel's largest series could start in Other, and the chart's note then said they had become larger, D-M3); in the order the answers arrive (round 4's amendment: the same pod took a different colour in different loads of the same dashboard, D-M4); hold a panel's first draw until every panel above it has answered (its first paint then waits for the slowest answer above it); a fixed colour per value by hash (two series of one panel could collide) | Colour follows the entity from panel to panel wherever that does not hide a panel's largest series, nothing a panel starts with contradicts the chart's own consequences, and a colour is a function of what is shown, not of how it arrived (hues "in fixed order"). Re-colouring only what nobody has seen keeps every panel's first paint where it was: no panel waits for another | A dashboard stores its map with its panels (Chart, "A dashboard panel stores its map with the panel"); or a dashboard whose slot assignment cannot be made independent of answer order without delaying a panel's first paint |

**Monitors, the on-call slice.**

| Decision | Alternatives | Why | Would change if |
|---|---|---|---|
| A monitor is `/monitors?id=<id>`; a chunk of its own | `/monitors/<id>`; in the shell | The gateway serves exact paths; the shell had 24 kB of its 200 left | The gateway learns patterns; the shell has room |
| The actions act on every firing alert | Per alert (`fingerprint`) | The on-call act is "take this monitor"; per alert cut for time | Monitors with many alerts that different people take |
| The controls follow `whoami`'s scopes; the API's 403 also disables them | Always enabled, the API refuses | The task: say why before the press; never send a write the key cannot make | Scopes can change under a session often |
| The undo is offered by the API's `undoUntil` on an estimated API clock | A local 60 s timer | The window is the API's; a constant would drift from it | The API answers with the time left |
| No optimistic change: the write's answer is shown, then the monitor is re-read; older reads are dropped | Optimistic update; TanStack Query's cache | A write someone else will see is said only when the API has said it; one mechanism for superseded reads that the tests can break | Writes become slow enough to need an optimistic state |

## D81. Trace by ID reads by membership: every `spans` and `trace_index` row group's `trace_id` bloom filter is named in its fragment (`bf`) and fetched alone before the group; span calls hold only the spans inside the found traces' pieces; the row caps are checked before a fetch on the rows certain to be held; a search's `trace_index` that does not fit at once is read in waves

(2026-11-28. Answers spike S10's findings, `spikes/s10-signals-trial/README.md` "The margin", "Where
the read path stops" and "What it means" (D62), measured on Cloudflare: at about 690,000 spans in
an hour every trace query was refused, trace by ID included, and logs sent together but far apart
in time refused each other's queries. It builds items 1 and 4 of D62's "Follow-up design" and part
of item 3; item 2, searches paging `trace_index` in waves, was added on 2026-12-04 (5., ABI 10).
The contract changed first, in its own commits: `contracts/TRACES.md` "Index fragments" (`bf`) and
the `trace_index` bloom filter, `contracts/engine.ts` (`tqProbe`, `SignalFilePlan.bloom`,
`.skipped`, `.certain`, `SignalBudget.ranges`; ABI 9 of `engine/wasm-query`), then the extent
session (`tqExtentNew`, `tqExtentAdd`, `tqExtentEnd`, `tqExtentFree`; ABI 10).)

**Decision.**

1. **Every `spans` and `trace_index` row group names its `trace_id` bloom filter in the index
   fragment**: `"bf":[offset,length]`, added within version 1 (readers ignore unknown fields,
   COMPATIBILITY.md §3.2). `spans` already wrote a Parquet split-block bloom filter on `trace_id`
   per row group (1%, folded to the group's distinct ids) and nothing read it; `trace_index` now
   writes one too. The writer places a group's filter right after its column chunks (Parquet's
   default), so the fragment's `off`, `len` and `foot` keep their meaning and an older reader
   never needs the bytes. Flush and compaction write it with the same writers
   (`engine/storage` `SpansFileWriter`, `IndexFileWriter`), so a compaction output has it as
   soon as its engine module is of this release; no ordering changes, nothing for `compact/` to do.
2. **Trace by ID reads by membership.** For each table: the fragments choose the row groups by
   time (and, for `trace_index`, by the id's range), as before; the chosen groups' filters are
   fetched, one range each, through the leaf pool; the engine (`tqProbe`) drops the groups whose
   filter says the id is not there; only the rest are fetched with the footer. A group whose
   fragment names no filter (every file written before D81), whose filter was not handed over or
   does not parse, is kept: a filter only saves reads. The filters' bytes count against
   `maxFetchBytes` and their files against `maxFiles`, and are refused before they are fetched.
3. **Search and whole-trace metrics hold only the spans inside the found traces' pieces.** The
   `ranges` `tqExtent` gives (D62, ABI 8: every span of a found trace that starts inside the bound
   starts inside one of them) are handed to the span call too (`SignalBudget.ranges`): a span that
   starts outside every range is passed over before it is decoded, as a span outside the bound is.
   No found trace loses a span, and a trace that was not found cannot be made found by losing some
   (its extent only shrinks), so the answer is the same; what changes is that the other traces'
   spans in the same flush row groups are no longer held and counted against `maxSpans`.
4. **The row caps are checked before a fetch on the rows certain to be held**, not on every row of
   the row groups chosen (`SignalFilePlan.certain`): for spans, the rows of the groups whose span
   starts lie wholly inside the call's range (and inside one range); for logs, the rows of the
   groups wholly inside a selector's range whose every stream (from the fragment's stream list)
   that selector admits. Both are lower bounds of what the engine counts (it counts every copy it
   holds, before de-duplication), so the pre-check refuses only what the engine would refuse; the
   engine counts the rest exactly. The fetch stays bounded by `maxFetchBytes` and the memory by
   `maxDecodedBytes`.
5. **A search's (or whole-trace metrics query's) `trace_index` is read in waves when it does not
   fit at once** (added 2026-12-04; D62 follow-up 2). The extent passes (D62 r2: 1, the window's
   traces and the ids after it; 2, the traces that straddle the window; 3, the found traces' hull,
   hours and ranges) are set operations over pieces, so the engine keeps them as a session between
   calls (`tqExtentNew`, `tqExtentAdd(pass, files)`, `tqExtentEnd`; ABI 10) and the query Worker
   hands each pass the row groups its own time range needs, planned from the fragments (pass 1 the
   pieces that end at or after the window's start, pass 2 those that end before it and only when
   an id waits after the window, pass 3 the bound's and only when a trace was found), in waves of
   at most `maxFetchBytes` with the tail and `maxFiles`, each fetched, handed over and let go
   before the next. The `trace_index` files are no longer held while the spans are fetched (read
   at once too), so the span round is bounded by `maxFetchBytes` with the tail alone. Bounded
   before anything is fetched: every pass's bytes and files together against `maxQueryFetchBytes`
   (512 MiB) and `maxQueryFiles` (20,000), as a split query's are; one file's chosen row groups
   must fit a wave on their own (else 422 `max_fetch_bytes`). The session holds what the passes
   hold (ids, ranges) under `maxDecodedBytes`, reserved from the isolate's budget for its life.
   The answer is `tqExtent`'s over every file at once, whatever the order or the cut into waves
   (the engine's tests compare them over generated data; the query tests over every search and
   metrics case of the fixtures, a file a wave). Trace by ID is not read in waves. A file larger
   than a wave is handed over a few row groups at a time, each with its footer: a `trace_index`
   plan names its chosen groups' and its footer's byte ranges (`SignalFilePlan.groups`, `.foot`),
   because a compacted `trace_index` file is sorted by trace id, so every group of it overlaps any
   window and the whole file is chosen (S17: 16.7 MB files beside a 16 MiB budget).
6. **Trace by ID answers protobuf when asked** (`Accept: application/protobuf`; added 2026-12-04
   after S17's Grafana run): Grafana 12.3's Tempo data source asks `/api/v2/traces/<id>`, then
   `/api/traces/<id>`, this way and cannot read JSON there. The engine's OTLP JSON is encoded by
   the query Worker: v1 a message whose field 1 repeats OTLP `ResourceSpans` (the bytes of OTLP's
   `TracesData`), v2 that message in field 1 (clean-room, `query/CLEANROOM.md`; read back by edge's
   OTLP decoder in the tests, rendered by Grafana on S17).

7. **The span round is read in waves too** (added 2026-12-05, answering S17 and the review of
   D81; ABI 11). When the span files of the found traces' pieces do not fit `maxFetchBytes` with
   the tail (or `maxFiles`) at once, the engine keeps a span session (`tqSpansNew` with the search
   or metrics request, `tqSpansAdd(files)` a wave at a time, `tqSpansEnd(tails)`): it holds the
   spans that are part of the data, de-duplicated as they come in the at-once call's precedence
   (files in order, the tail last), so the answer is the at-once call's whatever the cut; a `spans`
   plan now names its row groups and footer (`groups`, `foot`) so a compacted file goes over a few
   groups at a time. The session's spans stay under `maxSpans` and `maxDecodedBytes`; every wave
   together is bounded by `maxQueryFetchBytes` and `maxQueryFiles` before anything is fetched.
   Chosen over **compaction cutting `spans` row groups by time** (the alternative the coordinator
   named): that would make the found traces' pieces prune most of a compacted file, but it changes
   the write side (D68's merge order and its row groups, owned by the D82 work), it does not help
   flush units or a window whose traces' pieces still span many groups, and a file written before
   it would still need waves. Waves change nothing stored. **Would change if** waves at volume cost
   too much time (S17 below: 5.5–7.5 s for 88–97 MB read): then compaction by time as well, so
   fewer bytes are read, not only fewer at once.
8. **Sessions between waves are safe in a shared isolate** (review of D81 M-1, M-2; rewritten
   after the round-2 review, N-1 to N-5, replacing the earlier text of this item). Every
   reservation and every engine session belongs to its request's **lease**, which ends when the
   request ends (it answered, timed out, or the client went away: the request's abort signal, which
   needs the compatibility flag `enable_request_signal`) and
   at the latest one second after its deadline. Ending it lets the bytes go and frees the
   sessions; a handler that resumes after that stops at its next check. Clean-up in the handler's
   `finally` alone was not enough: a request that ends first leaves its handler's `await` pending,
   and the `finally` never runs (r2 N-1: one cancelled search then blocked every engine reset and
   kept its bytes for the isolate's life). The coordinator never resets its engine while a *live*
   request's session is open (`liveSessions()`); a session lost anyway (an instance replaced after
   an error) is a retryable 503 with `Retry-After: 1` (`SessionLost`), not a 500. At most 64
   sessions are open in an isolate; a query past it is refused 503 "busy; retry" before it opens
   one, and the engine and the binding refuse a 65th of a kind (`SessionsFull`, 503) instead of
   dropping the oldest (r2 N-2). A session reserves from the isolate's 48 MiB what it actually
   holds, growing with the `peakBytes` each wave reports, not `maxDecodedBytes` up front, and each
   wave is cut to what is left (`min(maxFetchBytes - tail, budget - held)`); a part larger than
   that room is cut again at it, a few row groups with the footer (r2 N-3). Beside other queries,
   a reservation that does not fit is **refused at once** with a retryable 503 "the query service
   is busy; retry" (it does not wait; r2 N-5), and the 503 can come after waves were fetched, so the
   retry repeats the query. A query alone fits whenever `maxDecodedBytes + maxFetchBytes` is at
   most the budget (the defaults, 32 + 16 MiB, are exactly that): the room is then never less than
   `maxFetchBytes - tail`. With a larger sum it fits unless one row group with its footer does not
   fit beside what its session holds; that is refused 422 "query exceeded the isolate's memory: the
   engine holds … bytes for it between waves" (r2 N-3, N-5). The sum is not refused up front:
   that would refuse the `maxDecodedBytes` 48 MiB tenant that M-2 showed answering in waves. Limits
   that can never be served on the span and log paths (`maxFetchBytes` or `maxDecodedBytes` alone
   above the 48 MiB budget) are refused there, 422 naming the limit, never a 503 that retrying
   cannot fix; PromQL, which splits a larger read across leaves, is not refused for them (r2 N-3).
   Would change if: a query in many waves keeps losing the reservation race to smaller ones
   under steady load (then queue reservations, oldest first); or the leaf's gathering sessions,
   which keep their own gate, are shown to outlive a cancelled request too (not probed).
9. **Fewer, coalesced bloom reads, counted** (review of D81 m-3, m-4). The engine joins a file's
   filter ranges less than the gap apart (ABI 11); past 120 range reads a table (twenty round
   trips of six) the Worker joins the closest ranges until there are 120, and only if they cannot
   be joined (more files than reads) or the joined bytes do not fit is the table left unprobed and
   its groups read as planned (`X-Viz-Bloom-Unprobed`). (A cap of 60 without joining left one
   compacted `spans` file of S17's volume unprobed and refused trace by ID; measured 2026-12-05.)
   The waves' pre-fetch total counts every hand-over's footer again (a split file re-reads it), and
   the running total is checked as waves go. The filter `trace_index` now carries costs every
   search that reads a flush unit's `trace_index` about 6 % more bytes (16 KiB on about 283 KB at
   S10's bytes, once a pass): accepted, the price of trace by ID by membership.
10. **Tag names, and tag values without a filter, hold a set id a span, not the span** (ABI 12;
   S17 found them refused at `max_decoded_bytes` over 17,280 rich spans since ABI 8 charged the
   records they held). Each span is reduced to its set of names (or its values of the tag) as it is
   read, each distinct set kept once; the latest copy of a span still decides (a key and a set id
   a span). Same answers (tested against the spans kept and against a filter that keeps every
   span). Tag values with a filter still hold the spans: the filter is matched against whole
   traces (structure, trace intrinsics), so lifting it would need the span waves' session with a
   per-trace reduction; not built, recorded.

**Alternatives considered (numbers: S10's 69 bytes of `spans` and 27 of `trace_index` per span,
flush units of about 10,500 spans, about 66 an hour at 700,000 spans an hour; "measured here" is
`engine/wasm-query` `d81_measure_trace_by_id_over_an_hour_of_units`, native release build, 66 such
units of synthetic single-span traces at 24 B of `spans` and 36 B of `trace_index` per span).**

| Alternative | What it costs | Why not (now) |
|---|---|---|
| A membership filter per file **in the fragment** (in the ledger) | 16 KiB of bitset per unit (base64 about 22 KB) per table: about 1.4 MB of fragment per hour per table in every ledger plan answer at 700,000 spans an hour, 35 MB a day | The ledger's plan answers and partition index objects would carry tens of MB per query; a range read of 16 KiB from R2 costs one round trip (AGENTS.md) |
| Read each candidate file's **footer** (it locates the filters) and then its filters | One more round of range reads (footers of 3 to 30 KB per file) | `bf` locates the filter without the footer; the footer is fetched only with a group that may hold the id |
| **`spans` sorted (or clustered) by trace id** | A file-format change of `spans` (sort order and row groups) in flush and compaction | Search prunes by service, name and time (research 04 §6.2: measured far better for search); the filters give trace by ID what clustering would, at 1.5 bytes a span |
| A **per-trace offset index** in `trace_index` (the row group of each piece) | A new column, kept true through compaction of both tables, which are compacted independently (D68) | Fragments name hours, logical references that survive compaction; an offset would not |
| **Smaller `trace_index` row groups** so that `min_tid`/`max_tid` prune | Every file read still costs its footer (3 to 30 KB), and a compacted day file would have hundreds of groups in its footer | Pruning per file by a 16 KiB filter, without the footer, is cheaper for flush units; small groups help compacted files and stay open (would change if) |
| **Split search over leaves** (`maxFetchBytes` per leaf) | Leaf protocol, partial extents by trace-id range | A flush unit's `trace_index` row group spans the whole id range, so every leaf would read every file of the bound; waves read each once a pass in one place. Built later if waves do not suffice (would change if); it does not help trace by ID |
| Waves **without** the engine keeping a session: the passes' sets (found ids, ids after the window) carried through the Worker between calls | No ABI for state, but 16 bytes an id copied in and out of WASM per wave, up to 520,000 ids after a past window | The session keeps them where they are already charged; a handle is tied to its instance, and an error or `tqExtentFree` ends it |
| One pass over the bound in waves, holding every trace's extent | One read of each byte | The extents of every trace of the window plus 4 h were what refused one-minute searches before (D62 r2 R2-M3a); the passes hold ids only |
| Raise `maxFetchBytes` | An isolate holds the files it fetched (128 MB) | Moves the ceiling by the factor raised; the filters move it by about 12 (measured here) |

**Why.** Measured here (alternated three times, without and with the filters, the same ids):
trace by ID over one hour of 66 units (693,000 spans) fetched **41.7 MB without the filters**
(every `trace_index` file whole, every `spans` file of the hour) and **2.8 to 3.4 MB with them**
(2.16 MB of filters, 16,401 bytes per unit and table, then one or two units' row groups); the
engine's own time 3.6 to 3.9 s without, 55 to 106 ms with (native, not WASM). Every answer was the
same. At S10's bytes the filters are about 1.5 bytes per trace per table (16 KiB for 10,500 ids),
so `maxFetchBytes` (16 MiB) bounds, modelled:
- **trace by ID with a hint**: the filters of `trace_index` over the hint and both margins (4 h
  and the hint) plus those of `spans` in the trace's hours, plus its groups: about 1.1 MB per hour
  of `trace_index` units at 700,000 single-span traces an hour, so about **12 to 14 hours of units,
  i.e. a hinted lookup at up to about 2 M spans an hour** (S10 refused at 690,000 in five minutes);
  a trace of 12 spans divides the `trace_index` part by 12;
- **trace by ID without a hint**: every `trace_index` file the tenant holds, by one filter each
  (flush units) or by the one row group whose id range holds the id (compacted, sorted files,
  whose 2 MiB groups have filters of about 64 to 128 KiB): about **14 hours of uncompacted units
  at 700,000 spans an hour**, more once compaction merges them. Newest-first waves are not built.
- **search** (5., measured here: `engine/wasm-query` `d81_measure_search_extent_in_waves`, native
  release build, 267 units of single-span traces at 700,000 an hour, 4 h, 36.3 bytes of
  `trace_index` a span; bytes exact, the same in WASM): a one-minute search whose window **ends
  now** has 51.5 MB of `trace_index` in its bound (refused at once, over 16 MiB); in waves it reads
  0.76 MB for pass 1 (one wave), runs no pass 2 and 51.5 MB for pass 3 (4 waves), finds 11,684
  traces, holds at most 1.0 MB in the session, and takes 0.7 s of engine time (1.1 s at once,
  where it would have been refused). A window **30 minutes ago** reads 13.3 MB, 51.1 MB and 64.1 MB
  in passes 1, 2 and 3 (9 waves, 128 MB in all) and holds 23.2 MB, mostly the 350,194 ids after
  the window, in 1.5 s; one **2 hours ago** is refused by `maxDecodedBytes` (434,778 ids after the
  window when it stopped, 28.6 MB), as it is at once. So at single-span volume a search is
  answered for windows that end within about 40 minutes of the newest data (D62 r3-m3: 32 MiB of
  ids at 64 bytes, about 520,000 traces after the window), up to 512 MiB of `trace_index` over its
  passes (about 14 hours of bound at 700,000 an hour when the window ends now); `maxSpans`
  (18,000) then bounds the window itself to about **90 seconds of single-span traffic** at
  700,000 spans an hour, or the traces whose spans total 18,000 at 12 a trace. Its spans are held
  only inside the found traces' pieces (3.), so a short window over busy hours is not refused by
  `maxSpans` for its row groups' other traces. These are the extent's ceilings; the span files the found traces'
  pieces lie in must then fit `maxFetchBytes` with the tail, and on Cloudflare, with compacted
  `spans` files, they did not (S17, below).
- **logs**: blocks of one stream sent together and far apart in time no longer refuse each
  other's queries before a fetch; a query whose window holds more than `maxLogRows` rows is still
  refused, by the engine.

**Measured on Cloudflare (S17, `spikes/s17-signals-volume/README.md`, 2026-12-04, 877,400
single-span traces sent in five minutes, compacted as they arrived).** Trace by ID, with and without
a hint: 200 in 0.54–1.3 s, 431,538 bytes of filters ruling out 89 row groups, 1.89 MB read (S10:
refused at 18 MB). A 2 s or 10 s search: the bound's `trace_index` read in 5 waves (62.2 MB over the
passes; a compacted file is read whole each pass), then **refused by the span round**: the found
traces' pieces touch 22.5 to 29.7 MB of compacted `spans` files (row groups cut by service, so few
prune by time); with `maxFetchBytes` raised to 32 MiB for the stage tenant both answered (6.6–9.8 s,
WASM 75 MB). Logs: block C answered beside block D (S10: refused before a fetch). Grafana 12.3: trace
by ID (after 6.), search, metrics and Loki render as the gateway answers.

**Rerun on Cloudflare at the default limits (S17's second run, 2026-12-05 04:22–04:59, 828,200
single-span traces in five minutes; after 7. to 10.).** The 2 s and 10 s searches answer **200** in
5.2–9.5 s: `trace_index` in 6 waves and the span files in 2 waves (88–100 MB read, 50.8–69.9 MiB of
WASM), the same 20 traces and the same counts as read at once under a raised `maxFetchBytes` (the
review's m-2, compared on Cloudflare). Trace by ID 200 in 0.34–1.3 s (71 row groups ruled out, 1.83 MB
read) once bloom reads were joined past the cap (9.; with a bare cap of 60 it was refused). Tempo tags
and tag values over block A: 200 (10.). Still refused: the last hour (`max_decoded_bytes`, the window's
traces) and span-local `rate()` over 10 s (17.7 MB of span files at once). US$0.017 for the window.

**What is not built, and is next.** (e) ~~The span round in waves~~: built (7.). Span-local
TraceQL metrics (`rate()` without a whole-trace plan) are still read at once: `rate()` over 10 s at
S17's volume is refused by `max_fetch_bytes` (17.5 MB of span files; measured on Cloudflare
2026-12-05); the same session would serve them. (f) Tag values with a filter over rich spans (10.). (a) Searches over a window far in the past at single-span
volume: the ids after the window bind (above); a pass 1 that keeps only the after-window ids that
also have a piece before the window (read pass 2's range first) would hold the straddlers only.
(b) Newest-first waves for hintless trace by ID (stop at the newest day holding the trace, then
read its margin). (c) Smaller row groups at flush, so a hit costs a small group. (d) A search
whose window holds more than `maxSpans` spans is refused: answering it needs split execution or
an engine that stops at `limit` traces. None of them changes answers.

**Compatibility.** Additive within version 1 of the fragment and of the Parquet files: a reader of
the previous release ignores `bf` and the new filter (it reads the same row groups and footer as
before); this release reads files written before D81 as before (no `bf`: nothing is probed).
So reader and writer may ship in one release, and a rollback across it is safe in both directions
(UPGRADES.md). The engine ABI is 12 (9: `tqProbe`, a span call's budget carries `ranges`; 10: the
extent session, a `trace_index` plan's `groups` and `foot`; 11: the span session, a `spans` plan's
`groups` and `foot`, bloom ranges joined by the gap; 12: tag calls hold sets, not spans): the query
Worker and its leaves load one module, so they cannot disagree. Waves (5., 7.) change no file and no
stored state: a session lives in one engine instance for one query and is gone with it. Protobuf for trace by ID (6.) is answered only when asked; JSON is
unchanged. Shown by tests: the query suites
pass on fixtures written before D81 (no filter is read; every answer the same) and on fixtures
written now (filters read and ruling out units; every answer the same with them on and off).

**Searched while the tenant is written (S19, 2026-12-05, measured on Cloudflare,
`spikes/s19-signals-on/README.md`, question 4).** Two query clients searched the newest seconds (2 s
ending 1 s ago, 5 s ending 15 s ago) of a tenant written at 22,500–30,800 spans/s: of 2,409 searches,
1,626 on the tenant with more history were refused `max_query_fetch_bytes` (942 MB to 1.0 GB of
`trace_index` over the passes for the window ± 2 h, about 15.7 M spans: about 60 bytes a span over
the passes), and 767 on the other `max_fetch_bytes` (its unflushed span batches overlapping the
window over 16 MiB: a batch's range starts up to a minute before it is sent, so every recent batch
overlaps a recent window, and the tail is not read in waves). 11 answered 200, 4 ran out of the 30 s
re-planning. So D81's search ceiling, stated above for single-span volume over 4 h of history, is
in practice about 9 M spans in the 4 h around the window (modelled from that measurement), and a
search of the newest seconds also needs the tenant's unflushed tail under 16 MiB. Accepted as
stated ceilings for production (D91); nothing here changes the design.

**Would change if.** Searches in waves take too long at volume (5–10 s on S17 for 88–100 MB: then
compaction cuts `spans` row groups by time too, 7.); Cloudflare shows the waves' re-reads cost too much (a window in the past
reads its margin before the window twice: then cache a wave's bytes across passes where the isolate
has room, or plan pass 2 first), or that searches over windows far in the past at single-span
volume matter (then (a) above, then split execution); Cloudflare shows the filter reads cost too much (a range read each: then
coalesce a file's filters into one read, or move them into the footer region); hintless lookups
over long retention are common (newest-first waves, then compacted `trace_index` cut in smaller
groups); searches at single-span volume matter (waves, then split execution); a tenant's traces
span many units (the probe then keeps many groups; ranges per trace).

## D82. The write side keeps up with realistic trace ingest: recorded payloads never hold a tenant's room, flush pipelines a stream's segments, waits for the ledger's log and runs a batch's streams at once under one R2 limit, and compaction is priced in CPU before it starts

(Written 2026-11-28, from S10's findings on D63 and D68: `spikes/s10-signals-trial/README.md`, "Ingest",
"Flush, ledger, compaction, publication", "What it means". Verified on Cloudflare in S18,
`spikes/s18-signals-write/README.md`. No format, contract or protocol changes: the shard's wire
answers, the flush message, the ledger's RPCs and every file are as before. Amended 2026-12-05 after
its adversarial review, `design/reviews/d82-signals-write.md`: items 1 and 4 below replace the earlier
text, which reclaimed every recorded payload at once, even for a request still refused, and priced
merges by bytes only; "Since the review" says what else changed. Amended again after S19: "Since
S19", item 4's logs rows price, and the floor's lead and "Would change if".)

**The profile first** (`flush/test/profile.prof.ts`, `npm run profile` in `flush/`; "here" is local
workerd, "modelled" is the same code with S10's measured Cloudflare latencies put in front of each
call: R2 PUT 335 ms, a ledger RPC 32 ms, `addUnit` 47 ms). One consumer batch of 3 streams × 4
segments of about 4 MiB of spans, as main had it: **604–623 ms a segment, 6.4–6.6 MiB/s per
invocation** (logs 588–604 ms, 6.6–6.8 MiB/s; three runs, alternating with the change). Per segment, serially: read 40 ms, encode 40–63 ms (CPU), the PUTs 363 ms
(two files, in parallel), `addUnit` 52, `loggedWatermarks` 35, `recorded` 35. R2 is 60% of it and the
runs of a batch went one after another, so a batch's wall time was the sum. Every run ended
`awaiting_log` (the ledger logs about 0.2–1 s after a commit), so its last segment reached the
shard's `recorded` only on a retry 5 s or more later. But that is not what refused S10's tenant:
**the shard counted recorded payloads, kept 30 s for in-flight queries (`retainRecordedMs`),
against the tenant's 64 MiB**. At 4.5 MB/s per shard (S10's paced shape) 30 s of retention alone
is 135 MB; however fast flush was, a shard could sustain at most 64 MiB / 30 s ≈ 2.2 MiB/s per
tenant, about 10,000 spans/s for a tenant on two span shards. S10's "refused everything for about
33 s" is that window. Compaction (measured here, WASM in workerd, the same profile): spans 204–264,
trace_index 105–112, logs 62–83 ms of CPU per MiB of input; S10's worst logs merge on Cloudflare was
10.2 s, at most 16 MiB in, so at least 640 ms/MiB there; runs of 8 merges took 21–28 s and one was
killed at 32 s.

**Decision.**
1. **Shard.** A recorded payload is kept for queries only while nobody needs the room: an append or
   a `reserve` that would be refused for room first prices a reclaim from the in-memory
   `retainedBytes` and, only if giving up recorded payloads would admit it, discards them,
   synchronously: the requester's own oldest first, then other tenants' oldest first (by
   `recorded_at`), only as far as admits the request, never a segment recorded less than
   `reclaimMinAgeMs` (5 s; its cost measured and the length decided below, "The floor's length") ago. A request still refused gives up nothing (an append, also when refused later for its series); a probe (`reserve` with
   `hold: false`) never discards. Unrecorded rows count in full, as before. A reader that needed them gets `stale_watermark` and re-plans, as
   after the alarm's discard (the fence moves in the same transaction). The shard keeps the count
   (`retainedBytes`) and rebuilds it from SQLite on start; `stats().reclaimedBytes` counts what was
   given up early. A tenant refused for its cap whose own reclaim leaves it refused for the shard's
   budget goes on to the shard's reclaim (added 2026-12-04: before, other tenants' recorded payloads
   could still hold its room). A reclaim that discarded re-arms the alarm. A reclaim discards
   only what the ledger already logged and stores nothing, so D77's rule holds: a 429 stores nothing
   of the request; a `reserve` refused after a reclaim holds no room; the room a reclaim frees for a
   grant is the grant's until it is appended or released, and the grant counts as load as before; a
   refusal for load gives up nothing (the load check comes first). Tests: `shard/test/reclaim.test.ts`
   ("reclaim and reservations") and `edge/test/atomic.test.ts` ("D77 with D82").
2. **Flush, a run.** Up to `PIPELINE_DEPTH` (2) segments are read, encoded and written at once;
   each is admitted only after every one before it, as before. After its last unit a run polls
   `loggedWatermarks` every 250 ms for up to `logWaitMs` (the consumer: 3 s; direct callers: 0) and
   tells the shard `recorded` in the same run.
3. **Flush, a batch.** The consumer runs up to `MAX_CONCURRENT_RUNS` (3) streams at once, and every
   R2 request of the invocation goes through one `Limiter` of six (AGENTS.md: six connections an
   invocation).
4. **Compaction.** A merge is priced before it starts (`modelledCpuMs`: the larger of
   `CPU_MS_PER_MIB` × input MiB, metric 200, spans 700, trace_index 350, logs 700, and, since the
   review, `CPU_MS_PER_KROW` × thousands of input rows, spans 65, trace_index 12, logs 25 since S19,
   plus 100 ms a step);
   a merge is charged to the budget as it starts, whatever it then answers; its inputs are chosen to fit
   `maxStepCpuMs` (8 s) as well as the byte budget; `compactTenant` never starts a merge whose price
   is more than what is left of `cpuBudgetMs` (status `budget`, `more`: the follow-up message does
   it); a maintenance batch shares one budget, `MAINT_CPU_BUDGET_MS` (15 s), among its tenants. The
   step itself is unchanged: stateless, idempotent, resumable by re-planning (D30).

**Alternatives.** (a) Lower `retainRecordedMs` (to 5 s, say): a ceiling of 64 MiB / 5 s per shard,
but in-flight queries refused more often at every load, not only under pressure. (b) Raise
`tenantMaxBytes` (to 256 MiB): moves the ceiling (8.5 MiB/s per shard with 30 s retention), and makes
the unflushed tail that every query reads up to four times larger (D54, D62). (c) Count only
unrecorded bytes and never discard early: storage per shard unbounded by the cap (rate × 30 s). (d)
Larger seals for spans (16 MiB): a quarter of the PUTs and units, but each `spans` file four times
larger for the read side that reads flush units whole (D62; a builder is changing that now), and
four times the encode memory. (e) Batch the ledger admission (`addUnits`): `addUnit` is 52 of 623 ms
per segment (8%), overlapped by the pipeline anyway; a contract change for nothing measurable. (f)
Fan the PUTs out to Durable Objects beyond six: a batch of three runs keeps six busy (peak 6 in the
profile), and 3 × 2 segments of 4 MiB is the memory a run can afford; not needed at these rates.
(g) Call the ledger's `drain()` from flush instead of polling: `drain` is the operator surface
("not called on the data path", `contracts/ledger.ts`); polling needs no contract change, and the
drain runs 200 ms after a commit by itself. (h) Raise `limits.cpu_ms` for viz-ingest: the same script
serves edge's public `fetch`, whose hostile bodies D71 bounds by memory, not CPU (S10: up to 3.4 s);
a higher limit for maintenance would lift it there too. (i) Measure each merge's CPU: a Worker cannot
(its clock stands still while code runs), so a model it is, as D51 for the ruler. (j) Move merges to
a Container: the right answer above the Worker budget (D68), not needed for these sizes.

**Why.** (1) removes the bound that refused S10's tenant without making queries pay when there is
room, and keeps storage bounded by the caps; (a), (b), (c) each give up one of those. (2) and (3)
take the I/O off the critical path: modelled, the same batch flushes in 191–233 ms a segment
(17.2–20.9 MiB/s, 2.6–3.2×) for spans and 163–206 ms (19.5–24.6 MiB/s, 2.9–3.7×) for logs, and every
stream is recorded through its last segment in the same invocation (main: none). Measured here
without the latencies (local R2 and objects are fast and the work is CPU), the change is no faster:
82–89 ms a segment before, 96–100 after (logs 68–70, 84–88), the difference being the wait for the
log inside the invocation; what it buys there is the same: every stream recorded in the run. (4) prices each step before it runs, which is all a
Worker can do, and over-prices on purpose: the figures are the larger of 2.5 × this machine (S10's
warm factor for edge's decode) and S10's worst merge.

**Measured on Cloudflare before the floor** (S18's first run, 2026-11-28, at `b34ca10`: before
`reclaimMinAgeMs` and the priced reclaim; the code being merged measures lower, below), tenant `s18-load`, S10's driver and load Worker, one
client Durable Object each, every span new): S10's run-1 shape **47 of 48 trace requests accepted, 2 of
50 attempts 429** (S10: 33 of 48, 132 of 165; S15 on main with D77, today: 33 of 48, 138 of 171), the
one not accepted a 502 "ingest did not answer" that the driver does not retry; logs and Loki 48 of 48
with no 429. The paced shape: **60 of 60, no 429** (S10: 50 of 60, 99 of 149 attempts 429). Sustained,
4 clients × 40 closed loop: **160 of 160, no 429, 1,312,000 spans in 55.5 s: 23,600 spans/s**, limited by
the clients (ack p50 1.09 s). 8 clients × 30: **240 of 240 accepted, 5 of 245 attempts 429, 1,968,000
spans in 68.2 s: 28,800 spans/s** for one tenant on two span shards, about where its buffer starts to
refuse (both before the floor; S18's second run, with it, had 59 of 359 attempts 429 at about
23,000 spans/s, and its third measured the floor against none, below). Flush invocations (tail): wall p50 2.8 s, max 4.9 s (S10: up to 16.6 s), CPU max 2.1 s.
Maintenance: no invocation killed, CPU max 15.7 s (S10: 28.4 s and a kill at 32 s); actual CPU was
0.45–0.59 of the modelled for most merging invocations, up to 1.05 for a few (re-read in the review),
so the model was not generous. These figures were taken at `b34ca10`, before the reclaim changed on
2026-12-04 and before the review's fixes; S18 ran one tenant and no query. The flush queue's lag, per minute: 2.8–6.3 s (analytics; S10: 7–58 s), no retries. The
queue invocations' isolate memory reached 149.6 MB (analytics, as reported; S10 saw 158.1 MiB in a
maintenance run), unexplained, as in S10. Cost: US$0.068 at list prices (worst case stated: US$1.10).

**Cost.** A query that planned before a reclaim re-plans (`stale_watermark`), only when a tenant is at
its cap. Up to `PIPELINE_DEPTH` segments' objects may exist unadmitted after a crash (the orphan sweep
keeps them as pending units, the retry adopts them). A flush run holds up to two segments (about
4 MiB each) and their files, three runs at once: about 30 MiB of JavaScript memory more than before,
modelled, not measured on Cloudflare. The consumer's invocation lasts up to 3 s longer when the log is
slow. Compaction's step is smaller for spans and logs, by the CPU cap, against 16 MiB: logs about
11 MiB in (bytes), spans about 121,000 rows, 8.6 MiB at S18's density (rows, since the review): more
level-2 files per day, and a closed day's spans mostly lifted one level-1 file per step, an
hour keeping several level-2 files (the re-check's N-4; whether the lift is worth its CPU is open). Concurrent maintenance runs of one tenant (a flush's message and a
follow-up's) still do the same merge twice, the second answered `conflict` (D30's rule; seen in S18 as
duplicate invocations): CPU spent, nothing wrong.

**Since the review (2026-12-05).** Besides items 1 and 4: a maintenance batch deducts the CPU of a
tenant's run even when the run throws after merging (m-1); a flush run settles its in-flight segment
writes before it returns or restarts; a run that finds its segment already recorded by a concurrent
run answers `already_admitted`, not `segment_incomplete` (m-2); the log wait stops after
`LOG_STALL_MS` (1.5 s) without progress (m-4); the consumer's KV, queue and dead-letter calls share
the R2 limiter of six, the Durable Object calls do not (m-3: they are not on Cloudflare's list of what
counts toward the six, a lead not verified here, and a run's shard and ledger calls are one at a time); the Compact RPC starts at most
15 s of modelled CPU (n-2). **Spec F5** (`spec/README.md`) no longer rests on a fixed 30 s: a reader
is refused only if its segments were given up, which under write pressure can happen after
`reclaimMinAgeMs` (5 s); the coordinator re-plans up to three times and answers 503 on the fourth
refusal. How often that happens under real write pressure is not measured (S18 ran no query).
**A closed day of spans measured on Cloudflare** (S18's second run, 2026-12-05, the bytes price; spans
and trace_index only, no logs, so not the whole of the run S10 lost, which merged logs too): open-day
spans merges used up to 61 ms of CPU per thousand input rows, up to 1.22 times the bytes price
(invocation max 14.3 s); a closed day's level-2 merges at most 7.4 s an invocation, 0.68 of the price,
28–32 ms per thousand rows: no invocation killed. The rows price was set from those runs and has
not itself run on Cloudflare: measured single merges come to 0.43–0.93 of it. A level-1 file larger
than one step at the rows price (about 120,000 spans) is no longer lifted to level 2 on a closed day;
only stages hold such files (production does not ingest signals yet).

**Since the re-check (2026-12-05, `reviews/d82-signals-write-r2.md`).** An append gives up recorded
payloads only once no refusal is left: the room check prices the prefix and `admit` discards it after
the `n_series` check, an unreadable series window and the series limit (N-2). A `reserve` cannot know
series, so it may still reclaim for a request whose appends are then refused `series_limit` under
the grant: inherent, bounded by the floor. A refusal for the tenant's own cap no longer reads other
tenants' segments (n-1). Other tenants' payloads go only for a tenant over its fair share of a full
shard, so a tenant whose flush is behind takes others' at once (n-2, written into DESIGN §4.3).

**The floor, measured (S18's third run, 2026-12-05, measured on Cloudflare at `9e37e03`, one tenant,
two span shards, spans not back-dated, rounds alternated on one warmed stage).** Sustained 4 × 40:
`reclaimMinAgeMs` 5 s **21,200–25,800 spans/s (mean 23,300), 27 % of attempts 429**; 0 **24,300–27,300
(mean 26,100), 11 %**; three rounds each, every request accepted. 8 × 30, each side's best shape:
5 s **24,700–25,200, 55 %**; 0 **27,200–30,500, 44 %**; two rounds each, 0–6 of 240 requests not
accepted after 8 attempts on either side. So the floor costs about 11–14 % of one tenant's sustained
spans/s and 1.25–2.5 times the 429s; 2 s (one round per shape) was not measurably better than 5 s.
Every refusal was on the one of the two shards that took 63 % of the bytes; even with no floor,
8 × 30 had 42–47 % of attempts 429 where the first run had 2 %, so not all of the difference since
that run is the floor (the lead named here, the reclaim that gives up only what it needs, was
disproved by S19: below). The read side of the trade was not run here; S19 ran it (below).

**The floor's length (decided 2026-12-05, from that run; replaces the review's choice of 5 s from a
model).** Keep `reclaimMinAgeMs` at **5 s**. Alternatives: **0** (the most write throughput, about
12 % more here, but no bound at all for a reader: any query that planned before a reclaim is refused,
and spec F5's bound, an attempt shorter than the floor is never refused, is gone); **2 s** (no
measurable gain over 5 s in this run, and a shorter bound for readers); **longer than 5 s** (more of the tenant's buffer held, more refusals, for readers that the
re-plan already serves). Why: the write cost is bounded and retried (every request of the sustained
shape accepted on both sides), the clients see backpressure, not loss, while a refused read under
write pressure has no floor at all without it; and more span slots per tenant (D82 (d)) buy write throughput without
giving up readers (modelled: a third slot is about half as much room again). Would change if the query experiment shows reads refused rarely at 0 (then
shorten it), or a tenant's spans/s at its cap matters more than readers' (then a reader's watermark
that holds its segments, not a shorter floor).

**Since S19 (2026-12-05, `spikes/s19-signals-on/README.md`, measured on Cloudflare).** (i) *The
429s at 8 × 30.* A counterfactual on one commit, floor 0, with recorded payloads kept 30 s against
given up as soon as recorded (`retainRecordedMs` 0, which frees at least what any reclaim could):
28.8–50.4 % of attempts 429 without retention, 31.6–53.7 % with it. The room is held by the hot
shard's **unrecorded** bytes (p50 55–58 MiB of 64), which no reclaim can give up, so the lead above
is disproved. The tenant takes what it took in S18's first run (24,400–36,000 spans/s over eight
rounds at floor 0, mean 27,600, against 28,800); acknowledgements now take 0.8–1.0 s p50 where they
took 1.6 s, so the same eight closed-loop clients offer twice the attempts, and the excess is refused
at once. Not a fault; nothing lost. (ii) *What bounds it* is one stream's flush on the hotter shard
(about 5.6 MiB/s through it); the duplicate flush runs S19 found are not what bounds it, and D90's
re-read, which stops their duplicate writes, lowered the ceiling at the 5 s floor, so it ships off. (iii) *The split.* A tenant whose ten senders split 5 : 5 took 15–37 % more spans/s at
the floor of 5 s than one split 4 : 6 (26,600–30,800 against 22,500–23,100). (iv) *Readers under
write pressure* (the M-1 experiment, two query clients per round searching the tenant being written,
2,409 queries): no query was refused for the ledger not catching up; of the 21 that planned, 13
re-planned (2–11 plan attempts) and 4 ran out of their 30 s re-planning; but almost every search of
the newest seconds was refused by size before planning (`max_fetch_bytes`, the unflushed tail over
16 MiB, or `max_query_fetch_bytes`, `trace_index` over the window ± 2 h over 512 MiB). The floor
could not be judged from the readers' side at these rates (too few planned queries); it stays at 5 s.
(v) *Logs merges* on an open day (52 invocations) and a closed day (4, level 2): at most 0.40 of the
bytes price, at most 21.3 ms per thousand rows; none killed. Logs are now priced by rows as well,
25 ms per thousand rows (item 4), which changes nothing at S19's density and prices only logs denser
than about 28,000 rows a MiB above their bytes. Spans merges over the same run (1,934 invocations
sampled): at most 0.82 of their price.

**Would change if.** The read side stops needing the recorded tail for in-flight queries (then discard
at `recorded`); queries are refused for the ledger not catching up more than rarely (S19: none of
2,409, but only 21 planned at its write rates: then a longer floor, or a reader's watermark that
holds its segments); a tenant needs more than about 25,000 spans/s on two span shards (measured with the floor; 29,000 was
before it) (then more span slots per tenant, or
16 MiB seals once the read side reads by row group, (d)); merges are measured above their price on
Cloudflare (then raise `CPU_MS_PER_MIB` or `CPU_MS_PER_KROW`, or (h) for a script of its own; logs
measured on an open and a closed day in S19, at most 0.40 of their price); a Container takes merges (j);
or one tenant's concurrent maintenance runs waste enough CPU to matter (then a per-tenant lease in
the ledger).

## D83. The key bootstrap hands over is an owner key that signs in to the web app: made with the first key, which is then removed

Entered 2026-12-04, from spike S16's finding S16-1 (`spikes/s16-app-stage/README.md`): the key
`deploy/bootstrap.mjs` printed had the `admin` scope only, and the web app signs in only with a key
that has `read` (the query API checks it literally; `admin` is not `read`), so the person who had
just deployed viz could not open it without first making a second key through the API.

**Decision.** After the gateway's one-time bootstrap route has made the tenant's first key
(`Tenant.provision`: `admin`, named "first admin key", unchanged), `bootstrap.mjs` hands that key
over at once (written to `--key-file`, mode 0600, or printed), because until the owner key exists
it is the tenant's only key. It then uses it to create the key the operator keeps, **"owner"**,
with `admin`, `read`, `dashboards:read`, `monitors:read` and `monitors:ack`, and hands the owner key
over the moment control returns it (`--key-file` is replaced by renaming a new 0600 file over it,
or it is printed), before anything else is asked. Only then does it delete the first key with the
owner key (`confirmName`, as control requires; the last-admin rule holds because the owner key is
an admin key) and ask `whoami` with the owner key. It prints the scopes `whoami` reports; when
`whoami` does not answer it says "scopes not confirmed" and does not claim the key signs in.
The first key authenticates one call (the owner key's creation) and stays live in control until
the delete; if the delete fails or gets no clear answer, it stays live, and the operator is told
to delete it in Settings. If the owner key cannot be made, the first key is the one to keep and the
operator is told it cannot sign in, and, when the answer was lost rather than refused, that an
"owner" key may exist whose secret nobody received.

Every request has a timeout (15 s). A `--key-file` or `--smoke-key-file` that names anything that
exists, a link included, is refused before anything is created, and key files are created with
`O_CREAT|O_EXCL|O_NOFOLLOW` and set to 0600. A rerun after an interrupted run answers 409 and says
what may exist: that this run created nothing, or that an earlier unanswered attempt may have
provisioned the tenant; where an interrupted run's key would be; and that a tenant whose admin
keys nobody holds has no way back in viz (`deploy/README.md`, "Known risks"). Code:
`deploy/lib/owner.mjs`, `deploy/lib/keyfile.mjs`, `deploy/bootstrap.mjs`; tests:
`deploy/gateway/test/owner.test.ts` (against control's real `Tenant` and HTTP surface),
`deploy/test/owner.test.mjs` and `deploy/test/bootstrap.test.mjs` (bootstrap itself, with
wrangler, the secret API and the network replaced); mutants: `deploy/scripts/mutants-bootstrap.mjs`.
Existing tenants are unaffected: nothing is migrated, and bootstrap still refuses a tenant that has
keys (409).

This entry was corrected on 2026-12-05 after its review (`design/reviews/d83-keys.md`, M-2, m-2,
m-5, m-8): the first version held both keys in the process until the end, printed the owner key
last, printed the scopes it asked for when `whoami` did not answer, and said the first key existed
"for those three calls".

**Alternatives.**
- *`Tenant.provision` makes the owner key itself* (its scopes default to the five). One place, one
  audit entry, no delete. Not taken now, for two reasons: the gateway's bootstrap route reports
  `scopes: ["admin"]` as a constant, and the gateway's code is part of the serving fingerprint
  the stage vouched for (`deploy/records/app-stage-evidence.json`, `90565874…`), so correcting that
  answer would invalidate the evidence; and `provision` is the first key of every test tenant in
  control, mcp and ruler, whose tests use it as the admin-only key.
- *Bootstrap also makes a separate `web` key* (read, dashboards:read, monitors:read, monitors:ack)
  and keeps the admin-only key. Two secrets to hand over, and the one that signs in cannot manage
  keys, so the new Keys section of Settings would be unreachable from the app for the person who
  deployed it.
- *The app accepts `admin` as a sign-in.* The app could get in, but every query would be refused:
  the query API checks `read` literally.
- *Only document the extra step* (S16's third option). Leaves the first-run path broken.

**Why.** The person who deploys viz is its first administrator and its first reader; one key that
both signs in and manages keys gets them from bootstrap to the app to Settings, where narrower
keys are made. The cost is an admin key held in a browser tab (`sessionStorage`, the tab's life,
D79): Settings' Keys section is where a daily key without `admin` is made, and the owner key can
then be kept offline.

**Would change if** the gateway is next released with new stage evidence (then `provision` makes
the owner key and the gateway reports its scopes, and `owner.mjs` goes); people sign in as users
(`kind: 'user'`), not with keys; or the owner's scopes should include writing data (`write`) or
changing monitors (`monitors:write`), which the app does not do today.

## D84. A tenant always keeps an enabled admin key with no expiry; the last-admin rule covers rotation; the app never ends the last admin key's secret at once

Entered 2026-12-05, from the review of D83 (`design/reviews/d83-keys.md`, B-1, m-3, m-4) and the
design review of keys in Settings (`design-system/reviews/app-keys/review.md`, M2, M3). **Rewritten
the same day after the second review** (`design/reviews/d83-keys-r2.md`, N-1, N-4): this entry
replaces the earlier D84, which kept the tenant's last *usable* admin key and counted any admin key
lasting more than an hour as another admin. That earlier rule let a careful administrator lock the
tenant out one expiry later (E2b, E2c in the review): make a 90-day admin key, delete the owner key
(allowed, since the 90-day key "lasts"), and when the 90-day key expires nobody can manage the
tenant, and bootstrap refuses a tenant that has keys.

D83 makes every new tenant start with one admin key, the owner key, with no expiry, held in a
browser tab. Before D84, control refused to disable or delete the last enabled admin key but rotated
it with no overlap (the app's default), ending its old secret at once; a lost new secret then meant
no admin key and no way back.

**Decision.**
- *The invariant* (control, `control/src/ops-keys.ts` `lastAdminRule`): a tenant that holds an
  enabled admin key with no expiry (a *standing* admin key) keeps one. Its last standing admin key
  cannot be disabled or deleted, and cannot be rotated with an overlap under one hour
  (`LAST_ADMIN_MIN_OVERLAP_S`), whatever admin keys that expire exist (409 `last-admin-key`; on
  rotate with `field: overlapSeconds`). A rotation keeps a key's expiry, so the rotated key is
  standing still. Admin keys that expire are allowed and work as before; they never count toward
  the invariant. A disabled admin key is not standing: enabling it again makes it count.
- *A tenant with no standing admin key* (one from before this rule, or whose standing key was
  disabled before it): the earlier rule still holds as a floor. Its last usable admin key (admin,
  enabled, not expired) is guarded the same way unless another enabled admin key lasts more than
  an hour (`ADMIN_MARGIN_MS`). Creating an admin key with no expiry brings the tenant under the
  invariant.
- *Rotating an expired key* is refused (409 `key-expired`): its new secret would be refused
  everywhere. A disabled key still rotates; its new secret works once it is enabled.
- *What control cannot know* (N-4): whether anyone received a key's secret. A key made or rotated
  whose answer was lost, or whose secret dialog was left by an accepted reload, is an ordinary key
  to control. The page knows: its rows are marked (ids only, in the tab's `sessionStorage`), and
  the app's rule (`app/src/keys/model.ts` `lastAdminRule`) does not count those keys as another
  admin, so Settings does not offer Disable or Delete on the key they would stand in for, and its
  menu names them and says why. Another client, or this page after the tab is closed, does not
  have that knowledge; control's guard still holds the invariant.
- *The app* (Settings, Keys): the guarded key's menu offers Rotate… only and says why before any
  press, naming the expiring admin keys and the unsaved ones that do not count. The rotate dialog
  preselects 24 h of overlap and does not offer "end it now" for the guarded key or for this tab's
  own key; "end it now" for another key makes the button a red "Rotate and end the old secret".
  Rotate is not offered for an expired key. After rotating this tab's own key, Done switches the tab
  to the new secret, asking again for up to 10 s if the new secret is refused at first (edge reads a
  key's KV record, which can lag a new secret; N-6), and clears the key's unsaved mark only once the
  switch succeeded; until then the tab keeps the old secret, which works for the overlap. The secret
  dialog cannot be dismissed by Escape (pressed once or twice: when the browser closes it anyway it
  is opened again), the router blocks a navigation away while it is open, and the page asks before
  it is unloaded.

**Alternatives.**
- *Recovery through the bootstrap secret* (the review's option 2): let the gateway's one-time
  bootstrap secret, an operator-only, 10-minute, hash-bound credential, also provision a new admin
  key for a tenant with no usable admin key. It would also cover a lost new secret and the unsaved
  keys of N-4. Not chosen: it turns the bootstrap path, which today can only create a tenant's
  first key, into a standing way to mint an admin key for a tenant that has data and keys, for
  anyone who can set a Worker secret on the gateway. That is a deploy credential, held more widely
  and audited less than a tenant's admin key. The invariant needs no new power and keeps
  bootstrap's "never for a tenant that has keys".
- *Keep the hour rule with a longer margin* (up to the longest overlap, 7 days). The earlier D84
  said seven days "would refuse to delete a key whose only partner expires next week, which is not
  a lock-out". That was wrong: a partner that expires next week is a lock-out next week. Any finite
  margin only moves the cliff.
- *Refuse any rotation of the last admin key.* Then the owner key could never get a new secret
  without first making a second admin key, which the person may not want to hold.
- *Refuse only `overlapSeconds: 0`.* A 60 s overlap is almost the same lock-out; one hour is the
  app's shortest choice and long enough to put a saved secret to use.
- *Treat a closed secret dialog as Done.* The secret would be gone from the page with nobody having
  confirmed it was saved; reopening keeps the one copy on screen until the person says it is saved
  or deletes the key.

**Why.** A tenant must not be able to lock itself out by an ordinary action: rotating the only
admin key, or replacing a non-expiring admin key with one that expires, as an expiry policy would
have it. Only a key with no expiry can stand in for the last one indefinitely. The guard belongs in
control, the authority whatever client calls it; the app follows it, and is stricter where it knows
more, so that the refusal is rarely seen.

**The floor, after the third review** (`design/reviews/d83-keys-r3.md`, N3-2; added the same day).
The hour floor stays as it is, and Settings now warns: when no enabled admin key without an expiry
exists, the page says so above the list, names the admin key that lasts longest and when it
expires, and says to make an admin key with no expiry (`app/src/keys/model.ts`
`noStandingAdminWords`; the text form says it too). No post-D84 sequence of calls reaches the
floor, so it concerns only tenants from before the rule. The alternative the review offered, guarding
the admin key with the latest expiry, was not taken: it changes control's behaviour for exactly the
tenants that cannot be counted without reading production, it still ends in a lock-out at that
key's expiry, and the one action that fixes the state for good (an admin key with no expiry) is
what the warning asks for. *Would change if* a production tenant is found on the floor and does not
act on the warning; then control guards the latest-expiring admin key there too.

**What remains.** A lost new secret during a rotation with overlap still leaves the old secret
working for the overlap only; the row says so, and Rotate… is offered again. A tenant can still
lose every admin key by disabling its last standing key before this rule shipped, or by holding
only expiring admin keys from before it; the floor rule covers the next hour, not the expiry, and
Settings warns such a tenant (above).

**Would change if** viz gains a recovery path for a tenant with no admin key that does not widen who
can mint one (then the invariant could relax to the floor rule); people sign in as users rather than
with keys; or a tenant may hold no admin key on purpose (a read-only deployment).

## D85. A tenant's spans and logs have limits of their own, set through control: an ingest byte rate per signal, enforced in the span and log shards (429, nothing stored), and trace and log query limits that only lower query's own

(Written 2026-12-05. The number was reserved for this; `spikes/s19-signals-on/README.md` and D91, on
the signals-on branch, record that before it "the shard's 64 MiB a tenant and edge's limits bound" a
tenant's spans and logs. Tested in the Workers runtime, with mutants; nothing D85 built was measured on
Cloudflare. **Revised the same day after its adversarial review** (`design/reviews/d85-limits.md`,
approve with changes): the overdraft rule replaces "admitted into an empty window" (M-2), the
ceilings apply where edge reads the rate (M-3), a shard holds no count for a tenant sent no rate
(M-1), and control's lowest rate is 1 KiB/s (m-4). **Revised again after the re-check**
(`design/reviews/d85-limits-r2.md`, approve with changes): the shard's count became a leaky bucket
in bytes, so an overdraft holds the tenant off for its bytes at the rate, not one window (M-5);
`LIMIT_CEILINGS` has one fail-closed parser that deploy checks before a release (M-6). **Revised a
third time after the second re-check** (`design/reviews/d85-limits-r3.md`, reject on one blocker):
the level is held in time, each batch charged at the rate it was sent with, and a batch row records
that rate, so the level rebuilt after an eviction is the cached one and a rate change re-prices
nothing (B-1, m-12); a rate refusal's `Retry-After` says at most 15 minutes (m-11). This entry
replaces the earlier texts.)

**What a tenant's metrics had that its spans and logs did not** (read from the code at `c404c13`):

| Limit | Metrics | Spans and logs before D85 |
|---|---|---|
| Ingest volume per tenant | `active_series` (`limits:<tenant>`, default 1,000,000), edge passes each shard its even share, the shard refuses new series past it (D21) | **none**: span and log batches are sent unmetered (`edge/src/route.ts` `appendAll`, "unmetered"); only the shard's buffer (64 MiB a tenant, 512 MiB a shard), which is backpressure on throughput (S19: 24,400–36,000 spans/s, mean about 27,600, for one tenant on two span shards over eight rounds; measured on Cloudflare, stage `s19`, 2026-12-05 08:54–11:44 UTC, `spikes/s19-signals-on/README.md` on main), not a quota |
| Ingest rate | `samples_per_second`: stored by control, **read by nothing** | none |
| Request and decode limits | `INGEST_LIMITS` (D71), deployment-wide | the same, deployment-wide |
| Query rows, bytes, files, time | query's `TenantLimits`, per tenant through `limits:<tenant>` under query's own field names | the same mechanism (`maxSpans`, `maxLogRows`, `maxDecodedBytes`, `maxFetchBytes`, `maxQueryFetchBytes`, `traceMarginMs`, …), but **control cannot set any of them**: control's `query_*` fields have no reader, and query reads only its camelCase names (also true for metrics: below) |
| Query rate, concurrency, longest range | `query_concurrency`, `query_max_range_days`: stored, read by nothing | none |
| Retention | `metric_*_days` | `trace_days`, `log_days` (janitor) |

So the gaps that bound cost and isolation are the ingest volume (metrics have one, spans and logs
none) and control's access to the query limits that already exist. A tenant without a bound on span
or log bytes can fill its shards' share of every shared span and log shard and buy any amount of
flush, compaction, R2 and query cost: `design/proposals/accounts-and-teams.md` §6.1 models an
uncapped tenant at $400–800 a month (100 GB of logs a day; modelled, not measured).

**Decision.**
1. **Ingest.** Two limits in `limits:<tenant>`, written by control's limits settings:
   `trace_ingest_bytes_per_second` and `log_ingest_bytes_per_second` (OTLP logs and Loki push share
   the log one). Absent: not limited, as before. Edge reads them (the tenant from the credential),
   divides each evenly over the tenant's slots of the signal's pool, rounded up, and sends the share
   with every `reserve`, `append` and probe of that signal (`bytesPerSecond`). The shard keeps, per
   tenant, a **level** in time that drains one second per second (a leaky bucket, the virtual-time
   token bucket GCRA; re-check M-5): each batch it newly stores with a rate adds its bytes divided by
   the rate **it was sent with**, so at one rate the level drains its bytes at `bytesPerSecond`, and
   a rate change re-prices nothing already stored (second re-check B-1, m-12). A batch (at
   `reserve`, a request's batches together) is refused while the level, plus the tenant's bytes
   waiting in the open group and granted by `reserve` (at this request's rate), is at or above the
   window, 10 s (`rateWindowMs`; in bytes the allowance, `bytesPerSecond` x 10 s):
   `backpressure`/`rate`, nothing stored, `retryAfterMs` when that sum will be below the window. Below the allowance a batch
   of any size is admitted, an **overdraft**, so a request larger than the allowance is never
   starved by the tenant's other traffic (review M-2: the first rule admitted such bytes only into an
   empty window, and the reviewer measured one refused 15 times in 4 s at 60 % of the rate). Its
   bytes then drain at the rate, so it holds the tenant off for as long as they take (re-check M-5:
   the second rule let them age out after one window, and the reviewer measured 1,511 times the rate
   stored by large requests at 1 KiB/s). Over any interval T a shard stores at most rate x T plus the
   allowance plus one admission (at most `tenantMaxBytes`): over a day, rate x 86,400 plus that, per
   shard. Edge answers **429** with `Retry-After`, naming the limit, the field and the share;
   `Retry-After` says at most 900 s (15 minutes) and the message the whole wait when it is longer
   (second re-check m-11).
   Duplicates and appends under a grant are not refused (D77). A rate refusal is checked before
   room, so it gives up no recorded payload (D82 N-2). Only batches that carry a rate are counted, so
   bytes sent while a limit was lifted, or before one was set (or by an older edge during a gradual
   deployment), are not owed when it is set; the level is two numbers per tenant, kept until
   eviction (review M-1, re-check m-8). The level is a function of storage alone: a batch row records
   the rate it was sent with (`batch.rate`, NULL without one, written by the same `INSERT`; shard
   schema version 4, additive). After a restart the level is rebuilt from the tenant's rows that
   carry a rate, newest first, back to a row whose level must have drained before the next (the
   window plus `tenantMaxBytes` at that row's rate), then replayed in the order stored with the
   arithmetic the cache uses when it stores them; a check reads the level without changing it. So
   the cached and the rebuilt level are equal for the same rows (second re-check B-1: the rebuild
   replayed rows sent without a rate, and a tenant given its first rate after 2 MB of traffic was
   refused for 32 minutes). The alarm keeps a row for at least `fingerprintTtlMs` (15 minutes) whatever
   becomes of its payload, so a debt older than that (one request larger than 15 minutes of the rate) is
   forgotten after an eviction, and rows written before version 4 are not counted: the rebuild is
   low, never high. Housekeeping is unchanged. A rate edge cannot use (not a positive integer) refuses
   that signal's writes with 503, never "no limit". (contracts/BATCH.md "Ingest byte rate".)
2. **Query.** Four limits, read by query for Tempo's and Loki's APIs of that tenant:
   `trace_query_max_spans` (caps `maxSpans`), `trace_query_max_bytes` (caps `maxQueryFetchBytes`
   and `maxFetchBytes` of a trace query), `log_query_max_rows` (`maxLogRows`) and
   `log_query_max_bytes` (`maxFetchBytes` of a log query, which reads in one place). Each **only
   lowers** the deployment's limit (`QUERY_LIMITS` over the defaults, and the record's own camelCase
   fields); PromQL is untouched. A value query cannot use refuses the query (503).
3. **Control and the ceilings.** The six are validated as integers in range (an ingest rate at least
   1,024 bytes a second: below it a typo for kilobytes would hold a tenant to about one request a
   shard each 10 s) and under `LIMIT_CEILINGS`. `LIMIT_CEILINGS` is one deployment-wide value
   (`deploy/workers.json` `shared_vars`, declared by control and by the ingest Worker), and **edge
   applies its two ingest ceilings where it reads the rate**: `min(record, ceiling)`, the ceiling
   when the record or the field is absent. So a ceiling holds at once for every tenant, including one
   that never wrote its limits and one whose value was stored before the ceiling was lowered (review
   M-3). An ingest rate a value leaves out is still stored with its ceiling, so the record says what
   is enforced; a tenant's GET shows the stored value and, as `effective`, the rates in force under the
   ceilings (re-check m-10). A ceiling on a query field only stops a value above it being written;
   query's own limits (`QUERY_LIMITS`) are the operator's cap there, since the signal fields only
   lower. `LIMIT_CEILINGS` is read by one parser (`contracts/limits.mjs`), shared by control, edge and
   `deploy/configure.mjs`: a JSON object of limit fields and positive integers, an ingest ceiling at
   least 1,024 (re-check m-9). `deploy/configure.mjs` refuses a release whose value fails it, so a
   typo cannot reach production through the deploy path; a value set by hand that still fails it is
   refused by both readers (edge 503 for traces and logs, control 503 for a PUT of limits), never
   read as "no ceilings" (re-check M-6: control used to read a parse error as none while edge
   refused every tenant's writes).

**Alternatives.**
- (a) **A daily byte budget** per tenant and signal, the proposal's "ingest byte budget per workspace
  per day". It bounds cost more directly, but needs a counter that outlives the 15 minutes a batch row
  is kept: a row written per append (row writes are billed, AGENTS.md) or folded into the seal's
  stream update with the unsealed rows summed on load. And a tenant over it is refused for the rest
  of the day: senders retry 429 for hours. The rate bounds a day per shard (R x 86,400 bytes plus
  the allowance and one admission; this held only once the level drained at the rate, re-check
  M-5). Not built.
- (b) **A sliding window of stored bytes** (D85 as first built and as revised once): it counts what
  was stored in the last 10 s, so an overdraft ages out after one window whatever its size, and a
  tenant that sends large requests stores about one request per shard per window whatever its rate
  (re-check M-5). Replaced by the leaky bucket, which is what a token bucket with a burst is (Loki's
  and Tempo's per-tenant ingestion limits are of that kind, `ingestion_rate_*` and
  `ingestion_burst_size_*`: training knowledge, not checked against their documentation here). Its
  state needs no write: it is replayed from the rows the shard keeps anyway, back as far as a level
  could still be draining. Storing the level would let a debt outlive the rows (15 minutes), at a
  row write per change.
- (c) **One counter per tenant** (a per-tenant object, or edge's Rate Limiting binding): exact over
  shards, but an RPC on every request's acknowledgement path and a hot object per busy tenant; the
  binding counts calls, not bytes, and is approximate. The even share per slot is D21's choice for
  active series and keeps the sum within the limit; its cost is the same: a tenant whose senders
  sit on one slot reaches that slot's share first.
- (d) **400 or `partial_success`** for spans over the limit, as metrics' new series get: a retry would
  fix it after the wait, so it is a 429, which OTLP and Loki senders retry, and D77 already makes a
  429 store nothing.
- (e) **Query limits that may raise as well as lower**, or control writing query's camelCase names:
  the limits are sized to the query isolate (D62, D81, review of D81 M-2), and an admin key of the
  tenant may PUT limits, so a tenant could widen its own budget (the signals review's r2 relied on
  it not being able to). Raising stays the operator's, through `QUERY_LIMITS`.
- (f) **Active log streams** (metering a log batch's stream ids as series, BATCH.md proposes it), or a
  separate span count: the cost of spans and logs follows their bytes (flush and compaction are
  priced per MiB and per thousand rows, D82; R2 by bytes); not built.
- (g) **A default rate** for every tenant: production's span and log rates are not known (the switch
  is D91's), and a default below them would refuse the owner's own data. Not set by viz. The operator
  sets one per tenant, or a ceiling in `LIMIT_CEILINGS`, which caps every tenant from the moment the
  ingest Worker runs with it (edge reads it; no record has to be written). Re-publishing every
  tenant's record when the ceilings change was the alternative (review M-3's second fix): it needs
  a pass over every tenant's control object and a KV write each, at a deploy, and leaves tenants
  without a record uncapped until each is written; reading the ceiling where the rate is read needs
  neither.
- (h) **An empty window for a request larger than the allowance** (D85 as first built): starves it
  while the tenant's other senders write (review M-2). Replaced by the overdraft.
- (i) **`LIMIT_CEILINGS` checked only where it is read** (as revised once): a typo in one
  deployment-wide value stops every tenant's traces and logs at the first request after deploy, and
  control read the same value the other way (re-check M-6). Now checked by the same parser before a
  release, and failing closed in both readers.
- (j) **Another rule for a rate change** (second re-check B-1, m-12). The level in bytes drained at
  the latest rate (as revised twice) charges history at the new rate: 2 MB stored at 10 MB/s owed
  32 minutes when the rate fell to 1 KiB/s, and a raised rate drained the time since the last batch
  at the new rate. Capping a carried level at the new allowance (plus one admission), the
  reviewer's suggestion, bounds that but forgives an overdraft at every change, each change of rate
  between edge isolates holding different records (up to 30 s) admitting one more request, and
  makes `Retry-After` wrong while the cap holds. A level in time needs no rule: a batch is charged
  once, at its own rate. Its cost: a debt run up at a low rate is not shortened by raising the rate
  (the operator who raises it for an overdrafted tenant waits for the debt, or the tenant's level is
  forgotten at the next eviction past 15 minutes). An operator cannot forgive a debt by raising the
  rate: only time, or the expiry of the rows that carry it (an eviction more than 15 minutes after
  them), does (third re-check m-14).
- (k) **An index for `batch.rate`**: a column added by `ALTER TABLE` lies after the payload, so the
  rebuild reads the overflow pages of each rated row that still holds its payload (at most the
  tenant's buffered bytes, up to `tenantMaxBytes`, once per tenant after a restart). A partial
  covering index would avoid that at one more row write on every rated append (billed); not built
  until the rebuild is measured as costly.
- (l) **`Retry-After` as the shard computes it, unbounded**: true, but hours after one large request
  at a low rate, which a sender either honours (and holds or drops its data that long) or clamps.
  Bounded at 15 minutes, the time a row is kept, with the whole wait in the message: a sender retries
  every 15 minutes at the cost of one refused request and resumes within 15 minutes of the level
  allowing it.

**Why.** It closes the one volume gap with the mechanism the system already trusts (an even share per
slot, refused in the shard before anything is stored, D21 and D77), adds no storage write and no
call to the acknowledgement path, and refuses explicitly and retryably. The query half gives the
operator control's API for limits that existed but could only be set by hand in KV, without letting a
tenant raise what the isolate can serve.

**Would change if.** Self-service tenants arrive (then a daily byte budget, (a), and a default rate per
plan, (g)); a tenant's senders are so uneven that an even share refuses it well below its limit
(then per-slot shares weighted by what each slot took, or (c)); a shard's rebuild after eviction is
measured as costly (it reads the tenant's rated batch rows back as far as a level could still be
draining, at most what the alarm keeps, and the payload pages of those still holding a payload; then
(k); modelled, not measured); log
streams turn out to cost more than their bytes (then (f)); or the owner wants a tenant above the
deployment's query limits (then a separate operator-only field, never the tenant's own PUT).

**Not done here** (found while reading; out of D85's scope): control's metric query fields
(`query_max_series`, `query_max_samples`, `query_timeout_seconds`, `query_max_range_days`,
`query_concurrency`) and `samples_per_second` still have no reader; query rate and concurrency and the
longest query range exist for no signal; the web app's Settings does not show the new fields. A
tenant's PUT of its limits replaces the whole `limits:<tenant>` record, so query limits an operator
wrote by hand into that record (camelCase fields) are erased by the tenant's next PUT (this predates
D85; review m-5). The fix is an operator-only record or field, which is a contract change of its own.

## D86. A dashboard draws a chart within ten screens of the window when its answer arrives; a chart further away waits, and a chart drawn far off screen is laid out at once

Entered 2026-12-05 from `app/README.md` ("Decisions (fourth review)"), after the fourth design
re-review's D-B3 (a panel scrolled into view while the dashboard loads stayed an empty box for 200 to
460 ms) and the fifth's ruling on how its row is measured.

| Decision | Alternatives | Why | Would change if |
|---|---|---|---|
| A chart within ten screens of the window is drawn in the task its answer arrives (where its panel is, read in that answer's render); a chart further away waits in its reserved place and is drawn when it comes within ten screens, when the page is idle, or in the frame that brings it into view. A chart drawn more than a screen off screen is laid out in its answer's task, so the frame a jump causes only paints. An answer that arrives between a scroll and its frame does not draw a chart that frame will not show | Draw off-screen charts when idle (round 3: a jump during the load found them empty, D-B3); draw each in the frame it enters (measured 250 to 400 ms: a jump to the end brings three or four into view, 20 to 45 ms each at 4x) | Measured here: drawing them as they arrive no longer delays the panels on screen (the round-3 cause, the document's first number format, is made when the page is first idle), and a jump then needs only a frame: `jumpPaint` p75 58 to 110 ms (desktop) and 31 to 69 ms (phone) over the fourth and fifth reviews' sessions, against the round-3 build's 190 to 290 in the same sessions | A dashboard far taller than ten screens; or the chart draws in a few ms; or the row is judged by the posted task after the frame (`jumpGap`) rather than the paint, which the fifth review ruled against |

The row is judged by the chart's paint as Element Timing reports it (`jumpPaint`), the fifth
review's ruling, valid while every text element of the chart shares one paint time and none
precedes the jump; `app/e2e/measure-dashboards.cjs` checks that in every run. Whether the system's
`tools/speed.mjs` adopts a paint-time end point is the system owner's, open.

## D87. The monitors list draws one chart out of sight when it is first idle, so a monitor's chart is the chart code's second run

Entered 2026-12-05 from `app/README.md` ("Decisions (fourth review)"), after the fourth design
re-review's M-B1 (a monitor's chart painted 105 ms after its answer, desktop, pooled).

| Decision | Alternatives | Why | Would change if |
|---|---|---|---|
| Once per document, when the monitors list has drawn and the page is idle (at most 2 s later), one chart is drawn out of sight (`visibility: hidden`, inert, hidden from assistive technology) and removed in the same task, with the colour map it kept | Leave the first draw cold; a warm-up in the chart itself (the system's); a smaller warm-up chart (tried: the task fell from about 43 to about 39 ms, the cost being the code's first run) | Measured here: the system chart's first draw in a document costs about a third more than later ones at 4x CPU; with the warm-up, M-B1's row was met (66 and 57 ms against 103 and 80) | The chart warms itself, or its first draw is cheap; or a press that lands in the warm-up matters more than the chart's first paint: **measured in the fifth review (n-o7)**, such a press waits 44 to 97 ms (desktop) and 69 to 111 ms (phone) of input delay, over the press row's 50 ms. Kept for now; starting the warm-up on the first pointer movement (no help to a finger) or dropping it are the owner's choice |

## D88. A key expires within 3650 days and before 2038; a KV write that breaks KV's limits is set aside, anything KV throws is retried

Entered 2026-12-05, from the third review of the keys change (`design/reviews/d83-keys-r3.md`,
N3-1); rewritten the same day after the fourth (`design/reviews/d83-keys-r4.md`, N4-1 to N4-3 and
the hanging mutant), and amended after the fifth (`design/reviews/d83-keys-r5.md`, N5-1 to N5-4: a
revocation row that breaks a limit is now set aside too). This entry replaces the earlier D88, which set a write aside when KV *threw* a
TypeError, a RangeError, or an API answer of 400, 413 or 414. The fault predates D83 and D84; it is
reachable through the keys API.

**Since D114 (d)** (2026-12-24) the outbox writes each KV name on its own (`control/src/outbox.ts`), so there
is no head for a row to block and no drain to bound. What this entry decides still holds: KV's limits are
checked before the write, only a row that breaks one is set aside, with its audit entry, a key's record
becoming a delete, and whatever KV throws is retried. "Head", "behind it" and "drain" below describe the
outbox as it was.

**The fault.** control publishes to KV from its outbox strictly in order (`control/src/tenant.ts`
`drainOnce`), and a row that fails stays at the head, so nothing behind it is published. A key's
expiry is its KV record's `expiration`, and the KV binding takes that as a 32-bit count of
seconds: a key expiring after 2038-01-19T03:14:07Z made every `put` of its record throw (measured
here, local workerd: a TypeError, "Value out of range"). One admin call with
`"expiresAt": "2099-01-01"` stopped every later KV write of the tenant for good. Deletes and
disables then answered `kv: "pending"` while the deleted key's record stayed in KV, enabled, and
edge kept accepting it (the review's W2).

**Why the earlier version was replaced.** Classifying by what KV throws cannot tell a refusal from
a failure: the binding raises a TypeError for its own argument check *and* for a lost connection
(N4-1). With the earlier rule a transient failure on the only admin key's new secret set that write
aside for good, and the tenant locked out when the overlap ended (reproduced with an injected fault).

**Decision.**
- *A cap* (contract first, `control/openapi.json`): `expiresAt` on `POST /keys` must be no later
  than `maxExpiryMs(now)`, the earlier of now + 3650 days (`MAX_EXPIRY_DAYS`) and 2^31 − 1 s less
  7 days (the longest rotation overlap), or the call is refused with 422 `field: expiresAt` (N4-2:
  3650 days alone passes 2^31 s from 2028-01-22). The app offers at most a year already. A key made
  before the cap with a later expiry is published with its record ending at KV's limit
  (`KV_MAX_EXPIRATION_S`), earlier than the key: it fails closed in 2038 rather than blocking the
  outbox now.
- *KV's limits are checked before the write* (`kvLimitBroken`, `KV_LIMITS`): a key over 512 bytes,
  a value over 25 MiB (both documented by Cloudflare), or a `put` with an expiration past 2^31 − 1 s
  (measured in local workerd; Cloudflare documents no maximum expiration, N5-3). Only a row that breaks one,
  which no retry can change, is set aside (`setAside`): taken off the head, and the drain goes on
  with the rows behind it. A key's record (`key:…`) is not dropped: the row becomes a delete of that
  record, so the key stops working on the data path instead of keeping whatever record KV held
  (fail closed); a key name KV cannot hold has no record to delete, and the row goes. Any other
  write is removed. Either way an audit entry records it: action `kv.refused`, by `system`, target
  `outbox` <seq>, with the KV key, the expiration, the limit broken and what was done (never the
  value). The call whose own write was set aside answers `kv: "refused"` (a value of `KvState`),
  and the app says so (the secret dialog and the enable note; `app/README.md`).
- *Whatever KV throws is retried*, a TypeError included: the row stays at the head, the call
  answers `kv: "pending"`, and the alarm retries it.
- *A revocation generation that breaks a limit is set aside like any other write* (N5-1), with its
  `kv.refused` audit row; the next revocation bump publishes a newer generation. (Round 4's N4-3 had
  it never set aside, which let one such row block every later write, key deletions included, for
  good and silently: the N3-1 fault again. A transient failure on it is retried, as on any row.)
- *The drain is bounded*: a row is set aside at most once in a drain, and a row met again in the
  same drain ends it (the alarm retries). No edit to `setAside` can make the drain loop; the
  round-4 "hanging mutant" now fails a test whose fake KV rejects after a 1 ms timer under a 5 s
  timeout, and the mutation harness counts a run past its time limit as "killed (timeout)".
- *Other fields checked* for the same fault: a key's record and a setting are small (a Durable
  Object row is at most 2 MB; KV takes 25 MiB), and every KV key control writes is `key:` plus a
  16-character id, or a section name plus a tenant id of at most 64 characters (KV takes 512
  bytes). A rotation's overlap is at most 7 days and a grant's key lasts the grant. Only the expiry
  could reach KV's limits; the pre-check covers the rest in case that changes.

**Alternatives.**
- *Only the cap.* It closes the one known way in, but a write that broke another limit would stop
  the tenant's revocations again, silently. The pre-check costs a byte count per row.
- *Classify by the error KV throws* (the earlier D88). Replaced: a TypeError is both a refusal and
  a lost connection (N4-1).
- *Drop a refused key record instead of deleting it.* KV would keep the last record it took, which
  for a disable or rotation is the enabled, older one: fail open.
- *Give up on any row after N attempts.* A long KV outage would then drop revocations.
- *A dead-letter table.* A schema change for rows the audit log already records; the value it would
  keep is a secret's hash, which the audit log deliberately never holds.

**Why.** A revocation is the write that matters most, and the outbox's order exists so that an
older value never lands after a newer one, not so that one bad row can stop the rest. Only what
can be proven permanent before the write is set aside, so a transient failure never loses a write.

**What remains.** 512-byte keys and 25 MiB values are Cloudflare's documented limits; the 32-bit
expiration is not documented (Cloudflare gives no maximum) and is measured in local workerd only,
where 512 bytes and 2^31 − 1 are taken and 513 bytes and 2^31 refused (review d83-keys-r5). A limit
production enforces that the pre-check does not know would be retried for ever and block the
outbox, as before D88; the audit log would not show it, but `kv: "pending"` would persist.

**Would change if** KV takes 64-bit expirations or changes a limit; a write is found that KV
refuses and the pre-check does not catch; or the outbox gets a per-row status that the API exposes.

## D89. Retention reaches an idle tenant: its maintenance marker comes due by each signal's own retention, and control asks for the tenant's maintenance run after a retention change

(Written 2026-12-05 from spike S20, `spikes/s20-retention/`. D88 was taken on the keys branch when
this was written; if another entry takes D89 first, this one is renumbered at merge. Revised the
same day after the adversarial review `design/reviews/d89-retention.md`. The revised (2), the
reason given for (e), "Undo" and "Cost of it" replace the first text. The first text sent the
request inside the KV outbox's drain and did not let a run tell a stale record. Revised again after
the re-check `design/reviews/d89-retention-r2.md`: a request given up on expires nothing, and the
revision is checked on the one read the expiry uses; this replaces "runs on what it reads".)

**What S20 found.** On a stage, an idle tenant's retention shortened through control (confirmed, 30
days to 1 for every signal) left data three days old answered by PromQL, Tempo and Loki: control
published `retention:<tenant>` to KV and nothing ran the tenant. A tenant's maintenance runs when a
flush asks or when the hourly cron finds its marker due, and the marker was computed with the old
policy, so the change waited up to the old number of days. Reading the code for the same window found
a second gap: the marker's retention due time looked only at the metric tables, so a tenant that
stopped sending kept its spans and logs past `trace_days` and `log_days` until its metrics expired,
and for ever when it had no metric file (with nothing else due, its marker was deleted).

**Decision.** (1) `maintainTenant` computes the retention due time per signal: the oldest day of the
metric tables with `metric_samples_days`, of `spans` and `trace_index` with `trace_days`, of `logs`
with `log_days`, each from the `keepDays` `expireTenant` applied; a signal whose expiry the ledger
refused, or whose files cannot be listed, is looked at again within the hour. (2) The maintenance
queue's message becomes a contract (`contracts/maintenance.ts`, `queue.maint` v1), and viz-control
is one of its producers.
- **The revision.** The published `retention:<tenant>` carries `revision`, the section's version,
  which only grows.
- **The request.** When the outbox has written a changed record to KV, the same transaction that
  deletes the row records the request as owed (`tenant_meta`, the highest revision). The Tenant
  object then sends `{ v: 1, tenant, retentionRevision }` to `viz-maint` with `delaySeconds` 120
  (`RETENTION_APPLY_DELAY_S`). The send is apart from the drain, and the one alarm retries it.
- **The consumer.** A run asked for a revision passes it to the janitor's `expireTenant`
  (`revisionAtLeast`), which reads the record once and compares the revision of that record, the
  one it would expire with, before asking the ledger for anything (re-check r2-m1). If the copy is
  older, has none, is absent or cannot be read, nothing is expired, and the consumer retries every
  message of the tenant. From the 5th delivery (`RETENTION_STALE_MAX_ATTEMPTS`, about 345 s after
  the change) it stops waiting: it logs that, still expires nothing with that copy, runs the rest of
  maintenance (compaction, the purge of keys already removed, the orphan sweep: none removes live
  data), and makes the tenant due within the hour, when the cron's run reads the record afresh.
  Expiring with the stale copy would gain nothing: a longer one expires less than the new policy,
  and a shorter one (a reverted shortening, a lengthening read stale) deletes what the current
  policy keeps. The first fix did that at give-up; the re-check reproduced it (r2-M1).

**Alternatives.** (a) Control writes the tenant's maintenance marker (due now) in KV instead of a
message. (b) Every tenant with data runs at least once a day (the marker never later than the next
midnight). (c) The query side filters out days past the tenant's retention at read time. (d) Send
the message at once, with no delay. (e) The message as an outbox row of its own kind. For (1): (f)
re-run every tenant with span or log files hourly.

**Why.** (a) puts a second writer on a key whose format and settle rules are stack's (a run that read
the marker before control wrote it rewrites it from what it computed, and control's due is lost), and
still waits for the next hourly cron. (b) and (f) make an idle tenant cost a Durable Object wake a day
or an hour, against "idle means free" (`stack/README.md`), for a change that happens a few times in a
tenant's life. (c) answers queries correctly but leaves the files in the Iceberg tables an external
reader sees, and in R2, and puts a KV read for the policy on every query. (d) A queue consumer
anywhere may read KV before the write reaches its location (KV says "up to 60 seconds or more";
training knowledge, not measured here), apply the old policy and compute its due time from it: the
change would then wait as before. 120 s is a margin, not a guarantee; a run that reads the old
record applies what a run just before the change would have; with the revision it is retried
instead. (e) was first rejected with "sending before deleting the row gives the same at-least-once
delivery". That was wrong: inside the in-order drain, a queue that was down held back every later
publication of the tenant, a key's disable included. The review reproduced it; that is its M-1. The
owed request is (e) in effect, kept in `tenant_meta` rather than as an outbox row of a new kind:
the outbox's drain stays KV-only, and the request still commits in the transaction that removes
the row.

**Undo (review m-4).** A confirmed shortening takes effect at the next run, usually about two
minutes later. No delay rule ("applies N minutes after the change") is added.
- **The evidence.**
  - An undo window never existed for a tenant that sends data. Every flush that writes asks for a
    run. On S20's stage a batch was flushed and run about 10 minutes after it was written. S18
    measured flush queue lag of 2.8–6.3 s under load (both measured on Cloudflare). Before D89,
    then, only an idle tenant ever had a window, and only by the accident this decision fixes.
  - The protection that exists is the confirmation. An unconfirmed shortening is refused with the
    fields and the days it would lose, and a dry run shows the change (both measured on S20). The
    confirmation now also says the deletion usually happens within minutes.
  - A delay rule would need the record to carry both policies and an effective time, and the
    janitor to apply the longer until then: a format change and a second due time per change.
    That is for an undo nobody has asked for.
- **What remains.** A shortening reverted within about a minute can still be applied by a run that
  reads the shortened record before the revert reaches it: a flush's or the cron's run (they name
  no revision), and the request for the first change, which reads a revision at least its own. The
  request for the revert never expires with the stale shortened copy, not even when it gives up
  waiting (since the re-check, r2-M1). `janitor/README.md`, "Known risks", says so.
- **Known, from the re-check, not changed.**
  - r2-m2: after a rollback of control and a re-upgrade with a request still owed, records the old
    release published carry no revision; the owed request names the older revision n, the run
    reads a record without one, takes it for stale and waits about 345 s before giving up (and
    then expires nothing, due within the hour). A delay, never a deletion.
  - r2-m3: a request whose run fails for another reason (for example `schema_too_new` during a
    deploy) on every delivery goes to the dead-letter queue after 6, and nothing re-sends from it:
    the idle tenant's marker keeps the old due date. As for any message; `stack/README.md`, "Known
    risks".

**Measured** (on Cloudflare, S20, 2026-12-05; `spikes/s20-retention/README.md`). Before (2): a
confirmed shortening at 09:11:47 left three-day-old metrics, spans and logs answered at 09:11:49 and
09:12:57, until a maintenance request was sent by hand. After (2), on a second tenant with nothing
sent by hand: the PUT at 09:33:17, the maintenance run at 09:35:21 (124 s later, CPU 13 ms) expired
all five of its old files, and PromQL, Tempo and Loki no longer returned them. (1) was not seen to
fire on the stage (it needs an idle tenant to reach a midnight past its retention); it is
verified locally (`stack/test/retention-due.test.ts`, two of three mutants killed and the third
equivalent, `stack/README.md`). Control's request: 3 tests, 6 of 6 mutants killed (`control/README.md`).
The 09:35:21 run is attributed to control's request by its timing (120 s plus the batch timeout).
The tail does not show the message, and a flush's request would look the same, but no flush ran
between 09:31:03 and 10:19 (tail) and the cron runs at minute 7. The revised (2), with the owed request and the revision, has run only in local
workerd; it was not deployed again.

**Cost of it (modelled from the code, not measured).**
- **Listing.** Each maintenance run lists the span, trace_index and logs files of the tenant: three
  more ledger `plan` calls, as it already did for the metric pair, all five issued at once since the
  review. Each returns every file of its table to find one day.
- **Messages.** One queue message per retention change, and per retry while a stale copy is read
  (at most 4 more).
- **Reads.** One KV read per run that a request names a revision for.
- **Control.** viz-control gains a producer binding to `viz-maint` and a `tenant_meta` row while a
  request is owed.

**Would change if.** KV gives read-after-write across locations, or the retention record moves into
a Durable Object the run reads (then no delay); the rollup tiers are built (their tables then join
the due time with `metric_5m_days` and `metric_1h_days`, and control's "left out counts as shortened"
for a tier gets its reader's default, D63); listing every table's files per run becomes expensive for
large tenants (then the ledger answers the oldest day per table itself).

## D90. A flush run may read the ledger's watermark again before each segment, to pass over what a concurrent run of the stream admitted meanwhile; it is off by default, because at the production floor it cost ingest throughput

(Written 2026-12-05, from S19, `spikes/s19-signals-on/README.md`, question 1. **Rewritten the same day
after its adversarial review** (`design/reviews/d90-flush-recheck.md`); it replaces the first version,
which turned the re-read on by default on the strength of the floor-0 rounds alone. No format,
contract or protocol change.)

**What was found** (measured on Cloudflare). Under load the flush queue delivered several messages for
one stream close together and ran three or four invocations of it at once. Each listed every pending
segment and read the ledger's watermark once, so each read, encoded and wrote the same segments, and
the ledger answered each replay `ok` (D30's idempotence). At the shard's floor 0, 1,613 of the 1,802
flush files of the hot span shard in one round already existed, and runs listed 12–14 segments.

**Decision.** `FlushOptions.recheckAdmitted` (and the consumer's option, and `FLUSH` on a stage): before
each segment after the first, a run reads the committed watermark again and passes over a segment
`isAdmitted` (same incarnation, at or below the watermark); anything not passed over is written and
replayed through `report`, which still decides contiguity, incarnations and the ledger going back.
**Off by default**: production flushes as before S19, the watermark read once per attempt. The read
itself asks for a range no file matches ([2^53 − 1, 0]); the range [1, 0] it used read every live
`metric_series` row of the tenant to return nothing (review M-3), and that once-per-attempt read is
on every flush, so the narrower range is kept whatever the option.

**Measured on Cloudflare** (stage `s19`; 8 clients × 30 requests of 8,200 spans on `s19-load`, closed
loop; spans/s acknowledged over the round; flush wall time and files from a sampled tail; the hot
shard is `/2`). S19's first run, build `af849a6` (which also took `addUnit`'s answer as the
watermark), one round an arm:

| Round | Arm | Floor | 429 | Spans/s | Flush wall p50 | Hot shard unrecorded p50 |
|---|---|---|---|---|---|---|
| n1 | re-read | 5 s | 63.0 % | 20,747 | 3.4 s | 29.9 MiB |
| o1 | before | 5 s | 56.3 % | 26,046 | 2.3 s | 22.4 MiB |
| o2 | before | 0 | 49.2 % | 28,717 | 7.6 s | 58.3 MiB |
| n2 | re-read | 0 | 51.1 % | 26,991 | 7.8 s | 58.1 MiB |

The first version of this entry quoted the floor-0 pair only (review M-2). The fix pass then ran the
commit that ships (`48c5e3f`) at the production floor of 5 s, three rounds an arm alternated A B B A A B,
the arms differing only in `FLUSH={"recheckAdmitted":false}` (a redeploy between arms):

| Round | Arm | Accepted | 429 | Spans/s | Flush wall p50 | Hot shard files that already existed | Hot shard unrecorded p50 |
|---|---|---|---|---|---|---|---|
| a1 | re-read | 233 / 240 | 52.9 % | 22,438 | 3.4 s | 38 of 269 (14 %) | 26.9 MiB |
| b1 | before | 240 / 240 | 51.9 % | 27,244 | 2.6 s | 72 of 306 (24 %) | 20.7 MiB |
| b2 | before | 233 / 240 | 55.3 % | 22,863 | 3.1 s | 98 of 328 (30 %) | 22.7 MiB |
| a2 | re-read | 227 / 240 | 61.9 % | 21,287 | 3.9 s | 42 of 252 (17 %) | 27.2 MiB |
| a3 | re-read | 234 / 240 | 48.2 % | 23,562 | 2.9 s | 18 of 250 (7 %) | 22.7 MiB |
| b3 | before | 233 / 240 | 58.2 % | 24,359 | 3.2 s | 102 of 326 (31 %) | 24.3 MiB |

Re-read: 21,300–23,600 spans/s, mean 22,400. Before: 22,900–27,200, mean 24,800 (−9.6 % with the
re-read). The ranges overlap (a3 is above b2), but in each adjacent pair the re-read was lower (a1/b1
−18 %, b2/a2 −7 %, a3/b3 −3 %), as it was in S19's first pair (−20 %): four of four. The 429 rate did
not separate (means 54 % and 55 %). The saving is real too: the hot shard's files that already existed
fell from 24–31 % to 7–17 %. One run in a2 ended with an exception (logged by class only, `Error`, so
its cause is not known; the message was retried and the round's end state was clean).

**Why off.** At the production floor the tenant's ingest ceiling is the flush of its hotter stream
(D82, "Since S19"), and the re-read puts one ledger call, on the tenant's single-threaded ledger that
three or four concurrent runs, `addUnit`s and `recorded`s already queue on, in front of each next
segment's write. What it saves is R2 writes at the ceiling (about 60 PUTs a round on the hot shard
here: about 2 M PUTs, under US$10, a month if a tenant sat at the ceiling all month, modelled); what it costs is up to
a fifth of the ceiling in these rounds. The ceiling matters more. Both sides ran the consumer's defaults;
neither was tuned further (no `logStallMs` or `maxConcurrentRuns` sweep).

**Alternatives.** (a) On by default (the first version): costs ingest at 5 s, above. (b) Conditional:
re-read only after a sign of a concurrent run (a PUT answered `exists`, or `writeSegment` returned null),
or issue it alongside the next segment's write instead of before it; not built or measured in the time
the fix pass had. (c) Take the watermark `addUnit` answers instead of a read: only what that run's own
unit did (a mutant showed the read alone decides). (d) A per-stream lease so only one run flushes a
stream: removes the duplicate listing and reads too, but needs expiry and takeover rules and a contract
change. (e) Deduplicate in the queue consumer: only within one batch; the duplicates came from different
invocations.

**Would change if.** (b) is built and measured at 5 s, alternated, with no throughput cost: then it goes
on. Or the duplicate invocations cost enough (R2 class A operations, CPU, the queue's invocations) to
outweigh the ceiling: then (b) or (d).

## D91. Traces and logs go on in production for `main` in the release after the one that carries S19's fixes, both switches at once, with the ceilings S19 measured stated for the owner to accept

(Written 2026-12-05, from S19, `spikes/s19-signals-on/README.md`. The pull request that carries this
entry does **not** set either switch; it carries the fixes S19 found (D90, the logs rows price) and
this plan. The switch is the next pull request, below.)

**Switched in #21** (2026-12-05, after #19, which carried S19's fixes, merged as `45f25dd`). That
pull request sets both vars as (2) below says and nothing else in production; tenant `main`'s
retention (3) is set through control after its deploy, not by it. The five deploy tests now test what
is true: `stack/wrangler.test.jsonc` may differ from production's config by the switch (the stack's
tests set it per test); the scenarios of the first release over `fb77292` (`domains.test.mjs`,
`upgrade-production.test.mjs`) run on the release before the switch, #19's tree, which is what
production received, by removing the two vars from the generated configs
(`deploy/test/fake-account.mjs` `releaseBeforeSwitch`); and the refusal is kept and made exact: the
switch release over `fb77292` is refused, exit 3, with exactly the three floor problems (publisher
at schema 3, query and ingest unstamped) and nothing uploaded, by plan and by deploy, and once a
release at the floors serves, the switch release goes on and its rollbacks behave as below (to the
release before the switch, allowed; to `fb77292`, refused). Mutants of the release gate on a copy:
11 of 11 killed (`deploy/README.md`, "Rollback floors").

**What stood between them and production** (DESIGN §6.4, D82 "Would change if"): the 429 rate at load
(S18's third run), the hot span shard, the `clientDisconnected` alarms, how often a reader is refused
under write pressure (M-1), logs compaction on a closed day, and the owner's acceptance of the
ceilings. S19 answered each on Cloudflare: the 429 rate is a closed-loop client meeting the same
capacity (about 27,600 spans/s a tenant on two span shards at floor 0, 22,500–30,800 at 5 s) with
twice the attempt rate, nothing lost; one shard of two is hotter whenever few senders dominate, and
sets the tenant's ceiling; a `clientDisconnected` alarm is one the object moved or deleted in the
last tens of milliseconds before it was due, and loses nothing; no reader was refused for the ledger
not catching up, but at those write rates a search of the newest seconds is refused by size before it
plans; logs merges used at most 0.40 of their price, open day and closed, none killed.

**Decision.** Two releases.
1. This pull request (fixes, no switch) merges and deploys as any release; it must serve before the
   next one. That is what the rollback floors require (D64, D69: a release that sets `INGEST_SIGNALS`
   is refused, exit 3, nothing uploaded, unless viz-publisher, viz-query and viz-ingest are at their
   floors **as they serve** and in the release). Production was not read here, so whether it already
   serves a release at the floors is not known; after this release it does. **What this release
   changes in production's flush, metrics included** (review of D90, M-3): D90's re-read ships off,
   so the order of a run is as before S19; the one watermark read per attempt now asks the ledger for
   a range no file matches ([2^53 − 1, 0]) instead of [1, 0], which read every live `metric_series`
   row of the tenant to return nothing (local: at most 2 rows read a call against one a series file;
   on the stage, with 3 live series files after compaction, about 7 rows a call against 5, measured
   on Cloudflare; at production's scale of live series files the old range's cost was modelled by the
   review, not measured).
2. The switch: one pull request that adds `"INGEST_SIGNALS": "traces,logs"` to `stack/wrangler.jsonc`
   `vars` (viz-ingest: edge, flush, the ledger, compaction) and `"QUERY_SIGNALS": "traces,logs"` to
   `query/wrangler.jsonc` `vars`, both at once; merging it deploys them. Setting the first in the
   repository's config makes five deploy tests fail as they stand (`deploy/test/configure.test.mjs`
   70, `domains.test.mjs` 91 and 95, `upgrade-production.test.mjs` 197 and 198, tried here): one
   compares `stack/wrangler.test.jsonc` with production's config, and four model a release over an
   older production (2026-11-19, `fb77292`) and are now, correctly, refused by the floor. That pull
   request updates them (the test config's allowed differences; those scenarios' serving versions at
   the floors, or the switch stripped in them), which is why it is not folded in here.
3. Tenant `main` through control's settings, before or right after (2): retention `trace_days` 7 and
   `log_days` 30 (proposed; both default to 30); the pool stays the default `shared/c1` with `spread`
   2 (span and log shards 0 and 4, computed from the routing code; `spread` 4 would be 0, 2, 4 and 7,
   a raised spread being the safe change, D82 (d)); no per-tenant signal ingest limit (none exists
   before D85; the shard's 64 MiB a tenant and edge's limits bound it). The query limits stay at their
   defaults (`maxFetchBytes` 16 MiB, `maxQueryFetchBytes` 512 MiB, `maxSpans` 18,000, `maxLogRows`
   30,000, 30 s).

**Alternatives.** (a) The switch in this pull request: refused at deploy if production does not
serve a release at the floors, and breaks the five deploy tests above; tried and taken out. (b) Ingest
first, queries in a later release: data would arrive with no reader; `QUERY_SIGNALS` only reads, and
turning it off again is a plain revert with no floor. (c) A per-tenant switch in control instead of a
deploy var: not built; production's tenants are the owner's. (d) Wait for a faster flush of one
stream or a third span slot: the ingest ceiling is backpressure (429 with `Retry-After`), not loss, and is
far above what one owner's services are likely to send (not measured: production was not read); the
ceiling to compare with `main`'s rate is the search one, about 600 spans/s (modelled), below. (e)
`trace_days` 30: hintless trace by ID reads every `trace_index` file the tenant holds (D81), so a
shorter span retention bounds it; logs are read by window and stream and keep 30.

**Why.** Every limit found refuses explicitly and retryably (429 with `Retry-After` at ingest; 422
naming the limit, or 503, at query); **nothing acknowledged was lost, measured** in S19's fix pass
(every acknowledged span, log record and metric sample of the run counted in the stored files'
Parquet footers after flush and compaction: 11,775,200 spans, 164,000 records, 600 samples, exactly,
and nothing of the 44 requests refused 429 stored; the first version of this entry inferred it from
the end state, review of D90 M-4); and compaction's price is above what it used for every table
measured (spans up to 0.82, logs 0.40). The duplicate flush writes S19 found remain (D90's re-read
ships off, since it cost throughput at the 5 s floor): they cost R2 writes, not data.

**The ceilings to accept** (measured on Cloudflare in S19 unless marked): ingest of one tenant on two
span shards, 22,500–30,800 spans/s at the floor of 5 s, set by the hotter shard; beyond it, 429s. In
bytes, which is what binds: one stream's flush gives up about 5.6 MiB/s of the shard's span batches
(456 MiB in 82 s through the hot shard), and S19's spans were small (about 69 bytes a span as sent:
563,135 bytes of OTLP protobuf for 8,200 spans), so a service with larger spans reaches the ceiling at
proportionally fewer spans/s. **The ceiling that binds first is trace search, not ingest** (modelled
in S19 from 942 MB of `trace_index` for about 15.7 M spans): a search of a window works while the
tenant has written fewer than about 9 M spans in the 4 h around it, an average of about **600
spans/s**, some 40 times below the ingest ceiling; above it, searches of that window are refused 422
(`max_query_fetch_bytes`). Logs compaction is priced at 25 ms per thousand rows from 4 closed-day
invocations over one hour of logs at 13,500–15,300 rows a MiB (at most 21.3 measured); **not
measured**: logs much denser than that (short lines) and a closed day of many hours, whose merges sort
more than linearly; a run is held to 15 s of modelled CPU and a merge to 8 s, so a kill needs the price
to be more than twice too low. A
trace search of the newest seconds while the tenant writes near that rate is refused 422
(`max_fetch_bytes`: its unflushed span batches overlapping the window are over 16 MiB); once the
tenant has written about 9 M spans in the 4 h around a window, any search of that window is refused
422 (`max_query_fetch_bytes`, modelled from 942 MB of `trace_index` for about 15.7 M spans); D81's and
D62's ceilings for trace by ID, searches far in the past, span-local `rate()` and logs stand.

**How to watch it, and roll back.** After the switch's deploy: the gateway answers `/v1/traces`,
`/v1/logs`, Loki push and the Tempo and Loki read paths for `main` (404 before); the workflow's smoke
and release record (its `floors` entry says what each floor Worker served); Workers analytics for
viz-ingest's queue invocations (errors 0; maintenance CPU under 15 s, and logs maintenance's CPU
against its modelled price, until a 24 h closed day of short lines has been measured), the ledger's
SQLite rows read (Durable Object analytics for viz-ingest's `Ledger`: release 1 should lower them,
since a flush's watermark read no longer walks the series rows; and if D90's re-read is ever turned on,
one more `plan` a flushed segment), the flush queue's lag, the
flush log line (`flush <tenant> <shard>: …`, `awaiting_log` rare), the Durable Object alarms
(`clientDisconnected` expected, `scriptThrewException` not, except at a deploy). Roll back with a
pull request that removes the two vars: viz-query answers 404 at once; edge answers 404 to the
signal paths and the data stays, flushed, compacted, published and readable again when the switch
returns (the floors keep every Worker that reads it; a rollback below them is refused).

**Would change if.** The owner does not accept a ceiling (then that switch stays off and this entry
is rewritten); production's span rate approaches a third of the measured ceiling (then `spread` 4
for the tenant); searches of recent windows are needed at high write rates (then the tail's batches
cut by time, or split execution).

## D92. A page head's line takes room only as a line, and says when it is waiting; the two lists share one layout; the top bar wraps below 640 px

Entered 2026-12-09 from `design-system/reviews/page-spacing/`, after the owner saw that the empty
Monitors and Dashboards pages were "slightly different". Measured here (Chromium, the mock, 1440 and
400 px): the Monitors list's first run, its error at 1440 px and its first wait started 4 px lower under
the title than the Dashboards list's (62 against 58 px), because its sub-line held a plain space when it
had nothing to say: a line of no height whose `space-1` margin still counted. A monitor opened by its
address drew a head 8 px tall while it loaded (its title, state line and sub-line held a plain space),
where a dashboard's head held its two lines with a no-break space.

**Extended the same day** after the independent design review (`design-system/reviews/page-spacing/review.md`,
approve with changes: M1, m1, m2, m3, n1), and for the top bar, reported from the demo stage. The first
entry's rule (every head line at least one line tall; an `:empty` line not drawn) is replaced by the explicit
form below, and the two list pages were made one layout. The first row is the first entry as amended; the
others are new. The second review (`review-2.md`, approve with changes: N1, N2 majors; N3, N4, N5) amended the rows on the title and actions, the free-length sentences, the two lists and the top bar, as each row says.

| Decision | Alternatives | Why | Would change if |
|---|---|---|---|
| A state line or sub-line of `vz-page-head` with nothing to say is **not rendered**; one **waiting for its words** is rendered empty with `data-waiting` and keeps one line; `data-lines="2"` keeps two lines, waiting or not. An unmarked empty line takes no room (`:empty:not([data-waiting])`). Never a space or no-break space as a placeholder. Replaces the first entry's "every line at least `1lh`, `:empty` not drawn", which told waiting from nothing by a space against an empty string (review n1) | The first entry's rule (works, but the meaning is in a character nobody can see, and a stray space reserves a line); a no-break space in each waiting line (the rule lives in each page's source) | The markup says which it is, so a reader, a test and the CSS agree; `app/e2e/spacing.cjs` fails a drawn line with no words that is not marked waiting | A head line needs to be drawn shorter than one line |
| **The title is never blank**: while a monitor or a dashboard opened by address loads, its title is its kind ("Monitor", "Dashboard"), as its not-found page says, or its name when the page knows it; its state line waits, its sub-line (a monitor's notifications, a dashboard's intent) keeps two lines. A dashboard's actions (Panels/Text, Refresh) do not depend on the data and are drawn. **A monitor's row of actions is reserved empty** (`vz-controls[data-waiting]`, a control tall) and holds no button until the monitor is read (second review, N1, replacing the first round's Refresh drawn while it loads) | Refresh drawn while loading (the first round: at 400 and 320 px it stood where the green Acknowledge landed, so a tap meant for Refresh could acknowledge an alert other people see); the row the monitor will have, disabled (unknowable before it is read: a quiet monitor has only Refresh, an acknowledged one Unacknowledge, so some button still lands on another); Refresh first in the row (at 1440 px the row is right-aligned and Silence would land where Refresh stood) | The head has its final shape from the first frame, and no tap aimed at the loading page can land on a different control: `spacing.cjs` `[taps]` checks every control's box while loading against every other control's box once loaded, at 1440, 400, 360 and 320 px, on both lists and on a monitor and a dashboard opened by address | The page can know the monitor's actions before reading it (from a list it came from, where it already shows them) |
| Below `breakpoint-narrow` a head whose title block holds a state or sub-line puts its actions **under** it (`flex-basis: 100%`); a head of a title alone keeps them beside it while they fit (review m1) | Leave the wrap rule alone (a loading monitor's Refresh sat beside "Monitor", then dropped under the name: 44 px of movement at 400 px); every head's actions under the title at 400 px (moves Explore's "Copy link" for no gain) | Loaded, those heads already wrap at 400 px; the rule makes the waiting head do what the loaded one will | A head with a sub-line has actions narrow enough to sit beside its words at 400 px |
| A monitor's sub-line and a dashboard's intent are sentences of free length: the head reserves **two** lines of them. Where they take more, what is under the head moves when they arrive (measured, `spacing.cjs` allows exactly that and prints it): a dashboard 20 px at 400, 360 and 320 px; a monitor 20 px at 400 and 360 px, and **98 px at 320 px** (its state line, "Firing since 18:47 (31 min)", takes two lines, +26; its sub-line three, +20; its actions, Acknowledge, Silence… and Refresh, two rows where one is reserved, +52). Under the head only the waiting line is drawn, and it is replaced, not moved; no control lies under another (`[taps]`) | Reserve three lines and two rows of actions (an empty band under every head at 1440 px, and a quiet monitor has one button); reserve by width (a guess at text length per breakpoint); shorter words in the state line (it is the monitor's state, said once) | Two lines and one row are what these take at 1440 px and on most phones (400, 360 px); the 320 px figure is the narrowest width the system supports | The residual shows up in a review or in measured shift above 0.01; then reserve by width |
| **The two lists are one layout** (review m3): the head holds the title and a two-line sub-line (`data-lines="2"`): the count on the first line and how fresh the list is on the second ("7 monitors, 2 firing." / "Evaluated 1 min ago."; "4 dashboards." / "Read 12 s ago."), each short enough for one line at 320 px, so the reserved lines are always filled (second review, N2: the first round's "7 monitors: 2 firing, 1 without data, … Evaluated …" took three lines at 360 and 320 px and moved the filters 20 px; N3: a one-line "4 dashboards. Read just now." left an empty reserved line, 45 px from its words to the filters against Monitors' 24). The count is said once: the caption says the order ("By name.", "Attention first.") and how many match only when a filter narrows the list; the empty states no longer repeat "There are N in all" (N4). The filters are a `vz-controls vz-filters` row **under the head** on both, every filter a labelled field, drawn in every state but the first run, disabled while what it offers is unknown; a search takes what the row leaves up to `overlay-min` and a select is half `overlay-min`, so the row is one row at every width down to 320 px and does not change when a select's options arrive. First run, nothing matched, error, waiting and populated have the same regions at the same heights on both lists, and the same space from the last words to the filters, at 1440, 400, 360 and 320 px (`spacing.cjs`) | Filters in the head's actions (a search does not fit beside a title at 400 px); the per-state counts in the sub-line (three lines on phones; the table and its marks say each state); "7 monitors, 5 need attention." (the default filter's caption already says "5 of 7 monitors need attention"); reserve two lines only while waiting (a one-line sub-line would move the filters up 20 px when it arrives) | Two pages of the same kind look and move the same at every width, so the owner's "slightly different" cannot recur between them | A list's count line needs more than one line at 320 px |
| **Below `breakpoint-narrow` the top bar is two rows** of its own height (`control-md` + `space-4`) instead of a scrolling strip: the four sections on the first row, never split; the name, the tenant and Settings on the second, the tenant and Settings at its right (CSS `order` below that width only; the name is not focusable, so focus follows the rows). Reported from the demo stage (on main too): at 400 px the bar cut "Settings" at the edge (Settings at 412–473 px, the tenant at 340–400, in a 398 px strip). The first round wrapped where items fell, which at 320 px put Help on the tenant's row (second review, N5). Replaces the scrolling strip of the design system's v5 review (m8) below that width; `spacing.cjs` checks every item whole in the window, the sections on one row and the tenant and Settings on their own below 640 px, and every link a 44 px target with a finger | Keep the strip and shorten the words (the items need 485 px in a 398 px bar); the tenant and Settings behind one "Account" menu button (one row, but Settings two taps away and the tenant hidden; the bar would still not fit the name, four sections and a button at 320 px); the name on the first row with the sections (they do not fit 320 px together) | Every item is whole and one tap away; nothing scrolls sideways; links are 48 px tall, above `control-touch` | A fifth section, which would not fit the first row at 320 px: then a menu is weighed again |

The first entry's numbers stand as measured then: a waiting monitor head grew 20 px at 1440 px when it
arrived instead of 104 px; now 0 px at 1440 px, 20 px at 400 and 360 px (the free-length sub-line) and 98 px at 320 px (the row above).

## D93. Public read mode in the gateway, for a live public demo: considered, not adopted (D97 is what the demo is)

(Considered 2026-12-09. Nothing on `main` implements it.)

**What was considered.** The owner asked for a demo that anyone can read without a key. The first
answer was a *public read mode* of a live stage: the gateway would lend the authorization of one
read-only key to a request that carries no credential, for an allowlist of read paths. A limit for
each client address, and one budget for all of them (per minute, and in total), would refuse a
request before any backend was reached, and the mode would end with the stage. It was built on the
branch `claude/cloudflare-observability-platform-ibaqya-demo` and ran there on a stage for about an
hour and a half.

**Why it was not adopted.** It is a new way into the gateway for a request without a credential, and
its security review was stopped before it reported. A live stage costs money for as long as it
stands: seven Workers, Durable Objects, R2 and a feeder every minute, about US$1.85 a week measured on
Cloudflare that day, against a stated worst case of US$8.70. Its visitors would have met the limits
as failures at load and in panels. And what a demo has to show, an incident with its monitors
firing, one recorded instant shows as well. The owner's decision the same day: "Frozen demo is fine."

**What is left of it.** The code stays on that branch (`deploy/gateway/src/public.ts`, its tests, and
the support for it in `deploy/`). None of it may reach `main` without the review it did not have. On
`main`, a request to a tenant's data without a credential is refused, in production and on every stage.

**Would change if.** Anonymous reading of live data is wanted (then this design with its security
review, or an anonymous identity that control issues and can revoke, which production would need).

## D94. The public demo has one hostname, `demo.viz.bitcru.sh`, a Workers Custom Domain of `viz-demo-frozen` and of nothing else

(Owner decision, 2026-12-09.)

**Decision.** `demo.viz.bitcru.sh` belongs to the Worker of the public demo (D97). It is a Workers
Custom Domain set by that Worker's own generated configuration (`demo/frozen/scripts/frozen.mjs config
--domain`), so Cloudflare makes and renews its DNS record and its certificate: no record is made by
hand, and no other hostname of the zone is touched. It is the one exception to the rule that only
production has hostnames (`AGENTS.md`). `deploy/` does not know it: a stage is still served on
workers.dev only, and a production deploy neither reads nor changes it (`deploy/lib/domains.mjs`
refuses to take a hostname that another Worker holds, and detaches only what the gateway itself
holds). It ends with the Worker: `frozen.mjs destroy` detaches it, which deletes its DNS record, and
deletes the Worker. Each deploy compares the account's custom domains before and after
(`demo/README.md`, "Deploy").

**Alternatives.** workers.dev only (the account's subdomain in a public address, and a long,
unfamiliar name); a path under `viz.bitcru.sh` (the demo inside production's Worker and its
release); `viz-demo.bitcru.sh` (accepted by the owner as a fallback, and not needed).

**Would change if.** The demo is deleted (then only production has hostnames again), or another
deployment outside production needs one (then the owner decides again).

## D95. A rule's health is stored when it changes, in the tick's transaction, a chunk of a group's rules per row; its evaluation time is restored from the heartbeat cursor

(Written 2026-12-09 from a bug reported on a live stage. D92–D94 were taken on other branches when
this was written; if another entry takes D95 first, this one is renumbered at merge. Revised the same
day after an adversarial review in two rounds, `reviews/d95-rule-health.md`: (2), (3) and (5)
changed, the alternatives (f) and (g) added. This text replaces the first version.)

**What was wrong.** A rule's health (`ok`, `err` and the error, data missing) and its last
evaluation lived only in the `Ruler` object's memory (`GroupRt.rules`, set by `setHealth` in
`evalGroup`, `ruler/src/ruler.ts`). An object rebuilt from storage (eviction between alarms, a
deploy, a reset) answered every rule as `unknown` until its group's next tick, so about half of the
30-second polls of `GET /api/v1/monitors` showed monitors as "not evaluated yet"; `/api/v1/rules`
did the same. The firing state was not lost: alerts are stored on transitions. `heartbeatMs` in
`contracts/rules.ts` said health was persisted with the cursors; it never was. Two more paths gave
the same symptom: a save of a group carried a kept rule's health only if the rule had an entry in
the group's alert map, which a recording rule and a rule that had only ever failed do not, so any
save of the group made them `unknown`; and a group moved to another shard (`exportGroup` /
`importGroup`) arrived without health. All three are fixed.

**Decision.** (1) A new table, `rule_health` (Ruler schema version 4, additive, `readableFrom` 1):
one row per (group, chunk of 200 rules in evaluation order), holding each evaluated rule's health,
error, no-data flag, evaluation time and duration (format `store.rule-health` v1; a body of another
version reads as nothing). (2) A tick stages health apart from memory, writes the chunks in which
some rule's health, error or no-data flag changed in the same transaction as its alert transitions
and hand-off rows, and adopts the staged health only after the commit. A tick that changes none of
them writes nothing. Errors are cut to 500 characters in memory and storage alike. They are compared
exactly, except for the counts the ruler's own messages carry, which move every tick while the error
stays the same ("exceeded limit of 1 with 7 alerts", `state_limit_exceeded` with its bytes and series,
`series_cap_exceeded` with the series returned): those are masked, so a steadily failing rule writes
nothing (review H-4). For those messages only, memory shows the latest counts and a restart the stored
ones until the next tick. Masking every number (the first fix) hid errors whose number is the meaning,
HTTP 429 against 400 or the host a series names (review round 2, R2-1). (3) The
constructor reads the rows back, an entry only from the chunk its rule's current position puts it in,
and deletes rows of a group that no longer exists or past a group's last chunk (review H-2, H-6); a
restored rule's evaluation time is the later of its row's and
its group's heartbeat cursor (every rule a completed tick evaluates carries that tick's time), and
the group's duration rides in the cursor. (4) A save rewrites the group's rows from the health it
carries for every kept rule, so a rule that left loses its entry; deleting or releasing a group
deletes them; a group bundle carries them (`GroupBundle.health`). (5) A release before this one
evaluates without updating the rows and rewrites the heartbeat cursor without the flag `ruleHealth: 1`.
A load that finds a cursor without it deletes every `rule_health` row of the tenant, in the
constructor, and the first tick writes the heartbeat with the flag whatever its period: every row
there is then was written by this release since that load. From then on a group has rows only once
this release has evaluated, saved or imported it, so trust is per group, and no restart can read a
row a release before them may have outdated. Any number from 1 up is read as the flag, so a later
release may raise it (with a new row format, say) without this one deleting its rows after a
rollback; rows of a format it does not know read as nothing (review round 2, R2-3). The first version trusted the rows again at the first heartbeat after
the roll forward, whichever groups that tick had evaluated: a group not yet due kept its stale rows,
shown as current after the next restart (review H-1, reproduced with two groups). One case remains: a
release before this one that evaluates, and is rolled forward before its own heartbeat (`heartbeatMs`,
5 minutes by default), leaves no trace, so its changes (a recovered rule, a group deleted and saved
again, a rule removed and re-added) are not seen, and the health shown is stale until the group's
next evaluation (up to its interval; review H-3).

**Alternatives.** (a) Write each group's health every tick, batched per tick: exact evaluation
times after a restart, but one more row per group per tick (43,200 a month per 1-minute group, about
$0.04, as much again as `setAlarm`; a shard of 64 one-minute groups, about $2.8 a month) and the end
of "a steady tick writes no rows", which tests and the cost model rely on. (b) A row per rule: no
positional chunks, but an engine outage that fails a 1,000-rule group writes 1,000 rows at each edge,
and a flapping engine writes that every minute. (c) One row per group without chunks: a 1,000-rule
group of long multibyte errors approaches SQLite's 2 MB value cap, and `maxRulesPerGroup` can be
raised. (d) Persist health only at the heartbeat, as the contract text said: `unknown` replaced by
health up to five minutes stale, the error included. (e) Mark restored times approximate in the API:
a contract change for a lag bounded by one heartbeat and cleared by the next tick. (f) For the roll
forward, the reviewer's other option: keep the rows and rewrite every group's rows from memory in the
transaction that first sets the flag. That keeps nothing more (memory is `unknown` for every rule after
a distrusted load, so every row would be deleted anyway), and a restart between the load and that
heartbeat would read the stale rows again unless they are deleted then too; deleting at the load is one
statement and holds whatever restarts come before the first tick. Flagging the cursor at the load as
well (tried first) changes a row of storage a release before versioning wrote, which COMPATIBILITY
forbids when such storage is adopted (`compat.test.ts`), so the first tick's heartbeat sets it.
(g) For errors whose numbers move: write a change confined to numbers at most once per `heartbeatMs`
(the reviewer's other option for R2-1). It bounds both the cost and the staleness for any message,
but needs a per-chunk write time in memory and still writes every five minutes for a rule that has
been over its limit for days; masking only the ruler's own counts writes nothing for those and is
exact for the rest, at the cost (accepted in round 1) of a row a tick for an engine whose text varies.

**Why.** Health is state a reader acts on, and storage is the only source of truth; but its time
moves every tick while what it says rarely does, and DESIGN §7 writes state only on transitions.
Storing it on change keeps the steady tick free and makes what the API shows after a restart true:
the health and error exactly, the time one at which the rule was evaluated, at most one heartbeat
old (5 minutes by default), until the next tick. **Measured here** (`ruler/test/health.test.ts`):
0 rows for a tick without a change, including a rule over its group's limit whose count moves every
tick; 1 row when one rule's health, error or no-data flag changes;
3 rows when an engine outage fails all of a 450-rule group, and 3 when it ends; the first evaluation
of a group writes one row per chunk.

**Would change if.** A reader needs exact evaluation times after a restart (then (a), whose cost is
stated above, or `heartbeatMs: 0`, which makes the cursor exact for one row per tick per object);
engine or sink errors that differ at every tick (a request id, a timing) become common, since each such tick then writes a row (bounded by (a)'s cost); or the detector status of anomaly and SLO rules, still
memory-only (`status`, `scored`), is needed after a restart.

## D96. Overlays stack by one scale of layer tokens in the design system, and the query editor's suggestions, their details and its error tooltip are drawn in the document's body, fixed to the window, on the popover layer

(Written 2026-12-09, `design-system/reviews/explore-layers/`. D92 to D94 are taken by other branches
and D95 is left to the ruler branch, so this entry is D96.)

**What was wrong.** On `main` the Explore query editor's suggestions were placed inside the editor
(`tooltips({ position: 'absolute' })`), and the query well round the editor clips what overflows it
(`.query-well { overflow: hidden }`, so that it does not scroll while the editor inside scrolls the
query sideways). Every suggestion list, label names, label values, functions and metric names, was cut
to the well's one line: at every point sampled over the list the page found the controls under it
(the range buttons, the From field, the chart), not the list, in both themes, at 1440 and 400 px. The
function details beside the list were cut twice, by the editor's own `overflow: hidden` on the
tooltip box as well. The lint tooltip of a syntax error was cut the same way. Nobody saw a suggestion.
Separately, the design system had no layer scale: `components.css` wrote eleven literal `z-index`
values (1, 2, 5, 6, 10, 20), the lint allowed any two-digit number, a table's sticky column and the
parts lifted inside a component shared one value, and the editor's tooltip took CodeMirror's own
500. On `main` that number did no harm only because the well's clip hid the list: the scrim was at
10 and the skip link at 20, so with the clip gone and no layer given, the list would be drawn over a
scrim and its dialog (the review's `tooltip-layer-dropped` mutant shows it). The audit's figures are
in the README of the review directory.

**Decision.** (1) The design system orders everything that stacks with seven `layer` tokens in
`project/tokens.json`, generated as custom properties like every token: `layer-raised` 1 (a part over
its neighbours inside one component), `layer-sticky` 2 (a table's first column), `layer-progress` 3
(a region's progress line), `layer-notice` 10 (a floating notice), `layer-popover` 20 (menus and
their sheets, the editor's suggestions, details and error tooltip), `layer-overlay` 30 (a scrim and
its dialog), `layer-skip` 40 (the focused skip link); the browser's top layer (a native modal dialog,
a popover) is above them all. Every `z-index` in the system and the app is one of them. `check.mjs`
fails any other `z-index` (a number, an offset from a layer, another token), in CSS, a style
attribute, CSS written by script and a style object in script (an editor theme's `zIndex`), and
fails the tokens unless each is a whole number above the one before it in that order, with no layer
outside it. (2) The editor's tooltips are placed in the document's body and fixed to the window
(`tooltips({ parent: document.body, position: 'fixed' })`), with `z-index: var(--layer-popover)` and
no `overflow: hidden` on the tooltip box. So no box round the editor clips them, the details stand
beside the list, and a scrim covers them. The list is anchored on the query well's box, through its
tooltip view's `getCoords`, CodeMirror's documented anchor hook. It therefore opens clear of the
well and its focus ring, not over the well's lower edge.

A margin or a transform on the list was rejected: either moves the box after CodeMirror has
measured it, which puts its below-or-above choice and its fit to the window out by that amount.
Where the details do not fit beside the list (a phone), they stand under it, or over it when it has
opened above the editor, and cover no option.

(These last two points were added in the review's second round.)

The design review (`design-system/reviews/explore-layers/review.md`) returned "approve with
changes", and the third round answers it. The error's tooltip is anchored on the well too, from the
well's left edge, and is no wider than the well, so it never reaches Run query beside it (M1).
CodeMirror places every tooltip in a room (`tooltipSpace`) that is the visual viewport, not the
layout one, less the page gutter (`space-4` below `breakpoint-narrow`, `space-6` above), and places
them again when the visual viewport changes, as when a phone's keyboard opens (m1, m4). Where the
window is too short for the list and its details on one side of the well, the list gives up rows
so the details keep at least two touch rows' height (or half the room, if that is less) (m2). The
token check rejects a `var(--layer-…)` that names no layer token (n1).

**Alternatives.** (a) Remove `overflow: hidden` from the query well and keep the tooltips inside the
editor: the well then scrolls, or grows with a long query, unless something else holds it, and the
tooltip stays at the mercy of every box and stacking context round the editor (a panel that scrolls,
a stacking context added later caps it under a sticky table head); it is also the page-spacing
branch's layout. (b) The top layer: put the tooltips in an element shown as a manual popover, as the
keys table's row menu is. It escapes every box and every stacking context, but a popover shown
before a dialog opens stays under it only by the order they opened, it would be over a scrim (a
`vz-scrim` is not in the top layer), and it needs a full-window element that lets the pointer
through and is reopened after every dialog. CodeMirror does not place tooltips in the top layer
itself. (c) Keep literal values and raise the editor's: fixes nothing that clips, and the next
overlay picks its own number again. (d) Tokens without a check: the swap of two values, or a literal
put back, would pass every test that does not happen to open both overlays at once.

**What the choice costs, measured.** Fixed tooltips follow the editor as the page scrolls
(CodeMirror re-measures on scroll; the e2e checks the gap to the well holds within 2 px after a
60 px scroll). The list sits outside the editor's DOM: it keeps `role="listbox"` and the editor's
`aria-controls` and `aria-activedescendant` point to it by id, which does not depend on where it
is; focus stays in the editor, as before (a press on a suggestion does not move it). Typing with the
list open, measured here (4x CPU, 20 runs per build, alternating, keydown to the next frame): the 75th
percentile was 32.9 ms on `main` and 33.8 ms after at 1440 px, and 31.9 ms and 31.5 ms at 400 px. That
is within noise. Both builds meet the 50 ms budget at that percentile, and both miss it on the same
few keys (the review directory's speed table).

**Would change if.** CodeMirror places tooltips in the top layer itself (then (b) without the
full-window element); the app gains an overlay that must be over a floating notice and under a menu
(then a layer between them, placed in the order and in `project/README.md`, Layers); a screen reader
is found to read the body-placed list out of order (then the list moves back beside the editor, in
a box that does not clip, alternative (a) without the well's clip).

## D97. The public demo is a recording of one instant: one Worker with the web app and a read-only API that answers as of it, metrics through the real query engine, everything else as a stage answered

(Owner decision, 2026-12-09: "Frozen demo is fine". Made instead of D93.)

**Decision.** The public demo, `viz-demo-frozen` (`demo/frozen/`), is one Worker with the web app's
build as static files and a small handler. It has no Durable Object, R2, KV, queue, cron or secret. It
answers as of one instant T, in the middle of an incident of a synthetic shop.

- **Metrics** are answered by the query engine itself (`engine/wasm-query`, the module viz-query runs)
  over Parquet files bundled into the Worker: the 25 hours up to T. The shop's generator makes them
  again from the feeder's seed, through the code a stage's data goes through (Remote Write body, edge's
  decoder and collector, the storage engine's `encodeSegment`). So any PromQL over those hours works, in
  Explore and on every dashboard. The snapshot is held to the stage: metric reads the stage answered
  after T are compared with the Worker's, byte for byte.
- **Everything else is what a stage answered at T**: dashboards, monitors with their histories, rules,
  alerts, and a list of trace and log reads. The list is `demo/frozen/requests.mjs`, one entry for each
  request a view makes; a new view is recorded by adding its requests there.
- **What it cannot answer, it says** (`contracts/public.ts`): 404 `not_recorded` for a read it has no
  answer to, 405 `read_only` for a write, and after its end 410 `recording_ended` on every path: as JSON
  from the API, as a small page elsewhere.
- **The document says that it is a recording.** The Worker adds one `meta` element, `viz-recording`,
  to the head of the app's document, with the instant, where the metrics begin, the notice, the page to
  open and a few queries that Explore offers to begin with. That is all that makes the app behave as
  one: it reads the element before it draws, and asks nothing for it. A deployment without the element
  (production, every stage) gets the app exactly as it is, with no request more.
- **The app on a recording** takes T as now (`app/src/lib/clock.ts`), so a range ends at T and starts no
  earlier than the metrics do. It says "A made-up shop in a payments outage, recorded" T "Not live, read-only." under the bar
  on every page. It shows ages against T ("8 min before the recording", "as recorded"), refreshes
  nothing, offers no action that would write, no sign-in and no key, and shows a refusal of the
  recording as an empty state ("Not in this recording") with a way back, never as a fault to retry. A query over
  the limit is not a refusal: the page says when it is asked again, and asks.
- **It ends by itself** at `EXPIRES_AT`, 2027-03-31T00:00:00Z, and its cost is bounded: requests and
  CPU only, one second of CPU at most for a request, and 120 engine queries a minute for an address.

**Alternatives.**

1. *A live stage, readable without a key* (D93). Live monitors, but a running cost, a new way into the
   gateway to review, and limits for visitors to understand.
2. *Recorded answers only.* Smaller, but Explore would answer nothing but the recorded queries, and
   every other time range would be "not in this recording". The engine fits a Worker, so metrics did not
   need it; traces and logs have it, until the app has views of them.
3. *The stage's own files as the snapshot.* The same bytes in principle, but it reads the stage's
   storage with the account's credentials, and a stage holds only the hours it was fed. The generator
   is deterministic, so its output, held to the stage's answers, is the simpler source.
4. *The app asks `GET /api/v1/public` at start* (as the first version did). One request before every
   page, in production too, to learn what the document can say.

**Would change if.** The demo should be live again (then D93, with its review); the recording should
be of another instant, or the app reads something that was not recorded (then it is recorded again:
`demo/README.md`); engine queries come to cost something (then a lower limit, or stored answers, which
never change).

## D98. Public documentation and the agents' way in: generated from the code, served by viz-gateway from one bundled file

Entered 2026-12-09 from the owner's question: how can the site be "immediately mappable and obvious for agents that might want
to access its MCP", with "a robust documentation section that is public, not only about the API, but also the MCP". Scope
from the research findings the coordinator relayed (P1 and the cheap part of P2); the owner decided the `Content-Signal` line
and that the MCP Registry listing comes after launch (2026-12-09). What is served, how it is generated and what is checked
is in `docs/README.md`.

| Decision | Alternatives | Why | Would change if |
|---|---|---|---|
| **viz-gateway serves the docs from one generated file, `docs/site.json`, bundled into the Worker** (pages, Markdown twins, discovery files, CSS, script and fonts; about 0.98 MB, 250 KB gzipped). Its paths are a contract, `contracts/site.json` | (a) Workers static assets beside the app's build; (b) a separate docs Worker or site; (c) a hosted docs product or a docs framework (MDX, a static-site generator) | Every docs response needs headers per path that static assets cannot give: `Link`, the page's CSP, CORS on the machine files, `Vary: Accept` and the Markdown answer for the same path. Static assets are answered before the Worker runs, so (a) would need the Worker anyway and a second upload path in the release. (b) adds a deploy unit and a second origin for agents to learn. (c) adds a dependency that ships text the tests cannot read and a design that is not the design system. One JSON import has no new resource, no new secret, and moves with the gateway's own release and rollback | The file outgrows a Worker bundle comfortably (several MB) or its parse shows in the gateway's startup time (then: static assets for `/docs/assets/` only); people other than engineers must edit the docs without a pull request |
| **The docs are generated from the code they describe**: route tables, scopes, limits, rate limits, error codes and OpenAPI from each service's source; the MCP tool catalog, schemas, annotations, resources and prompts from the MCP server's own answers to `tools/list` and the rest, asked in the build. Tests fail on drift both ways (code without docs, docs naming what the code does not have) and run every example through the code that would receive it | Hand-written reference pages; a catalog generated statically from `mcp/src/registry.ts` | Hand-written reference drifts the day a limit changes. Reading the registry would miss what the server actually answers (titles, annotations and scope filtering are applied by the server), and the P0 work is changing those now: asking the server makes each change flow into the docs with a rebuild, and the freshness test makes the rebuild required | The MCP server cannot run in Node any more (a Workers-only API at module load): then run the introspection in workerd |
| **Every page is also Markdown**, at its path plus `.md` and to `Accept: text/markdown` on the page's own path (`Vary: Accept`); `/` answers `/index.md` that way while a browser keeps the app | Cloudflare's HTML-to-Markdown conversion at the zone; Markdown only at `.md` | Agents fetch with `Accept: text/markdown` more and more; the zone feature converts every page including the app shell, cannot be tested here and is not per path. The `.md` paths stay for clients that cannot set headers | A client that sends `text/markdown` but wants the app (none seen) |
| **Discovery: `/llms.txt` (with the MCP URL in its summary), `Link` headers and `<link>` elements (`describedby`, `service-doc`, `service-desc`, `api-catalog`), a `<noscript>` in the app's document, `/openapi.json` (OpenAPI 3.1, one document of every HTTP API), `/docs/mcp/tools.json`, RFC 9727 `/.well-known/api-catalog`, and the MCP server card at `/mcp/server-card`, marked experimental (SEP-2127)** | `/.well-known/mcp*`, `ai-plugin.json`, `ai.txt`, an ARD or AI catalog, registry metadata, `llms-full.txt` | The ones built are standards or conventions clients read today, or (the card) cheap and generated. The others are unadopted or proposals in flux; `llms-full.txt` would be a megabyte that duplicates the pages an agent can fetch one by one. The MCP Registry listing (and its `/.well-known/mcp-registry-auth`) comes after launch, the owner's decision | A client or registry that viz's users rely on reads one of them |
| **`robots.txt` allows the docs and the discovery files, disallows the API and the app, names the sitemap, and says `Content-Signal: search=yes, ai-input=yes, ai-train=no`** | No signal; `ai-train=yes`; a crawler-by-crawler list | The owner's decision (2026-12-09): the docs may be used for search and to answer questions, not to train models. Note: if Cloudflare's managed robots.txt is turned on for the zone it may prepend its own rules (not checked here) | The owner changes it |
| **Two exact site paths sit inside the API's roots** (`/mcp/server-card`, `/.well-known/api-catalog`): allowed only while `routeOf` routes them nowhere, which `deploy/gateway/test/site.test.ts` holds; the app may not claim any site path (`parseApp`, `deploy/lib/app.mjs`) | Put the card under `/docs/` | Clients look for the card beside the endpoint and for the catalog at its well-known path | A backend needs one of those paths |
| **The app links to the docs from Help** (a Documentation section of plain links, served by the gateway, not the router) and its document carries the discovery links; the docs pages are a component of the design system (Docs: contents beside the page, a closed "Contents" disclosure below 640 px, code that scrolls and never wraps, Copy buttons only with script) | A link in the top bar; docs inside the single-page app | The top bar holds the four sections and, below 640 px, is two fixed rows (D92); Help is where a person looks for how-to. Docs inside the app would need script and a key to read | People cannot find the docs from the app (then: a top-bar link, through the design review) |
| **The deploy's smoke test checks the docs** (step 5: `/docs` with its `Link` and CSP, `/docs.md`, `/` as Markdown with `Vary: Accept`, `/llms.txt` naming `/mcp`, `/openapi.json` as 3.1, and an unauthenticated `POST /mcp` answered 401 with `resource_metadata` and `scope`); rollbacks pass `--no-docs` | Not checking the deployed docs | A docs regression is a deploy problem: the gateway serves them. A rollback may restore a release from before D98 | — |
| **The guide's key has `write` and `read` only** (2027-01-01). A command elsewhere that needs more says so in the line above it: which scopes will do, whether `admin` is one, and where to make such a key. A test takes each command's route and method and holds that line against the scopes the services ask for | Give the guide's key every scope the documentation uses; say nothing and leave it to the 403 | The key is the first one somebody makes, and it is pasted into a shell: it should be able to do no more than the guide does. The 403 comes after the failure, and three commands of one page gave it to everyone who followed the guide (DOC-F1, DOC-F2) | The guide itself needs more, or a key can be made for one command |
| **Getting started says that there is no sign-up**, whom to ask, and links to the public demo for somebody who has no key (2027-01-01) | Leave it out, as before; name an address to write to | A newcomer otherwise stops at step 1 and does not learn why. Which address to name is the owner's to decide, and there is none yet | viz gets a sign-up, an address, or a demo that ends (D97: this one on 31 March 2027) |
| **The codes of the monitors API and the error types of the query API are read from their source, and what to do about each is written by hand**; the build stops at a code without words (2027-01-01) | Take the words from the service's messages; code and status alone, as in the older tables | Whoever looks a code up has the code and the status already. The messages are made for one request ("the group … is managed by viz") and do not stand alone in a table | The API's errors get a `fix`, as the control plane's have |
| **The address that an error gives as its `type` leads to the row of its code** (2027-01-01): `/problems/<code>` is a redirect to `/docs/errors-and-limits#code-<code>`, kept for five minutes; the row says what to do, and is marked as the one the address names. Until then each of those addresses was a 404. The prefix and the page are in `contracts/site.json`; the build stops at a code without a row or without words, and words for a code that is gone stop it too | A page for each code; the address of the row in `type` itself; `about:blank`, which RFC 9457 has for an error without an address; no table, and the service's own `fix` alone | 80 pages of two lines each, in the contents and in the sitemap, help nobody to find the one. Clients may compare `type`, so it must not change when the page does: it stays as it was, and only what it leads to moves. The `fix` is for the request at hand, and somebody who reads a log has only the code | A code needs more than a line (then: a section of its own, and the redirect leads there), or clients follow the address by themselves and want JSON |
| **The pages go by what a reader wants to do** (2027-01-01): start, send, look, dashboards and alerts, administer, something is wrong, look something up. "Dashboards and monitors" became three pages; Concepts, Send from an application and Troubleshooting are new | A page for each API, as before; a page for each part of the app | Three people who read the old pages each stopped where one began with a route or a term instead of their task (DOC-R1 to DOC-R9). An application's developer found no sender for an application, and somebody on call found no message | The app gets editors for dashboards and monitors: then what a page shows first is the app, and the commands come second |
| **Troubleshooting has viz's messages word for word, as headings** (2027-01-01). A test finds each in the source of the services, and DOC-46 gets the first ones from a deployment | The codes' table alone; an explanation of each kind of failure | Whoever is on call has a text on the screen, and searches the page for it. A message that changes in the code and not on the page is worse than none, so a test holds them together | Every message carries a code with a row of its own, those of the Loki, Tempo and Prometheus forms included |
| **Each printed command is run on a deployment as it is printed**, by the end-to-end suite, one after the other as a reader would (2027-01-01) | Only what there was: each example goes through the code that would receive it, here | That check takes a command apart. It passed a guide whose first command failed in a shell, and would pass two commands of which the second needs what the first did not make | The pages get examples that cost money or change something that cannot be undone |
| **A page whose text has moved stays at its address**, leads on from each of its old headings, asks search engines to forget it, and is in no list (2027-01-01) | A redirect; a 404 | The part of an address after `#` never reaches a server, so a redirect takes everybody to the top of one page, when the text is on three. The app, old messages and other sites have such links | Nobody has asked for the address in half a year |
| **The heading that an address names is marked**, on every page, as the row of a code already was (2027-01-01) | Nothing, as before; a mark that fades | A link to one part is meant to end a search. On a page too short to bring that part to the top, the reader lands among thirteen headings and cannot tell which one was meant (`design-system/reviews/docs-by-task/`, DT-9). A mark that fades is gone before somebody who was called away looks again, and it is motion | The list beside the page shows which part is in view |
| **One short text, `docs/first-call.md`, begins `/llms.txt` and is in `/index.md`**: what a key is, one command that calls a tool, and where each kind of data is read and sent (2027-01-01) | Links alone, as before; the whole catalog of tools in `/llms.txt` | An agent that had only `/llms.txt` needed eleven requests and 46 KB for "how is checkout latency", and went wrong on how a tool is called and where logs are read (DOC-R10). Every agent pays for what stands there, so it is as short as one call allows | Agents read the catalog (`/.well-known/api-catalog`) or the server card by themselves |

Reviewed 2026-12-10 by two reviewers who had not seen the reasoning: security, merge after fixes
(`design/REVIEW.md`, "Public docs and agent discovery (D98): security review"); design, reject on two blockers and five majors
(`design-system/reviews/public-docs/review-1.md`). The revision that answers them adds, within this decision and without
replacing any row: an HTML 404 for a person under `/docs/` (the JSON one for everyone else), a CORS preflight on the machine
files, noindex and `Disallow: /` off the canonical origin, a sandboxing CSP on every file that is not a page, and `private`
caching for answers chosen by `Accept`. The constraint that follows, no shared cache in front of the gateway, is in
`deploy/README.md`. A second design review (`design-system/reviews/public-docs/review-2.md`, by another reviewer who had not seen the reasoning) rejected the revision on one
blocker and two majors, all in presentation (the 404's ways forward, the mono weight of table keys, the contents' focus ring);
the revision that answers them changes no row: the 404 names its nearest page by title in a list of standalone links, so the
gateway now fills that list from `site.notFound.titles`, and the system's standalone link is at least `control-touch` wide with
a coarse pointer.

Measured here: the page weight and first paint of the docs are in `design-system/reviews/public-docs/README.md`. Not measured:
anything on Cloudflare in this work (no deploy); the MCP 401 the smoke test expects is what mcp's source and tests say and what the research measured on production.

## D99. The authorization server accepts Client ID Metadata Documents: an https URL as client_id, fetched by the authorization page under fixed bounds, and approved from a signed snapshot of what the page read; dynamic registration stays as the fallback

(Written 2026-12-10 on the MCP-auth branch. D98 is the public docs branch's, so the OAuth entries of
this branch are D99 to D105.)

**What was wrong.** MCP 2026-07-28 ("Client Registration", read 2026-12-09) makes Client ID Metadata
Documents the registration a client tries after a pre-registered id and before dynamic registration
(DCR), which it calls deprecated. Claude, Claude Code, ChatGPT and VS Code publish such documents
(fetched 2026-12-09: `https://claude.ai/oauth/claude-code-client-metadata`,
`https://chatgpt.com/oauth/client.json`, `https://vscode.dev/oauth/client-metadata.json`), and Claude
uses one only when the authorization server advertises `client_id_metadata_document_supported: true`
and `none` among its token endpoint methods. viz advertised `false`, so every client fell back to DCR.

**Decision.** (draft-ietf-oauth-client-id-metadata-document-03, read 2026-12-09; `control/src/cimd.ts`.)
1. The metadata says `client_id_metadata_document_supported: true` whenever registration is configured
   (`OAUTH_CLIENT_KEY`). DCR is kept and is not marked deprecated in the metadata: neither the draft
   nor MCP defines a marker.
2. `/oauth/authorize` with an `https:` client id checks the URL before anything else and never fetches
   one that names an IP literal (any notation the URL parser would rewrite, IPv6, IPv4-mapped), a
   single-label or special-use name (`localhost`, `.local`, `.internal`, `.arpa`, `.test`,
   `.example`, `.invalid`, `.onion`, and the private-use `.lan`, `.home`, `.corp`, `.intranet`,
   `.private`, `.localdomain`), a port, user information, a query, a fragment, a dot segment, a root
   path, upper case, or a host of this deployment (its origin or a host alias); at most 512 characters.
3. The fetch: one GET, `Accept: application/json`, no credentials, `redirect: "manual"` and every 3xx
   refused (the draft: MUST NOT follow), one 5 s deadline over the headers and the whole body, the body
   read from the stream up to 5,120 bytes and refused past it (a `Content-Length` over it refused
   before reading), 200 and a JSON media type only. 429, 5xx, a network failure and the deadline are
   transient (503 with `Retry-After`), anything else terminal (400). Neither is ever redirected to the
   client (the draft §6.1) and neither is cached. The page, which anyone can open, says only "could not
   be read just now" or "does not serve a usable client metadata document"; what the fetch found goes to
   the operator's log, without the URL (review A2: otherwise viz reports the status of any https path to
   anyone, from Cloudflare's addresses). A refusal of the URL itself, before any fetch, is said in full.
4. The document: `client_id` equal to the URL (simple string comparison), `client_name` 1 to 400
   characters (shown made safe, as DCR names are), 1 to 10 `redirect_uris` each acceptable here, no
   `client_secret`, no shared-secret method, not both `jwks` and `jwks_uri`, `none` among the methods it
   offers (assumed when it names none, the draft §5), `grant_types` and `response_types` (when given)
   including `authorization_code` and `code`; unknown fields ignored, a known field of the wrong type
   refused. ChatGPT's document names `private_key_jwt` as its method but offers `none` too, and is
   accepted as a public client.
5. A valid document is cached in the isolate for its `max-age`, at least 0 (`no-store`, `no-cache`,
   `private`: not kept) and at most 3,600 s, 300 s by default, 256 documents, least recently used
   dropped first.
6. Fetches are limited per document URL and requesting network with D70's source binding under a key
   of their own (`d:u:<hash of the URL>:<network>`, 120 a minute; the network is an IPv4 address, an
   IPv6 `/48`, or `workers` for Workers egress, `documentNetwork`), then per URL from every network
   with the larger `/48` binding (`d:U:<hash>`, 1,200 a minute per location), and failed fetches per
   target host on the `/48` binding too (`d:f:<host>`); once a host has failed that often, no URL of
   it is fetched for the window unless this isolate holds a copy of that URL. A document past its
   freshness is kept as the last valid copy, at most `CLIENT_METADATA.staleMaxSeconds` (3 hours) past
   it, and served only when that URL's own fetch fails for a moment or its own budget refuses
   (stale-if-error); a fetch that finds it gone or invalid drops it, and so does a successful fetch
   that says `no-store`. The page says when it shows such a copy, and when it was read. All fail open,
   as D70's checks do; the page itself is already limited per network. (Revised after the review,
   finding A1: keyed by host alone, failed fetches of made-up paths on `claude.ai` spent the budget of
   Claude Code's real document there, and stopped it connecting at that location. Revised again after
   its second round: keyed by URL alone, one network could spend the budget of VS Code's document,
   which says `no-store` and so is never held (B1); and a URL with a held copy was served it even after
   its host had failed often, so a withdrawn document could still be approved for 24 hours (B2).
   Revised a third time after its third round, C1: the network share was counted per IPv6 `/64`, the
   unit the page's own source limit counts, so one `/48`, or any ten `/64`s such as a home `/60`, could
   spend the whole 1,200; now one `/48` or one IPv4 address spends at most 120 of a URL's 1,200 at a
   location, and refusing a URL to everyone there for a minute takes ten distinct `/48`s or IPv4
   addresses keeping it up, or a Worker plus nine others.)
7. What the page read is signed (HMAC-SHA-256 under a key derived from `OAUTH_CLIENT_KEY` with its own
   salt; format `id.oauth-client-document` 1) into the request handle the person approves, so the
   approval does not fetch again and approves exactly what the person saw: it refuses a snapshot that is
   missing, forged, for another client id or signed more than 60 minutes ago (`iat`). The snapshot
   also signs when its content was fetched (`fetched`, never after `iat`; a fresh copy from the cache
   keeps its own fetch time too) and whether it was a copy past its freshness (`stale`, since
   `fetched < iat` cannot tell a cached copy from a stale one; added after the consent page's second
   design review, R2-1). A client bound in the tenant takes the document's current name and redirect URIs at each approval.
   The page shows the document's URL under "Described at", the one verified fact about the
   client (the draft §10.6), and says what that is worth: it shows only where the description is
   published, and anyone who can put files on that host could have written it (review A7, and the
   design review of the page, C1); when the redirect URI's host is not the client id's host, the page
   says where the approval code goes instead. The dry-run approval answers the same facts as fields
   (`publishedOn` with the URL's host, the URL and when it was read, `readAt`; `warnings`;
   `contracts/oauth.ts` `OAuthApproveAnswer`, C3). For a stale copy both say the same two sentences:
   viz could not read the address again just now, this is the copy it read a stated time earlier (a
   duration and the UTC time), and the description may have changed since (R2-1, R2-3). A bound client keeps
   the fetch time of the content it was last bound or updated from; content fetched earlier and
   approved later changes nothing about it, and its redirect URI is checked against the client's
   current ones (review A3; ordered by fetch time, not signing time, after round 2, B3: a stale copy
   signed later must not roll a client back). The token endpoint accepts the URL as the client id it
   compares with the grant's.

**What a Worker cannot enforce.** Where the name resolves. `fetch()` resolves and connects inside the
runtime, with no hook between the two, so a public name whose DNS answers a private, loopback or
link-local address cannot be refused before the connection (a separate DNS-over-HTTPS check would not
bind the connection to its answer: rebinding). What stands in for it: IP literals are refused here,
Workers refuse to fetch IP addresses at all (Cloudflare's known issues, read 2026-12-09), only port 443
is reachable, the response is bounded and must be a JSON client document naming the URL, nothing of a
failed fetch reaches the client, and a Worker's subrequests leave from Cloudflare's network, where viz
has no private network to reach.

**Alternatives.** (a) Keep DCR only: works, but every client re-registers per connection (D101) and the
consent page can show only a self-asserted name, never a verified origin. (b) Fetch at approval instead
of signing a snapshot: the person approves what a second fetch says, not what they read, and the
approval becomes a network call inside the tenant's request. (c) Follow up to N redirects with each
target checked: the draft forbids following. (d) Resolve the name with DNS-over-HTTPS first and refuse
private answers: no binding to the connection, a second network dependency, and Workers already cannot
reach a private network. (e) Store documents in KV for all isolates: a cross-isolate cache of
third-party content, and a write path, for a request that happens once per connection.

**Why.** It is what the clients now try first and what the specification prefers; it gives the person
one verified fact (the URL's host); and its risks (SSRF, oversize, slow servers, caching what is
invalid) are bounded by rules that can each be tested without the network.

**Would change if.** Cloudflare exposes the resolved address to a Worker or an egress policy (then
refuse private addresses after resolution); a client needs `private_key_jwt` (then client
authentication with the document's keys, a new decision); the draft changes its size or caching rules.

## D100. A registered loopback redirect URI matches the same URI on any port

**Decision.** `contracts/oauth.ts` `redirectUriMatches`: a requested redirect URI matches when it is
equal to a registered one, or when a registered one is `http://<h>[:<port>]<rest>` with `<h>` one of
`127.0.0.1`, `[::1]` and `localhost`, and the requested one is `http://<the same h>[:<any port>]<the
same rest>`, path and query character for character. A non-loopback URI never matches on another port;
the host must be the same as registered (a `localhost` registration does not admit `127.0.0.1`); the
requested URI must itself be acceptable; the code is bound to the exact URI the request named, and the
token endpoint compares exactly, as before. Used at the authorization page and at approval.

**Why.** RFC 8252 §7.3: the authorization server MUST allow any port for a loopback IP redirect, since
a native client listens where the system lets it. Claude Code's published document lists
`http://localhost/callback` and `http://127.0.0.1/callback` without a port. RFC 8252 §8.3 advises
against `localhost`, but the clients use it, and it is matched the same way (the page already warns
that any program on the computer can receive a loopback code).

**Alternatives.** (a) Exact match only: Claude Code and VS Code cannot connect with their documents.
(b) Any loopback host for any loopback registration: widens what a registration names, for no client
that needs it. (c) Ignore the path too: a different program on the same computer at another path is not
the registered one.

**Would change if.** A client needs `https` on loopback, or a loopback alias other than these three.

## D101. A tenant's 50-client bound evicts the least recently used client with no live grant before it refuses

**Decision.** (This form replaces two earlier ones; see the notes below.) At approval, when a tenant
already holds `OAUTH_LIMITS.clientsPerTenant` (50) bound clients, one client with no live grant (no
grant unrevoked and unexpired) is deleted in the same transaction, and recorded in the approval's audit
row (`after.evictedClient`; one audit row per mutation). Preferred, least recently used first, is a
client that can be bound again unchanged: one identified by a metadata document (each authorization
carries a fresh snapshot), or registered less than 24 hours ago (its registration is still
approvable), or whose last grant ended more than `OAUTH_LIMITS.clientEvictableAfterDays` (7) days ago.
When none qualifies, the least recently used client with no live grant is evicted all the same. Refused
(409 `too-many-clients`) only when every one of the 50 holds a live grant: the bound can fill a tenant,
but only with clients that can act. Registrations themselves are still stateless and signed (D44); an
unbound one still expires after 24 hours.

(Revised after the review's second round, finding B4, which replaces the second form "refused when
none qualifies". That form's own text claimed the bound never filled a tenant, but 50 registered
clients that each held a grant in the last 7 days and have none now refused every new application for
up to 7 days (`control/test/oauth.test.ts`, "D101 after round 2 (B4)"), in the case the decision was
made for. A client evicted this way, if it keeps an old registration, cannot be approved again: the
422 says to remove viz from the application and add it again. That is one application asked to
reconnect, against every new one refused.)

(Revised the same day after the review, finding A4, which replaces the first form "any client with no
live grant". A registered client that keeps its client id and was evicted more than 24 hours after it
registered could never be approved again: approval answered 422 `registration-expired` to the person,
and nothing tells the client to register anew. Of the two remedies the review offered, this one was
chosen: the other, refusing old unbound registrations at the authorization page, cannot tell a client
evicted from this tenant from one bound in another, since the page knows no tenant, and it would refuse
registrations bound elsewhere. What remains: such a client evicted after 7 idle days, or forgotten by
the alarm after 30 as before D101, cannot be approved again; the 422 now says to remove viz from the
application and add it again.)

**Why.** Clients that use DCR (Claude's fallback, Cursor) register anew on each fresh connection, so a
tenant that connected and disconnected 50 times was refused for 30 days, until the alarm forgot the
idle clients (`control/test/oauth.test.ts` connects 60 times in a row now). A client with no live
grant cannot act; the alarm deletes it after 30 days anyway.

**Alternatives.** (a) Raise the bound: postpones the same refusal. (b) Deduplicate registrations by
name and redirect URIs: names are self-asserted, so one client could take another's row. (c) Count
per source network: DCR is stateless, there is nothing to count against before approval. (d) Any
client with no live grant, in no order of preference (the first form): strands registered clients
that keep their id when others could have given way (A4). (e) Keep a record of evicted client ids and
approve their old registrations: a table that grows with every eviction, for a case the 7-day
preference mostly avoids. (f) Refuse when no client qualifies (the second form): fills the tenant for
up to 7 days with clients that cannot act (B4).

**Would change if.** A client row is found to carry something a person relies on after its grants end
(then keep it and refuse, with the list of clients to revoke).

## D102. A resource per host the gateway serves: on a host alias, /mcp and its metadata are served there and name that host's resource; the authorization server issues tokens for it; one issuer. Amends D75 points 2 and 3

**What was wrong.** D75 answered `/mcp` and the protected resource metadata on `vis.bitcru.sh` with a
308 to viz. A client given `https://vis.bitcru.sh/mcp` follows it to metadata naming
`https://viz.bitcru.sh/mcp`; RFC 9728 §3.3 tells it not to use that, and both official SDKs refuse
(`mcp/test/clients.test.ts`, the counterfactual: SDK v2 2.4.0 and v1 1.32.2 each throw before
registering). D75 said so ("its discovery cannot succeed") and asked people to reconfigure, but a
client cannot tell them why.

**Decision.** (1) The gateway forwards `/mcp`, `/.well-known/oauth-protected-resource/mcp` and the root
form on an alias host, as it does the data paths, with the same `Deprecation` and `Link` headers. The
authorization server's own paths stay 308 to viz. (2) viz-mcp, reached on a host in
`VIZ_HOST_ALIASES`, is the resource `https://<alias>/mcp`: its challenges, step-up and metadata name
that host, the authorization server is still `https://viz.bitcru.sh`, and introspection asks for that
audience. Any other host is the canonical resource; an unreadable list is no alias. (3) viz-control
issues tokens for `<origin>/mcp` and `https://<alias>/mcp` (`contracts/oauth.ts` `oauthResources`):
the authorization request names one (the origin's when it names none), the grant stores it, the token
endpoint requires the grant's own, so a token is good only at the address it was issued for. One
issuer, `https://viz.bitcru.sh`. (4) `deploy/configure.mjs` gives `VIZ_HOST_ALIASES` to every Worker
that declares it (control, mcp), not only the gateway. When an alias is removed, its grants are refused
as D75 refuses the old origin's. (5) A grant for an alias resource is honoured only when it was
created at or after `ALIAS_GRANTS_NOT_BEFORE_MS` (2026-12-10T00:00Z, `contracts/oauth.ts`). Before D75
vis was the origin and its grants named `https://vis.bitcru.sh/mcp`; from D75's release until D102's
no grant for that resource could be created (authorization refused it), so the cutoff falls between
the two and separates them exactly. It is applied at code exchange, refresh and introspection, and
each is tested (`control/test/alias.test.ts`; the code exchange after the review's second round, N20). Grants from before D75 stay refused: `invalid_grant` at the token
endpoint, `audience` at introspection, nothing spent. (Added after the review, finding A5, which noted
that D102 otherwise brought them back without anyone acting, and that a leaked refresh token of one
would work again. Of the two remedies offered, the cutoff was chosen over revoking them in a migration
with an audit row: it needs no schema step and no write to every tenant, and an unused old grant ends
on its own within 90 days. Production has served these endpoints since 2026-11-19, `deploy/README.md`,
"The first release over the 2026-11-19 production", so such grants may exist; the repository cannot
say whether any does.)

**Alternatives.** (a) D75 as it was: clients given the old URL cannot connect, and cannot say why.
(b) Two issuers: rejected in D75 (mix-up attacks; control is built for one). (c) Accept either resource
on every token: two audiences with no end, against D75's alternative (g). (d) Redirect on the alias
only after discovery: a client discovers at the URL it was given, before any redirect would matter.

**Why.** RFC 9728 lets one authorization server serve several resources; MCP clients check the
resource against the URL they were given, and the issuer only against the metadata URL they fetch from
the resource's document, which is viz's. So the alias can be a resource of its own without OAuth being
"served under two hosts", the concern of D75's alternative (d).

**Would change if.** The alias is removed (D75 point 6); a client is found that checks the
authorization server's host against the resource's.

## D103. The root protected resource metadata URL answers 404, naming the path form

**Decision.** `/.well-known/oauth-protected-resource` (no path) answers 404 with
`{ error: "not_found", resource_metadata: "<host>/.well-known/oauth-protected-resource/mcp" }`, CORS
open, cacheable for 300 s. The path form is unchanged, and every 401 from `/mcp` names it.

**Why.** RFC 9728 §3.3: a document found at the root must name the origin as its resource, or the
client MUST NOT use it. The old root copy named `<origin>/mcp` (unusable by a strict client), and a
document naming the origin would send a client to ask for a resource the authorization server refuses.
Claude and the SDKs look at the root only when the challenge has no `resource_metadata`, and viz's
always has it.

**Alternatives.** (a) Keep the copy: helps only a lenient client that ignores both the challenge and the
path form, and misleads a strict one. (b) Describe the origin: invalid_target at authorization.

**Would change if.** viz serves a protected resource at the origin itself.

## D104. An OAuth token is offered every tool a person could grant it; an API key, only what its scopes allow

**Decision.** `mcp/src/registry.ts` `toolsFor`: for an OAuth identity, every tool whose scopes are all
OAuth scopes, whatever the grant holds; calling one the grant lacks is answered 403
`insufficient_scope` with that tool's scopes (index.ts `stepUp`, unchanged), which MCP clients turn into
a request for more scopes. API keys are unchanged.

**Why.** Step-up is how MCP clients get write access after starting with read-only scopes (viz's
challenge asks for `read dashboards:read monitors:read`), and a client can only call a tool it was
offered: with the grant's tools only, no write tool was reachable and step-up never happened.

**Alternatives.** (a) Ask for every scope up front: the person approves writes nobody may use. (b) List
the extra tools under a separate name or a flag: no client reads it.

**Would change if.** Clients come to request scopes for unlisted tools (then list only the grant's).

## D105. Dashboard changes are three tools, one per effect, and every tool's annotations are fields of its definition, held to its behaviour by tests

**Decision.** `write_dashboard` (modes `dry_run`, `propose`, `apply`) is replaced by
`preview_dashboard_change` (read-only; needs `dashboards:write` and `read`, because the control
plane's dry run needs the write scope), `propose_dashboard_change` (writes a proposal only: not
destructive, not idempotent) and `apply_dashboard_change` (needs `dashboards:apply` and `read`;
destructive, since it replaces what a dashboard shows, though revisions are kept; agents still need
`agentsMayApply`). `ToolDef` declares `readOnly`, `destructive`, `idempotent` and `openWorld` for every
tool; MCP annotations and the REST tool list publish them. All tools are closed-world. `annotate`
(which refuses until there is an annotation store) is a non-destructive writer. A call to
`write_dashboard` is told which tools replaced it. `mcp/test/annotations.test.ts` checks the hints
statically and by behaviour against the real control plane.

**Why.** MCP clients decide from annotations whether to ask the person before a call (read-only tools
are often run without asking). A single tool with a mode argument could only carry one set of hints,
and the old ones (`destructiveHint: false` for a tool that could apply) were false for one mode.

**Alternatives.** (a) Keep one tool, mark it destructive: every preview then asks the person. (b) Two
tools (preview, and write with propose or apply): the write tool's hints are true only of one mode
again.

**Would change if.** MCP annotations gain per-argument effects.

## D106. A deploy tries again when Cloudflare does not find yet what it has just made, a version or a Worker, for at most 60 s

**Decision.** Phase 2 deploys a version the run made through `deployFresh` (`deploy/release.mjs`):
read it until the API shows it, run `versions deploy`, and on Cloudflare's 100146 ("version could
not be found") alone, read the deployment (already at 100% is done) or deploy again with backoff.
A Worker that did not exist before the run goes out through `deployNew`: on 10007 ("This Worker does not
exist on your account") alone, the whole `wrangler deploy` runs again. Both stay inside the one freshness
budget the secret re-reads use (`VIZ_FRESH_READ_MS`), which `deploy.sh` sets to 60 s wherever it runs,
production or a stage; `release.mjs` alone, and the tests, keep 10 s. Past the budget the deploy stops and
says that running the same command again is the remedy, not a new commit.

**Why.** Measured on Cloudflare: `versions deploy` of a version uploaded 24.7 s earlier answered 100146
though the version list showed it (deploy of `5538e83`, 2026-12-10); the release rolled back and a re-run
passed. First deployments of a stage stopped on 10007 in each of three trials, at one to four Workers each,
and a person had to know that the cure is to run the command again. 60 s is chosen above the one lag that was
timed, not measured as a bound. A longer wait only delays a deploy that would otherwise fail; it never lets a
missing key or version through.

**Alternatives.** (a) No retry: a transient Cloudflare inconsistency fails a production release, or a first
deployment. (b) Retry any error: hides real failures and can deploy twice. (c) Separate variables for a
version, a Worker and a secret: several budgets for the same read-after-write lag, with no measurement that they
differ. (d) After 10007, only the triggers again (`wrangler triggers deploy`), since the version is uploaded:
wrangler's command does more after the upload than that (the workers.dev address, the deployment itself), and
which of it had happened is not known.

**Would change if.** Cloudflare's lag is measured (a stage that times reads of fresh versions), or either
answer is seen past 60 s, or the secret re-reads need a shorter wait than promotion.

## D107. A person approves an MCP client on a page of the app, `/connect`, which control's `/oauth/authorize` opens for a browser and answers with the request's facts; a request has one approval

(Written 2026-12-24.)

**What was wrong.** `GET /oauth/authorize` answered everyone with a `text/plain` page, whose way to approve was a
`curl` command with an admin key. On a phone the page lost its columns and there was no way to approve at all. The
page's words are the work of two security reviews and two design reviews of D99 to D105, and each of its facts is kept here
(the table of where each went: `design-system/reviews/mcp-approval-page/README.md`).

**Decision.**
1. *The page is the app's document `/connect`* (`app/src/connect/`), drawn outside the app's shell and router, in a chunk of its own.
   It uses the key of the tab when the tab is signed in to viz, and otherwise asks for one: also in a window that another page opened,
   to which the browser gives a copy of what the tab before it held.
2. *A browser gets there by a page, not a redirect.* `/oauth/authorize` has three forms, chosen by `Accept`
   (`authorizeForm` in `control/src/oauth-http.ts`). A request that names `text/html` gets a small HTML page, the
   door: one script that opens `/connect` with the same query, and, for a browser that runs none, what this is, the rule
   and a link to the text form, which a browser gets as a page whose lines fit its window. Everyone else (a wildcard, `application/json`, no `Accept`) gets plain text, as
   before: its words are for people and may change, its last line, `request: ` and the handle, is for programs and does not.
   The door checks, fetches and counts nothing: it is the same for every request.
3. *The facts come from control.* The page asks `/oauth/authorize` with the query it was opened with and the media type
   `application/vnd.viz.oauth-request+json` (`OAuthRequestView` in `contracts/oauth.ts`): the client's name and where its
   description is published, where the answer goes, the scopes, how long the request can be approved, the handle to approve
   it with, and the link that declines it. Text and JSON are made from one checked request. A refusal is a problem
   document with the words of the text page.
4. *The approval is the API's.* `POST /api/v1/control/oauth/approve` with the key in the `Authorization` header, as before
   D107. On signing in the page asks `whoami` and a dry run at once: it shows the tenant and the key before
   anything can be approved, and unticks what the key does not hold. The person may allow less than was asked for: a scope
   left out, or in the place of `dashboards:apply` or `dashboards:write` a narrower one that it includes. A scope that a wider one includes
   (`OAUTH_SCOPE_INCLUDES`) is listed even when only the wider one was asked for. Their boxes are linked: ticking the wider one ticks it, and
   unticking it unticks the wider one, and a line under the list says which others changed and why. The services let the holder of
   the wider one do both, so an empty box beside it would say what is not so. (Not a box that is ticked and cannot be changed: it
   takes from the person the choice they came to make, and is drawn too faintly to read.) `dashboards:apply` is not ticked beforehand,
   stands last, and says that colleagues see each change at once and whether this tenant lets applications do it now (`agentsMayApply`
   in the answer to the dry run). At a limit of the tenant the page says so before the press, in its own words, and Approve waits:
   until "Check again" finds room, or the person ticks an earlier connection whose end makes some.
5. *Declining* opens the link control made (`access_denied`, with the application's state and viz's `iss`), needs no key,
   and happens only by a press. For a program on the person's device that is the press on Decline. For a website it is a second one,
   "Tell <host>": the link opens that site, which somebody who has just said no did not ask for. Closing the page tells nobody anything. This departs from RFC 9700 §4.11.2, by which a server
   signs a person in before it sends their browser to an address of the client's, also with an error. The rule is there
   so that nobody is sent on by a link alone; here a press on a button that names the host does it, and asking for a key of
   somebody who came to say no would be the worse habit.
6. *A request has one approval*, known by its application and its PKCE challenge. Approved again while its code is unused, by the same
   key or another, the first grant ends (`replaced`) and the second takes its place; once its code was used, the approval is refused
   (`already-approved`), also when the grant has ended since: the code's row stays, without what it sealed, until the code would have expired.
7. *`/connect` is served without `Cross-Origin-Opener-Policy`* (`keepsOpener` in `app/serve.json`), and otherwise with the headers
   of every document. A client that is itself a web page opens the approval in a window and waits for that window; under
   the policy the browser cuts the two apart and the client waits for ever.
8. *An application's earlier connections end here if the person says so.* An application that signs in again gets a new grant, and
   the one it had goes on until somebody ends it or its 90 days are over. The answer to an approval, and to its dry run, lists the
   application's other grants that the same key approved and whose code was taken (`earlier`: when each was approved and last
   got a token). The body may name the ones to end (`ends`): they end in the approval's transaction, before the
   tenant's bounds are counted, and stand in its audit entry. A refusal because the tenant is full lists them too, since ending one makes
   room. The page offers this as one box, not ticked.
9. *A grant keeps the wording it was approved under.* What a scope is said to allow will change: `read` is metrics today. The words
   (`OAUTH_SCOPE_WORDS`) have a version beside them (`OAUTH_WORDS_VERSION`, 1), raised with them whenever a grant approved under the old
   ones would otherwise reach more than they said. The page and the text show the words that control sent with the request, the request carries their
   version, the grant records it and keeps it through every renewal, and the agent surface is told it with each token and
   gives no more than those words said. Approving the application again makes a grant under the current words. Grants from before this are version 1.
   There is only that version so far, so the agent surface has nothing to hold back and does not read it yet. The first raise brings the code that does;
   a test of `mcp/` fails until it is there.

**What could go wrong, and what stops it.** Written before the page, but for the two rows about earlier connections, which came with point 8. *Tested*: the test that fails when the defence is
removed; `connect` is `app/e2e/connect.cjs`, `flow` is `app/e2e/connect-flow.cjs`, `forms` and `once` are
`control/test/authorize-forms.test.ts` and `approve-once.test.ts`, `earlier` is `control/test/earlier-connections.test.ts`, `names` is
`control/test/client-names.test.ts`, `limits` is `control/test/ratelimit.test.ts`, `model` is `app/src/connect/model.test.ts`.

| Someone could | What stops it | Tested |
|---|---|---|
| show the page in a frame, under buttons of their own | the door and `/connect` both send `frame-ancestors 'none'` and `X-Frame-Options: DENY` | forms, connect, flow |
| ask for a double click, or for a key to be held, and bring this window up under it | a press counts only if it began 500 ms or more after the button appeared or the window came to the front; a repeated key never counts; nothing has the focus on load, and signing in moves it to the title, which now names the tenant, not to Approve. The same holds for every control that appears or moves with the sign-in. A press that is not counted says so | model, connect |
| hide what the page says: a link that opens it further down (`#:~:text=`), a window a few lines high, a fragment added later by the window that opened it | a press counts only once the name and the return address have been on screen; the page's ids are new on every load; the fragment it is opened with is dropped | model, connect |
| have another site approve (a forged request) | what approves is a header no other site can send: there is no cookie, and control's API answers no other origin | flow |
| name an application "Claude", or give it a name that speaks for viz | the name is said to be what the application calls itself, stands once, on a line of its own, in quotation marks it cannot close, isolated as text, cut at 40 signs until the person asks for the rest; it is in no title and in no sentence of viz's; control puts a space where a character is that shows as nothing or changes direction (the set mcp uses for what agents read, `contracts/text.ts`), cuts it at 100, and calls one of which nothing shows "unnamed application"; a name in letters that only look like others is not found out. What viz did check, the host that publishes the description, is said with what that is worth | names, forms, connect, flow |
| prepare a request and have someone else approve it | the rule comes first on the page and says who gets access: a program on this device, or whoever runs a named site; the return address is marked when it is another site than the publisher's; the tenant is shown before the button works; a grant never exceeds the key, is audited, and can be revoked. This risk stays (below) | connect |
| have the answer sent somewhere else | control accepts only a registered address and builds every link; the page opens a link only if it is the address it showed (scheme, host, port, path), and says so when it is not | model, connect |
| use viz to send people elsewhere (an open redirect) | no OAuth endpoint answers with a redirect; the door's only destination is written into it; a refused address is never offered as a link; telling the application takes a press | forms, connect |
| read the handle, or the page's address, from a `Referer` or a history | the handle is never in an address: it comes in an answer that is not stored and goes back in a request body, and it is worth nothing without an admin key; both pages send `no-referrer` and are replaced in the tab's history | forms, connect, flow |
| approve what is no longer true: a page left open, or brought back by Back | the page counts the 60 minutes of a document's snapshot with a running clock from control's answer, and then offers only "Try again", which asks control anew; control checks the same limit; a page brought back from the browser's memory is loaded afresh | connect; control's `cimd.test.ts` |
| approve twice: a double click, two tabs, a retry after a lost answer | one request in flight; point 6; a lost answer is said to be one, and pressing again is safe | connect, flow, once |
| end a connection somebody else needs, or have a person end their own by a link | control ends only grants of the same application that the same key approved, each named by its id; any other id refuses the whole approval; a dry run ends nothing. The box is not ticked, nothing in the address ticks it, and it is asked anew with another key | earlier, connect, flow |
| pass for an application the person knows, because the page says that it was connected before | the line comes after signing in, stands beside the key and not beside the name, and speaks of the earlier connection only. What says who asks now stays the rule, the publisher's host and the return address | connect |
| run a script through a client's name or address | everything is written as text; the app's policy allows no inline script; the door's script is allowed by its hash and the door holds nothing of the request but a percent-encoded link; the facts have a media type no browser renders | forms, connect, flow |
| find the key in the page | it is typed into a field with no name, held in memory, and dropped when it is replaced, used or the page is left; it is in no storage, address, attribute or message, and is sent only to control's `whoami` and approval, in a header | connect |
| write facts into the page's address | nothing shown is read from the address; the query goes to control as it came | connect |
| have viz say their words, by a request that is refused | no answer of an OAuth endpoint repeats text of a request in a sentence of its own: it says which kind of thing is wrong and what viz offers. One scope that viz does not offer is named, when it looks like one (at most 40 of `a-z 0-9 : . _ -`), and never in a title. What the application is told holds only the characters OAuth allows | forms, connect |
| reach further, after an update of viz, than the person read | point 9 | control's `words-version.test.ts` |
| use up viz's requests, or an application's address, or the page's own share of them | the door does nothing; the facts are counted per network and per document as the text page was (D70, D99). The approval page and registrations each have a count of their own (`limitSource`), and a request of another site's page that is not a window is refused before it is counted | forms, limits |

*What stays.* (a) A person can be talked into approving a website they did not start from: the page can only say plainly who gets
the code. For an address on their own device the code reaches only that device, which is why the documentation says to give
the address the browser failed to open to nobody. (b) A page that opened this one in a window can send that window elsewhere,
for example to a copy that asks for a key; the browser's address bar is the check, as with every sign-in in a window. It can also put
another request there after the person has read the first, and so can a window that was opened from this tab earlier, which this page
cannot see. The facts are then the second one's. The tab's key is not used by itself in a window that another page opened, nor in
a tab that showed another request before to which there was no answer (`app/src/connect/tab.ts` keeps a hash of its query): the page asks for the key
again and says why. A person who gives it without reading approves what is in front of them.
(c) In a tab that is signed in to viz, one press approves, as on every such page. (d) A release puts control in place before the gateway: for
those seconds a browser is sent to a `/connect` that is a 404, and in the other order the page says that viz is being
updated. (e) Ten minutes after an approval whose code was never used, the same request can be approved again; that
grant too ends by itself unless its code is used. (f) A connection the person leaves stays, and so does one the page does not
know to be the same application's: one that another key approved, and one of an application that registers itself anew at every sign-in, which gives it
a new id each time. Its name would not do instead, since anyone can take it. `GET /api/v1/control/oauth/grants` shows an admin all of them.
(g) People behind one address (an office, a carrier) share its counts: enough of them at once are told to wait a minute.

**Why, and the alternatives.**
- *Where the page lives.* Control could render it: one component, no second request. It would need its own sign-in, theme,
  fonts, components, focus and waiting rules, all of which the app has, and with a strict policy either scripts of its own
  or a form that carries the key in its body. The app has the session, so a signed-in tab approves with one press. The price is
  a request more and a contract between the two, which is written down.
- *How a browser gets there.* A 303 is one round trip less. It would put a browser without scripts on the app's static
  document, which cannot say anything about this request or link to its text, and it would be the first redirect any of these
  endpoints answers with. A page control always shows, with a button to go on, is a step for nothing.
- *How the details get there.* In the address or its fragment: whoever writes the address writes the facts. As a
  signed handle in the address: it lands in the history, and still has to be opened by control. Stored by control under an id: a
  write by anyone who opens a link. A path of its own (`/oauth/request`): a second endpoint with the same checks to keep
  equal. `application/json`: clients that ask for JSON have been answered with the text since D44.
- *How the approval is sent.* A form posted to control needs the key in its body, or a cookie, and with a cookie a defence against
  forged posts. The API's approval exists, takes a header, and is what a terminal uses.
- *One approval per request.* Without it a retry after a lost answer leaves a grant nobody holds (it ends by itself after ten
  minutes) and two pages make two grants for one application. Refusing every second approval would leave a person whose answer was lost with no
  way on. RFC 9700 §2.1.1 asks that a challenge be made for one transaction, and encourages a server to notice when it is not.
- *Earlier connections.* Ending them with every approval is right for a laptop that signs in again and wrong for the second laptop,
  whose connection would stop without anybody having asked. viz cannot tell the two apart: an application that publishes its description
  has one id on every device, and no protocol message says which grant a sign-in replaces. Ending those that have been quiet for
  a while guesses at the same question. Ticking the box beforehand makes the wrong answer the one a hurried person gives.
  Saying nothing, as before, left grants that nobody uses until their 90 days were over. `earlier` lists only what the same key
  approved, because another person's connection is not this person's to end from here.
- *A version of the words.* Letting a scope grow in silence makes yesterday's approval cover what nobody was asked about. Ending every
  grant when the words change signs everybody in again for something most do not need. A scope for each addition (one for logs, one for traces)
  is right for what a person would want to allow by itself; here it would be three boxes for one thing, and every client that asks for `read` would have
  to learn it. Keeping the text of the words with each grant tells a person but no program what was allowed.
- *Telling a website that the person declined.* Doing it with the press on Decline is the usual way of OAuth, and it opens a site that the person has just refused, with viz's own link.
  Never telling it leaves an honest application waiting until its request times out. A second button costs one press for those who want it. A program on the person's
  own device is told at once: nothing opens that was not running already.
- *Decline while an approval is on its way.* It could end the wait and say "Declined", but the approval was sent and may stand. So Decline cannot be pressed then, and after
  2 s "Stop waiting" leads to what the page says of an approval without an answer: it may have gone through, and Approve is safe to repeat.
- *What may be said once an approval was sent.* From the press on no sentence of the page says that nothing was approved or allowed, until viz has answered: also not when
  a press does not count, the key stops working, the request is over, or the page is loaded again. For the last the tab keeps a hash of the request from the press to
  the answer. Words that claim nothing for anybody would need no such mark, but most people who open the page want to know that closing it allows nothing.
  If the hour of the page ends while an approval is on its way, the page waits for its answer: control decides whether it came in time, not the page's clock.
- *A limit of the tenant.* Letting the person press and then refusing teaches them that Approve does not work. The dry run knows, so the page says it first.
- *The opener policy.* Leaving it on breaks clients that are web pages and wait for their window; leaving it off everywhere gives the app's
  other pages a handle they do not need. The list names paths, not headers, so nothing else can be loosened with it.
- *Asking for the key every time*, also in a signed-in tab, would add a paste to every approval and teach people to paste admin keys
  into pages that ask for them.

**Would change if.** People sign in to viz (OIDC) instead of pasting keys: the field goes, the session approves, and if it is a cookie,
the approval needs its own defence against forged requests. Approvals of websites are abused: a tenant setting that
allows only named publishers. Clients say which grant a new sign-in replaces: it ends without a question. Browsers agree on an opener policy that keeps a window's closed state and nothing else:
`/connect` takes it.

## D108. OTLP histograms and summaries are stored as Prometheus' classic series, a point whole or not at all; exponential histograms and delta temporality are refused with what the sender should change

(Written 2026-12-24, before the code. The evidence, the probes of two Prometheus servers and the
measurements are in `spikes/s31-otlp-histograms/README.md`.)

**The gap.** `POST /v1/metrics` counted histograms, exponential histograms, summaries and delta sums
in `partial_success` and stored none of them. Every OpenTelemetry SDK reports request durations as
explicit-bucket histograms with cumulative temporality by default, so a service instrumented the
ordinary way showed no latency at all.

**Decision.**

1. **An explicit-bucket histogram with cumulative temporality becomes a classic Prometheus
   histogram**: `<name>_bucket` with cumulative counts and an `le` label for every bound and for
   `+Inf`, `<name>_sum` when the point has a sum, `<name>_count`. Name, unit, attributes and resource
   labels are mapped as for a gauge or a sum. `le="+Inf"` and `_count` both come from the point's
   `count`. Counts are added as 64-bit integers and stored as the nearest double; the sum's eight
   bytes are copied.
2. **A summary becomes what Prometheus makes of one**: `<name>` with a `quantile` label per quantile
   value, `<name>_sum` and `<name>_count`.
3. **`le` and `quantile` are written as OpenMetrics canonical numbers**: `0.005`, `1.0`, `10.0`,
   `1e+06`, `1e-05`, `+Inf` (Go's shortest `%g`, with `.0` when it has neither a point nor an
   exponent).
4. **A point is stored whole or not at all.** Its series are all found valid, its time is inside the
   accept window and there is room for it, or nothing of it is stored and it is counted once in
   `partial_success`. Its rows go in one batch, so a shard has all of them or none. If any of its
   series is refused for the active-series limit, the whole point is left out, the rows of its series
   that are already active included (`contracts/BATCH.md`, "Points of several series"). Requests now
   hold many more series, so a request that meets the limit in several batches must be answered as
   well: `edge` settles one batch with a shard before it sends the next, in at most five sends, instead
   of sending all of them again for at most three rounds (`contracts/BATCH.md`, "Active series").
5. **A point that is not a histogram is refused, not repaired**: `bucket_counts` not one longer than
   `explicit_bounds` (both empty is allowed: only `+Inf`), bounds that are not strictly increasing or
   are NaN, a quantile given twice. A `count` that differs from the sum of the buckets is stored as
   sent.
6. **Exponential histograms are refused**, and the answer says to send explicit buckets.
7. **Delta sums and histograms are refused**, and the answer names the SDK's setting and the
   Collector's `delta_to_cumulative` processor (`deltatocumulative` before its v0.158). So is a sum or
   histogram with no temporality.
8. **A point flagged `NO_RECORDED_VALUE` marks its series stale**: `_bucket` for each of its bounds and
   `+Inf`, `_count`, and `_sum` always, although the point carries none. Its bucket counts are not
   read, so they may be missing.
9. **Min, max, start time and exemplars are not stored.** A restart is seen as a decrease.
10. **A request holds its gauges and sums first.** They are decoded before the histograms and summaries,
    which are then taken while they fit the request's limits (100,000 series, 500,000 samples,
    16 MiB of labels); the points that do not fit are refused one by one and the answer says to send
    smaller requests. Gauges and sums past those limits are 413 as before. For the same reason nothing in a
    histogram, a summary or a scope that cannot be read costs the request: bytes that are not UTF-8 become
    U+FFFD, a value nested too deep or a JSON field of the wrong type refuses the points it belongs to.
11. **A histogram's or summary's series carry the instrumentation scope they were recorded under**, as the
    mapping specification has it: `otel_scope_name`, `otel_scope_version`, `otel_scope_schema_url` and
    `otel_scope_<attribute>`, each if the scope has one. A scope attribute called `name`, `version` or
    `schema_url` is dropped, as the specification says. Of a label that a point, its scope and its resource
    all give, the point's is stored, then the scope's. Attributes whose names become one label are joined in
    the order of their keys, as the specification says; on gauges and sums they are joined as they arrive,
    as those that are stored have been.
12. **Gauges and sums are stored as before, and the sender is told where two metrics share a series.** They
    carry no scope. If two scopes of one request send the same series, the points of both are stored, and of
    two at one time readers take the last. The answer is a `partial_success` that rejects nothing (a count of
    0 with a text, which OTLP has for warnings), names the metric and says to add an attribute that tells the
    two apart. A histogram or summary that no label tells from another metric's of the request is refused.
13. **What one request may take is bounded by what it makes, not only by its size** (`contracts/BATCH.md`,
    "Decode limits"). At most six of its batches are in memory at once (seven while they are fingerprinted), one for each shard being written to;
    the points of one series go next to each other, so that its labels are in as few batches as can be; all
    its batches together take at most 48 MiB (`maxAppendBytes`, every signal), the labels read for its points
    at most 32 MiB (`maxLabelBytes`, OTLP metrics; 128 until 2027-01-01), and what is compared in vain to find its series again at
    most 131,072 entries or bytes (metrics). Past one of them the request is a 413 that says to send smaller
    or separate requests, and nothing of it is stored; only histograms and summaries past `maxLabelBytes` are
    refused one by one, as in (10).

**Why these.**

- *The canonical `le` (3)*. The mapping specification asks for it ("SHOULD", stable section, 1.64.0) so
  that a series has one identity whether it was scraped or pushed. Prometheus has written `le="1.0"`
  for scraped histograms since 3.0, so the series that reach viz by Remote Write already look like
  that. Prometheus' own OTLP receiver still writes `le="1"` in 3.17; its main branch has the canonical
  form behind a flag (both measured here), which its documentation plans to make the default in 4.0.
  `histogram_quantile` reads either; a matcher such as `le="1"` does not. viz has no stored OTLP
  histograms, so choosing the form everyone is moving to costs nothing now, and changing it later
  would split every histogram's series in two.
- *Whole or not at all (4)*. Half a histogram is not a smaller answer but a wrong one: with some
  buckets missing, `histogram_quantile` interpolates over a wider range and returns a number that
  looks right. The limits and the shards refuse series one by one, so the grouping has to be stated.
- *Refusing a malformed point (5)*. Prometheus 3.17 stores what it can of one and answers 200: with
  one count too few it drops the last bucket, with bounds out of order it stores counts that decrease
  (measured here). Each is a wrong quantile that nobody is told about. A `count` that differs from the
  buckets is different: it has a meaning (`+Inf` is the count), and Prometheus stores it the same way.
- *`_sum` of a stale point (8)*. Prometheus marks `_sum` only if the stale point has a sum, and the
  Collector's Prometheus receiver sends stale points without one, so `_sum` alone would go on for
  five minutes after its series ended. A stale marker on a series that never existed changes no answer.
- *Gauges first (10)*. A request that was accepted before this change, with its histograms refused, must not
  become a 413 that loses its gauges and sums too. A histogram costs much more than its size on the
  wire: a default one is 17 series, each with every label. The Collector's default batch of 8,192
  points holds more histograms than a request may, and the Collector drops a batch answered 413.
- *The scope on histograms (11)*. Two libraries in one process may report one metric with the same
  attributes: a Node program that uses both `http` and `fetch` sends `http.client.request.duration` from
  two scopes, which stay apart today only because one of them adds `url.scheme`. In one series two
  histograms take turns, every smaller value reads as a restart, and `rate` and the quantiles are wrong
  without an error. Only labels prevent that for certain, because the two need not be in one request: a
  Collector cuts its batches anywhere. The specification says that exporters MUST add these labels;
  Prometheus' OTLP receiver has them behind `promote_scope_metadata`, off "for backwards compatibility".
  viz has no stored histograms to be compatible with, so it can start with them, and adding them later would
  split every histogram in two. Two differences from Prometheus (measured here): there the scope's label
  replaces a point's of the same name, and a scope without a name gets no labels at all. Whoever put
  `otel.scope.name` on a point did it to tell points apart, and two scopes that differ in what else they
  have are two; either way they would be one series there.
- *And not on gauges and sums (12)*. viz has stored those since its first OTLP release. With new labels
  each of their series would become another one: a chart over the change shows both, `rate` has a gap,
  the active series double for an hour. Nor are their points refused: existing senders would see another
  value from one day to the next (an SDK's program with two meters that both have an `active` counter shows
  the last one's 11 today and would show the first one's 3), and a batch that holds a service's points from
  before and after the update of a library would lose the newer ones. The note works where the two are in
  one request, which is how an SDK sends them; in two requests the edge cannot see it, and they are still
  one series, as in a Prometheus by default.
- *The size of the bounds (13)*. **Six batches**: a request can have six connections open, so more would only
  wait. A request of at most six batches keeps them all; of a larger one each is made for its fingerprint and
  made again when it is sent, which costs about 2 ms of CPU for each MiB (measured here). **48 MiB**: an
  ordinary metrics request makes at most about 26 MiB and one of spans 33 (modelled), and a shard buffers
  64 MiB of one tenant, so a request that needed more could never be stored whole. **32 MiB**: this replaces
  128 MiB, which was what ordinary requests needed while the labels of a resource were read for every point. Now the series
  of a point is found again by the point's own attributes, and a resource is read for each series, of which the
  decoded size allows 16 MiB. Requests of 8,192 points with resources of 18 and 48 attributes read 5 to 30 MiB, and
  512 histograms in 16 exports 12 MiB where it was 140 (measured here); the last are all stored now, where the limit refused a part.
  *Looking for every point from the first one on* was slower for what most senders send, each series once: 5 to 15%
  (measured here). So the look starts after 4 MiB of labels, which the points before it may have to be read for
  once more. *A hash of the series from hashes of its parts* would read a resource once for a request, but `series_id` is
  FNV-1a over all labels in order (`contracts/BATCH.md`), and is stored.
  **131,072**: of 100,000 series about five pairs
  share a hash of 30 bits, so an ordinary request has fewer than a hundred (measured here).
- *The points of a series together (13)*. In the order of arrival, ten exports of 2,048 histograms in one
  request would be 141 MiB of batches, and 21 MiB so (modelled).
- *Five sends (4)*. The first two with the shard's share of the limit, because other requests may take room
  between them. Then with the count the shard gave as its limit: there is no room, so it names every new
  series and what is left needs none. Not 0, because a shard sizes its filter of active series by the limit.
  One more for a window that turns over in between. What a request costs a shard is then a few times its
  batches.

**What a user loses, and what they are told.**

- *Exponential histograms.* A service set to send them has no latency in viz until it sends explicit
  buckets, and then has the resolution of the buckets it chose. Explicit buckets are the SDKs' default;
  `OTEL_EXPORTER_OTLP_METRICS_DEFAULT_HISTOGRAM_AGGREGATION=explicit_bucket_histogram` restores them.
- *Delta temporality.* Senders set to delta must change to
  `OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE=cumulative` (the default), or pass through one
  Collector with the `delta_to_cumulative` processor, which keeps the running totals.
- *Exemplars.* No jump from a latency chart to a trace that made it. They are dropped without a word in
  the answer: they are not data points, some SDKs attach them without being asked, and a warning on
  every export that the user cannot act on would be noise. The documentation says so.
- *Series.* A default histogram is 17 active series per combination of attributes: the default limit of
  1,000,000 active series is about 58,000 of them.
- *Longer labels.* The scope adds 83 to 149 bytes to each of those series before compression (measured on
  the exports of the Node.js and Python SDKs and of the Collector's Prometheus receiver), so a request holds
  somewhat fewer histograms. A new version of a library starts new series, as every changed resource attribute
  does. An expression that matches a histogram's `_count` with a gauge label by label has to leave the scope
  out (`ignoring`, `on` or an aggregation).

**Alternatives.**

- *Exponential histograms as native histograms.* The right end state. It needs a sample that is not a
  double: in `VZB1`, in the shard's filtered tail reads, in the Parquet files with flush and compaction,
  in the Iceberg tables others read, and in the PromQL engine (`histogram_quantile` and `rate` over
  histograms, `histogram_count`, `_sum`, `_avg`, `_fraction`, and the API's histogram results). None of
  these exists. It is a project of its own, not a part of this one.
- *Exponential histograms converted to classic buckets*, which the specification allows. Merging
  exponential buckets down to a coarser scale is exact, so the counts would be right. But the buckets a
  point carries change as values arrive: a new `le` series appears in the middle of the data and its
  first increase is lost to `rate`, so quantiles are wrong exactly when latency moves. Writing a fixed
  range of bounds on every point avoids that at 40 to 80 series per histogram at a resolution worse than
  a chosen set of explicit buckets. All of it would be thrown away with native histograms, and the
  sender can produce better classic buckets itself with one setting.
- *Explicit histograms as native histograms with custom buckets (NHCB)*, an opt-in of Prometheus. One
  series instead of 17, but it needs all that native histograms need, and existing dashboards query
  `_bucket`.
- *Delta made cumulative at the edge.* It needs each series' running total, one writer per series and
  each point counted once. The edge has none of these: many isolates, no state, senders that retry
  whole requests, and a 503 after which part may be stored. Prometheus' own conversion (a feature flag,
  now deprecated) keeps totals in memory and loses them at a restart. A Durable Object could hold them,
  at a storage write per series and point, which is what batches exist to avoid.
- *Delta stored as it is*, as Prometheus' experimental flag does. `rate`, `increase` and
  `histogram_quantile` over it are wrong without an error, because each smaller value reads as a reset.
- *The `le` text of Prometheus 3.17's OTLP receiver* (`1`, `0.00001`). See above.
- *Storing the rows that fit of a point*, or *the series that fit the active-series limit*: see (4).
- *413 for a request whose histograms do not fit*: see (10). *Appending a large request in parts* would
  store all of it, but a request that has stored a part may no longer be answered 429 (D77), and one
  Collector batch of 8,192 default histograms is about 50 MiB of batches (modelled), three times what a
  shard takes in flight.
- *A histogram as one row with its buckets in one value*: the native format again.
- *The scope on gauges and sums too.* For everyone: see (12). By a tenant's choice, as Prometheus offers it:
  sound, and the way to go when someone needs it; until then the attribute that the note asks for does the
  same, for the one metric that needs it.
- *The scope's labels only where two scopes collide.* A series' identity would depend on what else was in
  the request, so one counter would be written to two series by turns.
- *The scope's name alone.* Shorter, and the same over a library's versions. But two scopes that differ in
  the rest would be one series again, and the form would be neither the specification's nor Prometheus'.
- *Refusing the second scope's histograms as well, instead of labels.* It would refuse a library's latency
  for good in the ordinary case above, and still mix the two when they arrive in two requests.
- *Refusing a gauge or sum of a second scope*, the first form of (12). It changes what existing senders see
  and loses points, as above, and "the first" is not the same one twice: the Go SDK sends the scopes of an
  export in random order.
- *Keeping one of two colliding points without a word*, as Prometheus does by default and viz did. The sender
  is the only one who can tell the two apart, and an answer with a warning costs nothing.
- *Only one 413 bound, on the decoded size.* It counts a series once, however many batches repeat its labels
  and however many points have them read. Counting every copy against 16 MiB would refuse ordinary requests.
- *A batch built while it is decoded and sent as soon as it is full.* Least memory, but then a part is stored
  before the rest is known to be valid and to have room (D77).

**Would change if.** Native histograms are built (exponential histograms then go there, and explicit
ones can, by the tenant's choice); senders' requests are seen to lose histograms to the request's limits
at the documented batch size (then the series table shares the labels that a point's series repeat, or
a batch gets a label dictionary); Prometheus 4 ships without the canonical `le` in its OTLP receiver
(then the choice in (3) is a difference from Prometheus for good, still the specification's form); OTLP
senders in delta that cannot run a Collector are common (then the totals go to a Durable Object, priced
first); exemplars get a store and the query API's `/api/v1/query_exemplars`, which also needs somewhere
for the trace and span ids, kept per series and time, and a place in the chart to show them; senders are
seen to get the note of (12) often, or Prometheus turns `promote_scope_metadata` on by default (then a
tenant can choose the scope's labels for gauges and sums as well); an ordinary sender meets a bound of (13).

## D109. The suites that need a browser run on the pull requests that change what they read, in Chromium at a fixed time of day; other engines, other times and the end-to-end suites run apart; one check stands for all of CI

**Decision.** `deploy/ci/browsers.mjs` lists the jobs, the commands of each and the paths each reads.
- **On a pull request**, `ci.yml` starts the jobs whose paths the pull request changes, in parallel: six for the
  app against its mock API, one for the design system's rendered checks, one for the app against viz run locally.
  Not on a push to `claude/**`, whose pull request runs them, and not again before a deploy.
- **In Chromium, at 2026-12-16T10:24Z** for the suite, the mock and every page. Upper limits on how long something
  took are printed there and not judged: a shared runner's speed is not the reference machine's.
- **Weekly, or by hand, and unable to stop a merge** (`browsers.yml`): the same suites in Firefox and WebKit, in
  Chromium at the times of day that have broken tests, and the design system's audit at every width. Also on a pull
  request that changes Playwright's version, since that brings new builds of all three browsers.
- **Playwright comes from a lockfile of its own** (`deploy/ci/browsers/`), without install scripts. It fetches the
  browser builds its version names and checks no hash of them, so those jobs hold no secret and a read-only token.
- **A suite passes when it exits with 0, says FAIL nowhere and made at least the number of checks its entry names.**
  A suite that stopped half-way or was emptied by a change exits with 0 too.
- **"CI passed" is the one check to require.** It waits for every other job and fails unless each that had something
  to do ran and passed (`deploy/ci/passed.mjs`).
- **The suites of `e2e/` run by hand only**, from `main` only, with the secrets of the `production` environment
  (`e2e.yml`; `deployment: false`, so no deployment to production is recorded for a test stage): they need
  a deployment, so they need the account's credentials and cost money. Every step is `deploy/e2e.sh`, so a person can
  run and debug the same thing against a stage; it deletes what it made whatever happened, and refuses a stage it did
  not make.

**Why.** Nothing ran these suites but the person who last changed them, and they had rotted: nine of the 88 checks of
`app/e2e/monitors.cjs` failed at 00:33 UTC for no reason but the hour, and one check each in `app.cjs` and `prod.cjs`
at any hour, since D98 gave Help and `index.html` their links to the documentation. What a pull request waits for should
be only what its change can break, and a failure should come from the change and not from the hour or the runner.

**Alternatives.** (a) Every suite on every push: eight more jobs beside about twenty, against a limit on how many run
at once, to test what did not change. (b) A workflow with a `paths` filter: a required check whose workflow does not start stays
pending for ever, so none of it could be required. (c) Playwright's container image pinned by digest, which would pin
the browsers' bytes too: every job would then pull all three engines with their libraries to use one. (d) Firefox and
WebKit on each pull request: three times the work for differences that are rare and mostly the engine's. (e) The
end-to-end suites on pull requests or on a schedule: the first hands Cloudflare's credentials to code nobody merged, the
second spends money and holds them when nobody looks. (f) An environment of their own for the end-to-end suites: a rule
set on `production` (a reviewer, a waiting time) would then not hold back the job that deletes the stage; but the owner
would have to copy two secrets into it and keep them in step.

**Would change if.** A browser job fails now and then without a cause in the change (then it leaves the required set
until it is mended); Playwright publishes hashes of its builds (check them), or something in these jobs becomes worth
protecting (then the image by digest); a runner of known speed exists (the budgets could be judged in CI); people come
to rely on viz in Firefox or Safari (require those engines); the end-to-end suites pass for some weeks (then before each
production deploy, not only by hand).

## D110. Agents read traces and logs through the tools they already have, plus one that reads a trace; a tool that always refuses is not listed

**Decision.** The agent surface (`mcp/`) follows an investigation: alert, metric, the traces behind
it, one trace, its logs, and back.

1. **Tools.** `query`, `validate_query` and `search_telemetry` take traces and logs through the
   arguments they already had (`lang`: `promql`, `traceql`, `logql`; `signal`: `metrics`, `traces`,
   `logs`). One tool is new: `get_trace`. `annotate`, which could only refuse, is no longer listed.
   A call to it from an old list says why and where to put a note over the JSON API; over MCP it is
   the protocol's own error for a tool that does not exist. The list stays at sixteen tools.
2. **What each returns.** `query` answers by what the expression returns. Numbers (PromQL, TraceQL
   metrics, LogQL metric queries): the same digest, table and series as before. Traces (a TraceQL
   search): one row a trace, with its id, start, duration, root, spans and errors by service.
   Log lines (a LogQL log query): exact counts by level and over time, then the lines grouped into
   patterns, errors first, each with one line as it was sent and with the filter that finds the
   others (twenty lines or fewer are listed as they are); `format: "lines"` lists every line. A
   pattern stands at the worst level one of its lines has, with the count of each. A number is read as
   a level where it says one: in `severity_number` as OpenTelemetry has it, elsewhere 10 to 60 as pino
   writes them; any other number is shown and not interpreted.
   `get_trace` has three views: `summary` (errors with their messages, the critical path, then the
   tree with like spans grouped), `spans` (every span) and `logs` (what was logged in the trace);
   `span_id` shows one span whole. The logs of a trace are the lines that carry its id as a label and
   those that only print it, in one list. `search_telemetry` gives the mean and the longest duration of
   an operation, which are exact, and no percentile: TraceQL's are estimates. `read_dashboard` runs trace and log panels that return numbers;
   one that lists traces or lines is marked `NOT NUMBERS`, with the `query` call that shows it. A
   panel's mark says first what its numbers say, then what is missing (`CRIT, QUERY FAILED`).
3. **How it is kept small.** Every answer fits `max_tokens` and pages without loss, as before. The
   summary of a trace shows at most 60 spans one by one (the roots, where errors start, the critical
   path, the longest; three of many alike, none that took under half a percent of the time) and
   counts the others in groups under their parents, so a trace of 5,000 spans is the same size as
   one of 200. Log lines page by time, not by an offset into a list, so a page does not depend on
   how many lines came before it and lines that arrive late do not shift it.
4. **How an answer leads to the next call.** A last line outside the data block names the next call
   with its arguments. It holds only what cannot carry a sentence: hexadecimal ids, times, numbers
   and this server's own words. Trace ids are always 32 digits, the same in a trace row, a log line
   and `get_trace`; a log line says its span too. A pattern is printed as the filter `|>` takes it. An empty answer says which services have data in the range, and near spellings.
5. **Cost.** Before: `validate_query` gives the query service's own plan for all three languages
   (`/api/v1/plan` takes `lang`): what the query returns, files, bytes and rows, and the refusal it
   would get. Of the names in a query it says what is certain (this range has no data for one, the
   braces match no stream), and never what the query would find. Its verdict on the expression is the
   engine's too; this server's own PromQL parser only
   finds the place of an error and what to suggest. After: an answer about traces or logs ends with
   the bytes and rows that were read, and `usage` in the structured copy counts them for every call.
   A query over a limit is refused whole, and the refusal names a shorter range that should fit.
   Names are different: to list the services of a busy tenant, `search_telemetry` reads a shorter,
   more recent range than it was asked for, and says which.
6. **Text that came from logs and spans is data.** It appears only inside `viz-data` blocks and
   under `data`. Every value is cleaned first and quoted after that, so that quoting never hides
   from the cleaning what it has to see, and text without an end of its own (a message, a log line)
   is the last thing of its row. What stands outside is derived, never quoted: a level is one of
   seven words (an unknown one is counted as `other`), a language or a kind is this server's word
   for it.
7. **Existing clients.** Arguments only gain optional ones (`limit` on `query`, `from` and `to` on
   `search_telemetry`), enumerations only gain values, defaults keep their meaning: a call that
   worked before gives the same answer, with some sentences and warnings worded anew; only a
   table without a `step` asks with another one (point 11). `resultType` gains `traces` and `logs`. A program that reads
   `structuredContent` over MCP now has to ask for it (point 10); the JSON agent API is unchanged.
8. **Scopes are unchanged**: `read`. For an API key that is no news: the same key already reads both
   signals from the Tempo and Loki APIs. For an application signed in with OAuth it is, because neither
   of those APIs takes its token. So the words a person approves now say "read your metrics, logs and
   traces" (`OAUTH_WORDS_VERSION` 2, D107 point 9), and an application approved under the first wording
   reads metrics only. TraceQL and LogQL in `query` and `validate_query`, `get_trace`,
   `search_telemetry` for traces or logs, and the panels of a dashboard that read them answer
   `approval-needed`: the person connects the application again and approves it. This is decided at the
   one place where the tools reach the query service, so a tool added later is held to it as well.
9. **The tool list changes only with a deployment**, so the server no longer declares `listChanged`,
   and says instead how long a list may be kept (`ttlMs`, five minutes, `private`). A
   `subscriptions/listen` request is acknowledged with an empty set and ended at once with its
   result: there is nothing to wait for, and an open request costs as long as it is open.
10. **Over MCP an answer is viz's text alone.** `structuredContent` comes only to a call whose
   `_meta` holds `"sh.bitcru.viz/structured": true`; the JSON agent API always returns the
   structured copy beside the text. No tool declares an `outputSchema`, so no client may count on
   one. The text has to be enough by itself: every id, cursor and revision that a next call takes is
   in it whole (a test compares it with the structured copy).
11. **An answer says what its numbers stand for, and repeats nothing.** An agent was given an alert
   and these tools and nothing else (`spikes/s26-mcp-signals`). It found the cause; what it read
   wrongly, or had to ask twice, decided these. A table without a `step` asks with the step of its
   buckets, so that a row holds all of a count; with a finer step, a window shorter than the step, or
   an end that no bucket reaches, it says what is missing. A refusal says how many calls of the
   suggested range cover the whole. A filter is blamed for an empty answer only when lines were read
   for it. One instant has one value a series. A series unlike its peers is "far from the other
   series": the comparison is within one answer and is no finding. What is only counted is named, up
   to three kinds; the children of a span are grouped as the summary groups spans, failed ones first;
   a trace that says what the one above it says is an id, a start and a duration, and how long the spans
   that matched took where that differs. Points stand at
   their time of day. `increase()`, the status `unset` and the library that recorded a span are
   explained in the answers that have them. The structured copy keeps its fields. Adding the points
   of a bucket up instead would be wrong for everything but a count, and this server does not know
   which query is one.
   **What was not read is said, whether or not something read shows that it is there.** A trace asked for
   with `at` is read two hours to each side, so every view says in its first line that no other part was looked
   for; a search proposes no `at` for a trace longer than that. An empty answer names the time it
   looked at when that is not the range (an instant, an `offset`, windows shorter than the step) and says of the
   range only what was looked up. TraceQL's points stand at multiples of the step and the range is not
   widened to them, so the answer says how much of its step the first and the last one hold: a wider range would
   count what nobody asked about. Log lines too large for one answer are asked for once more, a quarter as
   many, and the answer says so: a refusal would name a shorter range, and the lines of that range can be as large.

Hints stay closed-world (D105): every tool reads only the tenant's own store. That log text can
have been written by a stranger is what the marking is for, and it was already true of a label.

**Why.** The agent has to guess least when one tool takes every query and says what kind of answer
it gave. The guidance on tools for agents asks for few tools that do not overlap, answers with the
signal first, limits that say how to go on, and errors that say what to do (Anthropic, "Writing
effective tools for agents"; Microsoft's guide for MCP servers suggests at most about fifteen tools;
`research/08` §5.4). Two languages are not a reason for two more tools; a trace is, because no query
returns its shape: 5,000 spans are 1.5 to 2.4 MB of OTLP JSON (290 to 474 bytes a span in this
repository's test data), and what matters is which span failed and where the time went. MCP
2026-07-28 asks a server that declares `listChanged` to send the notification, and allows `ttlMs`
without it (server/tools; server/utilities/caching).

One form of answer over MCP, because clients differ in which of two they hand to their model: some
give it both, some only the structured one (Claude Code and Codex, seen on 2026-12-24;
`design/reviews/platform-2026-12/mcp.md`, MCP-F1). With the text alone every model gets the same
thing: what the result means, how complete it is and what to call next, within `max_tokens`. As
JSON the same page is 1.2 to 3.7 times as long (measured there on four tools).

**Alternatives.** (a) `search_traces` and `search_logs` with arguments for service, status, duration
and text: their names are clearer and need no query language. But the second question (group, parse,
rate, compare) needs the language anyway, so the agent would choose between two tools for one
question, and learn a third dialect. The same help is given where the language fails: a syntax error
shows the place, the expected form and an example, and PromQL that is really LogQL or TraceQL is
recognised. (b) A tool per language: renames what clients use. (c) No `get_trace`, trace JSON
through `query`: it does not fit a context window, and cutting it at a size loses the failing span.
(d) `get_trace` cut at a size with no way to the rest, as some vendors document: a cut answer reads
as a whole one. (e) Narrow a refused range silently and answer in part: viz never answers in part
without saying so, and an agent acts on a suggested range in one call. (f) Patterns computed by
viz-query: the right place once log queries run over several workers; until then the lines are here
anyway. (g) An annotation store: a new object with its own API, audit and view in the app; a note
that no person sees is not worth a tool. (h) Separate scopes for traces and logs: worth having if a
person should be able to give an agent metrics but not logs; it would have to be a scope of the
Tempo and Loki APIs too, or it protects nothing. (i) `openWorldHint: true` on the tools that return
log text: clients may then ask before each read, and the text of labels and dashboards has always
had the same origin. (j) Both forms, with viz's sentences repeated inside the structured one: a
client that hands on both then pays twice, and JSON escapes the lines that make the text easy to
read. (k) The structured form as the main one, with an `outputSchema`: the longer form of the two,
for every client. (l) Text alone only for the clients known to need it, by the name they give: a list
to keep up, and wrong for the next client.

**Cost of it.** A person who wants an application that was approved before this release to read traces
and logs has to approve it once more. One call of `query` may make two log queries (the lines, then counts
over time when the lines were cut by `limit`), and one more when nothing matched. Traces and logs
wait up to 25 s, not 8 s: searches at volume took 5 to 10 s (S17). A program over MCP that wants
values has one more thing to know.

**Would change if.** Transcripts show agents failing at TraceQL or LogQL more often than the errors
help them (then (a)); agents that load tools by searching their names do not find logs under
`query`; the owner wants logs to be a permission of their own (then (h)); viz-query splits log and
trace queries over workers (then the limits, and (f)); the web app gets a trace or a log view (then
every answer links to it, as metric answers do); an annotation store exists; the MCP specification
says which of the two forms a model is given (then the structured copy can come back by itself).

## D111. Registration before writes is on in production, and control has a tenant's streams registered before anybody can write to them

**Decision.** Three parts, one release.
1. **The switch.** viz-ingest runs with `SHARD_REGISTRATION: "logged"` (`stack/wrangler.jsonc`), and so
   does every local and test configuration that puts edge, shards and ledger together. A shard takes the
   first write of a stream only once the tenant's ledger has logged the stream's registration (D61).
2. **Registered ahead.** viz-ingest exports a second named entrypoint, `TenantStreams`
   (`contracts/ingest.ts`; edge/README.md). `register(tenant, pool)` has every shard edge would route the
   tenant to under that map register the stream (`ensureStream`), in the metrics pool, `{pool}/traces` and
   `{pool}/logs`, six calls at a time, and asks again until each is logged or four seconds have passed.
   Control calls it before it hands out a new tenant's first key and before it publishes a changed pool map.
   Whatever goes wrong there holds back neither: control notes in the tenant's storage that the streams are
   owed, and its one alarm asks again, 2 s to 15 minutes apart, 20 calls in all.
   What the shard does while a ledger is slow or silent used to concern lost streams only and now concerns
   every new one, so five things changed there. Its alarm starts the calls and does not wait for them:
   it also seals, notifies and discards for every other tenant. A call that outlasts its deadline moves
   that deadline on. "Not logged yet" is an answer, not a failure: the shard asks again after 250 ms in
   the first second, then after a quarter of the time since it first asked, and doubles the pause only while
   the ledger fails. It has up to 64 such calls in flight, not four: calls between objects take none of its
   six connections (measured, `spikes/s34-object-calls/`). And ledgers in trouble hold up others little: the
   first call for a stream waits two seconds at most; ledgers that failed the last time come last and leave
   a quarter of the calls free; new streams take turns with those whose ledger has answered, since one that
   answers and cannot log asks again and again. What is left: a new tenant waits for the first call of every
   one that came before it, two seconds for each 64 silent ledgers (11 s behind 320 of them, 21 s behind
   640, measured here), and after an eviction, which forgets that they failed, once more.
3. **The rollback floor.** `registration-before-writes` in `deploy/workers.json`: with the switch on, a
   release or rollback that puts viz-ingest below shard schema 3 is refused. That is the first release whose
   edge answers the shard's refusal 503; the ones before answered 429, after which Prometheus drops the
   samples unless told to retry.

**What a sender still sees.** One 503 with `Retry-After: 2` ("a new stream is being registered"), and success
after it, on a stream that nobody registered ahead: a slot that a tenant from before this release never used,
a shard that lost its storage, a change of the deployment's `DEFAULT_POOL`, a tenant made while viz-ingest was
down or an older release. When hundreds of tenants come at once it can be a few refusals: on Cloudflare, with 300
whose ledgers had never run, half were registered after 3.3 s and all after 5.4 and 6.1 s; with four calls at a time
after 33 and 65 s (S27, second run). Here, after a shard of 1,000 tenants lost its storage, each was refused once and
all were let in within three seconds (ledgers that take 0.1 s to answer and 0.5 s to log). A stream that holds rows is never refused, whatever state its registration is in. A
recorded sample that meets the refusal is written again within the ruler's tick; if the registration takes
longer than the tick's retries (two to three seconds), that tick's sample is missing.

**Alternatives.**
- *The switch alone.* Every stream of every new tenant refuses its first write once.
- *Ask a ledger that has not logged a stream yet at a constant pace.* A sender would be let in a few seconds
  sooner after a wait of half a minute; a tenant whose ledger cannot log for a day would cost four alarms a
  second all day. A quarter of the time already taken makes nobody wait more than a quarter longer.
- *Four questions at a time, as D61 had it.* The four kept two of a shard's six connections free for its queue
  send and its KV write, in case calls to other objects take them. They do not. With four, the last of those
  1,000 tenants was let in after 43 s, and one beside 40 new tenants whose ledgers did not answer not within
  140 s.
- *64 at a time, whoever asked first.* Enough until hundreds of ledgers fail at once, as in a region whose R2 is
  down; then the well ones would wait behind every call to them, not only the first. The order costs a few lines.
- *Streams whose ledger has answered always before new ones*, since one more call usually opens them: how it was built
  first. Tenants that all come back were let in no sooner for it, and beside 600 ledgers that take 1.5 s to answer and
  never log, a new tenant had not been let in after 100 s; in turn it was after 29 s (the second review, REG-14).
- *Edge holds the refused write and asks the shard again.* Keeps the decoded request in the isolate's memory
  for as long as a ledger takes, once for every sender of a new tenant at the same time, and hides a ledger
  that cannot log behind slow writes. The refusal is what senders already repeat.
- *Control binds the Shard class.* Another Worker's Durable Object class, which the repository's rule
  forbids: control would have to know pools, slots and signals, and a change of the shard's methods would
  be a change of two Workers.
- *The entrypoint reads the map from KV.* The map to register for is the one not yet published, and KV may
  answer with an older one for a minute after it is. So the map is an argument.
- *Refuse a pool change until its streams are registered* (what `shard/README.md` first asked for). One 503
  for a sender is less than an operator who cannot move a tenant while a ledger is down.
- *Publish the map, then register.* Leaves the window this decision closes, for every sender at once.
- *Only the signals a tenant uses.* Nothing records which those are, and the first span would be refused.
- *No repeat after a failure.* A tenant made during a release of viz-ingest would meet the refusal on every
  stream instead of on those it writes to in the first seconds.

**Why now.** F6(b) (`spec/README.md`) is a silent wrong answer: a query that plans before a stream's first
flush can miss rows that are safe in a file, if the shard then loses its storage. Edge has answered the
refusal 503 on every way in since `375e9ba` (2026-11-28); production has run that code for four weeks, and
no release on `main` above shard schema 1 answers it otherwise.

**A cost nobody had recorded, and its fix.** Registering ahead gives every tenant a stream in span and log
shards it may never write to. After every group commit a shard asked SQLite two or three questions about
*each* of its streams, so appends of all tenants of a shared shard slowed with the number of tenants: from
1 ms to 8 ms beside 500 streams that hold nothing and to 34 ms beside 2,500 (measured here,
`shard/bench/results/manystreams.txt`). The shard now passes over streams that never held a batch, and the
same appends take 1 ms beside 2,500. Streams that did hold rows still cost it (shard/README.md, "Known
risks").

**What it costs.** Measured on Cloudflare (`spikes/s27-registration/README.md`, 5): creating a tenant takes 1.4 s
longer, writes 108 rows more (90 in its ledger, 3 in each of six shards), and makes 32 to 36 requests and 7 alarms
more: US$0.00011 at list prices. R2 gets 2 PUT and 6 LIST, the ledger's start, all class A operations: US$0.00004.
With the shard's repairs named in 2 it is the same 108 rows, three requests more, and fewer alarms (second run). Counted in
workerd, where every alarm that is set is a row too (`stack/test/gateway/cost.e2e.test.ts`), it is 127 rows with an
R2 that answers at once and 145 with one whose PUT takes 0.4 s (163 before the repairs): the longer the ledger takes
to log, the more often it is asked. A tenant that writes to all six streams pays for the same registrations at its
first flushes without this; one that never uses a signal pays for streams it does not need.

**Where shards live.** A Durable Object is made near its first caller and stays there. For a pool of a
tenant's own, that caller is now control's object of the tenant, not the tenant's first sender. The shared
pool's shards exist already.

**Would change if.** The refusal on slots older tenants never used is seen to matter (then register all
tenants' streams once, from control's list); pools with thousands of tenants (then a stream that never
held a batch should not be loaded with the shard: about 10 ms for a thousand, measured here); tenants with
pools of their own write from another continent than they are managed from (then a location hint in the
map); stream retirement is built (D61, m-3), which must also undo a registration nobody used. Until then a
tenant that is given a pool of its own before it has written anything keeps its six empty streams in the shared
pool, and each of its queries goes on asking those shards (4 shards asked instead of 2, seen in a test).

## D112. A webhook points to a public host over https, and a destination has been told what it accepted

### Where a webhook may point

**Decision.** One function, `webhookUrlProblem` in `contracts/webhook.ts`, says where a webhook may
point. The ruler applies it to every receiver of a notifier config, control to the default destination.

1. **The rule.** `https:` only, to a public host name: not an IP address in any spelling, not a name
   without a dot, not one under a top-level name that is reserved or private by convention. No user
   name or password in the address, at most 2,000 characters. Any port. An address that breaks it is
   refused when it is saved, with the field and what to do.
2. **Redirects are not followed.** A 3xx is a delivery that failed, and the monitor's history says to
   save the address the receiver points to. The message may have arrived there all the same, so it is sent
   there again as a repeat would be, after `repeat_interval`: at the default six times a day at most. A
   message that tells of an end is sent again after 4 h at the latest, because an end is not repeated and is
   kept for a day only. It goes at once when the settings change or its group has something new to say.
3. **An address stored before the rule** does not take the rest of the config with it. One over
   http, with a user name or a password, or too long is still sent to, but nothing in its config can
   be saved until it is replaced, because a config is checked and saved whole. One where nothing can
   arrive (an IP address, a name that is not public) is not tried: each notification for it fails at
   once, with the reason in the monitor's history. Both are named wherever a receiver is shown
   (`integrations[].problem`).
4. **A read shows where an address points and a mark, never its path** or query, which for many
   services are the credential: `https://hooks.example.com/…#7f3a9c21…`. The mark is random, stored
   beside the config and the same wherever the same address stands. An address sent back in that
   form means the stored one; one that means none is refused. So is a shown one that a tool has
   changed on its way: that is why there is a `…` at both ends and why an address may have no
   fragment. A webhook's secret goes with its address; where that leaves two answers, or
   `has_secret` says something else than what is stored, the save is refused. A field viz does not
   use is refused, and in a config stored before that it is shown without its value.
5. **What one receiver may spend is bounded.** At most 16 destinations, and `delivery` within bounds:
   `max_attempts` 1 to 50, `base_backoff` 1 s to 1 h, `max_backoff` from that to 1 h, `timeout` 100 ms
   to 30 s. A config stored before this keeps its destinations, and a value outside counts as the
   nearest one inside.

**Why.** viz sends these requests from its own network to an address somebody typed, and the body holds
the tenant's labels and annotations. Over http anyone on the way can read them, or answer in the
receiver's place so that nobody is told. An address that can never be reached is better refused in
front of the person who types it than found out when an alert does not arrive. The rule would say
nothing about the second hop if redirects were followed, and a 302 turns the request into a `GET`
without its body: the receiver gets nothing and answers 200. Stored addresses are treated by what they do
today: the ones that work go on working, because an alert channel that goes quiet at a deploy is
noticed too late; the ones that cannot work failed before as well, without a reason anybody could act
on. Every destination is a stored row for each group that has something to say, and requests until it is
accepted; `base_backoff` and `max_backoff` say how close together they are, and a request that never
answers holds one of five places for `timeout`. So these are what a config can cost.

**Not covered.** A public name can resolve to a private address, today or after it was saved. A Worker
does not see the address it connects to, so that is left to the platform: `fetch` goes out over the
public internet, and the ruler keeps the flag `global_fetch_strictly_public`. An address that worked
only through a redirect stops working with this release, and the history says why. A receiver behind a page
that redirects for a while hears what it missed only after `repeat_interval`, because nothing in the answer
tells that page from a receiver that has done its work.

**Alternatives.** (a) Look the name up first (DNS over HTTPS) and refuse private addresses: a request
more for each delivery, and the answer can change before the connection is made, which a Worker cannot
pin. (b) A list of allowed receivers: the narrowest rule, and most webhooks are a team's own service.
(c) Not to send again what a redirect answered until the settings change (as this entry first had it): one
such answer ended the repeats for as long as the alert fired. (d) Follow redirects and apply the rule to each hop: the body and its signature would go to a host the
tenant never named, and an address that moved is a setting to correct. (e) Refuse every stored address
that breaks the rule from the deploy on: working alert channels would stop without anybody having
changed anything. (f) Rewrite a stored `http:` to `https:`: the receiver may not listen there, and viz
would be changing what the tenant wrote. For what a read shows: the host alone, as Slack's addresses
were shown (two on one host look the same, and one sent back can only be matched by its place in the
list, which is wrong after a deletion); the last characters of the address (a part of the
credential); a hash of it (a short or guessable path can be tried against it).

**Would change if.** A Worker can see or pin the address it connects to (then private addresses are
refused at delivery too); a tenant needs a receiver inside a private network (then a tunnel, as a
feature of its own, not an exception to the rule).

**Storage.** The marks are a new row of the notifier's `meta` (k `marks`), which earlier releases do
not read. After a rollback a config is shown as that release did, and an address sent to it in the new
shown form would be saved as it stands; this release then names it as a problem and fails its
notifications with the reason.

### When somebody has been told

**Decision.** A destination has been told something once it answered 2xx, and not before.

1. **Only what was accepted counts:** for the notification log a group decides from, for
   `repeat_interval`, and for what a monitor says (`lastNotifiedAt`, and beside it `lastFailure`).
2. **What was not accepted is decided anew at every tick of its group**, from what the destination had
   been told before. The same notification goes on waiting, with its key and its bytes; or a newer one
   takes its place; or there is nothing left to say, and it is withdrawn.
3. **It is tried for as long as it is true,** whatever the receiver answered. The pause grows to a
   minute, and at an address that has failed for more than 100 minutes to a hundredth of that time, at
   most `max_backoff` (5 min); a `max_backoff` below a minute holds for the first `max_attempts` tries.
   The address has a pause of its own, so one that is gone is asked once for all that waits for it.
   Where nobody is there, a new notification waits with the others, a minute at most; where the receiver
   answers with an error of its own, a 500 too, that may mean only the one message, and the new one is
   tried at once. Up to five addresses are sent to at the same time, and at most four where nobody is
   there. `max_attempts` says when the
   history calls a notification failed; a 4xx is called that at once. A 3xx is, too, and is the
   exception: it is tried again no sooner than a repeat (above, 2).
4. **A try without an answer may have arrived,** and so may one answered with a redirect. What it
   said is ended or taken back like something that was heard.
5. **An end goes to whoever was told of the beginning,** for a day after the alert was over. What came
   and went while a destination did not answer is not told to it. When new settings take a destination from
   a group, the group tells it first what is over. An end that waits and has no group any more is withdrawn
   when its alert fires again.
6. **When the settings change, whoever they name now is told what fires,** at once and once. A
   destination is its address: what it has been told moves with it, whatever its receiver is called and
   wherever in the list it stands, and an address that takes another's place has been told nothing. A
   notification that waits stays only for the same address and the same messages; any other is given up
   on, and decided again for whoever stands there now. An alert that came while the stored config could
   not be used is told when one can.
7. **Nobody waits for another's answer.** While requests are out, groups look at their own times, what
   is decided is sent, and pauses end. Only what goes to the same address waits. When a group looks does
   not change: a change that comes a moment after its turn is told at the next one, a `group_interval`
   later, as in Alertmanager.
8. **A route is the same one wherever it stands in its list.** When another is put in front of it or taken
   away, its groups go along, with what they have told and what waits. It is known by its matchers and by
   the route it is under; of several with the same matchers, the one with the same receiver is meant. The
   `groupKey` in a message does not hold the place either.

**Why.** A receiver that is deployed, restarts or is down for ten minutes is an ordinary day. A log that
holds a notification from the moment it is decided says that somebody was told when nobody was, and has
nothing more to say until `repeat_interval`, four hours by default. Alertmanager writes its log after the
delivery, and so tells the receiver when it is back. A person who opens a monitor must be able to see that
nobody was told.

**Not covered.** A receiver that answers 2xx and drops the message. A notification that arrived without
an answer and was then replaced is heard twice, under two keys: the newer one repeats what still holds.
Three cases, all with a receiver that is away while the settings are changed, in which it is not told that
an alert is over and goes on believing that it fires: (a) `group_by` or a route changes while the alert
fires, and the alert ends before the receiver has accepted the first message of its new group. That group
does not know what the receiver heard from the old one. (b) An end waits without a group, and is withdrawn because another
alert in the same message fires again. (c) The last message of a group that goes is tried
`max_attempts` times (about two minutes at the default), and only once if it is answered with a redirect or
a 4xx; then it is given up, and the history says so.
(a) and (b) would go if new groups were given what their destinations had been told, (c) if such a message were kept
for a day like any other end. Both change what is decided or kept after every change of the settings, so they are
left for a change of their own.

**Alternatives.** (a) Alertmanager's own way: try for one `group_interval`, stop at once at a 4xx, and
decide again at the next flush. A receiver that answers 404 for a minute while it is deployed is then
told five minutes later, and a retry holds its group. (b) Deliver every notification in order, however
old: after an hour's outage a receiver would get a pile of messages, most of them no longer true. (c)
Keep the log as it was and only raise `max_attempts`: the longest outage it covers is still a number
somebody chose, and what is told after it may be over. (d) Try on without end at a fixed pause: a
receiver that is gone for good costs the most, for every tenant that has one. (e) Say the end of every
alert, heard of or not: a "resolved" about something nobody was told is a riddle at night. (f) Keep what
was told by the receiver's name and the place in its list, as Alertmanager does: a receiver that is only
renamed hears everything again, and an address that takes another's place hears nothing until
`repeat_interval`. (g) Send what waits to the address that took the place, as it is: it has the format of
the old entry, and a receiver that refuses that is never told. (h) For point 7, let the alarm end and the requests go
on by themselves: it is less code, but what keeps an object in memory then is not written down by
Cloudflare for a request that no event waits for, and an alarm that waits can be tested. (i) An object for each
destination: nobody shares anything, for one more object to call, store for and keep in step with the settings
for each address. (j) For point 8, leave the place out of the stored keys: one change of all keys at a release,
which a rollback would undo by telling everything again, and two routes with the same matchers would still
have to be told apart. So the keys stay as they are and change with the settings.

**Cost, modelled.** An address that is gone for good is tried about 11,500 times a month (every 2.5 to
5 minutes): 5 to 8 rows written for each, and up to `timeout` of the object's time. At 2026 list prices
$0.06 to $0.30 a month, for each address and however many alerts wait. Measured here on a fake clock,
the first day of a dead address: 609 tries with one group, 1,097 with 500 groups that began at once. To settle: the object's rows and
duration from the analytics API over a day with one dead address.

**Would change if.** The tries at dead addresses show in the bill (then a longer pause after a day, or
the address is switched off and its owner told by another way); receivers need every change and not
the state (then a log of changes to read, not more messages).

**Storage.** A nullable column, `outbox.about` (schema version 2 of `ruler.Notifier`, `readableFrom`
1), two rows of `meta` (k `failing`, `sending`), `at` and `maybe` in the entries of a group's log, and `name` in a group: the `groupKey` that its
destinations know. A group that an earlier release began has none and keeps the one it had, with the place. A row of an
earlier release has no `about`: its destination may have heard anything, so the end of its alerts is
told, and one that was given up on is tried again if its alert still fires. After a rollback the
earlier release reads the log as if everything in it had been told, and tries what waits until
`max_attempts`; what it gives up on then is taken up again by this release.

### With nothing set but a webhook

**Decision.**

1. **The watchdog's alert goes only to who is named for it.** `DeadMansSwitch`, which viz adds to every tenant
   and which always fires, is sent through a route with a matcher on `alertname` that this name passes and an
   arbitrary other one does not (`="DeadMansSwitch"`, `=~"DeadMans.*"`), or one under such a route. A route that takes
   whatever comes does not get it, the root neither, nor one that finds it by another label. An alert of the tenant's own
   rules with that name goes where the routes say. If it has the watchdog's labels too, the two are one alert, and its end
   is told to who is not named for the watchdog, for whom nothing fires then.
2. **The default route groups by `alertname`.** That is the route of a tenant that has no config of its own.
   One that saves a config gets what it writes: no `group_by` is one group, as in Alertmanager.
3. **An alert that began less than an hour ago makes the notifier ask control each minute** for the default
   webhook, if the alert goes there, or nowhere because there is none. After that it asks when something is
   handed to it, and the watchdog sees to that every five to six minutes. It waits three seconds for an answer, as
   alerts and deliveries wait with it, and then goes by what it has stored.

The first alert of a name so comes after `group_wait`, 30 s, and not at the next `group_interval` of a group that the
watchdog keeps open. Changes after that keep the rule of point 7 above: a resolution that comes a moment after its
group's turn is told at the next one, five minutes later at the default.

**Why.** The watchdog proves that alerts arrive, to a service that raises the alarm when it stays away. To anybody
else it is a message about nothing, every four hours, and the first that a new tenant gets. Somebody who sets a
webhook because an alert fires looks at the receiver now.

**Alternatives.** (a) Leave the watchdog in the default route, in a group of its own: nothing is late, and everybody
still gets its messages. (b) Not to evaluate it unless a route names it: its heartbeat is also what makes the
notifier ask control. (c) Group every tenant's root by `alertname` when `group_by` is not set: a config from
Alertmanager would mean something else here. (d) Have control tell the notifier when the setting changes: at once,
and nothing to ask. Control is deployed before the ruler, which calls it, so a binding back would need two rounds for
each new deployment, for a minute's wait. (e) Ask each minute for as long as an alert fires: at 2026 list prices
$0.06 to $0.75 a month for each tenant with an alert that stays (modelled; what it turns on is how long an object stays in
memory after an alarm, which the analytics API would show over a day of a stage with one such alert).

**Would change if.** A new deployment can bind both ways in one round (then d).

**Storage.** An earlier release had one group for all that goes to the default destination. At the first load it
becomes one for each `alertname`, with the same times and what has been told about its alerts, or may have been when a
message was not answered or was out while the release changed. All of them keep the one `groupKey`, `{}:{}`, which the
receiver knows. A receiver that keeps one incident for each `groupKey` closes it at `status: resolved`, so a message that tells of
an end says `firing` while another of these groups has an alert that fires (`About.also`), and the last end says `resolved`. A name for each part
would be simpler, but nothing would ever close the incident that is open under the old one. A rollback finds groups it
does not know and tells everything that fires once more. Who got the watchdog's messages without naming it gets
none from this release on, and no "resolved" either: a service that waits for them raises its alarm, and its route has to
be named.

### Several rules, one alert

**Decision.** Alerts with the same name and labels are one alert, whichever rules they come from, and it fires while
one of these rules does. The notifier knows for each rule what it last heard of it, so an end counts for its own
rule only. What is shown (value, annotations, monitor) is that of the rule that fired first and still does. An
acknowledgement and a silence belong to the alert. Every monitor that shares it has the messages that are sent from then on in its history.

**Why.** Two people each make a "High error rate" over a `sum(…)`, which has no labels. The first to recover told the
receiver that it was over, while the other still fired. Alertmanager knows an alert by its labels too. It is put right
there because Prometheus sends every firing alert again and again, and viz hands over changes only.

**Alternatives.** (a) The monitor's id in the alert's identity: two alerts whose labels are the same, which a receiver
that goes by labels or fingerprint (most of those made for Alertmanager) takes for one, and the first end ends it there
all the same. (b) The id as a label of its own: every label of every alert that is grouped, matched, silenced or read
changes, and a rule file from Prometheus gives other alerts here than there. (c) Warn when the second is saved: the one
who saves it is not the one who is told at night, and templates can make the labels equal later. (d) Have the rulers
hand over every firing alert again and again: a request a minute for each shard, to learn nothing new.

**Would change if.** People ask to be told of each of two such monitors (then b, for the monitors that ask for it).

**Storage.** `others` in an alert's row, only while several rules have had it, with the annotations of ten of them at
most. An earlier release reads none of it and ends the alert with the first end, as it always did; after it this
release takes the others for ended too, until they fire again. That release stored one rule only, which need not be
the one that still fires; an alert from it that names no rule's key ends with an end that matches nobody. `AlertUpdate.generator.key` is the rule's key. A ruler
from before it sends none, and the notifier then goes by the group and the name of the rule.

### What a row holds

**Decision.** Labels and annotations are bounded in bytes before they reach a row, and what does not fit
is shortened or left out, counted, and said where people read it: in the message (`truncatedAlerts`, an
annotation `viz_truncated` that names what is shortened) and in the monitor's history. The bounds are for
2 MB a row (`ruler/src/sizes.ts`; the table is in `ruler/README.md`, part 20). Which alert it is stays
decided from the whole labels. Only a rule whose alerts take more than 16 MB together, and an SLO whose
series' labels take more than 1 MB, are refused at their evaluation, with an error that names the longest
label.

**Why.** An alert whose label holds a whole address or a stack trace is still an alert, and somebody has
to hear of it. The first few hundred characters say what it is; the rest is in the data. Cloudflare's page
named 2 MB for long and 8 MB on 2026-12-24; the smaller number is the one that is safe in every place, and
a message of more than 1 MB is one that few receivers take.

**Alternatives.** (a) Refuse the rule: one long value would end the alerts of all its other series. (b)
Leave the long alert out: nobody hears of it. (c) Split a text over several rows: every reader and every
release has to know how, for something that a receiver does not take either. (d) Move large bodies to R2: a
write to R2 on the way to every such notification, for the same reason not worth it. (e) Bounds for 8 MB:
four times as much, on the strength of one reading of a page.

**Would change if.** A tenant needs a long value whole in a message (then a link to the alert, which has
it from the data, not a longer message).

## D113. The work nobody waits for goes on when a part of it fails

Compaction, retention, deletion and publication have no caller who would notice that they stopped. This
entry records what keeps them going when a part of them fails.

**Decision.**

1. **A merge that fails costs only itself.** A merge that ends in an error, or throws anywhere between
   reading its inputs and the ledger's answer, ends the run's work on its kind of table (the two metric
   tables together, `spans`, `trace_index` or `logs`). The other kinds go on with what is left of the
   run's CPU budget, and so does the rest of the maintenance run. A swap that the ledger refuses twice
   in one run for the same files counts as a failure too: planning again changes nothing.
2. **Its files rest.** The merge is noted with the names of its files, and they are left out of every
   other merge for ten minutes, after a second failure for an hour, then six hours, then a day each
   time. They are then tried among themselves, half as many at a time as the merge that failed had, so
   a file that no merge can take is soon alone and what it was merged with goes on without it. (While
   its day is open the fewest are two: one file alone is a merge only once the day has closed.)
   Whatever else is due goes first, in every table. Files that rest are still live: no merge may jump
   over them (D22), so some of their neighbours can wait with them until a day closes.

   A file that failed alone is **set aside**: of all such files of a kind one is tried a day, in turn, and
   if it merges the next is due at once. While any file of a kind is known to fail, the kind is merged from
   its newest day and newest files backwards, not from its oldest. So old files that no merge can take, however
   many, do not hold up new ones: with 32, 128, 320 and 960 of a closed day, files that arrive every ten minutes
   are merged as if there were none (counted in a pretend lake over six days). Each run also pays
   for one merge that fails until all are set aside, about two in all for each such file. Point 3 has the one delay.
3. **A kind of which nothing can be merged pauses.** Eight merges of a kind that fail one after another,
   none succeeding in between, begin a pause of six hours. If the last of them was of new files of the newest
   day, the kind itself seems at fault (an engine that is broken for it, or a store that did not answer) and nothing
   of it is merged, whatever is flushed and whatever is due again. If it was of older files or a retry, that says nothing
   of new ones: those of the newest day go on, and the rest waits. After the pause one merge
   is tried, the newest first. If it fails the kind pauses again; if it succeeds the row is forgotten and the kind goes on in
   the same run. So a tenant pays for eight merges and then for about four a day, however many files it has (eight a day at
   most, if merges of older files and of the newest day fail in turn),
   and a kind that works again is merged within six hours. The price is one delay: if a kind has nothing to merge
   but eight merges' worth of files that fail, or such files are of the newest day itself, its new files wait for that
   pause: the first was merged after 7.2 hours in the pretend lake. The pause comes back for as long as so many of the
   new files fail that nearly every merge of the newest day holds one: with one bad file for every two good ones nothing
   of the kind was merged from the second day on, at four failing merges a day, and merging went on the day after the bad ones
   stopped; with one for every three it never stopped. A failure during the pause does not make the
   files of that merge wait longer: it says nothing new of them. Those of its last failures before the
   pause wait their time, a day at most. Of each kind a hundred failed merges are
   remembered one by one; past that, the files of the one that had the fewest are set aside (point 2). At most 5,000 files
   of a kind are set aside, 40 KB. Past that the one that has waited the longest is forgotten and tried again
   like any other file, after all that is newer: a run then pays for one such merge again, and new files still go first.
4. **The notes live in KV**, in a key of their own, `maint-failed:<tenant>` (format `kv.maint-failed`
   version 1): the content hashes of the files, how many the merge had, how often and when it failed,
   and a reason from a closed list; and of each kind how many merges failed in a row, when the last did and whether it was of new files of the newest day, and the files set aside, eight characters each. It has at most 160 KB of those. The key is deleted with its last note and expires by itself a day
   after its last retry was due. It is a hint. If it is lost, or read a minute old, a merge that fails
   is tried once more; no answer depends on it. A release that does not know the key does not read it,
   so it holds back no rollback.
5. **The merges come last.** A maintenance run first expires, deletes what may be deleted, sweeps and
   nudges the publisher, for every tenant of its batch, and only then merges, tenant by tenant. If the
   first half fails, the merges run all the same and the message comes back for the rest; but if it was
   refused (an old copy of the retention record, D89, or a marker of a later version), nothing is merged. If the merges
   changed the ledger, the publisher is nudged again.
6. **A merge's price is what its files hold.** D82 priced a merge by the rows and the size that the ledger
   knows of its files. Neither says how much work is in them: a day of constant series was priced at
   0.12 of what it costs, log lines with many metadata entries at 0.17. After the policy has picked files
   their Parquet footers are read (the last 128 KiB of each, by range), which say how many values and how
   many bytes before compression every column has. The price is a factor for each, by table, fitted to
   merges measured on Cloudflare (S28) so that none that the policy can pick costs more. If it does not
   fit, the policy picks again. Until a footer is read the price is a guess from rows and size, which
   decides only which footers are read first. A tenant can have very many files that look as if they could be
   merged and, by what they hold, cannot. So prices are kept in the isolate's memory from run to run (files
   never change; 10,000 of them), and one invocation reads at most 2,000 footers (up to 4,000 requests, since a footer above 128 KiB takes two; an
   invocation may make 10,000), shared equally by the
   tenants of its batch, 512 for one tenant, a quarter of that for each kind of table. Half of a kind's
   part is read in the policy's order and, if that is not enough, the other half from a random place on, so
   every file has its turn even if no run remembers a price. A run that passed files over is followed by
   another at once if it merged something, otherwise within six hours.
7. **What is delivered again does less.** A message that comes back may follow an invocation that a merge
   ended; nobody can tell. The whole batch then does one merge, for the tenant whose message came back
   most often if it has one to do, of half the files and half the price for each time it was delivered
   before. Everything else that is due goes to a message of its own.
8. **A merge that may take long is noted before it starts**: one priced at 4 s or more (half of the most), and every merge of a
   batch that was delivered before. The note is one of a failed merge with the reason `started`, and is
   removed when the merge ends. If it ends the invocation instead, the note is what the next runs know:
   its files rest as after any failure (point 2), and once the note is five minutes old one line says that
   the merge was cut off (`cut_off`). Two KV writes (US$0.00001) for each such merge.
9. **What goes wrong is said, once.** The data path logs through one function (`contracts/say.ts`): one
   JSON object a line, made of names that viz gives, counts, times and words from closed lists. Nothing
   that a tenant sent is in a line, and so no text of an exception, which can quote it: only its class and
   where it was thrown. A run (a flush of a stream, a maintenance run, the hourly cron) has one line every
   time, whatever came of it. A failure that lasts has a line when it starts, when it changes and when it is
   over; what was last said is kept where it survives the invocation: a table `trouble` in the ledger's and
   the publisher's storage, the maintenance marker, the note of failed merges. What nobody else would find is said by
   the runs too: the line of each maintenance run says that its tenant's retention record cannot be read, and the cron's names the first ten
   such tenants, and the first ten whose marker is of a newer release. The events are listed in
   `stack/README.md`, "What it logs". viz-ingest keeps the logs of one invocation in a hundred
   (`head_sampling_rate`), and this does not change that: a single line is mostly not found in Workers Logs,
   and what a component remembers of a failure is the lasting trace.

   **Open, for the owner: keep every line of viz-ingest and viz-publisher.** With
   `"logs": {"enabled": true, "head_sampling_rate": 1, "invocation_logs": false}` under `observability` of those two
   Workers, every line that is printed is found, and nothing is stored for a run that prints none. Modelled: 100 active tenants write
   about 6 GB a month, 1,000 about 60 GB. An account has 50 GB of ingestion and 10 GB-month of storage included, for all its
   Workers together; past that it is US$0.25 a GB and US$0.10 a GB-month, kept seven days (Cloudflare's price list, read 2027-01-01). So nothing at
   100 tenants if the account's other logs leave room, and about US$3 a month at 1,000. It is not for edge before edge
   bounds what it prints: a line of 1 KB for each failed request is about US$21 a day at 1,000 failures a second.
10. **A merge is bounded by the memory it takes.** An isolate has 128 MB, and a merge's inputs and output are in
   it twice, in WebAssembly memory, which never shrinks, and as fetched and written. So (a) the engine merges both
   metric tables as streams: of each input about a page of each column is decoded, and labels, which are most
   of `metric_series` and compress tenfold and more, are read a row at a time and written at most 4 MiB at a
   time. A row group ends early when its metric names together hold 8 MiB. A `logs` merge stops listing a
   file's streams once they are more than the fragment may list. What is decoded at a time is counted by its bytes as well as by its
   rows: a name once for all the rows that have it, the resources and scopes of spans 4 MiB at a time, a row group of logs
   about 16 MiB, its labels as they are written. (b) A merge reads at most 10 MiB (`maxInputBytes`; it was 16).
   Over ordinary data a merge takes at most 45 MiB of WebAssembly memory and, with its inputs and output beside it, 67 MiB (measured
   here, in Node; `compact/README.md`, "Memory"). Of the widest data that was tried, one shape takes at most 85 MiB of
   WebAssembly memory and all others at most 78. That this always leaves room for a flush and the Worker's heap
   is not shown. Measured on Cloudflare, on a stage on 2027-01-01: the invocations that flush and merge what ten of a Collector's
   default batches at once leave behind took 50 to 89 MiB in all, 32 to 49 MiB of it WebAssembly memory. With the engine before, and the same
   load, it was 182 to 261 and 158 to 216 (`compact/README.md`, "Memory on Cloudflare"). (c) A file that alone is
   larger than a merge may read is left as it is, readable and correct, and the run that leaves it says
   how many there are (`CompactRun.tooLarge`, in the line of the maintenance run).
   The stored rows are those of before. The bytes are too for ordinary data. They differ where a page or a row group ends elsewhere: label sets of
   100 KB and more, metric names of kilobytes, and logs whose rows take much more memory than they count for. An object's key
   has the hash of its content, so that does no harm.
   More and smaller merges cost, for each GiB that is merged, about 38 merges more: up to 77 R2 writes and 4 s of CPU,
   US$0.0004 (modelled, at US$4.50 a million writes and US$0.02 a million ms). A large tenant's closed day has up to twice as many files
   (`compact/README.md`, "Known risks", with what that means for a query that cannot be split).
   A price (point 6) also counts long strings that a file holds once for many rows, by the rows that have them.
11. **What a shard lost with its storage is declared.** A new incarnation of a stream that replaces another
   means that the shard lost rows it had acknowledged. The ledger's change that registers it carries
   `lost`: the old incarnation, the last sequence number admitted of it, and the newest time in its files;
   and one line says the same. It bounds what is gone (rows sent after that time that had not reached
   files) and does not count it: nobody else knew those rows.
12. **A setting that cannot be read stops what it is for.** The ledger's limits, the ingest Worker's `FLUSH` and
   `MAINTENANCE` and the publisher's settings are read strictly (`contracts/settings.ts`): unset keeps the
   default; anything else that is not what the setting takes throws and names it. A ledger with such a
   limit does not start, a batch with such a `FLUSH` or `MAINTENANCE` fails and is delivered again, a
   publisher with such a prefix refuses every call: all of it retryable, and over with the next deploy. `/healthz` of
   viz-ingest and of viz-publisher answers 503 and names the setting, so a deploy's smoke test finds it.
13. **A snapshot goes a day after another took its place, in a quiet table too.** The publisher kept every
   snapshot for 24 hours and the newest two whatever their age. The second newest names the files that
   the newest removed, so in a table that commits nothing more, files past their retention stayed in R2
   for good. A snapshot is now kept while it is the newest and for 24 hours after it was replaced
   (`snapshotWindowMs`; `minSnapshots` is gone). The alarm that expires snapshots is the one there was, at
   most one metadata commit after a table's last one. A reader gets more by it, not less: a snapshot older
   than a day that was replaced only now used to go with the next commit, and is now kept for a day. The releases before
   left tables of two snapshots without a deadline, so the publisher's migration 8 makes the expiry of every committed table due once,
   and the publisher sets its alarm when it opens storage that the migration was applied to. (A cell rolled back and brought forward
   again is past that migration: a table that the older release left so waits for its next commit.)
14. **A batch that cannot be read is set aside by a person, never by itself.** Such a batch stops its stream:
   no answer leaves it out and no later row of the stream reaches files, which is right until somebody has
   looked. The flush says which batches they are (each of the segment tried alone). `setAside`
   (`flush/src/aside.ts`) then writes the batch's bytes to R2 as they are
   (`{cell}/set-aside/tenant={tenant}/…`, format `r2.set-aside` 1) and only after that puts an empty batch in
   its place in the shard, so the sequence has no hole and nothing else in the protocol changes, but for a unit that says
   that it is `empty` when nothing of a segment is left. One line says what is lost: rows, bytes, when they were received and, for
   spans and logs, their time range. It refuses a batch that the engine reads, one of a newer format, and one whose rows are in
   files or on their way there: the shard learns of that only once the ledger has logged it, so the ledger is asked for what it has
   admitted. "Cannot be read" means that the engine refused the batch (`EngineError`); an engine that fails in another way has not
   judged it, and then the flush fails and is tried again, and `setAside` fails and has changed nothing. So does it when the ledger
   does not answer. viz never deletes the object: it is the only copy, and it may hold what its tenant sent, so whoever has done with
   it deletes it. No route or command calls it yet.
15. **A shard keeps 64 MiB of a tenant while flushing stands still, and no more.** With 1 MB/s of log lines and 50,000
   series every 15 s, that was full after 69 seconds for the logs and 2 min 54 s for the metrics (measured on Cloudflare, finding OPS-F3);
   then the sender gets a retryable 429. Room is not what it lacks: an object may store 10 GB, and an hour of those lines in
   two shards, about 5 GB as they are stored, costs US$0.03 if it stays a whole day (modelled, at US$0.20 a GB-month); the rows
   written are paid for either way. What ends first is answering. Every query reads all that is not in files yet, and a metrics
   panel that took 1.3 s took 14 to 23 s from the fourth minute on (measured, same run). At 256 MiB logs
   would last about five minutes and metrics about twelve (modelled, in proportion), with dashboards that answer nothing for most of it, and the
   backlog to drain would be four times as long. So the limit stays, and the time has to come from two others: the
   sender, which keeps what was refused (`retry_on_http_429` and `sending_queue`, as the Ingest page shows them), and somebody who
   is told at once (OPS-F2). Would change if a query could answer from files and say how much it left out.

**Alternatives.**

- *Smaller merges only, by the bytes before compression that the footers say* (point 10). Label sets of a few MiB
  stored hold more than a hundred before compression: such files would never be merged, and a day of many series would keep
  hundreds of them.
- *A new engine instance for each merge* (point 10). The old one's memory counts until it is collected, which no Worker can ask for.
- *One merge or flush at a time in an isolate* (point 10). Invocations of one isolate would have to wait for each other, which
  the runtime does not support, and a flush would wait for seconds of merging.
- *16 MiB, and spans and logs bounded alone* (point 10). A metric merge holds its files twice as well, and would take more than one of logs is allowed.
- *Set a batch aside after some failed flushes* (point 14). A release that is rolled back cannot read what the newer one
  took, and a defect of the engine makes good batches unreadable: viz would throw both away by itself.
- *Any failure of the engine counts as "cannot be read"* (point 14, until its review). An engine instance that did not start fails on
  every batch: good ones would be named to the person who is to set them aside, and could be.
- *Delete the batch and let the sequence have a hole* (point 14). Contiguity is what the ledger, the shard and every reader
  check, and a hole is how they know that something is missing.
- *No memory: skip the kind for the run only.* The choice of a merge is a function of the live files, so
  the next run chooses the same merge, and pays for it, after every flush.
- *The consumer's memory.* Lost with the isolate, and two isolates know different things.
- *The maintenance marker.* Its metadata holds 1,024 bytes, too few for eight merges of eight files. Its
  value has room, but every flush rewrites the marker from the copy it can read, which may be a minute
  old, and would undo what a run had just noted.
- *The ledger.* It would never be stale. It costs a migration and new content in the change log of the
  one object that everything depends on, to keep a hint.
- *An object in R2.* No expiry of its own, and one more kind of object for the orphan sweep to know.
- *Set a file aside for good after some failures.* Nobody would look at it again, and a failure can end
  by itself: a release with a corrected engine, a merge with other neighbours. One attempt a day costs
  next to nothing.
- *Delete in a `finally` after the merges.* That covers a merge that throws. An invocation stopped at its
  CPU limit runs no `finally`.
- *The merges in a message of their own.* It gives what the order gives, for a send and a delivery more
  on every run (three queue operations, US$1.2 per million runs) and a second state to keep between the
  two. It would also give every tenant's merges an invocation of their own, which nothing needs yet.
- *One tenant a batch.* Tenants would no longer wait for each other's merges, but each tenant's own
  deletion and publication still would.
- *A bound on the merges that rest* (eight of a kind; point 3 until its review). Whichever way it counts, it
  fails: if only those still waiting count, one comes due every few minutes and a merge of other files
  takes its place, about one a run for ever; if all count, eight files that no merge can take end the
  merging of their kind for good.
- *Forget a failed merge when there are too many* (point 3 until the second round of its review). Its files are then as new
  as any and fail again: with more than a hundred such files of an old day nothing newer of the kind was merged.
- *The newest day first always.* Without failures the order makes no difference to what is merged, and oldest first
  finishes a day before it starts the next.
- *Try all files that were set aside once a day.* That is a merge a day for each, for as long as they live.
- *A pause that grows.* It saves two merges a day and makes a kind that works again wait longer.
- *A price kept in the ledger or in KV*, so that no run ever reads a footer twice. A second store to keep true,
  for US$0.36 per million reads that the bound already limits.
- *A place in the note where the next run goes on reading.* The policy does not ask for files in one order, so
  a file that it asks for late would be passed over each time. A random place needs no memory.
- *A worst-case price for each row and byte.* A row of spans has from 57 to more than 500 values: priced for
  the most, ordinary data would be merged two files at a time.
- *The number of values in the ledger's entries.* It would save the reads. It is a change of the ledger's
  format for a number that the file itself holds, existing files would not have it, and the footers of a
  merge's files are at most 1 MiB of the up to 10 that it reads anyway, for US$0.36 per million reads. (A run
  can also read footers and merge nothing: point 6 bounds that.)
- *A higher CPU limit for the Worker.* It holds for every invocation of viz-ingest, and so also for a request
  or an object that runs away. A batch needs a price in any case, to know when to stop.
- *Stopping a merge midway.* It would need a clock that runs while code does.
- *The queue one message at a time (`max_batch_size: 1`).* Then a kill costs one tenant a delivery, but every
  tenant's run pays an invocation, and the merge that kills is still tried again as it was.

- *A line for every retry.* The publisher and a stuck ledger retry every minute: 1,440 lines a day say what
  two do, and the line that matters is lost among them.
- *The texts of exceptions, with known names removed.* The engine and R2 name what they could not read; a
  filter that must know every way a label value can be quoted fails open.
- *A typed list of all events in `contracts/`.* Every new line would be a change of a contract that nothing
  reads yet.
- *What was last said in memory only.* A Durable Object is evicted between two alarms a minute apart, and
  would say the same again each time. (The shard keeps it in memory all the same: it says so of a
  registration, which is over within minutes, and a write to its storage is on the path of an append.)
- *The exact time up to which a lost shard's rows are in files.* The segment's seal time would give it, but
  is not part of the flush unit that the ledger is told of; the newest time in the files is, though it is
  the senders' clocks'.

- *Keep the default when a setting cannot be read, and log it.* The deployment then runs on a value that its
  operator believes to have changed; a limit that was set because it was needed is not there.
- *Check them only when viz is deployed.* `deploy/configure.mjs` could, but a stage, a test or another way to
  deploy would not have it, and the code would still compare with a value that is no number.

- *An empty commit once a day while removed files wait.* It ends the wait by the old rule: a second commit
  for each table and day that the new rule does not need, and a snapshot that changes nothing for readers
  that follow the table.

**Why.** One merge must not decide whether a tenant's other tables are merged, and a merge that cannot
succeed must not be paid for again and again. Naming the files by content, instead of counting
failures per table, is what lets new data go on: the files of a failed merge are immutable, so the note
stays true, and a merge of other files is another merge. The order costs nothing: what a merge removes
may be deleted an hour later at the earliest, so the run that merged never deleted it.

A price that is far too low for some data ends invocations, one that is far too high leaves files unmerged,
and rows and bytes gave both. The count of deliveries is the one trace that a stopped invocation always
leaves, and a note written beforehand the only one that names the merge.

Something nobody waits for is noticed only if it says so itself. A line for each failure while it lasts
would be paid for and not read; one when it starts and one when it ends can be alerted on as they are.

A limit read as "not a number" is no limit: every comparison with it is false, and nothing says so.

**Would change if.** KV's writes for this show in the bill (one or two per failed merge, US$5 a
million, hours apart once a merge keeps failing); or the ledger
gets another reason to keep facts about files that readers do not see; or merges move to an invocation
of their own for their size (a Container, §5.2 of `DESIGN.md`), where the order no longer matters; or the
engine's merge changes, which makes S28's part 1 due again; or a Worker can read the CPU it has used; or
viz monitors itself (`design/SELF-MONITORING.md`), and these lines become metrics and alerts of a tenant
of its own.

## D114. The record of a key says when its secret ends, control writes each KV name on its own, and what a request may contain and a tenant keeps has stated limits

**Decision.** (a) *When a secret ends is in its record.* `key:<keyId>` gains `expiresAt` (Unix ms), only for a secret that ends: when its key
expires, or when the overlap after a rotation is over, whichever is first. Whoever reads the record (`authenticate` in
`edge/src/auth.ts`, which every service uses) refuses the secret from that moment on, from its own cached copy too. The readers were released first
(`contracts/COMPATIBILITY.md`, readers before writers). The record's KV expiration only clears it away: a record that ends sooner than 90 s from the write is given an expiration 90 s away, so an
overlap of 60 s, the shortest that is taken, lasts 60 s. *And a changed record is seen everywhere
50 s after KV has it*: an isolate keeps a record for 20 s and takes one from KV's cache that is at most 30 s old (`cacheTtl`).

(b) *What a body and a patch may be is bounded where they are read.* A body nests at most 100 arrays and objects (422). A JSON Patch leaves a document
of at most 100 levels, and its copies add at most 1 MiB of JSON together, counted over all changes of a proposal
(`MAX_PATCH_DEPTH`, `MAX_PATCH_COPIED`, `CopyBudget` in `dashboard/src/patch.ts`, so mcp's preview says the same as control). A dashboard has about ten levels and at most 256 KiB.

(c) *A name that a person gives can be seen, all of it.* The name of a key and of a dashboard's owner with a character that shows as nothing, draws a
blank or turns the text around it (`contracts/text.ts`) is refused (422), and the answer names the character. Names stored before stay.

(d) *From storage to KV, each name on its own* (`control/src/outbox.ts`; this replaces the drain in order that
D88 and D89 describe):
- One waiting record a KV name. A newer one takes its place, in the transaction of its own change.
- One write at a time for a name, and a row goes only when KV has taken it or a newer one. So the records of
  a name land in order, also after an eviction or a crash, when the rows that are left are written again.
- Names do not wait for each other. One that KV refuses, whatever the reason, is tried again after 1 s, then
  after 2, 4 and so on up to 60 s, and the others go on.
- The request writes what it queued: up to five names at a time for the whole object, keys before settings,
  and among waiting keys the newest and the oldest by turns. It answers `kv: "published"`, or `"pending"`
  after 3 s. The alarm takes what is left after 5 s, or when a refused name is due.
- `revocation:<tenant>` is no longer written, since nothing ever read it, and its name is retired.

(e) *What is kept of dashboards and proposals gives way before a change is refused* (`control/src/kept.ts`, caps in `control/src/caps.ts`):
- Dashboards in use, deleted ones and proposals are counted apart. Deleting a dashboard, or closing a proposal, makes room at once.
- Past 500 revisions of a dashboard, or 64 MiB in use, old revisions go, those left being spread over the whole history (`grid`). What a dashboard
  was at the end of each of the last seven days and of the last five weeks (UTC) stays, and so do the current one and what an open proposal is based on; the newest 50 go last.
- Deleted dashboards stay for 30 days, within 2,000 and 64 MiB; past that, the ones that existed for the shortest time go first, so a later deletion can shorten
  the time that an earlier one was given.
- Open proposals are limited for each proposer as well as for the tenant. Closed ones go after 30 days, or sooner past 1,000 or 16 MiB, those closed first going first. The audit log has their outline, not their content.

**Why.** (a) An end that is only the removal of a record comes later by every cache in between, and KV takes no expiration nearer than 60 s. The documentation
says that a change to a key reaches every service within 60 s: the two times are chosen so that their sum keeps to it, with 10 s left for KV to take the change.

(b) Whatever comes after a body was read follows it by recursion and holds it in memory: a limit where it is read gives every later step one.

(c) Lists and the audit log tell keys and people apart by their names: two that differ in something nobody sees are one to the reader.

(d) KV takes about one write a second for a name and refuses more. Changes to one name that come faster have to be joined, and a refusal of one name says nothing about another.

(e) Nobody should have to tidy up before they can work, and the removal of history must not lose what a person may want back: however often a
dashboard is changed in a short time, its earlier states stay, because a revision that was current for long is worth more than many that were not.
Simulated with hourly edits and 12 of 60 kept, the largest gap is 10 h, against 49 h for the two orders below; after 40 good versions and a script
that writes each minute for two days, all 40 are kept, against 3 for oldest first.
The ends of days and weeks are fixed in time, and the end of a week is one of a day, so what has to stay later has stayed all along. They cost at most
twelve revisions a dashboard with the current one, and that many only when it changes every day: a tenant that changes all its dashboards daily has room for about 5 MiB of
current ones (680 of 8 KB) before a change is refused, against 64 MiB when they rarely change.

**Alternatives.** (a) *A longer shortest overlap* (120 s): refuses what callers send today, and the end stays late by the caches. *An alarm in control that removes the record at its end*: the caches again, and an alarm for every such key. *Document a
longer time*: cheaper, and worth less. *Ask the `Tenant` object on every request*: exact, for a Durable Object call on every request that writes or
reads samples. The two shorter times cost KV reads: in steady use three a minute for each isolate and key instead of one, $0.065 a month instead of $0.022
(modelled, at $0.50 a million). (b) *Refuse `copy`*: it is part of RFC 6902 and the published test suite. *Check the size of the
document after each operation*: exact, and serialises the whole document up to 500 times. (c) *Take the characters out*, as from an application's name
(D44): there an error would keep a person from an application that somebody else named; here the one who wrote the name can correct it, and what is stored is
what was sent. *Let joiners through* (U+200C, U+200D), which some scripts and joined emoji are written with: then two names could again look the same. (d) *One queue in order, with a time for the next try on each row*: finding the
next row that may go means reading past those that may not. *Publish from a Queue or from an object of its
own*: one more step between a change and KV, and the order has to be kept there all the same. *Write from the
request alone*: a crash loses the record. (e) *Oldest first* and *shortest-lived first*: the gaps above. *Refuse at the cap and offer a call that prunes*: somebody
has to see to it each time. *What it was 1, 7 and 30 days before each removal*: what it was three days ago is then free to go, and missing
four days later. *Differences instead of whole revisions*: smaller, and a removed one breaks those after it.

**Storage.** (a) An additive field in a KV record without a version. A reader from before it ignores it and lets the secret end when KV removes the record: with an overlap under 90 s, up to 90 s after
the rotation. A record without it, written before this release or by a rollback, ends the same way until the next change to its key. (d) `control.Tenant` version 4 (`readableFrom: 1`): two columns on `outbox`
(`tries`, `retry_at`) and three indexes. The release before reads and empties the same rows in the order of
the changes; this one takes the rows that release left, several of one name included, and writes the newest. (e) Version 5 (`readableFrom: 1`): two columns, two triggers and four indexes. The release before,
after a rollback, has one limit of 64 MiB for dashboards in use, deleted ones and proposals together: once they pass it, it answers every change to a dashboard, and every new proposal, with 409
`tenant-storage-full`. It counts deleted dashboards towards the 2,000, and refuses changes to dashboards numbered 500 or higher.

**Not covered.** (d) KV has no conditional write. When an object is lost while a write is on its way, its
successor waits a second before it writes; a write that needs longer to arrive would land after a newer one.
(e) The 64 MiB are the tenant's, not shared out: the new dashboards of one key with `dashboards:apply` can take the place of most of the history of the others, all but what has to stay. That is accepted, because
such a key may change and delete every dashboard anyway, the ends of days and weeks stay, and the audit entry says what went and by whose change; a share for each key would leave room unused
in a tenant with one busy key. Closed proposals are not shared out either: many closed by one proposer make those of others go sooner. One proposer can hold all 50 open proposals of one dashboard.
A change in a tenant at its 64 MiB looks at every dashboard when little may go: about 10 rows read for each.

**Would change if.** (a) KV takes a shorter expiration and every reader sees a removal at once; or the KV reads become a cost one notices, in which
case the two times can be traded, but not their sum. (b) The dashboard format needs deeper nesting, or a dashboard may be larger than 256 KiB. (c) Somebody cannot write
the name they need without a joiner. (d) KV gets a conditional write, or a
tenant needs more than five names written at a time. (e) A tenant needs every revision for good (an export to R2),
or the audit log gets a limit of its own.

## D115. A chart of log lines has a series a group, not one a line

**Decision.** Where the aggregation directly above a LogQL range aggregation is unchanged by it, the range aggregation makes its series for that
aggregation: `sum` over `count_over_time`, `rate`, `bytes_over_time`, `bytes_rate` and `sum_over_time`, and the pairs `min` over `min_over_time`, `max` over
`max_over_time`. Only the labels that the outer one keeps make a series. A count or a size holds two numbers a point once its samples would take more room.
Every other aggregation makes its series first, and the refusal (`max_series`, `max_decoded_bytes`) names the way out for that query: `sum by`, the range's own `by`, or `| keep`.
A group's unwrapped values are added one after the other, as Loki adds them, and no longer as finished series with compensation: the last digits of such a sum
can differ from before, and where large values cancel more than those (1e16, 1 and -1e16 are 0, as in Loki). The compensated sum would be the better number and not Loki's.
The order of a `sort` holds through what stands around it, as in Loki; any other instant answer is in the order of its labels.

With it, where viz and Loki 3.7.11 differed (run as a separate program, `engine/logql/CLEANROOM.md`): lines that did not parse are counted by a `sum` that names
`__error__`; a bad regular expression in a line filter is a parse error with its place; a row that lies in no window (a step longer than the range) is no part of the query.
Two differences stay. A `sum` without labels that does not name `__error__` refuses lines that did not parse; Loki counts them (with labels it refuses too).
An `unwrap` of such lines is refused even by `__error__`, where Loki has a number for each error.

A LogQL or TraceQL text has the limit that a PromQL text has (`max_query_bytes`, `contracts/engine.ts`).

**Why.** It is the first chart anybody draws of logs, and OpenTelemetry puts a trace id beside every line. A series of every line, each with room for every step, was
refused at about 670,000 lines × steps (measured on a stage: 20,000 lines in an hour at a step of a minute).

**Alternatives.** (a) Advise `| keep`: Grafana's own panels do not write it. (b) Hold points only where a series has samples: a series a line still holds its
label set. (c) Push the aggregation into the vector evaluator for every function: an average, a deviation or a quantile of series is not that of their
lines. (d) Count unparsed lines without being asked, as Loki does: a count that means something else than the query says, without a word.

**Would change if.** People compare counts with Loki over lines that do not parse and want its number, or charts by `avg` or `topk` over lines with values of their own are common.

## D116. A sender keeps its data: 503 whenever viz cannot take it, 429 only for the tenant's rate

**Decision.** Every ingest path answers **503** with `Retry-After` whenever viz cannot take the request now: a full buffer (it was
429, D37 and D77), too much in flight, a stream being registered, a shard or the key-value store out of reach, a setting or record that
cannot be used, and an error nobody foresaw (it was 500). **429** is left for the tenant's own ingest rate (D85). The gateway answers 503
too when its host aliases are not usable (it was 500). The Prometheus file on the page "Send data" sets `retry_on_http_429` as well, for a
proxy on the way that answers so.

**Why.** An end-to-end review with released senders found data dropped without a word to the person who sent it (ING-F5, DOC-F8). What
decides is what senders do with an answer, so that was measured, on 2026-12-24 with the released programs at their defaults
(`edge/README.md`, "What senders do with each status"): Prometheus 3.17.0 drops a batch answered 429 at once; the OpenTelemetry Collector
0.167.0, Alloy's OTLP exporter and the Python and Node SDKs drop one answered 500; all of them, Promtail and Alloy's other writers
send one answered 502, 503 or 504 again. A full buffer is what a sender meets when flush has stopped, so a 429 there threw away the data of
exactly the hours in which somebody would want it.

**Alternatives.** (a) Keep 429 and tell people to set `retry_on_http_429`: it protects those who read that line, not those who already
send. (b) 503 on Remote Write only, 429 elsewhere: the other senders retry both, so a second rule buys nothing. (c) 503 for the rate as well:
the one refusal that is the tenant's doing would look like an outage of viz in every sender's log, and Prometheus, the sender that drops
it, sends no spans or logs, the only signals with a rate. (d) 500 for a defect, so that a request that always fails is dropped at once:
it is retried for the Collector's 5 minutes or the SDK's 10 seconds instead, which is the price of not losing the others.

**Would change if.** A sender in use drops 503; or metrics get a rate, which Prometheus would then meet as a 429.

**The other findings of the same review**, each with what it was chosen over:

- **`/api/v1/push` is Remote Write**, as `/api/v1/write` is. It is the path Mimir and Cortex document, so it is in the files of people who
  come from there; it answered 404, which Prometheus drops. To take it off viz's own lists instead would have left them that.
- **What viz cannot read costs the item it is in.** Bytes that are not UTF-8 in an OTLP request are stored as U+FFFD, in metrics as in
  traces and logs; a value nested more than 16 deep refuses its own point, span or record. A sender drops a request answered 400, all of it,
  so one bad byte cost a whole batch, and U+FFFD is what the OTLP specification recommends. To refuse the item with bad bytes: traces and
  logs already mend them, and the rest of the item is what somebody wants. Two values that
  differ only in such bytes are one value then, and in a metric one series, which keeps one of two points with the same time though both are answered as stored.
- **A Loki push is mended or refused, and not acknowledged and lost.** Names of structured metadata are made legal and joined as OTLP
  attributes are; a push without a stream is 400, and a JSON stream without `values` is refused on its own. Loki refuses the first and
  acknowledges the second. A stream *label* that breaks the rule is still refused: it names the stream.
- **What a log record has beside its attributes is structured metadata**: the event name, the scope's name and version, the counts of
  dropped attributes, which viz dropped. The names are those Loki gives them, so that queries written for Loki find them, and not
  `otel_scope_name`, which is right for Prometheus. An attribute of the same name wins, which Loki does the other way: a sender that sets
  `scope_name` today would see its value change. What has no room in the row, or is of the wrong type, is left out and costs no record.
- **A pushed stream with neither `job` nor `instance`** is routed by its `stream_id`. All of a tenant's such streams went to one of its
  shards, so the other's buffer and share of the rate were never used. To spread every stream by its hash: `job` and `instance` keep one
  sender's streams in one batch, and each further shard that a push touches is billed again.

- **One structured metadata value may take nearly all of its row's 64 KiB**, and not 8,192 bytes, which is a stream label's limit: a log
  record lost its line for one long stack trace (ING-F3). It takes two releases, because an engine from before refuses a whole batch that
  holds such a value: the first (#69) reads them, and the second sets `INGEST_LOG_VALUE_BYTES`, so that edge stores them, which the release
  tool allows only over readers that take them. To cut the value at 8,192 bytes would have needed one release and lost what somebody looks for at its end.
  To raise a label's limit too would have put such values into every batch, index fragment and answer that names the stream.
- **How many attributes an event or a link left out is one of its attributes**, `otel.dropped_attributes_count`, the name OpenTelemetry
  gives it for formats without a field of their own. A field would be a column in three formats and two releases, for a number that is
  nearly always 0. It refuses no span, but it can take a request that is nearly full over its limit (below). A link's `flags` have no such
  name and are still not stored.
- **A unit that begins with `1/` is written without the 1**: `1/s` is `_per_second`, as Prometheus 3.17.0 writes it, and not `_1_per_second`,
  `1/min` is `_per_minute`, and `1/{request}` adds nothing to the name. A metric with such a unit gets another name with the release. Two other units differ from Prometheus and are left: `/min` is `_per_minute` here and `_per_min` there, and `/By`
  is `_per_bytes` here and `_per_By` there; to change them would rename series for a name that reads worse.

What it costs: the row of an OTLP log record grows by its scope's name and version, 40 to 80 bytes for common libraries (modelled), which
count towards the rate, the storage and the 16 MiB that one request may decode into. So a request that was just below those is refused
whole now, with 413: 8,192 records with 1,900 bytes each of line and resource, under a scope with a name of 43 characters (measured here, in
the review). That is the last 3 to 5% below the limit for common libraries, and more for very short records. The counts of events and links
do the same to a request of spans: each takes about 65 bytes more in the row than in the request, and 13,200 spans with four such events each,
7.9 MiB, were 13.0 MiB decoded without the counts and are refused with them, where 12,500 are stored (measured here, in the review). To leave the entries out of a
nearly full request would make what is stored depend on the order in it. Metadata is part of a row's key, so a log request answered by the release before and sent again to
this one is stored twice if it gains such an entry. A push with several streams of the last point is a batch on each shard it touches, as a
push with several jobs always was: with two shards, two reservations and two appends where there was one append.

## D117. A monitor fires when it should, keeps firing while the trouble lasts, and is on time

An end-to-end review of the deployed product found monitors that said `ok` through an outage, sent
"resolved" because somebody edited them, or came late because another group was busy. These are the choices
made in repairing the half of `ruler/` that evaluates.

### D117a. An SLO's bucket is the difference of a counter's values at its two ends

**Decision.** Each `increase(<selector>[$window])` or `rate(…)` of an SLI is evaluated as the sum of the
counter's increments between cells of at most 15 s, each cell's value being the last sample up to five
minutes back (`sum_over_time(irate(last_over_time(x[5m])[30s:15s])[1m:15s]) * 15`), shifted so that the
bucket ends at the evaluation time. A tick reads its own bucket and again those that ended in the last two
minutes, or as far back as evaluations were skipped or late samples still turn up (at most 60), and
corrects what it had. When the engine refuses the read as over a limit, the same tick asks for less, at last for its own bucket alone;
the rule says so, and asks for more again after 5, 10, 20 … 60 answers. An alert of `{ good, total }` must also hold for the windows that
end one bucket earlier, and a bucket of `{ good, total }` that was read only at its own tick is missing until it is read again. `min_coverage` is rounded down to whole buckets. A rule with no events to judge has the
status `no_data` (contract version 6): no series, no value over the shortest alert window, no event over
the longest, or silence more than twice as long as the series ever paused, until the next event. Buckets of ten minutes and more, for
the compliance window, are read with plain `increase`. Every SLO rule is warmed from history once more when this
release first loads it, and tried again for about an hour when that read fails. The stored rule and the stored state keep their form.

**Why.** Buckets are added up, so each event has to be in exactly one of them. `increase` over one interval
looks only at the samples inside it: with one sample a minute, the default of Prometheus and of the
OpenTelemetry SDKs, a one-minute bucket was always empty and the monitor said `ok` while every request failed. With more samples
it was a few percent off in nearly every bucket. Counted this way the buckets of 42 cases (intervals of 10 s
to 5 min, samples from a twelfth of the interval to twice the interval apart, missed ones, restarts) add up to
the true count, 100.0% in 41 and 99.5% in one; `increase` gave nothing in 24 of them (measured here, viz's engine and
Prometheus 3.8.0 over the same samples, which agree exactly; `ruler/README.md`, part 21). The live state, the
state after an eviction, a warm-up from history and a backtest ask the same expression and give the same buckets.

The good count and the total of one scrape can arrive in different requests, and a tick between them sees a minute of
failures that were none: at a sample a minute that paged a healthy service at every tick. The newest bucket alone therefore
fires nothing for `{ good, total }`. That holds only where every bucket is read a second time. One that is not (a refused read, skipped
evaluations) is taken out: a missing minute is harmless for the default windows, a minute of false failures is a page.

A refused read is replaced in the same tick because a bucket that no read brings is missing for good. In a group of five minutes an hour
has twelve and a page needs ten, so three refusals ended a page during an outage. The answered tick also stores how much
the rule reads, so an eviction does not forget it.

An `{ error_ratio }` is 0 / 0 in a bucket without events, which no counting can change, so it can stay silent where samples are as seldom
as buckets. Saving one warns and names `{ bad, total }`.

**Cost** (measured here). An alert of `{ good, total }` comes one group interval later (a minute at the default), one of `{ bad, total }` does not. Samples evaluated a tick: 8 times as many (two more buckets and five minutes of look-back: 32,000
instead of 4,000 for 1,000 series at 15 s), 3.5 ms instead of 2.0; a warm-up scans the same samples and
takes about three times the engine's time (207 ms instead of 75 for 50 series over three days). Rows: three a tick as before, and a
fourth when a late sample changes a bucket of the block before, at most twice an hour. In a group of 10 s the factor is
43 instead of 8 (worked out, not measured).

**Not covered.** Samples five minutes apart in a group of one minute (some are a little further apart, and nothing is counted between those); samples
that always arrive more than two minutes late (`no_data`); a good count more than one interval behind its total; an alert of `{ good, total }`
while the engine answers for one bucket only (`warming`, with the reason); events that came late while reads were refused, further back than
60 buckets or in what a refused read was for (the budget figure can be off for the compliance window).

**Alternatives.** (a) A wider `$window`, divided by its width: every event is counted, but smeared over several buckets, and
every bucket is wrong (94.4–104.6% in total). (b) The wide window minus what earlier buckets were credited: needs a
query of its own per bucket, and a mistake in one is carried into the next. (c) The difference of two `last_over_time` selectors:
exact, but loses what was counted before a restart (93.1–99.7%), selects each series four times (3.5 times the samples),
and its `or` cannot be split over the engine's leaves. (d) PromQL's `anchored` modifier, made for this: not in viz's parser, and
experimental in Prometheus. (e) Keep the counters' raw values in the ruler and take the difference there: exact, but
state per input series instead of per output series, unbounded by `max_series`. (f) Evaluate every SLO two minutes late:
no corrections needed, but pages two minutes later. (g) Judge `{ good, total }` without its newest bucket at all: the same delay, and an alert would go on for
a bucket longer too. (h) Judge an `{ error_ratio }` over the buckets that have a value: a window of an hour with three ratios
in it would page; a choice of its own. (i) Look for the last sample six minutes back: samples five minutes apart would count, a dead source would
be noticed a minute later, and every tick would read an eighth more. (j) After a refusal, write the head row and ask for less at the next tick: one request a tick at most and one row a refusal, but the
tick's bucket is lost. (k) No try for more while an alert is pending or firing: an outage would keep the rule from
counting late samples as long as it lasts. (l) For `{ good, total }`, never read less than the usual buckets: a limit that stays would
fail every evaluation, and after skipped ones the bucket seen once would still lie outside. (m) Refuse an SLO whose scrape interval is not much shorter than its group's: the ruler cannot
know it, and it is most people's.

**Would change if.** The engine gets `anchored` (then the expression becomes that), or a sample's lateness is known to the
query service (then a tick re-reads only what has changed).

## D118. The chart is a module an application draws with, hears from and takes away

**D118a. What an application needs of the chart is in the chart's interface. Nothing the chart wrote is
corrected afterwards.**

**Decision.** The chart's one source is an ES module, `design-system/src/chart.js`, with its types beside it
(`src/chart.d.ts`). `tools/build.mjs` makes every other form from it: `dist/viz-chart.mjs` and its types for
applications, and one script for pages that hold demonstration charts (`dist/viz-chart.js`, the Chart
preview, the fixture). `vzChart(element, spec, options)` takes the zone its times are in, the view whose
colours it uses, the names of its rows, where its text form goes and what to call when the crosshair, the
range or the chosen series change; `setError` takes an element of the page's; `destroy()` ends it. A result
says itself what was made of each step and why it may be incomplete. The app's `charts/fixups.ts`, its two
MutationObservers and the offset it added to every time are gone.

**Alternatives.** (a) The Chart preview as the source, copied into `dist/`, as through version 9: a page's
script is no unit an application can import, type or test, and the types were written again in the app. (b) A
React component: the system's own pages, the documentation and the compositions have no framework. (c)
Events on the element in place of callbacks: they reach every ancestor, have no types, and a page that wants
none still pays for them. (d) The source in TypeScript: the system has no compiler in its build, and what is
reviewed would not be what runs. The types are held to the exports by a test and to their use by the app's
`tsc`. (e) A zone by its IANA name: only `Intl` knows the offsets, one formatter call for each time read.
The device's zone and a function cover what the app needs.

**Why.** The app watched the chart draw and rewrote its words: nine corrections that found their place by
the chart's class names and English, each undone in silence by a change to either, and all of them inside
the 100 ms in which a result is painted. A chart also could not be taken away: each one left behind kept
its result, its listeners and its observer until the tab was closed.

**Would change if** a second kind of chart needs the same axes and legend (then the module is split along
them), or the system gets a compiler for another reason (then (d)).


**D118b. Two values that differ read differently: three significant digits, in the unit the typical value reads
in, and one scale for charts that are read together.**

**Decision.** The legend, the readout, the text form and every figure a page writes beside a chart have three
significant digits, at most three decimals, and their decimal points in line. The display unit is the one in
which the middle one of the series' last values is at least 1, and one step larger while the largest value
would need five digits on the axis. The chart takes values in the unit they came in: it knows bytes, bytes a
second, time and ratios, and keeps any other name. It writes ±Infinity and NaN as they are and draws neither.
`scaleFacts` and `shareScales` choose the unit, and for charts compared by height the span of the value axis,
for several results together; a chart takes that scale with its result or later (`setScale`). An axis has a
tick on its threshold only for a step the threshold is a whole number of, and no words longer than its
gutter. The app formats no value a chart shows: its tables, texts and monitors use the same functions
(`app/src/charts/spec.ts`), and it no longer scales, copies or renames a result for the chart.
In the readout under the plot a figure and its unit are whole or not there. What else the line would say gives way in a fixed
order: of two series the second, the word "nearest:", a marker's words (whole or not there as well: cut, they read as the series'
name), the name, then of the time its seconds, its date and the rest (`readoutOf`).

**Alternatives.** (a) One precision for all figures of a chart, taken from the step of its axis, as through
version 9: the largest series decided how much of the smallest was left. The readability review measured it:
0.125 s and 0.062 s both read "0.1", and of 36 rates 15 read "< 1" though they differ by a factor of 33. (b)
As many decimals as the smallest value needs, for every figure ("414.216" beside "0.014"): digits nobody
compares, and wider columns. (c) A letter for large figures alone ("41.2k" beside "3.20"): two scales in one
column. (d) A unit for each row ("62.4 ms", "1.2 s"): the column cannot be compared at a glance. (e) The unit
of the largest value: after one spike to 30 s three services at 40 to 70 ms all read "< 1"; and the median of
all samples in place of the last ones: the figures compared are the last ones. (f) The page
scales, the chart formats, as before: the app copied 144,000 values to turn a ratio into per cent, two
functions chose units, and the chart called 2 GB on an axis in GiB "2,147,483,648". (g) Figures padded with
no-break spaces to line up: they are copied, read out and searched with the cell; the room is made by the
style sheet instead (`data-pad`). For the readout: (h) let the line be cut at its end, as through version 9: with three digits
and seconds in the time, that was the figure on every phone, and "11.0G" read "11.0" (the design review's blocker); (i) a line of its own under
the buttons at phone width: 20 px more on every chart of a phone, empty while nobody reads, and not needed down to 320 px; (j) the
seconds before the name: where there is no room for both, the legend's head has the seconds, but the ring and the legend's rows name the series too, and
the time is what a reader passes on.

**Why.** People come to a legend to compare. Figures that are equal although the values are not are wrong
answers without a sign that something is missing.

**Would change if** results whose series share nothing but a query become common (a rate beside a count), where
one unit for the column is a fiction: then a unit for each row, (d), with the points in line.


**D118c. A result of many series is painted inside the 100 ms, and nothing says that an answer is awaited once it
is there. The exception for 37 to 200 series lapses.**

**Decision.** (1) What stands between the last byte and the picture is less. While the rest of an answer downloads,
the app already works out each series' key and name; a line's path is written as bytes, in whole tenths and relative to the
point before, and handed to the browser in one piece; the lowest and highest value of a window are read in one loop; a figure
of the legend is written only where it changed; the colours of a view are saved when the page is idle. The drawing stays
SVG and stays the same picture, but for places rounded to a tenth of a pixel. (2) `vz-progress` goes in the frame that shows
what was waited for. The rule that it stays at least 300 ms once shown is taken out of the system. (3) The exception that
would have let a result of 37 to 200 series miss the budget (`design-system/reviews/chart-speed/second-review.md`) never took effect,
since its conditions were never all met. It lapsed on 2026-12-31, as it was written to, and is not prolonged: with 200 series the
chart stands still 54 to 68 ms after the last byte on a desktop (`main` 68 to 77, three sessions) and 40 and 43 ms on a phone (`main` 130 and 131, two sessions), at the 75th percentile of 20 runs.
That was measured on a quicker machine than the one the exception was written on; there, in the same proportion, a desktop would be at the limit (95 to 106 ms, modelled).

**Alternatives.** For (1): (a) a canvas for the lines: it is drawn on the main thread all the same, and loses the style
sheet, forced colours and the marks a test or a person's own style can reach; (b) a worker that reads and draws: the matrix
is read as it arrives already, and what is left is the browser's own work with the picture; (c) coarse lines first and the rest a frame later: the system allows it,
and it was not needed. For (2): (d) keep the line its 300 ms and count only the result in the tool: the figure would be right
and the page wrong, with "Waiting for the query." over a drawn chart and over its unit; (e) keep the line and change
its words ("Answered in 0.6 s"): true, and a second change after the one the person waited for; (f) hold the answer back
until the line has had its time: a wait made for the sake of its indicator. For (3): (g) another date.

**Why.** On a phone with 200 series the chart was painted 41 ms after the last byte, and "Waiting for the query." left it 80 to 100 ms
later: the budget counts until the panel is still, so two thirds of what looked like slow drawing was that line. The
minimum was there so that the line never flashes. But a wait always ends in a change of the region, the answer, an error or "Stopped", and that
change is what the eye follows.

**Would change if** a session of the budget on the machine it is judged on reads over 100 ms again (`third-review.md`, the
session rule), or people are seen to miss the line when it is up for a few frames only: then its first showing moves later
than 400 ms, not its end.

## D119. A view is a row that says what it is, a line that says what is true, and then the data (design system, version 10)

**Draft of 2027-01-01.** The parts, the rules and the composed screens are in `design-system/`; no page of
the app uses them yet, and no independent design review has seen them. It replaces the two-row top bar of
D92 once the pages have moved. ("The review" below is `design-system/reviews/platform-2026-12/design.md`.)

**Decision.** What stands round the data gives way to the data; the type, the colours, one blue button per
view, truthful states and undo in place stay as they are.

- **a. The first screen is counted**, at 1440 by 900, 720 by 900 and 400 by 800 px. At 1440 a view of results
  gives a third or more of it to data, its answer starts in the upper half, and beside the row of its name it
  has one row of controls (three where a query is typed). What is true of the whole view is said once, in its
  head. `tools/first-screen.mjs` counts, `tools/audit.mjs` fails.
- **b. What left each panel, and where it went.** Text form, table, description, step and "Open in
  Explore": the panel's menu, which is always visible. Age: the view's head, and "8 of 11 panels updated
  just now" with a note on the panel that is old, so one age cannot hide a panel that stopped. The limit:
  the words at its line and the number's state line. Zoom: dragging with a mouse, `+` and `−` on the
  keyboard, and with a finger the two buttons under a chart that is alone on its view (Explore, a monitor,
  a panel opened alone); a tap on a dashboard's chart stays the reading of a point, so "Open alone" is in
  the menu and not on the plot.
- **c. A border of 3:1 only where the line is what identifies the control** (WCAG 1.4.11): fields, ticks, a
  typed query. A button is identified by its words or its icon. One exception: on the page where an application
  asks for access, the answer that refuses keeps that line beside the blue button, so no is found as fast as yes.
- **d. Fifteen icons**, drawn here, 16 px, one stroke, only for acts everybody knows, each with a name and a
  tooltip. No icon stands for a thing that has a word.
- **e. The range is one control for every view**: the words, then an arrow each way that moves by half the
  range. The arrows stand after the words, so pressing again never misses. Typed times keep the panel open.
- **f. The bar is one row at every width**, with the count of what fires. Under 380 px the mark goes.
- **g. Search finds things before it runs commands**: what needs attention, then monitors, dashboards,
  metrics and labels, then commands.
- **h. The first act of a view never moves.** The row is held at its right end; what happened is said in the
  head's line, with Undo or Try again there; no press counts for half a second after a button's word changed.
- **i. A monitor that cannot watch has a mark of its own** (not a grey dash), no graph and no Silence, stands
  right after what fires and nobody has, and is counted in the bar when nothing fires.
- **j. A list's columns are as wide as their words**, so a name and its value stay together; what is left of
  the row is empty at its right end. Where a list folds, its row's menu stands on the line of the columns that
  stay (version 6 kept it off that line, when it was a word as long as "Actions…" and not one sign).
- **k. An agent's words carry its name once in a view's head, and always on a claim**; not on every line.
- **l. Log lines open in place.** On a phone a line at rest is its time and its message.
- **m. Metrics, logs and traces are three forms of one page.** The plot takes what the window leaves, 320 to
  720 px high, its series in a table of 312 px beside it.
- **n. A wall shows pages and never scrolls.** Its band is red only while something fires here that nobody
  has, and it says when the wall is old; it never says that nothing fires when it does not know.
- **o. The page before sign-in works without "stay signed in"**, which waits for the owner; the page for an
  unknown address needs no script, names no tenant and does not repeat the address.
- **p. Half a screen is a width of its own** (from 640 to 1200 px: a window beside another, or 200% zoom). A
  list of six columns folds as on a phone; the name and its acts stand side by side or one under the other,
  whole; what is open from a list takes the place of the list and of the question that found it.
- **q. New classes where the anatomy changes**; the old parts stay until the last page has moved.
- **r. A number in a sentence is set like the sentence.** "912 ms, above 500 ms since 13:02" changed its face six
  times. The code face is for what stands under each other, for axes and readouts, and for what somebody typed or
  a machine is called. A figure that changes while it is read (seconds left, "3 of 12 panels loaded") has digits
  of one width and stays together with its words: without that the count jumped from line to line on a phone.

**Why.** Measured by the review on the app of c98a86f: no chart on a dashboard's first screen (the first at
y 927 of 900), Explore's chart on 15% of it, a monitor's on 10%, "Open in Explore" ten times on a page.
Counted on the composed screens (1 January 2027, Chromium on the build machine), a dashboard, Explore and a
monitor: data on 38%, 50% and 35% of the first screen at 1440 px, 28%, 52% and 32% at 720, 27%, 40% and 29%
on a phone.

**Alternatives.** (a) Tighter spacing in the same anatomy (the November study's first patch): the repeats
stay, and they are most of the height. (b) A density switch: two systems to keep true, and the person has
to know that it exists. (c) Hide the menu until the pointer is over a panel: a finger and a keyboard never
find it. (d) Tables across the whole width: 500 px between a name and its value at 1440.

**Would change if.** The independent review or people at work do not find what moved into a menu; the owner
decides on the session; a screen reader's user needs the text form in the open.

## D120. A deploy that fails goes back to the last release that passed, whose versions are kept in the deployment's own bucket; a deploy checks what it deployed, or says what nobody checked; and a release that takes something away is refused until that is acknowledged

**Decision, what a deploy goes back to.** After a smoke test that passed, and after every rollback, the tool writes the
versions that serve to one object, `deploy/last-good.json`, in the deployment's own R2 bucket, through Cloudflare's API with
the token every deploy has. The next deploy reads it before it uploads anything (`deploy/lib/good.mjs`):
- What serves is that release: it goes back to that, as before.
- What serves is something else, because a deploy was stopped while it promoted, or after its last promotion and before its
  smoke test: it goes back to the recorded release, all of it, also the Workers this run did not touch.
- The recorded release may not be restored over what has run since (the rules of every rollback, D46, D53, D69): it goes back to
  what serves, if that is one whole release and may be restored.
- Neither may, or no whole release is known: it says "NO AUTOMATIC ROLLBACK" with the reason, before it starts. A promotion that fails
  still puts the Workers it had promoted back to what they served seconds before, if that was one whole release.

A rollback of some Workers is recorded as the mix it leaves, and as one that no smoke test passed.

The record is trusted no further than any release record: it names versions, and only versions Cloudflare still holds for
that Worker are restored. A record that cannot be read or written never fails a deploy.

**Why.** The way back used to be whatever served when a run started. A deploy that was killed half-way left some Workers of
the broken release serving, and the run that was meant to repair it kept those as "previous" and put them back. The bucket
is one place that a run of the workflow, a laptop and a stage can all read and write with what they have; it outlives the
workflow's artifacts, and goes away with a stage. A read after a write is consistent there.

**Alternatives.** (a) Cloudflare's own list of deployments: it says what served, not what passed, and holds each Worker's
history separately. (b) The artifact of the last successful workflow run: 90 days, needs a permission the deploy job does
not have, and neither a stage nor a laptop has one. (c) KV: a read can be older than the last write by a minute, and a
rollback to the release before last would look like a success. (d) A file in the repository: every deploy would push a commit.

**Decision, what a deploy checks.** With a key in `SMOKE_KEY` the smoke test asks what a sender, a person, an agent and a rule
would (`deploy/lib/checks.mjs`): samples, log lines and a trace are written and must come back, exactly; 4.5 MB of log lines, more
than an ingest shard keeps to itself, must come back from a file in R2, because a viz that acknowledges and never stores passes
every other check; `whoami` and one tool of `/mcp` must answer; and the tenant's rules must be evaluated. With a key that may
write rules the check keeps a recording rule of its own while it runs, and its result must come back; with one that may only read them
it asks when the tenant's watchdog was last evaluated. Everything written carries the run's id and leaves with the tenant's
retention. Without a key the deploy passes on the rest, and its summary, the run's annotations and `smoke.json` carry a warning
that names what was not checked and how to set the key.

**Why.** `SMOKE_KEY` was optional and was never set, so no production deploy ever wrote or read anything: a release that stored
nothing would have been called healthy, and one line of a log said so.

**Alternatives.** (a) A deploy without a key fails: then nobody can release until the owner has set it, also a repair. (b) The
one-time secret of `bootstrap.mjs` on every deploy: two more versions of the gateway after the one just released, each taking up
to a minute to arrive everywhere, a route that opens during it, and two runs that overlap fight for one secret. (c) A key the
deploy makes for itself with the credentials it has, for a tenant of its own: no chore and nothing long-lived outside Cloudflare,
but control has to accept a key it did not make. It is built apart from this and needs a security review of its own. (d) viz checks
itself from a cron and reports: worth having for the time between deploys, but it cannot tell that the path from outside works.

**Decision, what is not held against a release.** The same checks run before the upload too. A key that `whoami` refuses, or that lacks
`write` or `read`, is asked again after the deploy; the checks are made if it works by then, and it is treated as no key if not. Where it is refused both times and what
served was not a release that passed, the deploy ends with exit 1, and nothing is recorded or put back. A check that had failed already does not put the release that served back when nothing
else fails: the new one stays, the deploy fails and says so, and the release is not recorded as good. This holds only where what served is
what the deploy would go back to: that a stopped deploy's broken half failed says nothing of the last good release, which is then put back. `no_automatic_rollback` (`VIZ_NO_ROLLBACK=1`)
does the same whatever the smoke test finds.

**Why.** An expired key would have rolled back every healthy release after minutes of serving it, and the release that repairs a stuck flush
would have been replaced by the broken one, because a backlog drains more slowly than a smoke test waits. A 401 does not say whether the key or what answers is at
fault: after a stopped deploy of a release that refuses every key, the same release again would have passed and taken the place of the last good one on record. So a refusal
counts against the key alone only where what served had passed. It is no reason to go back either, because the key may really have expired. *Cost:* one more run of the
checks, some seconds and 4.5 MB of log lines where viz works, up to a minute and a half where it does not (modelled from their
time limits). *Risk taken:* a check that fails once by chance before the deploy, and then for a reason of the release's, does not roll back;
the deploy still fails, names it and gives the command that puts the older release back. And a second repair, after a first that stayed without
passing, goes back to the last good release unless `no_automatic_rollback` is set, and a push to `main` cannot set it: the tool cannot tell a trouble of viz's surroundings from one of the first repair's.
The plan, the summary of the release that stayed and the summary after such a rollback say so.

**Alternatives.** (a) Refuse a deploy whose key does not work: then an expired key blocks a repair. (b) Only the input: whoever repairs a
viz in a hurry has to know of it beforehand. (c) Give the checks more time: a backlog has no bound, and a release that is broken would serve longer.

**Decision, what a release may take away.** `release.mjs plan` and `deploy` compare each Worker with the version it replaces. A
binding, a setting, a cron or a queue consumer that the new one lacks, or that points somewhere else, is named, and the release is refused (exit 3, before
anything is uploaded) until each is acknowledged by name: `Drops: viz-ingest/NAME` as a trailer of a commit in the release, the
workflow's input, or `VIZ_ACK_MIGRATIONS` in a shell.

**Why.** A Worker without its queue or its cron answers every request and stores nothing. Nobody removes one by accident and
notices it in a log.

**Alternatives.** (a) Only a warning: a deploy from the workflow has no reader. (b) A list of allowed losses in `workers.json`: it
would have to be emptied again after each release, or the next loss of the same name passes. (c) Compare with the last release's
config in Git: it says what was meant, not what serves.

**Decision, whether the start page draws.** The build is opened in Chrome where it is made, and its description says what the page
drew. A build whose page draws nothing is not handed over. The machine that holds the Cloudflare token never opens it. Where there
is no Chrome the build passes, with a warning in the log and again in the smoke test's.

**Alternatives.** (a) Open the page after the deploy, from the deploy job: that runs the page's code beside the token. (b) Look for a
root element in the document: it is there also when the script throws.

**Would change if.** The deploy's own key, (c) under what a deploy checks, passes its review (then a deploy without `SMOKE_KEY` makes its own); people sign in, and a
deploy can be a principal of its own; a loss is refused so often without cause that people acknowledge it unread; or the last good
release has to be known to something that does not hold the deploy's token.

## D122. What the app shows is read again while somebody looks at it, and says how old it is when it cannot be

**Decision.** A page of the app reads what it shows again by itself. The time to the next read runs from the end of the last one, so a
slow API is not asked faster than it answers.

| What | Read again |
|---|---|
| The lists of monitors, dashboards and keys; one monitor with its chart | every 30 s |
| A dashboard's panels, over a range that ends "now" | as often as its `time.refresh` says, but never more often than every 10 s; without one, as often as its step, but never more often than every 30 s; with `0s` not by itself |
| A dashboard's document; the values of its variables | every 5 min; every hour |
| A range that has ended; Explore's result | not by itself |
| Anything, on a page nobody can see | not at all, and at once when it is looked at again, if it is older than 5 s |
| What a busy API refused | after the wait it asked for |
| What needs another key, or a query that cannot run as it is written | not by itself |

What nobody asked for, nobody may notice. A panel's newer answer is drawn when the page is idle, one panel at a time, never during a
scroll, and not in a panel somebody is reading (its crosshair, its zoom, the focus in its legend). It waits until they are done. A
dashboard is not asked for during a scroll either: a read that is due waits for a pause, and then its requests and their answers go one at a
time. A request that was sent waits for a pause for 20 s at most, so that its answer is never taken for none.

**A read that fails takes nothing off the screen.** What is there stays and says for how long it has not been updated, and why. When the
API cannot be reached at all, the reason is one banner at the top of every page and stands nowhere else; the app then tries the API every
10 s and reads everything again at the first answer. The banner comes a second after the connection is lost and stays for two at least, so
that a phone that changes its network does not move the page. When the connection is back before the two seconds are over, the banner says
for the rest of them "viz answers again." in the same place. A screen reader hears that once, without being interrupted. The banner names the
device's network or viz by what the last try found, never because the browser says that the network is back. A
failure that time does not repair is said where the figures are, in viz's own words, with "Try again". Only what was never read has an error
in its place.

**What is asked for without an answer takes nothing away either.** Another range, query, filter or search while the API cannot be reached
leaves the earlier answer on screen as what it is ("Showing 07:24 to 10:24, the previous range"), and is read by itself when the connection is
back. A refusal is different: it is an answer to what was asked, and takes the place of the earlier one.

**Nothing is said past the last reading.** A monitor that cannot be read was firing at that time, for as long as it had been firing by then
("Was firing at 10:24, since 09:47 (37 min)"). The band over its firing ends there, and a range that ends "now" is not read as now. A forecast
("Fires at 10:30 if it holds") goes when its time has come without a reading. Its alerts were firing ("Was firing, since 09:47"). When nobody
could be told, that is said of the last reading too, with the try that was due since, since that one may have arrived: "Nobody had been told
by 10:25; another try was due at 10:26. Ask them, or tell them yourself." A monitor that was deleted, or that the key may no
longer read, is not read again, and neither is its chart, so "What you see is from 10:24" is true of the whole page.

**"Now" is viz's.** Each answer's `Date` gives bounds for the difference between the device's clock and viz's. While no difference at all
is possible, none is assumed. Otherwise every "now" in the app, the end of each range among them, is corrected by the middle of the
bounds, and from 30 s on a banner says how wrong the device is. Without a `Date` that the app may read, nothing changes.

**Alternatives.** (a) The API tells the page what is new (a WebSocket or an event stream): a panel's answer is an evaluation over a
range, so something would have to evaluate it on a clock for each open page, and keep a connection and an object for it. The work is
the same and the place for it is dearer. For the state of monitors, which change seldom, it is the better way once 30 s is too long.
(b) Longer intervals: a minute halves a cost that is small (below), and somebody who watches an incident waits longer than they believe.
(c) One request for all panels of a dashboard: the evaluation costs the same, one slow query holds up the others, and one refusal has to
be told apart inside an answer. The fee for a request from outside is US$0.30 of the 1.60 for a million. (d) Only the panels in view: it
saves on long dashboards, but a panel scrolled to is then old at the moment it is looked at, and the text of the whole dashboard has
parts of different ages. (e) Nothing by itself, as it was: a wall display kept its first drawing for ever and said "updated just now" of
nothing. (f) Emptying a panel whose read failed, as it was: the last known figure is worth more than the message, if its age is beside it.
(g) Reading the chart of a deleted monitor on, since its metrics are still there: the page would have parts of two ages and need a sentence for each.
For the clock: (h) asking a time service: one more request and one more address in the page's policy for what every answer has already.

**What it costs.** Counted, on the mock: a dashboard of twelve panels sends 17 requests each time it is drawn. Measured on Cloudflare on
1 January 2027, at list prices: US$1.60 a million for a panel's question on a small tenant (1.51 to 1.94 for other queries over an hour or a day), 0.65 to 0.69 for a list. Modelled from the
two: a wall that shows this dashboard day and night, every 30 s, sends at most 2,880 × 17 = 48,960 requests a day and 288 reads of its
document, for US$0.07 to 0.10 a day, about US$2 to 3 a month; at the least interval of 10 s three times that. A list left open and in
view sends 2,880 requests a day, for US$0.002. The price of a question over much more data was not measured. What would settle it: the
same twelve questions over a tenant of 100,000 series, by the method of the measurement above.

**What it costs somebody who scrolls.** Measured on a GitHub runner, a dashboard of 20 panels read every 10 s and scrolled for 24 s, at
1440 px and at 400 px with a CPU four times slower: no frame dropped, as before. With only the drawing held back it was 14 to 26 frames on
the slow one (`app/README.md`).

**Why.** An outage is the moment when this app is looked at, and the moment when its own reads fail. A page that is quietly old, or that
goes blank because one read failed, misleads then. A device a minute ahead asked for a minute that has no samples yet, and its rates
were too low without a word.

**Would change if** a tenant has hundreds of walls, or a question is found to cost ten times as much (then (d), and a longer default); or
if 30 s is too long to learn that a monitor fires (then (a), for monitors alone).

## D124. /openapi.json says what every route answers, the Reference is made from it, and the services' tests hold their answers to it

**What was wrong** (the platform review's DOC-F4, DOC-F15, DOC-F18 and QRY-F6). The document gave the routes of Tempo and Loki
Prometheus' answers and errors, so a client generated from it failed on every one of them. Half of the operations had no name.
Nine routes were missing from the Reference, and two from the document. The ids of the dashboard's JSON Schemas were addresses on a domain
that is not viz's.

**Decision.**
1. One list, `docs/lib/routes.mjs`, has every route that no service describes itself: its methods, its parameters, the scope it
   needs, and each answer and refusal as it is sent. `/openapi.json` is that list joined with the documents of the control plane
   and of the monitors.
2. The tables of routes on the documentation's pages are made from the finished document. A route is in both or in neither.
3. The tests of query, edge, mcp, ruler and control pass the answers they get through the document
   (`docs/test/document.mjs`). A status, a media type, a field or an accepted parameter that it does not have fails the test.
   Against a deployment, QRY-43 and DOC-53 do the same.
4. The build of the document refuses an operation without a name of its own, a group or a summary of one line; a path that two
   parts describe; and a description that cites viz's own records, which its reader does not have.
5. The JSON Schemas of a dashboard are served at `/schema/dashboard/v1.json` and below, each at the address that is its `$id`. An
   address keeps its meaning: a schema that means something else gets another version. The `$id` itself changed with this decision, from an
   address at `viz.dev` to one at `viz.bitcru.sh`, and the version stayed v1: the schema means what it meant, and nothing was ever served at the old address.

**Why.** A generated client is as good as the document, and nobody reads 114 operations against the code by hand. The two thousand
tests of the five services already make nearly every answer there is. Held to the document, they found what the review had not:
five statuses of the monitors' API on most of its operations, the form in which two of its paths refuse, three statuses of the agent API, and the sign-in page's answer
for programs.

**Alternatives.** (a) Read the list from the services' source: the query service reads each parameter where it uses it and makes its
answers in two languages, so there is nothing to read it from. (b) A document in each service, as the control plane and the ruler
have: the better place for each, and still open, since the parts are joined by path. One list was smaller, because the three
services share their parameters, errors and schemas. (c) Describe the answers of Tempo and Loki as objects without fields: true,
and a generated client then has nothing to read from them.

**Would change if.** A service outgrows its part of the list and gets a document of its own, or a generator that many people use
cannot read OpenAPI 3.1.

## D135. One request to /mcp is bounded: at most 10 messages, no promise of list changes, and an answer that ends

**Decision.** (1) An HTTP request to `/mcp` holds at most 10 JSON-RPC messages; with more, none is handled and the answer is
400 `-32600`. (2) `listChanged: false` is declared for tools, resources and prompts, so a `subscriptions/listen` is acknowledged
with nothing honoured and ends. (3) The answer of any request ends at the latest 10 s after the longest a tool may take.

**Why.** Only MCP 2025-03-26 has batches; later revisions removed them, and neither official SDK's client sends any
(1.32.2 and 2.4.0, read in their sources), so 10 is room for a client nobody here has seen. The lists
change only with a release or with the credential, and a stateless server has no connection to say so on, so it does not promise
to. An answer ends whether or not every request in it was answered: a client may cancel one in the same batch.

**Alternatives.** (a) Refuse batches altogether: simpler, but 2025-03-26 is a revision this server says it speaks. (b) The SDK's own
bound, 100: more than any client needs. (c) Hand the subscriber's stream on as it is: a connection on which nothing would be said.

**Would change if.** A client in use sends larger batches, support for 2025-03-26 ends (then no batches), or the server gets
something to announce.

## D136. An instant TraceQL metrics answer is Tempo's: one `value` a series, and no `samples`

**Decision.** `GET /api/metrics/query` answers `{"series":[{"labels":[…],"value":0.2}]}`, as Tempo 3.1.2 was seen to do, and leaves
out a series that has no number. `GET /api/metrics/query_range` is as it was. A value of 0 is written, which Tempo leaves
out: a JSON reader takes an absent field for "nothing", and Grafana shows the written 0 as 0. `nestedSetParent` is answered
where a query only asks whether a span is a root; compared with another number it stays refused, because the numbers are Tempo's own.

**Why.** Before, both routes answered `samples`. Grafana reads `value` alone, found none and showed 0 for every series, without an
error; an alert "more than 0 spans a second" could not fire (QRY-F1). The route is offered for Tempo's clients, so their reading is the contract.

**Alternatives.** (a) *Both forms at once*, `value` beside a `samples` of one: nothing breaks for a reader of the old form, but the
contract would promise for good a field that no client of Tempo reads. Nothing in viz read it. (b) *A new route for the new form*: Grafana
calls this one. (c) *Leave out 0 as Tempo does*: the same to Grafana, and worse for every other reader.

**Would change if.** Tempo's instant answer changes, or gains a time beside the value.

## D137. The gateway refuses the API over plain http, and tells browsers to keep to https for one day at first

**Decision.** Over plain http, on any host but a loopback one, the gateway answers 403 (`https_required`, with the https address)
to a path of the API, to a method other than GET and HEAD, and to any request with `Authorization`; a page gets a 308 to https. Every
https answer of the canonical host carries `Strict-Transport-Security: max-age=86400`, without `includeSubDomains` or
`preload`; an alias host and workers.dev names do not carry it (`deploy/README.md`, "Schemes").

**Why.** A program set up with an `http://` address and redirected goes on working, and nobody learns that its key is sent
unencrypted; a refusal is seen in its log the first time. A page holds no key and people type addresses without a scheme. A
cookie does not count: viz sets none, one it sets will be `Secure`, so one that comes over http is another site's. The
short `max-age` limits what a mistake costs: a browser that has seen the header cannot be told otherwise before it ends.

**Alternatives.** (a) Redirect everything: see above, and many senders do not follow a redirect on POST. (b) 426: it must name a
protocol to change to on the same connection (RFC 9110 §15.5.22), which is not what is meant. (c) A `max-age` of a year at once.
(d) The zone's settings alone: they are not in this repository, hold for sites that are not viz's, and do not reach a stage.

**Would change if.** The header has been in production without trouble (then raise `max-age` to a year), the alias host goes, or a
sender turns out to retry a 403 without end.

## D138. A query over many series: its series files are read in pieces, and past 8 MiB of label sets the evaluating place reads them itself

**Decision.** A series file is decoded 1,024 rows at a time, labels only where a series is not decided yet. Resolving a query's matchers
keeps an id a series, a mark a row group, and the label sets of the selected series (the carrier) only up to 8 MiB; past that the
carrier is let go, and whoever evaluates reads the series files as before D41. A plan (`/api/v1/plan`) resolves the matchers too, so
that it can say what `max_series`, `max_step_points` and `max_samples` will answer.

A leaf of a split holds the label sets of its own part, at most 8 MiB of them (their text and 40 bytes a label). A split is cut for 4 MiB
a part where the matchers were resolved; a part that turns out to have more is refused by its leaf before anything is written, with the
whole number, and the query is cut again, at most twice. When there are no more parts to have, the query is refused
(`max_label_bytes`) and the refusal says what loads fewer.

The bound comes before `maxQuerySeries` for ordinary series: 32 parts hold 256 MiB so counted, about 475,000 series with ten ordinary labels (computed;
565 bytes counted for each). When the tail does not fit the coordinator, at most `maxTailReadParts` (16) parts, over all runs, may read it (D54): the first
split is then sized by the label sets of what was read of the tail, and a query that needs more than those parts is refused, naming both limits, until the
tail is flushed. The reads of refused runs are in the answer's figures.

**Why.** What one isolate holds must not grow with the label sets it passes. Measured here: resolving
123,000 series with labels of about 680 bytes takes 63 MiB of WebAssembly memory (`engine/query/README.md`, "Many series"), and as much on a stage, whose leaves held 53 at most. The carrier saves one
place a second parse; a query over more series than fit in it mostly runs over leaves, which read their own parts. A leaf's memory
follows the bytes of its label sets more closely than their number, for a few long labels as for many short ones (measured here), and a leaf
shares its isolate with others, so the bound leaves room (`query/README.md`, "What a part holds").

**Alternatives.** (a) A lower `max_query_series`: it bounds what a query loads, not what finding its series holds. (b) No
carrier at all: every query that is resolved would parse its label sets twice. (c) Resolve in the leaves: one more round of calls
for every such query. (d) A plan from the ledger alone, as before: it counted every series that shares a row group with the query's own.
(e) Only the size of the split, no bound: a query that selects by name alone is not resolved, so the size is not known before the leaves
read. (f) Only the bound: most queries over many series would run twice. (g) Resolve every query first: a round of reads and a parse of
all its label sets for queries that do not need it. (h) An estimate from the series files' sizes: how far labels compress depends on what is in them.
(i) More than `maxTailReadParts` readers for such a query: each scans the shards' tails on the object
that acknowledges writes.

**Would change if.** Queries in one place over 10,000 to 20,000 series with long labels turn out to be common and the second parse to
matter (then a larger bound), or series files get an index of labels; for the leaves, if `max_label_bytes` refuses queries people need
(then more leaves, or parts evaluated one after another); or if queries by name alone over so many series are common: each is run twice, 6 to 10 s for
123,000 series on a stage (then the ledger keeps the bytes of a file's label sets, so that the first split is right).

## D139. The control API does what a request asks for or refuses it, and an answer says what applies

**Decision.** (a) *One way to ask for a dry run* (`contracts/dry-run.ts`), for control and the monitors API: `dryRun`, `true` or `false`,
in the body or the query of every write. Another value, another spelling of the name, `true` in one place and `false` in the other, or a body that cannot hold the field
is a 422 and changes nothing. It is read once, for every route, before the operation runs.

(b) *Nothing in a query is ignored.* The route table (`control/src/routes.ts`) names the parameters of each route. Any other is a 400
(`unknown-parameter`), as is a value outside a parameter's list, or a name that is sent twice and has one value
(`bad-parameter`). Only a variable (`var.<name>`) has several values so, and `dryRun` keeps the rule of (a): every value must be the same. A time is RFC 3339 with a zone (`contracts/time.ts`, with which the app's mock reads one too).

(c) *The answer to a dry run cannot be taken for the change.* `"dryRun": true` is its first field, the rest is what the change would answer. A key or a proposal that would have been made has
no id, prefix or secret there, and the answer no `ETag`. A dashboard has the `revision` and the `number` that the change would give it: a revision follows from the content, so the change itself, made from the same
state, gets the same, and a script can compare the two. The exception is `POST /oauth/approve`: the approval page shows a person its dry run.

(d) *A settings section says what applies.* `effective` is the value with the default of every field left out and without the fields that nothing
applies; `notApplied` names those. `{}` is a value: every field at its default. The document may be sent back as it was read with `value` changed. What viz sets beside `value`
must then be as it is now, or be left out. `webhookSecretSetAt`, which is inside `value`, is never taken from the request, and `ignored` in the answer says so when it differs.

(e) *Days for rollups are refused*, since viz makes none. A tenant that stored some may send them back unchanged, and they go when they are left out.
The record `retention:<tenant>` always has `metric_samples_days`, because the janitor expires nothing by a record without it.

(f) *An extra field of an error never replaces one of the six that every error has.* The state of a closed proposal is `proposalStatus`.
Whoever may propose and tries to apply is told the request that proposes the same, or that there is none.

(g) *The audit log of a dashboard has its proposals.* `targetId` with its id also finds the entries of the proposals for it, which name it in `after`. No column was
added: a filter by target already reads the log from its end, since none of the filters has an index.

(h) *Every error of the agent JSON API is problem details*, a tool's refusal too, with the tool's own fields beside the six.

(i) *A PromQL query that a write brings is put to the query service* (`/api/v1/plan`, `control/src/querycheck.ts`), and one that cannot be read is a warning beside those
of `lint`. The Worker asks after the tenant's object has answered, with the caller's own key: at most 30 queries, three at a time, three seconds in all. It asks for a plan at the
beginning of 1970, where no tenant has data: a plan for now reads the files that describe the selected series (D138), and what is asked is only whether the expression can be read. What it could not ask, past the thirty, without an answer or
without the scope `read`, is counted in `queriesNotChecked`, and nothing is refused. Four things are neither checked nor counted: LogQL and TraceQL; a query that the defaults of its variables do not fill in (`lint` has `bare-variable` for it);
the uses of a fragment after its first, which differ in their arguments only; and what only the data can tell. A query that names its own time (`@`) is planned for that time, so files may be read for it, within the three seconds. viz-control therefore binds viz-query and is deployed after it.

(j) *The OpenAPI document describes everything the control API takes and answers*: the schema of `viz.dashboard/v1` itself, taken from `dashboard/src/schema.ts`, one schema for the
value of each section, every status, every field. `control/test/helpers.ts` holds every answer of every test against it with the reader that the suites use on a deployment (`e2e/lib/contract.mjs`),
so a field that is added without a word there fails.

(k) *The list of keys says where last use comes from only when something reports it.* `usage` is null until then, which is so for every tenant today.

**Why.** A script that quotes `true`, or a filter with a typing error, got an answer that looked right: the key was deleted, the whole log was returned.
Whoever set a limit that nothing reads was told that it applied. A refusal costs one more request; an answer that misleads costs what it was asked to protect.

**Alternatives.** (a) *Take `"true"` and `1` as a dry run*: the next spelling is carried out again. *Take every other value as a dry run*: a change somebody
wants is then not made, and `"false"` would be one. (b) *Ignore and warn in the answer*: a program does not read warnings. (c) *An outcome of its own* (`would-apply`): every client that reads the outcome would need to know two
words for each. (d) *Refuse the six limits that nothing applies*: values that tenants have stored could no longer be sent back, and
a limit set today is meant to apply once a reader exists. For rollups that is different: a person who shortens raw days because hourly ones are kept for a year loses the year. (i) *Parse in control*: a second parser would accept other queries than the one that runs them, and control's Worker would carry the engine. *Refuse a query that cannot be read*: a dashboard could not be saved while the query service is away, and one with a single broken query could not be repaired panel by panel. *Ask with a key of control's own*: a caller without `read` would learn what the engine says of the tenant's data. (d) *Refuse the document when `webhookSecretSetAt` differs*: it
differs whenever somebody set the secret in between, and nothing is lost by the rest. (f) *Allow dry runs with `dashboards:write` for every change*: the
answer to a dry run of applying or deleting is what a person with that right would see; scopes stay exact, and the documentation says which changes need `dashboards:apply`.

**Compatibility.** No storage or record version changes. Requests that worked by being ignored are now refused: an unknown parameter, one sent twice, `?dryRun=1`, a date without a time. `status` of `proposal-closed` was a word and is 409.

**Known limit.** A JSON body that has the field `dryRun` twice counts as its last one says: the parser of the runtime keeps no other, so nobody can see that they differ.

**Would change if.** Something applies one of the limits (then its name leaves `NOT_APPLIED`), or rollups are built.

## D140. A name or a value is built up to its limit, and refused with the first reason that is met

**Decision.** Ingest builds a label name, a label value, a metadata name or value, a log line and the JSON of a nested value up to its own limit and at most a
piece of 1,024 characters more. A point's labels are read up to one more than a series may have, the metadata of a log level up to one more than a record may have,
a resource's labels up to the size of a batch. What comes after that is not read. No limit changes, and what was stored before is stored
byte for byte as before, but for the second case below. The contract is `contracts/BATCH.md`, "Decode limits".

Two things follow for a sender. A point or a record that breaks two rules is refused with the one that is met first, which can now be the number of its labels. And a
resource with more label bytes than a batch holds is refused, also where every point replaces so many of them that the rest would fit; before, such points were stored.

What a resource and a scope give to every one of their log records is made once: named, checked and measured when they are read, put in order and written when the first record that is stored needs it.
A record is refused, measured and stored for what it brings itself. What is stored does not change by it; which reason is given can. A metric without points has nothing to name or
to refuse, so nothing of it is worked out.

**Why.** One character over a limit is enough to refuse a value, so the rest is work for nothing, and the memory a request takes should follow what may be stored of it and not what
was sent. The counts of values (`edge/README.md`, "Memory per request") bound how many are built; this bounds how large each gets.

**Alternatives.** (a) A lower limit for the whole body: it refuses large ordinary requests and leaves the relation of one value to its limit as it was. (b) A budget of bytes built for each
request: one number for everything, but which record is refused then depends on what stood before it in the same request. (c) Measure each value first and build it afterwards: two readings of every
ordinary value to save work on the rare one. (d) Truncate instead of refuse: a sender would not learn that its data changed.

For the metadata of log records: (e) A most for the bytes of metadata read in one request, as the series table has one for labels: a number that large ordinary requests can meet, for work that need not be done.
(f) Encode the resource's metadata once in the batch and let the reader put the lists together: smaller batches, but another batch format for every reader and for the shard, and the row key of a record is over the whole metadata.

**Would change if.** A real sender has resources with more than 1 MiB of labels that its points replace (then the size is counted after the points are applied), or decoding ordinary bodies turns out to
pay for the pieces (measured here: no difference beyond the noise).

## D142. A matcher answers from the config, its expression and the text alone, and means what it means in Prometheus

**Decision.** The regular expressions of the notifier's matchers (routes, inhibition rules, silences) are read and matched by `contracts/regex.ts`, a
small module of viz's own. It takes Go's syntax, which Prometheus and Alertmanager write matchers in, refuses what Go refuses, and answers one
question: does the whole of a text match. Where the two differ, viz follows Prometheus: `.` takes a newline too, which it does not in Alertmanager.
viz-mcp asks the module whether a selector's expression takes the empty text.

**No answer depends on what was matched before, on other alerts, or on what is kept in memory.** So an alert takes the same routes at every tick and
after every load, for as long as its labels and the config stay, and nothing about that has to be stored.

- **Tables, made when a config is read.** An expression that only names texts is a set of texts. Any other becomes the whole table of the sets of
  states a text can lead to (Thompson's construction), and then a character costs one look, whichever it is. The tables of a config have a bound in
  bytes and in the work of making them, and who comes first in the config has the first claim. An expression whose table is too large, such as
  `.*-[a-z0-9-]{8,16}`, is not refused: it is matched with its states, and counts as many times as it has states.
- **An allowance for each alert, known before anything is matched.** Asking about a label costs the bytes of its value, times the expressions on that
  label. An alert may cost 50,000 for the routes and inhibition rules together, and as much again for the silences. When it is more, the labels are
  asked about from the cheapest on until that is used up, and no expression is asked about the others. So one long value costs only the matchers on
  that label.
- **A route that was not asked is not taken**, as if its expression did not match; plain matchers decide, and in the end the root. But an alert that
  would then come to no address at all also takes the first route, in the order of the config, that was left out for this, whose other matchers hold
  and which sends somewhere. That is one route for an alert at the most, so groups and messages do not multiply.
- **An inhibition rule or a silence that was not asked does nothing**, and an alert of which nobody knows whether it is a source counts as neither.
  Silences are asked in the order they were made in, without those that have ended. So one that mutes an alert goes on doing so, whatever is made later.
- **viz says so**: the note beside a saved config whose expressions leave little room for a label, the preview of a monitor and the monitor itself
  (`notifiesNotAsked`) when a route was left out for it, and the `problem` of a silence.
- **A stored expression that cannot be read** (an earlier release took look-around, for example) does not take the config with it. Nobody knows
  whether its matcher holds, so its route is taken too, the search goes on after it, and the route above it is taken as well unless another below it
  holds for certain. Such a route, and every route below it, has one group for all alerts, whatever `group_by` says: it takes alerts that may not be
  its own. `GET /api/v1/monitors/notifier` names it in `problems`, and the config is refused when it is saved again. A silence or an inhibition rule
  with one does nothing by it.
- **What may be saved is narrower than what is read.** The release before this one has to load what this one stores, and mean the same by it
  (`contracts/COMPATIBILITY.md` §3.3). So a new config or silence may not yet hold `(?i)` and the other flags, which that release cannot load, nor
  `\pL`, `[[:digit:]]`, `\Q…\E`, `\A`, `\z`, `\a` and `\x{…}`, which it reads as something else. The answer says what to write instead. The next release
  of viz-ruler takes them (`STORES_GO_SYNTAX`), with a floor under rollbacks in `deploy/workers.json`.

The bounds and the times are in `ruler/README.md`.

**Why.** A config written for Alertmanager should mean the same here. JavaScript reads `[[:alpha:]]`, `\pL`, `\A` and `\Q…\E` as other things,
refuses `(?i)`, and takes look-around and backreferences, which Go refuses. And the values of labels come from whoever sends data, so what they cost
has to have a bound that does not change what other alerts are told.

**Alternatives.** (a) Answers kept as they are found, a bound on the work of one tick, and an expression that uses up its share set aside: a missing
answer then is a state that has to be stored, and when every such route is taken it multiplies alerts by routes. (b) Counting the looks while matching,
without tables: an ordinary `.*(a|b|c).*` costs ten times as much, and whether there is an answer depends on the text. (c) Refusing an expression
whose table is too large: people write such expressions, and a stored one would lose its answer. (d) Taking every route that was not asked: one long
value then tells every receiver. (e) Taking none, whatever follows: with `receiver: "null"` at the root, which is common, nobody is told. (f) What a tick
has no time for waits for the next one: a member that is missing from a group reads as one that is over. (g) JavaScript's own expressions, translated or
checked first: the dialect stays another one, with a list of exceptions to keep. (h) The Rust crate (`engine/goregex`) as WebAssembly in viz-ruler and
viz-mcp: one dialect with TraceQL and LogQL, but a module of some hundred kilobytes to load in two Workers for a yes or no, and it does not read
`\p{…}`. (i) A package for RE2 in JavaScript: another dependency in two Workers, much larger than what is needed here. (j) A stored expression that
cannot be read makes the whole config unusable: everybody is silent because of one matcher.

**Would change if.** A tenant meets one of the bounds with a config that is in use, or the engine's module is loaded in viz-ruler anyway.
