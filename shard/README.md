# Shard

The first piece of viz product code: the pooled shard Durable Object and its routing.

A shard is the write-ahead log for incoming telemetry. One shard object serves several
tenants. Each tenant's log inside it is a **stream**, identified by
`(shard, tenant, incarnation)`; sequence numbers, seals, discard marks, quotas and dedup
fingerprints all belong to a stream. A dedicated tenant is a pool of its own, so pooled and
dedicated tenants run the same code.

| File | Contents |
|---|---|
| `src/shard.ts` | `Shard`: append, seal (and its notification), pending segments and tenants, read segment, recorded, tail read, active-series metering, alarm housekeeping |
| `src/sketch.ts` | `SeriesWindow`: distinct series in a sliding window: exact set, then HyperLogLog + Bloom filter |
| `src/tail.ts` | Filtered, paged tail reads (D48): the filter over stored `VZB1` batches (by signal since stage 2), the page cursor, `splitKeyRange`; `batchTimeBounds`, a span or log batch's time bounds read at append (D72); the two statements a filtered read runs (`PLAIN_TAIL_SQL`, and `TIMED_TAIL_SQL` for a ranged read that admits spans or logs) |
| `src/pool.ts` | Pool maps and routing: which slots a tenant may use, which slot a sender goes to; `validPoolName`; `validBasePool`, the one rule for a pool map's pool that edge reads maps with and control writes them with (D66); `dedicatedPool`; the derived pools of spans and logs (`signalPool`, `enabledSignals`) |
| `scripts/mutants.mjs` | Mutation check of the newer properties (runs only on a copy outside the git checkout) |
| `test/` | 120 tests in 13 files, run inside the Workers runtime, against the real ledger in the same script (`wrangler.test.jsonc`, `test/worker.ts`), as in viz-ingest |
| `bench/` | The counterfactual in workerd: this shard against the frozen as-built one (`bench/asbuilt/`, `dc2a1c3`); a 20 MB tail read whole and filtered (`tail.bench.test.ts`, results in `bench/results/tail.txt`); registration before writes (`registration.bench.test.ts`, against the release before it frozen in `bench/prereg/`; results in `bench/results/registration.log`); a span or log query against eight hours of tail, and appends against the release before D72 frozen in `bench/prebounds/` (`signaltail.bench.test.ts`, `walk.node.mjs`; results in `bench/results/signaltail.txt`); appends beside thousands of registered streams that hold nothing (`manystreams.bench.test.ts`; results in `bench/results/manystreams.txt`) |

## What is implemented

- **Durable acknowledgement, in groups** (D37). An accepted `append` joins the open group;
  the group commits in ONE SQLite transaction at the end of the current event (or at once
  at 4 MB): a row per batch, the stream rows, any seal with its notification. Each caller is
  answered only after that transaction, with its own contiguous sequence number; if it
  throws, every member gets the error, nothing is stored, and memory is rebuilt from
  storage. A retry of a batch still waiting in the open group shares its row and answer.
- **Early refusal** (D37). With 64 appends in flight or 16 MB pending (`maxInFlight`,
  `maxPendingBytes`), `append` answers `{ status: 'backpressure', scope: 'overload',
  retryAfterMs }` (1–2 s, jittered) before it reads or writes anything, not even the
  fingerprint. `edge` answers it 503 with that `Retry-After`. `stats()` counts appends,
  groups and refusals.
- **Per-tenant sequencing and dedup.** Retries with the same fingerprint return the original
  sequence number. The same fingerprint from another tenant is a different batch.
- **Backpressure that does not cross tenants.** Each tenant has its own byte cap. When the
  whole shard is over budget, only tenants above their fair share are refused; there is a
  hard ceiling at twice the budget.
- **Seal on size or age**, per stream, with the boundary written durably.
- **Recorded marks** accepted only at the next segment boundary and for the current
  incarnation.
- **Discard with a fence.** Payloads are dropped after a retention window; a tail read
  asking about rows below the discard mark is refused rather than answered with a gap.
- **Tail reads scoped to one tenant.** A caller naming an incarnation the shard does not
  hold (it has no stream for the tenant) gets `incarnation_mismatch`, never an empty `ok`
  (review R-10), so a lost stream shows. Since D61 it names a fresh stream the shard started
  and registered for that read (below); without a `LEDGER` binding, incarnation 0 as before.
- **Registration before writes** (D61; spec/README.md "Proposed fixes", R2, with the changes
  of `design/reviews/registration-before-writes.md`). The shard registers each stream with
  the tenant's ledger (`env.LEDGER`, `idFromName(tenant)`; in viz-ingest the same script) and,
  in registration mode `logged`, accepts no write to a NEW stream (first use, or after the
  shard lost its storage) until the ledger answers the registration as LOGGED
  (`RegisterResult.logged`, derived by the ledger from its outbox). So every plan names every
  stream that holds acknowledged rows, whatever the ledger loses (spec F6(b), F1). How:
  - `append` to a stream that is not confirmed: the stream row is created (fresh incarnation,
    `registered = 0`), a registration call is started in the background if none is in flight
    and it is time to ask again, and the append is answered at once `{ status: 'backpressure',
    scope: 'registering', retryAfterMs }`: what is left of the time a registration usually takes
    on Cloudflare (`registerExpectedMs`, 1.5 s), or the time until the shard asks the ledger again
    if that is longer, at least 500 ms, plus up to 500 ms of jitter. So edge says 2 s at first, then
    1 s, and more only to a stream that has waited long (D111). Before any quota, metering
    or group, with no await; nothing is stored, counted or held (review M-1; D37's bound is
    unchanged). A stream that already holds acknowledged rows (made by the release before D61,
    or in `lazy` mode) keeps accepting while it is confirmed in the background: refusing it
    would remove no exposure.
  - The registration: at most one call per stream at a time (single-flight), and at most
    `maxRegistrations` (64) calls per shard at once over all tenants; one given up at its deadline no longer
    counts, though the object it asked may still be busy with it. A call to another object takes
    none of a shard's six outbound connections (`spikes/s34-object-calls/`), so this only bounds what
    starts at the same moment; it was 4 while that was not known (review m-5). The first call for a stream
    waits at most `registerFirstTimeoutMs` (2 s), later ones `registerTimeoutMs` (5 s). When more streams
    wait than that, new ones and those whose ledger has answered before take turns, and those whose ledger
    failed the last time come after both and leave a quarter of the calls to the others. So beside ledgers
    that do not answer, a new tenant waits for the first call of each that came before it: two seconds for
    64 of them, 11 s behind 320, 21 s behind 640 (measured here); no longer once those have failed, and
    again after an eviction, which forgets that they did. On
    `logged: true` the incarnation is written to `stream.registered` (one row write) and the
    schedule dropped. What must be registered is rebuilt from storage in `load()`. An answer
    without `logged` (a ledger of the release before) is not logged.
  - Until then the shard's one alarm asks again (`askAgain`). "Registered, not logged yet" is no
    failure: the next question is 250 ms later in the first second, then after a quarter of the time
    since the ledger was first asked. After an error it is as long after as the errors have gone on,
    so the pause doubles. Both end at 30 s, and both go by the time, not by the number of questions:
    control and readers ask as well, and must not use the pauses up. The alarm starts the calls and
    does not wait for them, so a silent ledger delays nobody else's seal, notice or discard. It is
    set before each call, so one that is lost with the instance is made again, and moved on
    when a call outlasts it.
  - `tailRead` naming an incarnation the shard has lost: it starts a fresh stream (the row
    first, before any await, so concurrent reads get the same one; newer than the one named,
    whatever the clock), awaits one registration call, and answers `incarnation_mismatch`
    naming it; the next plan names it, read from 0 it is empty (spec F6 liveness, `LIVE_impl`).
  - `ensureStream(tenant)` (new RPC): what an append does before it is accepted, without a
    batch: for the janitor (spec F16) and a map change or a new tenant (review m-4).
  - **Alert** (review m-1): a stream whose registration has not been logged after
    `registerAlertMs` (60 s) is a line in the log (`shard.registration`, once, with what the last call
    met, and once more when it is logged), and `stats()` reports `registering` (streams waiting)
    and `registeringForMs` (the longest wait) with `refusedRegistering` and `registerCalls`.
    The ledger's `logStatus()` reports `registrationsPending` and `pendingSince`.
  - **S5 heals** (review m-7): a registration refused because the ledger has a higher
    incarnation (a clock stepped back across a storage loss) is checked against
    `loggedWatermarks()`; a new stream that holds nothing acknowledged is renumbered above
    the ledger's incarnation and registered. One that holds rows (from before D61) is never
    renumbered: it stays refused by the ledger, as before, and is reported.
  - Mode: `ShardConfig.registration` (`lazy` by default), overridden by the Worker var
    `SHARD_REGISTRATION` (`logged` or `lazy`). Without a `LEDGER` binding the shard is lazy
    whatever the mode. `lazy` is the append path as before D61; reads and `ensureStream`
    register in either mode. See "Rollout".
- **Tail reads filtered and paged** (D48; query/CARDINALITY.md "What is left" 1). `tailRead`
  takes an optional fourth argument, `TailReadOptions` (`v` 1): a time range (`minTs`,
  `maxTs`), `metrics` (`__name__` values), `labels` (exact values; `''` = absent) and a
  `keyRange` of `series_id` read as unsigned (`splitKeyRange(j, n)` is the engine's split
  part `j` of `n`), plus `maxBytes` (default and at most 16 MiB) and `cursor`. The shard reads
  each stored batch above the watermark, keeps the series and rows the filter keeps and writes
  them out as a new `VZB1` batch (series entries copied as stored, rows in their order, times
  and values copied as raw bytes); a batch kept whole is returned as stored. The answer is
  `ok` with `page: { v, next, scannedBatches, scannedBytes }`; `next` continues the same read
  (bound to tenant, incarnation, watermark and filter; versioned `v1.` token) through the
  `through` of its first page, so later appends are not in it. A page never holds part of a
  batch's kept rows: if they alone pass `maxBytes` the answer is `page_limit` (nothing
  returned, never truncated). Any page after rows above the read's watermark were discarded
  is `stale_watermark` (the caller re-plans); one call examines at most `tailScanMaxBytes` (32 MiB) and continues from
  there. Bad options or a cursor of another read are `invalid`; an unknown `v` is
  `unsupported_version`. **Without options the answer is exactly as before** (no `page`), and
  an older shard ignores the options, so a caller knows the filter was applied only by `page`.
- **Spans and log records** (stage 2 of traces and logs, 2026-11-19; contracts/BATCH.md
  "Streams per signal", D57). The shards of the derived pools `{pool}/traces/{slot}` and
  `{pool}/logs/{slot}` are ordinary shards: `append` stores a span or log batch as it stores a
  metric one (opaque, at most `MAX_BATCH_BYTES`, sent without `seriesIds` so not metered), and
  seal, the flush notification, the pending marker, `readSegment`, `recorded`, discard and
  registration before writes (D61) work on their streams unchanged. `signalPool(map, signal)`
  is the one derivation of those pool names (edge, flush's sweep and the stack use it).
  **Tail reads by signal** (`TailFilter.signals`, an additive field of `TailReadOptions` v1):
  a filtered read keeps only batches whose header's signal byte is listed, without reading
  further; the series fields select metric rows only, and the time range selects metric rows
  and (since D72, next item) skips span and log batches by their recorded bounds. A span or log
  batch the read admits is returned whole, as stored (its times are nanoseconds in columns of their
  own; the reader filters), unless the filter names `metrics`, `labels` or `keyRange`, which
  select series such a batch does not have: then it keeps nothing. A batch of any other
  signal is skipped when `signals` leaves it out and fails the read otherwise (never guessed
  at). A filter without `signals` has the same canonical text, so the same cursors, as before.
  A metrics query passes `signals: [1]`; query's span and log reads `[2]` or `[3]`. A shard of
  an earlier release ignores the field and throws on a span or log batch under a series
  filter, so callers still read only their signal's shards by name.
- **Time bounds of span and log batches** (D72, after review m-3 of
  `design/reviews/signals-end-to-end.md`, revised after its own review
  `design/reviews/d72-shard-bounds.md`; contracts/BATCH.md "Tail reads of spans and log records
  by time"). `append` reads a span batch's `start` column or a log batch's `ts` column once
  (`batchTimeBounds`: the entry table is walked by its length fields to the column, which is
  scanned as u32 pairs, exactly; no decoding, no strings) and stores the floor in milliseconds of
  the smallest and largest value in the batch's row (`batch.min_ts`, `batch.max_ts`), which the
  partial index `batch_time` also holds. The walk accepts only BATCH.md's layout: `flags` and
  `reserved` zero, at least one entry, zero padding around the `entry` column (review m-1). Any
  other batch, a metric batch, an empty one and one whose lengths do not lead to a whole column
  inside it (or that holds a negative time) get NULL and no index entry; the append is never
  refused for that. A filtered read with `minTs`/`maxTs` skips, in its SQL, every batch whose
  bounds lie wholly outside the range, **deciding from the index, not the row**
  (`TIMED_TAIL_SQL`, `INDEXED BY batch_time`): the bounds follow the payload in the row, so reading
  them there read every skipped batch's payload from storage (review M-1; 33 MB to skip 48 batches,
  now 20 KB). **Only a read that can skip something runs that statement** (re-check of D72, r2-m-2):
  one with a time range that admits span or log batches (no `signals`, or 2 or 3 listed;
  `CompiledFilter.byBounds`). A ranged read that admits only metric batches (a metrics query's
  `signals: [1]`) runs the statement every filtered read ran before D72 (`PLAIN_TAIL_SQL`): no
  metric batch has bounds, so it could skip nothing, it examines every batch as before, and it
  reads one row per batch, not two (the cost in rows read is under "How it was verified"). It does
  not use the index at all. Every batch with NULL bounds is kept: rows from before schema 3, rows
  written by the
  release before after a rollback, rows the walk does not accept. One call considers at most
  `tailScanMaxBatches` (32,768) batches, skipped ones included, and examines at most
  `tailScanMaxBytes`; a page may hold no batch and continue. Cursors (the range is part of the
  filter they are bound to), `through`, the fence and every refusal are D48's; a skipped batch is
  not examined (`scannedBatches`/`scannedBytes` leave it out); `page_limit` names only a kept batch
  and carries `last` (review n-1): true when no batch after it up to `through` can be kept by its
  bounds (for a read that admits only metric batches, which looks at no bounds: only when it is the
  tail's last batch; "Contract issues" 2). A trace query must send the bound it reads spans in
  (its window widened by
  `traceMarginMs`, D62) as `floor(lo / 10⁶)`, `floor(hi / 10⁶)`; then every batch holding a span
  that starts inside the bound is returned (tested, below).
- **Configuration is checked** (re-check of D72, r2-m-3). `configure` refuses the whole call
  (it throws, naming the field; nothing is changed or stored) when a field is unknown or its value
  breaks its rule: sizes and counts (`maxBatchBytes`, `sealBytes`, `tenantMaxBytes`,
  `shardMaxBytes`, `seriesWindowMs`, `seriesExactMax`, `maxGroupBytes`, `tailScanMaxBatches`,
  `registerTimeoutMs`, `registerFirstTimeoutMs`, `maxRegistrations`) are safe integers of at least 1; durations and the three
  limits whose 0 has a meaning (`maxInFlight` and `maxPendingBytes`: refuse every append,
  retryably; `tailScanMaxBytes`: examine nothing per call) are safe integers of at least 0;
  `registration` is `lazy` or `logged`. `undefined`, `NaN`, an infinity, a non-integer, a negative
  and a non-number break every numeric rule. A stored configuration is read the same way: a known
  field whose stored value breaks its rule takes the default (a field this release does not know
  is carried unchanged). Before this the object used whatever it was given, and
  `tailScanMaxBatches: undefined` or `NaN` made every filtered read answer a complete, empty `ok`
  over a tail that held rows.
- **Segment reads bound to what was listed** (spec F12): `readSegment(tenant, seqLo,
  incarnation, seqHi)` answers null unless the stream is still that incarnation and the
  segment is exactly that range.
- **A batch that cannot be read is set aside** (D113 point 14): `heldBatch` hands out one batch whose rows are not known to be in files, and
  `setAside` puts an empty one in its place once its bytes are in R2 (it compares their SHA-256 with what it holds), in one
  transaction, and says in one line what is lost. After the digest it looks again whether the stream is the same, not yet flushed, and the bytes the same. It knows only what the ledger has logged, so the caller asks the ledger itself. Only `flush/src/aside.ts` calls them, and a person calls that.
- **Map-epoch fencing** per stream.
- **Batch size cap (contracts v2).** `append` answers `{ status: 'too_large', maxBytes }`
  for a payload over `maxBatchBytes` (configurable, default `MAX_BATCH_BYTES` = 1,048,576,
  the one place the number of `contracts/BATCH.md` exists in code; `edge` imports it).
  Nothing is stored and no stream is created for a tenant whose first payload is too large.
- **New incarnation after storage loss**, so sequence numbers are never silently reused.
  **Incarnations are monotonic in time**: `newIncarnation(now, random)` is
  `now_ms * 1024 + 10 random bits`, so a stream recreated at a later millisecond always
  gets a larger number (verified by test, with the worst-case random bits), and the value
  is a safe integer until the year 2248. The only ways to get a non-increasing value are
  two creations of the same stream in one millisecond or a clock that steps backwards
  across a storage loss; the ledger refuses a lower incarnation, so that fails closed.
- **Flush triggering.** See the section below.
- **Active-series metering and limit.** See the section below.
- **One alarm per shard**, set to the earliest deadline and absent when idle. The deadlines
  are: age seal, discard of recorded segments, fingerprint expiry, an unsent seal
  notification or unwritten pending marker, an unsaved series window, and a registration's
  next call (D61).
- **Shuffle-shard routing**: each tenant gets a small subset of the pool by rendezvous
  hashing, so tenants rarely share their whole subset.
- **Names** (D38, `contracts/TABLES.md`): a shard object whose name does not match
  `SHARD_NAME` (segments of `[A-Za-z0-9-]` joined by `/`) throws in its constructor and so
  serves nothing; `validPoolName` is what `edge` checks maps against; `dedicatedPool`
  turns a tenant id's `_` into `-`. `validBasePool` (moved here from `edge/src/route.ts` after
  review M-5 of `design/reviews/signals-end-to-end.md`): a valid pool name that does not end in
  `/traces` or `/logs` (`contracts/BATCH.md`, "Streams per signal"). Edge refuses a map whose
  pool breaks it (503) and control refuses to publish one (422), with this one function, and
  control's dedicated pool is `dedicatedPool` (D66).
- **Versioned storage and formats** (`contracts/COMPATIBILITY.md`, D24). `shard.Shard`
  version 4 through `contracts/schema.ts`: version 1 adopts the pre-versioning schema
  unchanged and adds `segment.sealed_at` to objects created before it; version 2 (D61) adds
  `stream.registered` (additive, `readableFrom` 1: the release before ignores it and never
  changes a stream row's incarnation, so what this release wrote stays true and its 0 is
  only conservative); version 3 (D72) adds `batch.min_ts` and `batch.max_ts` (nullable, additive,
  `readableFrom` 1: the release before names its columns when it inserts, so its rows get NULL,
  which every time range keeps; nothing is backfilled and nothing relies on a value being there)
  and the partial index `batch_time` over them (review of D72, M-1; SQLite maintains it for every
  writer, the release before included, whose rows get no entry). Built over schema-2 rows it writes
  nothing and reads each row's header, which lies in the table's leaf page: for batches larger than
  a page that is all it reads, but a batch under about 4 KB sits whole in that page, so over a tail
  of small batches the build reads the table (re-check of D72, r2-n-2; the figures are under "How
  it was verified"). Migration 3 had not shipped when the index was added to it. Version 4 (D85)
  adds `batch.rate`, the `bytesPerSecond` a batch was sent with (nullable, additive, `readableFrom`
  1: the release before names its columns, so its rows get NULL, which the rate level does not
  count; low, never high; no index, see "Ingest byte rate of spans and logs").
  Storage of a newer release is
  refused: `append` answers retryable `overload`, every other method throws
  `schema_too_new`, nothing is written, the alarm is re-armed. The series-window bucket
  carries a format byte (`SKETCH_FORMAT`); a bucket of an unknown kind or version is not
  read as something else: that tenant's metered appends are refused (retryable) rather than
  counted against an empty window. The flush message carries `v` (`FLUSH_MESSAGE_VERSION`).
  Goldens: `test/golden/schema/v1.json`, `v2.json`, `v3.json`, `test/golden/formats/series-window.v1.json`,
  `queue.flush.v1.json`.

## Reservations: room for a request before it appends (D77, 2026-11-28)

S10 measured on Cloudflare that a request whose batches go to two shards could be answered 429
after one shard had appended its half (`spikes/s10-signals-trial/README.md`). The shard's part of
the fix (edge's is in `edge/README.md`, same heading; the contract in `contracts/BATCH.md`, "What a
refusal stored"):

**Implemented.**
- `reserve({ tenant, epoch, batches: [{ fingerprint, bytes }], hold? })`: the checks an append makes
  for epoch (`stale_epoch`), size (`too_large`), registration in mode `logged` (`registering`, D61),
  load (`overload`, D37) and room (`tenant`, `shard`), for the batches together and with no await.
  Batches the stream holds (a row with that fingerprint) or has waiting in the open group need no
  room. Admitted: their bytes are held under a random token, counted against the tenant's cap, the
  shard's budget and fair share (their sum), and against the in-flight limits as **one append of the
  largest batch** (each live grant is one of `maxInFlight`, and its largest batch counts in
  `maxPendingBytes`: its batches arrive one at a time; review of D77, M-1), until each batch is
  appended with the token, the token is released, an append under it is refused or throws (the rest
  is dropped: M-2), or `reservationTtlMs` (new config field, default 5,000 ms) passes since its last
  use (m-3). At `reserve` a tenant holding nothing, or whose first batch fits its fair share, is
  admitted whole within its cap and the 2x ceiling (m-1); every tenant holding anything, a grant
  included, counts as a sharer (m-2). `hold: false` answers without holding anything (edge's probe
  before decoding), and for a tenant with no stream creates none (n-1).
- `append` with `reservation`: a live grant of this tenant that names the batch's fingerprint, with
  at least its bytes, admits it without the load and room checks; the batch is taken out of the
  grant whatever then happens (stored, duplicate, refused for epoch or series). Any other token is
  ignored and the append is admitted as one without a token.
- `release(tenant, token)`; `stats()` gains `reserved`, `refusedReserve`, `reservationsExpired`,
  `reservations`, `reservedBytes`.
- **Memory only, nothing stored.** Grants are a hint about room, as the open group and the
  in-flight count are (D37): nothing in them is acknowledged, they are not rebuilt after an
  eviction, and expired ones are dropped lazily on the next call (no alarm). A grant adds no SQLite
  row (measured below). The private registration-slot `release()` was renamed `releaseRegSlot()`.

**Not implemented.**
- Grants do not survive an eviction or restart. An append whose grant was lost is admitted as one
  without a token; if refused there, edge answers 503 (BATCH.md).
- `reserve` does not look at active series (it gets no `seriesIds`): a metered append can still be
  refused `series_limit` (stores nothing for that batch, by design) or `overload` for an unreadable
  window after its grant.
- No per-tenant limit on grants beyond the room they hold; a caller that reserves and never appends
  holds that room for at most `reservationTtlMs`.

**Verified** (local workerd, the Workers test runtime): `test/reserve.test.ts`, 10 tests: a grant
holds room against the tenant cap (another request and an append without a token are refused it,
another tenant is not, stats count it until it is used, a used-up token admits nothing); a refused
reserve holds nothing; grants count in the shard-wide budget; duplicates and twins need no room; a
probe holds nothing; release, and tokens of another tenant, another fingerprint or fewer bytes;
expiry; granted appends are not refused for load and grants count in the in-flight limit; stale
epoch, too large, registering, a malformed call; and the eviction case with `evictDurableObject`
(the grant is gone, nothing stored changed, the appends are admitted as without a token).
`test/bounds.recheck.test.ts` counts the new configuration field. Results and mutants:
"How it was verified", "Reservations (D77)".

**Risks.** A shard restarted between `reserve` and `append` turns a would-be 429 into a 503 with
part of the request stored (S15 measures how often on Cloudflare). A grant counts one append slot
and one batch of bytes for as long as it lives, and a second while one of its batches waits in the
group, so up to `maxInFlight` concurrent multi-batch requests share a shard's 64 slots: a small
request can be refused `overload` while many large ones are in their sequences.

## Recorded payloads give way to appends (D82, 2026-11-28)

S10 measured on Cloudflare a tenant's span shards refusing every append for about 33 s after a burst
(`spikes/s10-signals-trial/README.md`, "Ingest"). The cause was here: a recorded segment's payloads
are kept `retainRecordedMs` (30 s) so in-flight queries can still read them, and they counted against
the tenant's 64 MiB like unflushed rows, so a tenant could sustain at most about 64 MiB / 30 s per
shard however fast flush was (`design/DECISIONS.md` D82).

**Implemented** (as amended 2026-12-05 by the review of D82, `design/reviews/d82-signals-write.md`
M-1, M-2, n-1). `Stream.retainedBytes`: payload bytes of recorded batches not yet discarded, kept by
`recorded()`, the alarm's discard and the reclaim, and rebuilt from SQLite in `load()`. An append or a
`reserve` that `roomCheck` would refuse prices a reclaim before discarding anything (`roomRefusal`):

1. From memory: if giving up every retained byte of every tenant, whatever its age, would not admit
   the request, it is refused and nothing is given up (`roomCheck` with a `freed` map; it only gets
   more permissive as bytes are freed).
2. Segment by segment (`reclaimable`, read from SQLite only on this path: at most
   `tenantMaxBytes / sealBytes` rows a tenant): the requester's own recorded segments first, then
   other tenants', oldest recorded first, each stream's in sequence order (a discard moves its fence
   through a prefix), skipping every segment recorded less than `reclaimMinAgeMs` (5 s) ago. It stops
   at the first prefix that admits the request and discards exactly that (`discardThrough`, the
   alarm's statements: the fence first, in the same synchronous block); if none admits it, nothing.
3. A probe (`reserve` with `hold: false`, edge's check before decoding) answers with the priced
   result and never discards; the `reserve` or append that follows makes the reclaim.
4. A `reserve` whose reclaim discarded re-arms the alarm before it answers (an append's commit does
   anyway).
5. Since the re-check of D82 (N-2): `roomPlan` prices and returns the prefix to give up, and `admit`
   gives it up only after its later refusals (the `n_series` header check, an unreadable series
   window, the series limit) have passed, so an append refused there gives up nothing. A `reserve`
   cannot know series: it may reclaim for a request whose appends are then refused `series_limit`
   under the grant (inherent, D82). A refusal for the tenant's own cap no longer reads other
   tenants' segments, which cannot lift it (n-1).

No await between the check, the pricing and the discard. A reader that planned before a discard gets
`stale_watermark` and re-plans. Unrecorded rows count in full; what was given up is counted in
`stats().reclaimedBytes`. `describe()` shows `retainedBytes`.

**With D77.** A reclaim discards only what the ledger already logged and stores nothing, so the refusal of a full
buffer still stores nothing of the request: a `reserve` refused after its reclaim holds no grant and none of
its batches is stored or known (a resend is stored as new); the room a reclaim frees for a grant is
the grant's until it is appended or released (a plain append of the same tenant is refused, and
nothing more is given up for it); a live grant still counts as load (`overloaded`), and a refusal for
load gives up nothing, because the load check comes before the room check in `reserve` and `admit`.

**Verified** (local workerd): `test/reclaim.test.ts`, 23 tests. D82's own: a tenant whose cap is held
by recorded payloads is admitted and a stale reader re-plans; sealed-but-unrecorded rows still
refuse, and a request refused even with every retained byte given up gives up nothing; another
tenant's payloads are never given up for a tenant's own cap; for the shard's budget any tenant's are;
a tenant refused for its cap and then for the shard's budget gives up other tenants' too; `reserve` is
judged the same way; the count survives `evictDurableObject`; the alarm's discard keeps it right; with
D77, a refused reserve stores and holds nothing, and a grant keeps the room a reclaim freed for it and
counts as load. The re-check's (2026-12-05): its Z1 and Z1b inverted (an append refused `series_limit` or `invalid`
after the room check gives up nothing), Z2 (priced and floored from storage after evictions), Z3 (250
random steps over three tenants with evictions: no refusal gives anything up, memory equals SQLite,
the caps hold), Y1 (the floor holds for other tenants' segments). The review's (2026-12-05): **R1** a tenant over its fair share, refused three times,
leaves another tenant's recorded payloads and its reader alone; **R2** a probe gives up nothing,
whether refused or priced as admitted, and the reserve after it reclaims; **R3** oldest first and only
as far as needed: a reader planned one segment back is answered after a reclaim that needs one
segment; the requester's own segments go first, then the oldest other tenant's, and no more; the
floor at its default; **X1** after an eviction the fence a reclaim moved is still there and a reader
of what was given up is refused; a reserve's reclaim re-arms the alarm. End to end through edge:
`edge/test/atomic.test.ts`, "D77 with D82". On Cloudflare (S18, `spikes/s18-signals-write/README.md`):
one tenant 28,800 spans/s for 68 s with 5 of 245 attempts 429, with the reclaim as it was before the
review (no floor, everything at once, at `b34ca10`). The amended reclaim, with its floor at 5 s and
at 0 alternately on one stage (S18's third run, 2026-12-05): 4 × 40 sustained 21,200–25,800 spans/s
with 26–29 % of attempts 429 at 5 s, 24,300–27,300 with 0–16 % at 0; every shard refusal a `reserve`
on the one shard of two that took 63 % of the bytes (D82, "The floor, measured").

**Suites after the review's fixes** (2026-12-05, a fresh module cache, 2 workers): the whole shard
suite **156 of 156** (15 files), `tsc --noEmit` clean.

**Risks.** A query attempt longer than 5 s (plan to last tail read) at a shard under write pressure
can be refused once per segment recorded while it runs, and a query is a 503 after four refusals of one
shard; how often was not measured (S18 ran no query; the review's M-1 names the experiment). With the
floor, recorded payloads younger than 5 s still count: a tenant writing more than its cap per 5 s
(64 MiB / 5 s, about 13 MiB/s a shard) is refused until they age, by design. Fair share between
tenants when one reclaims another's was tested here, not measured on Cloudflare.

### Mutants of the re-check of D82

(2026-12-05, `swrite-mutants2.py` on a copy of the tree in the scratch area, never in the checkout;
each mutant against the test files named, with a module cache of its own, made fresh for the run; the
unmutated files passed first): **7 of 7 killed** against `test/reclaim.test.ts` (23 tests). Y1 is the
re-checker's survivor; the others are the round-1 mutants that touch code the N-2 fix moved, re-applied
to it (marked ′).

| Mutant | Killed by (`test/reclaim.test.ts`) |
|---|---|
| Y1 other tenants' segments not floored | "Y1: the floor holds for other tenants' segments too…" |
| N2a an append discards for its room before the series checks (the code before the re-check) | "N-2 (the re-check's Z1)…", "N-2 (the re-check's Z1b)…" |
| N2b the reclaim after admit's last refusal dropped | 12 tests, first "a tenant whose cap is held by recorded payloads is admitted…" |
| M2b′ a probe discards | "R2: a probe … gives up nothing…" |
| M1a′ a reclaim gives up all of a tenant's recorded segments at once | "R3: oldest first and only as far as needed…" |
| M1d′ other tenants' newest first | "across tenants, the requester's own segments go first…" |
| X13′ the reclaim does not lower `totalBytes` | 3 tests, first "for the shard's budget, gives up any tenant's recorded payloads before refusing" |

Not run as a mutant: the re-check's n-1 change (a refusal for the tenant's own cap no longer reads
other tenants' segments) only saves reads; removing it changes no answer (an equivalent mutant).

### Mutants of the review of D82

(2026-12-05, `swrite-mutants.py` on a copy of the tree in the scratch area, never in the checkout; each
mutant against the test file named, with a module cache of its own, made fresh for the run; the
unmutated file passed first): **11 of 11 killed** against `test/reclaim.test.ts` (18 tests), X13 after
one assertion added for it (`bf7ba4a`). X1, X2 and X13 are the review's (m-7): X1 survived the whole
suite there, X2 and X13 were "not settled" because their runs reused another mutant's module cache.

| Mutant | Killed by (`test/reclaim.test.ts`) |
|---|---|
| X1 the reclaim's fence not written to SQLite | "X1: the fence a reclaim moves is in storage: after an eviction a reader of what was given up is still refused…" |
| X2 the reclaim may give up sealed but unrecorded segments | "unrecorded rows still count in full…" |
| X13 the reclaim does not lower `totalBytes` | **survived** its first run here (since M-2's fix the reclaim admits on its price and does not judge again after discarding, so a total left too high shows only later). Killed by the assertion added to "for the shard's budget, gives up any tenant's recorded payloads before refusing" (the shard's total after the reclaim) |
| M2a a refused request still gives up what it priced (the code before the review) | 7 tests, first "unrecorded rows still count in full…" |
| M2b a probe (`hold: false`) discards | "R2: a probe … gives up nothing…" |
| M1a a reclaim gives up all of a tenant's recorded segments at once | "R3: oldest first and only as far as needed…" |
| M1b no floor (`reclaimMinAgeMs` ignored) | "the floor: a segment recorded less than reclaimMinAgeMs ago is kept…" |
| M1c other tenants' segments before the requester's own | "across tenants, the requester's own segments go first…", "the room a reclaim frees for a grant is the grant's…" |
| M1d other tenants' newest first | "across tenants, the requester's own segments go first…" |
| N1 a reserve whose reclaim discarded does not re-arm the alarm | "a reserve whose reclaim gave up what set the alarm re-arms it…" |

**m-6, the flaky test.** "m-3: a grant lives reservationTtlMs from its last use" (`test/reserve.test.ts`)
used a 300 ms TTL and 200 ms waits, leaving 100 ms for a timer and an RPC; the review saw it fail
once in four runs (`ok` expected, `backpressure` received). It now uses a 1.5 s TTL and 0.9 s waits
(`e730e93`). Identified from the failure and the test's timing, not reproduced here before the fix.
Since the fix, `test/reserve.test.ts` passed 18 of 18 in five runs on the shared machine while other
builds held it (alone four times, once in the whole suite), each with a fresh module cache: no
failure, which bounds nothing tightly (the review saw 1 in 4). Since 2026-12-09 the test steps the
shard's clock and waits for no timer ("The test clock", under "Ingest byte rate of spans and
logs"), so its outcome no longer depends on the runner's speed.

### Mutants of D82

(2026-12-04, `d82-mutants.py` on a copy of the tree in the scratch area, never in the checkout; each mutant against the test files named, with a module cache of its own; the unmutated files passed first): **13 of 13 killed** against `test/reclaim.test.ts` (11 tests).

| Mutant | Killed by |
|---|---|
| S1 no reclaim before refusing | 9 tests, first "a tenant whose cap is held by recorded payloads is admitted…" |
| S2 a tenant's cap gives up every tenant's | "never gives up another tenant's payloads for a tenant's own cap", and one more |
| S3 `retainedBytes` not rebuilt in `load()` | "the retained count is rebuilt from storage after an eviction…" |
| S4 `recorded()` does not count retained bytes | 10 tests |
| S5 the reclaim discards unrecorded rows | 9 tests, first "a tenant whose cap is held by recorded payloads…" |
| S6 the shard-wide reclaim admits without judging again | "for the shard's budget, what is left after giving up every tenant's recorded payloads is judged again" |
| S7 a tenant's reclaim stops at a shard refusal (the code before 2026-12-04) | "a tenant refused for its cap, then for the shard's budget once its own are given up, gives up other tenants' too" |
| S8 a tenant's reclaim admits without judging again | 3 tests, first "unrecorded rows still count in full…" |
| S9 `discardThrough` leaves `retainedBytes` as it was | 9 tests |
| D1 a `reserve` refused for room still takes a grant (D77) | "a reserve refused after its reclaim stores nothing of the request and holds no room" |
| D2 room ignores what is granted (D77) | "the room a reclaim frees for a grant is the grant's…" |
| D3 a live grant is not load (D77) | "the room a reclaim frees for a grant is the grant's…" (the `overload` refusal) |
| D4 the reclaim runs before the load check | 7 tests, among them "the room a reclaim frees for a grant is the grant's…" (a refusal for load gave up b's payloads) |

## Forgetting the rows kept for retries

A batch's row stays after its payload is in files and given up, so that a client that repeats a
request is told `duplicate` and nothing is stored twice. It is kept for at least `fingerprintTtlMs`
(15 minutes) after the batch came. Two things keep the cost of forgetting these rows in proportion
to the rows, not to all the requests a tenant sent in those 15 minutes:

- **Only the rows that go are read.** The rows without a payload are the stream's first ones, through
  `discardedThrough`, in the order they came. The alarm looks for the first that is not due, in that
  order, and deletes what is before it. A discard likewise starts at the last discard. There is no
  index on `at`: it would be a row written for every batch.
- **A minute's worth goes at a time.** The alarm for these rows is set for a fifteenth of
  `fingerprintTtlMs` after the oldest is due (`FORGET_GROUPS`), so requests that came one after another
  share an alarm. Whenever the alarm runs, for whatever reason, it drops what is due of every tenant, so
  tenants share alarms too. A row is therefore kept 15 to 16 minutes.

A discard writes the mark, clears the payloads and deletes the segments in one transaction: the next one
starts above the mark and would not find a payload that was left below it.

After a clock step back a row can carry an older time than the one before it. It then stays until that
one goes: kept a little longer, never dropped early.

Measured here (`test/forget.test.ts`, workerd, SQLite's own count of rows read): the alarm that drops ten
rows reads the same number of rows with 50 and with 3,000 others kept, and so does a discard of five
batches. Before this change (2026-12-24) both read every row the tenant had, and there was an alarm for
almost every request. The independent review counted the alarms of a shard whose tenants each send every
15 s, over 30 minutes, here, with a clock of its own: 1,201 before and 88 now for 10 tenants, 7,201 and 388
for 60 (301 and 1,801 while each tenant had alarms of its own, which is what it found and what the first
mutant below puts back). It also ran 48 random histories of appends, repeats, flushes, evictions, epochs,
changed settings and clock steps, half of them taking turns with the release before, against the first
version of this change: no row went before its time, and every repeat of a kept row was answered `duplicate`.

Mutants (`node scripts/mutants.mjs forget:`, 2026-12-24, on a copy whose unmutated `test/forget.test.ts`
passed first). All ten are caught, and so are the two older ones on these statements (R-12 by
`test/forget.test.ts`, S8 of D85 by `test/rate.test.ts`). The three that say so come from the review, which
found that no test noticed them:

| Mutant | Caught by, in `test/forget.test.ts` |
|---|---|
| every tenant has an alarm of its own | "drops what is due of every tenant when the alarm runs…" |
| the alarm is set for the oldest row, not for its group | "keeps every row 15 minutes, drops a minute's worth at once…", "sets no alarm for a row that is due until its group is…" |
| the look for the first row to keep reads them all | "reads the rows it drops and a few more, however many the tenant sent since" |
| drops past the discard mark | "drops only the rows of the tenant they are due for…", "keeps a batch whose files came only now…" |
| the first row to keep goes too | "reads the rows it drops and a few more…", "keeps every row 15 minutes…" |
| the next deadline is not moved | "keeps every row 15 minutes…" |
| a discard reads the rows kept from earlier ones | "a discard reads the batches it gives up, not the rows kept from earlier ones" |
| rows go whose payload is still there (review) | "keeps a batch whose files came only now, however long ago it arrived, until its payload is given up" |
| a later discard puts off the rows of an earlier one (review) | "a later discard does not put off the rows of an earlier one" |
| a discard moves its mark even when the payloads stay (review) | "a discard that fails half-way leaves everything as it was, and the next one does it all" |

## Rollout (D61)

Shard, ledger, flush, janitor and edge are one Worker, viz-ingest (`deploy/workers.json`), so
they deploy together; but Durable Objects take new code lazily (`durable_objects_code_update`:
"deferred 30s") and a gradual deployment runs two versions, so for a while edge isolates,
shards and ledgers run mixed releases in every combination (COMPATIBILITY.md §1). What must
hold, and why each combination is safe:

| Caller (release) | Callee (release) | What happens |
|---|---|---|
| shard D61 | ledger before D61 | `registerStream` answers without `logged`: taken as not logged. In mode `lazy` nothing waits on it; in mode `logged` a new stream is refused until the ledger runs D61 (at most the code-update delay). Tested: `registration.test.ts` "a ledger of the release before D61" |
| shard before D61 | ledger D61 | as before D61 (lazy registration by flush) |
| janitor D61 | shard before D61 | `ensureStream` is missing: the files are kept, the failure is in `ensured`, the sweep goes on (review m-6). Tested in janitor/ |
| janitor D61 | ledger before D61 | no `loggedIncarnation`: D30's rule (files kept longer, never deleted on a guess). Tested in janitor/ |
| edge before the mapping | shard in mode `logged` | `registering` would be answered **429**, which Remote Write senders may drop (review M-2). **Must not happen**: hence the two releases below |
| shard (either) | storage of the other | schema 2 is additive (compat 1). Rollback and roll-forward on the same storage, with the release before running as the old code, tested: every stream accepts afterwards, a confirmed registration stays confirmed (`registration.test.ts`) |

So the order is two releases (readers before writers, COMPATIBILITY.md §3.3), and both are done:

1. **Release A** (production since 2026-11-28, `375e9ba`): the ledger answers `logged` and
   `loggedIncarnation`; the shard registers on reads and `ensureStream`, has the `logged` mode, and
   runs `lazy` (no new status is sent); the janitor's F16 fix; and **edge maps `registering` to
   503** ("Needed changes elsewhere" 1). A is safe to roll back: no format or status reaches a
   reader that does not know it, and schema 2 is additive.
2. **Release B** (D111, 2026-12-24): viz-ingest's vars have `"SHARD_REGISTRATION": "logged"`, and
   control has a new tenant's streams registered before its senders write (`TenantStreams`,
   edge/README.md). A is the rollback floor: `deploy/workers.json`, rule `registration-before-writes`,
   refuses a rollback below it, which would put an edge that answers 429 in front of shards that may
   still run B for the code-update delay. Rolling B back to A is safe at any time (the var goes;
   streams keep their `registered` value; appends are lazy again).

**Tenants from before release B are never refused on a stream that holds rows**, whatever state its
registration is in: it takes writes while it is confirmed in the background. Tested on storage the
`lazy` mode wrote, for every signal: a stream the ledger never heard of, one it knows from a flush, one
that holds no payload any more, one whose first unit is not logged; through the switch, a rollback of
it, a stream started during the rollback, and the switch again (`stack/test/registration.test.ts`).
What such a tenant can meet is one 503 on the first write to a slot it never used.

## Flush triggering

When a stream seals (on size inside `append`, on age in the alarm, or by `seal()`), the
shard inserts a row into its `notify` outbox **in the same transaction as the segment**
and then hands `{v: 1, tenant, shard}` to `announce`, which sends it to the Queue bound as
`FLUSH_QUEUE`. A send that fails leaves the row; the alarm retries it after
`notifyRetryMs` (30 s). A send that happens twice is harmless: flush is idempotent.

**Why a Queue, and how to change it** (`design/DECISIONS.md` D18): a direct call to flush
from the object would tie a multi-second run with several R2 writes to the object that
must stay free to acknowledge writes, and would have no retry of its own. The Queue gives
at-least-once delivery, backoff, batching and a dead-letter queue; what it adds (a send
that can fail, duplicates, dead letters) is covered by the outbox, by flush being
idempotent, and by the sweep. The transport is the one method `announce`: replace its
body to notify some other way; the outbox, marker and sweep do not change. Without a
`FLUSH_QUEUE` binding `announce` does nothing (callers that poll `pendingSegments`).

**The pending marker.** While a shard has sealed segments its ledger has not recorded, it
keeps the KV key `flush-pending:<shard>` (binding `CONFIG`). It is written at the first
such seal (retried by the alarm if KV refuses) and removed by `pendingTenants()` when that
finds nothing pending; recording a segment does not touch KV, so a busy shard writes the
key about once an hour, not once per seal. The sweep (`flush/src/sweep.ts`) lists these
keys, so it never wakes a shard that has nothing pending. When `pendingTenants` removes the
marker it first stops believing it is there, so a failed re-put (KV allows about one write
per second per key) leaves the shard writing it again at its next seal or alarm, never
believing in a marker that is gone (review R-6).

**`pendingTenants(olderThanMs)`** lists the tenants with unrecorded segments whose oldest
was sealed at least that long ago: what the sweep re-enqueues.

Not on this path: the acknowledgement of an append that seals waits for the queue send
and, at most once per marker period, a KV write. Both are single calls to a regional
service, not R2 writes; moving them behind the acknowledgement is a small change if they
measure slow on Cloudflare.

## Active series

`append` takes `seriesIds` (the batch's series ids, from `edge`) and `seriesLimit` (this
shard's share of the tenant's limit); see `contracts/BATCH.md`, "Active series".

- **Window.** Per stream, two rotating buckets of `seriesWindowMs / 2` (30 min): a series
  is active for 30 to 60 minutes after its last sample. Rotation is lazy, by the clock at
  the next use; no timer.
- **Exact, then a sketch.** A bucket is a set of ids up to `seriesExactMax` (4,096). Above
  that it becomes a HyperLogLog (4,096 one-byte registers = 4 KB, standard error 1.6%) for
  the count **and a Bloom filter for membership** (10 bits per expected id, 16 KB to 1 MB).
  The filter is there because the limit refuses only new series: a HyperLogLog cannot say
  whether an id was seen (only about m/n of new ids move a register, 0.4% at a million),
  so with it alone a tenant at its limit could keep adding series (`DECISIONS.md` D21).
- **The check is per series.** Ids not in either bucket are new. If the count plus the new
  ids exceeds the limit, the batch is refused whole with `series_limit` and the ids that do
  not fit; nothing is stored or counted. `edge` leaves those series out and appends the
  rest, so existing series are always accepted. Simpler than `edge` splitting a batch per
  series, and the shard still never parses a batch.
- **Cheap verification.** The only check on `seriesIds` is that its length equals the
  batch header's `n_series`; a mismatch answers `invalid` and stores nothing.
- **Persistence.** Windows are saved from the alarm at most every `seriesPersistMs` (60 s),
  two rows per stream (whole buckets), never per append, and rebuilt in the constructor. A
  window is marked for saving only when an append changed it (review R-11(a)); a tenant
  writing only series it already has costs no window writes.
  After an eviction the count is low by the new series of at most that interval.
- **`seriesCount(tenant)`** → `{ count, exact, windowMs }`, for a cardinality report.

Limits of this: above the exact threshold about 1% of new series pass as existing (Bloom
false positives; such an id sets no new bit, so the rate does not grow while a stream is
at its limit); the filter is sized when a bucket is promoted and not resized if the limit
changes, and stops being useful beyond about 800,000 ids per bucket; the limit is enforced
per shard on an even share, so an unevenly spread tenant is refused before its whole limit.

## Ingest byte rate of spans and logs (D85, 2026-12-05; revised after its review and both re-checks the same day)

**Implemented.** `reserve` and `append` take `bytesPerSecond`, this shard's share of the tenant's
trace or log ingest rate (edge sends it to span and log shards only; contracts/BATCH.md "Ingest
byte rate"). The shard keeps, per tenant, a **level** in time: milliseconds of debt that drain one
millisecond per millisecond (a leaky bucket, the virtual-time token bucket GCRA; re-check M-5). Each
batch it newly stores that carries a rate adds its payload bytes at **the rate it was sent with**
(bytes x 1,000 / `bytesPerSecond`), so at one rate the level drains its bytes at `bytesPerSecond`,
and a rate change re-prices nothing already stored (second re-check B-1 and m-12: the level in bytes
drained at the latest rate charged 2 MB stored at 10 MB/s 32 minutes at 1 KiB/s). A batch (or at
`reserve` a request's batches together) is refused `{ status: 'backpressure', scope: 'rate',
retryAfterMs }`, nothing stored or counted, while the level plus the tenant's appends waiting in the
open group and the bytes `reserve` granted it (at this request's rate) is at or above the window,
`rateWindowMs` (10 s; in bytes, the allowance `bytesPerSecond` x 10 s). Below it a batch of any size
is admitted (an **overdraft**, so a request larger than the allowance is not starved by the tenant's
other traffic: review M-2), and its bytes then hold the tenant off for as long as they take at its
rate (re-check M-5: the sliding window this replaced let them age out after one window). Over any
interval T a shard stores at most rate x T plus the allowance plus one admission. `retryAfterMs` is
that sum less the window, plus 1 ms, waiting and granted bytes taken as stored now (review m-1);
exact and unbounded (edge bounds the header, second re-check m-11). Checked after the duplicate, size
and registration checks and before room, so a rate refusal gives up no recorded payload (D82 N-2). An
append under a grant is not checked again; a duplicate is never refused. `bytesPerSecond` that is
not a positive safe integer: `append` answers `invalid`, `reserve` throws. `stats().refusedRate`
counts refusals.

The level is a function of storage alone (second re-check B-1). Schema version 4 (additive,
`readableFrom` 1) adds `batch.rate`: the `bytesPerSecond` a batch was sent with, NULL without one,
written by the same `INSERT` as the row (no other row write; golden `test/golden/schema/v4.json`).
The level (`rates`, per tenant: `level`, `t`, two numbers) is a cache: built the first time it is
needed after `load` from the tenant's rows **that carry a rate**, read newest first back to a row
whose level must have drained before the next one (a level after a row is at most the window plus
one admission, at most `tenantMaxBytes`, at that row's rate), then replayed in the order stored
through `charge`, the function `commitGroup` uses to add what it stores; a check reads the level at
its time (`levelAt`) without changing it, since a check is not stored. So the cached and the rebuilt
level are equal for the same rows, which a test checks to the bit. `load` drops the cache (also
after a rolled-back commit). Batches without `bytesPerSecond` are neither checked nor counted, in
the cache or the rebuild, so traffic before a limit is set or while it is lifted is not owed when it
is set (P1, P2), and the level is kept rather than deleted (re-check m-8). The alarm's housekeeping
is unchanged: a row keeps `at`, `bytes` and `rate` for at least `fingerprintTtlMs` (15 minutes) after
it was stored, whatever becomes of its payload. No new table or row write. The rebuild's early stop bounds a row's level at its
own rate; grants made at a lower rate (another edge isolate's view of the limit) that commit just
before the row can leave more, and the stop drops that only once the true level is below the window:
at most one window low (third re-check m-13, stated in BATCH.md rather than read further). That
relies on a grant living less than the window: `configure` refuses a configuration where
`reservationTtlMs` is not less than `rateWindowMs` (`pairFault`), and a stored pair that breaks it is
read as the defaults.

**Not implemented.** A daily byte budget or a stored-bytes quota (D85 (a)); a separate span or log
count; metering active log streams. The rate is per shard on an even share: a tenant whose senders
sit on one slot reaches that slot's share first (as active series do, D21). A count of rebuilds in
`stats()`.

**How it was verified** (local workerd, `@cloudflare/vitest-plugin`, 2 workers, a fresh
`--fsModuleCachePath` per run): `npx vitest run` 16 files, 184 passed (161 before D85, and
`test/rate.test.ts`'s 23; `compat.test.ts` pins schema version 4, and `bounds.test.ts`'s roll-forward
from the release before D72 now migrates to 4 with `rate` NULL on its rows); `npx tsc --noEmit` clean.
The engine-dependent files (`bounds`, `bounds.edge`, `signals`, `tail`) load
`engine/wasm/js/viz_engine.wasm`, which is build output: the one used here is `engine/wasm/build.sh`'s
build of `engine/` at `46a61e6` (unchanged up to this branch's head; D85 changes nothing in
`engine/`), sha256 `69e9ff30…58dc38`, copied from a sibling worktree on the same commit (the
re-check used the same file). Without a matching build those 15 tests fail with `module ABI 2,
binding expects 4`; the other 12 files do not need it. `test/rate.test.ts` (23 tests then, on the
wall clock; since 2026-12-09 on a clock the tests step, see "The test clock" below): the refusal and its `Retry-After`
((level − window), as bytes (bytes − allowance) / rate), nothing stored, duplicates answered as such; per tenant (another
tenant, a tenant differing by case, a level already in memory, another tenant's bytes waiting in the
open group or held by a grant); the level draining; an overdraft holding the tenant off for its
bytes at the rate (490 s for 4,900 bytes over at 10 B/s, not the 10 s window); the re-check's R5 (at
1,024 B/s and a 0.5 s window, requests of 4 x 200,000 bytes retried for 3 s: one admitted, stored
bytes at most rate x time + allowance + one request, and the next refusal about 13 minutes); round
1's R4 (a 400-byte request against a 300-byte allowance, retried while the tenant writes at 60 % of
its rate, gets in); the allowance's edge exactly (a grant of the whole allowance leaves room for
nothing: a grant does not drain); the level after `evictDurableObject` (twice) with the same `Retry-After`, and
rebuilt exactly (rows in time order, drained between them, the older one included); a row whose
payload is gone counted through the alarm and an eviction; `reserve` (a request's batches together,
a grant counting until appended, appends under it admitted, a probe holding nothing); the open
group; a rate refusal giving up no recorded payload; two numbers per tenant, batches without a rate
not counted, and a returning limit not owing them, also after an eviction; the second re-check's P1
(a first rate after 2 MB without one: admitted, before and after an eviction), P2 (limited, lifted,
restored, evicted: admitted), P3 (lowered from 10 MB/s to 1,024 B/s after 2 MB: admitted, before and
after an eviction) and a raised rate (500 s of debt at 10 B/s still about 490 s at 1,000 B/s, before
and after an eviction: m-12); the cached and the rebuilt level equal (`toBe`) after rows at three
rates, two batches without one, a grant and another tenant's batch; `Retry-After` counting granted
bytes; bad values; a configuration whose grant lives as long as the window refused whole, and a
stored one read as the defaults (m-13).

**Mutants** (each applied to a copy of the tree outside git, `test/rate.test.ts` run with a fresh
module cache). After the second re-check: **14 mutants, 14 killed** on the first run (baseline on the copy: `rate` and `compat` 31 passed). B1 to B7 break what the second re-check asked for: the row's rate (B1), the filter on it (B2), the rule for a rate change (B3 re-prices history at the newest rate, B4 charges every batch at one rate), the cache and the rebuild using one arithmetic (B5, B7), and the rebuild's reach (B6). V1 changes the migration. H2, H3, N3, H8, K2 and S3 rerun earlier mutants on the code in time units. The other earlier mutants were not rerun, because their code is unchanged or gone.

| Mutant | Caught by |
|---|---|
| B1: the row does not record its rate (column always NULL) | 5 failed; first: `test/rate.test.ts` "survives an eviction: the level is rebuilt from the batch rows" |
| B2: the rebuild replays rows without a rate (at 1,024 B/s) | 4 failed; first: `test/rate.test.ts` "keeps two numbers per tenant, and counts only batches sent with a rate: a lifted limit is not owed when it returns (re-check m-8)" |
| B3: the rebuild prices every row at the newest rate (history re-priced) | 2 failed; first: `test/rate.test.ts` "a rate change re-prices nothing: bytes are charged at the rate they were sent with, before and after an eviction (second re-check B-1 P3, m-12)" |
| B4: a batch is charged at one fixed rate, not the one it was sent with | 10 failed; first: `test/rate.test.ts` "admits below the allowance, refuses at or above it with nothing stored, and says when the level will be below it" |
| B5: the cache is not charged at commit (only a rebuild counts) | 11 failed; first: `test/rate.test.ts` "admits below the allowance, refuses at or above it with nothing stored, and says when the level will be below it" |
| B6: the rebuild stops one window after a row (an overdraft forgotten) | 1 failed; first: `test/rate.test.ts` "rebuilds the level as it was: rows replayed in time order, drained between them, back past the window while a debt drains (re-check M-5, m-3)" |
| B7: the cache counts batches sent without a rate (rebuild does not) | 3 failed; first: `test/rate.test.ts` "keeps two numbers per tenant, and counts only batches sent with a rate: a lifted limit is not owed when it returns (re-check m-8)" |
| H2: admitted only into an empty bucket (starvation) | 14 failed; first: `test/rate.test.ts` "admits below the allowance, refuses at or above it with nothing stored, and says when the level will be below it" |
| H3: the level never drains | 2 failed; first: `test/rate.test.ts` "the level drains at the rate" |
| N3: boundary: refused only above the window | 1 failed; first: `test/rate.test.ts` "refuses at the allowance exactly: a grant of the whole allowance leaves room for nothing (re-check N3)" |
| H8: Retry-After ignores waiting and granted bytes | 1 failed; first: `test/rate.test.ts` "Retry-After counts granted and waiting bytes as stored now (review m-1)" |
| K2: open-group bytes of every tenant counted | 1 failed; first: `test/rate.test.ts` "another tenant waiting in the open group does not count (review M-4, K2)" |
| S3: the replay reads every tenant's rows | 3 failed; first: `test/rate.test.ts` "is per tenant: another tenant on the same shard is not refused for the first one's bytes" |
| V1: the migration adds `rate` as REAL (the schema is not the golden version 4) | 1 failed; first: `test/compat.test.ts` "a fresh shard records shard.Shard at the latest version, and its schema is the golden file" |

After the third re-check (m-13), on a copy outside git with a fresh module cache, **3 mutants, 3
killed**:

| Mutant | Caught by |
|---|---|
| C7: configure does not check that a grant lives less than the window | 1 failed; first: `test/rate.test.ts` "a grant lives less than the window: a configuration that breaks it is refused whole, and a stored one falls back to the defaults (third re-check m-13)" |
| C8: a stored pair that breaks the rule is kept | 1 failed; the same test |
| C9: the rule allows a grant as long as the window | 1 failed; the same test |

After the first re-check: **21 mutants, 21 killed**: H1 to H8 for the
leaky bucket, the reviewer's N3 (refused only above the allowance) and K2, K3 and K6, and D85's S1
to S13 that still apply, rerun on the bucket (S4b replaces S4; S5, S6, S10 and S11 went with the
window and its delete, and so did the reviewer's N1 and N2). H4 (the replay does not drain between
rows) and N3 survived the first run: the rebuild test's rows were drained only after the last, and
no test sat exactly on the allowance (the level drains continuously). A test was strengthened (a
second part: a debt older than one window rebuilt after an eviction) and one added (a grant of the
whole allowance), and both were killed; H1, H2, H3, H5 and H6 were rerun on the final tests. Not
mutated: the rebuild's early stop beyond H6 (reading every row is equivalent in answers).

| Mutant | Caught by |
|---|---|
| H1: an overdraft counted only up to one window (held off one window) | 5 failed; first: `test/rate.test.ts` "is per tenant: another tenant on the same shard is not refused for the first one's bytes" |
| H2: admitted only into an empty bucket (starvation) | 10 failed; first: `test/rate.test.ts` "admits below the allowance, refuses at or above it with nothing stored, and says when the level will be below it" |
| H3: the level never drains | 2 failed; first: `test/rate.test.ts` "the level drains at the rate" |
| H4: the replay does not drain between rows | 1 failed; first: `test/rate.test.ts` "rebuilds the level as it was: rows replayed in time order, drained between them, back past the window while a debt drains (re-check M-5, m-3)" (survived the first run; killed after a test was added) |
| H5: the replay goes newest first | 1 failed; first: `test/rate.test.ts` "rebuilds the level as it was: rows replayed in time order, drained between them, back past the window while a debt drains (re-check M-5, m-3)" |
| H6: the replay looks back one window only | 1 failed; first: `test/rate.test.ts` "rebuilds the level as it was: rows replayed in time order, drained between them, back past the window while a debt drains (re-check M-5, m-3)" |
| H7: batches sent without a rate are counted | 1 failed; first: `test/rate.test.ts` "keeps a few numbers per tenant, and counts only batches sent with a rate: a lifted limit is not owed when it returns (re-check m-8)" |
| H8: Retry-After ignores waiting and granted bytes | 1 failed; first: `test/rate.test.ts` "Retry-After counts granted and waiting bytes as stored now (review m-1)" |
| N3: boundary: refused only above the allowance | 1 failed; first: `test/rate.test.ts` "refuses at the allowance exactly: a grant of the whole allowance leaves room for nothing (re-check N3)" (survived the first run; killed after a test was added) |
| K2: open-group bytes of every tenant counted | 1 failed; first: `test/rate.test.ts` "another tenant waiting in the open group does not count (review M-4, K2)" |
| K3: grants of every tenant counted | 1 failed; first: `test/rate.test.ts` "another tenant's grant does not count (review M-4, K3)" |
| K6: append: rate checked after the room plan, which reclaims first | 1 failed; first: `test/rate.test.ts` "a rate refusal gives up no recorded payload (D82 N-2; review M-4, K6)" |
| S1: rate not checked at append | 13 failed; first: `test/rate.test.ts` "admits below the allowance, refuses at or above it with nothing stored, and says when the level will be below it" |
| S2: rate not checked at reserve | 3 failed; first: `test/rate.test.ts` "large requests do not get past the rate: over an interval the shard stores at most the rate x the interval, the allowance and one request (re-check M-5, R5)" |
| S3: the replay reads every tenant's rows | 2 failed; first: `test/rate.test.ts` "is per tenant: another tenant on the same shard is not refused for the first one's bytes" |
| S4b: stored bytes counted in every tenant's level | 1 failed; first: `test/rate.test.ts` "is per tenant: another tenant on the same shard is not refused for the first one's bytes" |
| S7: the level not rebuilt from rows | 3 failed; first: `test/rate.test.ts` "survives an eviction: the level is rebuilt from the batch rows" |
| S8: alarm drops payload-gone rows at once | 1 failed; first: `test/rate.test.ts` "counts a batch whose payload is gone: its row keeps its size through the alarm and an eviction (default fingerprintTtlMs)" |
| S9: commit does not count stored bytes | 9 failed; first: `test/rate.test.ts` "admits below the allowance, refuses at or above it with nothing stored, and says when the level will be below it" |
| S12: a rate of 0 accepted | 1 failed; first: `test/rate.test.ts` "refuses a bytesPerSecond that is not a positive safe integer, never guessing one" |
| S13: rate refusal not retryable (invalid) | 13 failed; first: `test/rate.test.ts` "admits below the allowance, refuses at or above it with nothing stored, and says when the level will be below it" (the first run was an invalid mutant, a syntax error that loaded no tests; corrected and rerun) |

**The test clock (2026-12-09).** CI of PR #27, which does not touch `shard/`, failed two tests of
`test/rate.test.ts`: "admits below the allowance…" (`expected 1780 to be greater than 1800`) and
"the level drains at the rate" (an append expected `backpressure` was `ok`). The log's line numbers
(67 and 117) point into other tests ("is per tenant" and the R5 probe); the names are the failures. **Root cause:** the tests
read the wall clock (`Date.now()`, sleeps) while the level they test drains one millisecond per
millisecond of it, and each kept a margin between the level and the allowance that a slow runner
could spend between two calls: 200 ms for the first test's `Retry-After` bound (1,780 means 221 ms
passed between the first append and the refusal), 100 ms in "drains" (400 ms of debt against a
300 ms window), 1 s in "is per tenant", 0.67 s in the K6 test, 0.52 s in the cached-and-rebuilt
test. The outcome was a function of the runner's speed, not a flake.

`Shard.clock` (`src/shard.ts`) is the time a request is admitted at: `append`, `reserve` and the
grant sweep of `stats` read it, so the level, a batch's `at` and a grant's expiry follow it. It is
`() => Date.now()` in production. A test assigns it on the instance through `runInDurableObject`
(as the registration tests assign `ledgerNs`), holds it still and steps it. It is an instance field,
not a method: Workers RPC exposes only what the class's prototype defines, so no caller of a stub,
which is every caller in production, can call, read or set it (workerd: "The RPC receiver's
prototype does not implement "clock", but the receiver instance does"), and `configure({ clock })`
is refused as not a configuration field. A test checks both, and that a shard nobody set stamps
its batches with the wall clock. An eviction makes a new instance on the wall clock, so the tests
set the clock again after each one. The alarm and the registrations still read `Date.now`; the
alarm compares a batch's `at` against it, which no rate test depends on beyond "less than 15
minutes passed". Not chosen: a `now()` method (reachable over RPC), or a clock stored in SQLite
(production would read a test row on every request).

Tests changed:

- `test/rate.test.ts` (24 tests: the 23 and the clock's own). Every shard is on the clock and no
  test sleeps. `Retry-After` is checked exactly (2,001, 101, 490,001, 499,901, 5,001, 201, 1,701,
  601 and 521 ms) instead of within ranges, and "admits below the allowance…" and "the level
  drains at the rate" step to one millisecond before
  it (refused, `retryAfterMs: 1`) and to it (admitted). R5, the reviewer's probe (1,024 B/s, a
  0.5 s window, requests of four 200,000-byte batches reserved together): the client probes every
  200 ms for the first 3 s whatever the `Retry-After` says, then 1 ms before and at each
  `Retry-After` for 40 minutes of the clock, crossing three of them; after every admission the
  stored bytes are at most rate x elapsed + 512 + 800,000. The first `Retry-After` is 780,751 ms,
  and exactly 4 requests are admitted (one per 781.25 s, the rate). R4: the background appends
  (30 bytes per 50 ms) and the large request's retries (at its `Retry-After`, at most 400 ms) are
  interleaved on the clock. The two open-group tests call `append` on the instance and commit the
  group with `flushGroup` (its window an hour otherwise): over RPC with a 50 ms window a slow runner
  could commit the group before the second append was checked, and the test then passed without
  testing the open group.
- `test/reserve.test.ts`: "a grant expires after reservationTtlMs" and "m-3: a grant lives
  reservationTtlMs from its last use" step the clock (a grant alive at its TTL less 1 ms and gone at
  its TTL; the third use 1,499 ms after the second and 2,399 ms after `reserve`) instead of timers
  of 40 and 900 ms (m-3 had flaked before, "m-6, the flaky test").
- `test/registration.test.ts`, whose code reads the wall clock (no shard clock): "a tenant whose
  ledger hangs…" holds the slow ledger on a gate the test opens at the end (`registerTimeoutMs`
  600 s), instead of sleeping 3 s and requiring answers within 1.5 s and 2.5 s; an append that
  waited for the ledger would not be answered, which a 20 s deadline reports. "a sender that
  hammers a new stream…": at most 1 + log2(1 + t / 250 ms) ledger calls in the t the 100 appends
  took (the backoff doubles from 250 ms), instead of 2, which held only while they took under
  0.75 s.

**How it was verified** (2026-12-09, local workerd, 2 workers, a fresh `--fsModuleCachePath` per run,
the engine build of `46a61e6` as above; measured here): `npx vitest run` 16 files, **185 passed**
(184 and the clock's test); `npx tsc --noEmit` clean. **Under load:** with two busy loops on two of
the machine's four cores for the duration (load average 2.5 to 3.25), `test/rate.test.ts` passed **5
of 5** runs in a row (24 of 24 each), and `test/reserve.test.ts` with `test/registration.test.ts`
3 of 3 (33 of 33 each). **A slow runner, injected:** with a 1.5 s wait before each append of "is
per tenant" (eight waits, in a copy outside git), the test passes on the clock; the same
injection into origin/main's test fails (`expected { status: 'ok' } to match object { status:
'backpressure' }`, at b's second append). The busy loops alone did not reproduce the CI failure
on origin/main's tests here: 3 of 3 runs passed, so this machine under two busy cores is faster
than the CI runner was.

**Mutants** (`node scripts/mutants.mjs D85` and `clock:` on a copy outside git, each run with a
module cache of its own; baseline on the copy: `rate`, `compat` and `reserve` 51 passed). D85's
mutants are now in the script (they were only described here): **30 of 30 killed** (B1 to B7, H1
to H6, H8, N3, K2, K3, K6, S1 to S3, S4b, S7, S8, S12, S13, C7 to C9, V1; H7 is B7 and S9 is B5).
The clock: **5 of 5 killed**.

| Mutant | Caught by (first two failing tests) |
|---|---|
| clock: production does not read the wall clock (`() => 0`) | "is the wall clock unless a test sets it on the instance, and a caller of the stub can neither call, read nor configure it" |
| clock: a method of the class (reachable over RPC), not an instance field | the same test |
| clock: `append` reads the wall clock | "admits below the allowance…", "the level drains at the rate" |
| clock: `reserve` reads the wall clock | `test/reserve.test.ts` "a grant expires after reservationTtlMs…", "m-3: a grant lives reservationTtlMs from its last use…" |
| clock: `stats` sweeps grants by the wall clock | the same two |
| D85 H1: an overdraft held off one window only | "an overdraft is admitted below the allowance…", "large requests do not get past the rate…" (R5) |
| D85 H3: the level never drains | "admits below the allowance…", "the level drains at the rate" |
| D85 K2: open-group bytes of every tenant counted | "another tenant waiting in the open group does not count (review M-4, K2)" |
| D85 S2: the rate not checked at `reserve` | "large requests do not get past the rate…" (R5), "reserve checks a request's batches together…" |

The other 26 are listed with their catching tests in the run's output (each killed by the tests
named for it in the tables above, or by more).

The changed registration and reserve tests, the same way (`node scripts/mutants.mjs D61` and
`'reserve ('`): **D61 11 of 11 killed**, among them "an append parks on the registration instead
of being refused", now caught by the gated ledger ("a tenant whose ledger hangs…": its 20 s
deadline), and "no single-flight"; **reserve 18 of 18 applied killed**, among them S6 (grants never
expire) and S17 (a grant expires from `reserve`), by the two tests on the clock. Three reserve
mutants did not apply, as on origin/main before this change: S2, S12 and S19 match code that D82
rewrote (`node scripts/mutants.mjs --check` also reports "group commit: the tenant cap ignores bytes
waiting in the group"); their patterns are stale, not survivors, and were not rewritten here. (They were
with D109, on 2026-12-24: all four match the code again and are killed, and `deploy/test/mutants-check.test.mjs`
now fails when a mutant no longer matches.)

**Other wall-clock dependence found, not changed.** In `shard/`: polling loops that wait for a
condition with a generous deadline (`registered()`, 10 s; the signals test's 200 x 20 ms; a
registration test's wait for its call to start), which fail only if the runner is that slow; "the
registration calls share one ledger call" (`test/registration.test.ts`, five concurrent reads
sharing one 300 ms call: a second call needs over 300 ms between two of the five dispatches); and
tests whose waits can only run long in the safe direction (`shard.test.ts`'s 3 ms for a later
incarnation, `trigger.test.ts`'s alarm within 5 s). In other components (listed, not fixed):
`edge/test/rate.test.ts` against the real shard on the wall clock (margins of minutes: 1 B/s
against requests over a kilobyte); `control/test/ratelimit.test.ts` "the Worker refuses a
credential only once its expiry and 60 s more have passed" (mints a credential at the start of the
current minute: a run that starts in the last moments of a minute and crosses the next one fails),
its 10 s window test (three requests must land in one miniflare window) and its elapsed-time
bounds (`4 x CHECK_BUDGET_MS + 500`, `CHECK_BUDGET_MS`); elapsed-time bounds in
`ledger/test/segments.test.ts` (1.5 s, 5 s), `janitor/test/publication.test.ts` (5 s),
`publisher/test/triggers.test.ts` (2 s), `control/test/deadlist.test.ts` (1 s),
`flush/test/throughput.test.ts` (2 s), `mcp/test/examples.test.ts` (2 s) and
`mcp/test/backtest.test.ts` (4 s), and `deploy/gateway/test/gateway.test.ts` (at least 550 ms,
the safe direction).

**Risk.** The rate and grant tests no longer see real time pass between calls: that the
production clock is `Date.now` is checked by one test (and its mutant), and nothing here runs the
level against the wall clock under load any more. A request path that read `Date.now()` directly
instead of the clock would make those tests' exact values wrong, which the mutants "append/reserve
reads the wall clock" show is caught.

**Known risks.** The rebuild reads the tenant's rated rows back as far as a level could still be
draining: the window plus `tenantMaxBytes` (64 MiB) at each row's rate, at most what the alarm keeps
(15 minutes of given-up rows). Modelled, not measured: at a share of 1 MB/s that is about 77 s of
rows, a few thousand at 100 batches a second, once per tenant per eviction; at a low rate few rows
exist, since the tenant is limited. `batch.rate` lies after the payload in each record (`ALTER TABLE
ADD COLUMN`), so reading it walks the overflow pages of a row that still holds its payload: the
rebuild reads at most the tenant's buffered payload (up to `tenantMaxBytes`) once per tenant after
`load`; not measured (D85 (k): an index would avoid it at a row write per rated append). Unrated rows
are filtered without that walk (a NULL is read from the record header). A debt older than the rows
kept (one request larger than 15 minutes of the rate, about 0.9 MB at 1 KiB/s) is forgotten after
an eviction, and rows written before schema version 4 (no rate) are not counted: the level is
rebuilt low, never high. A debt run up at a low rate is not shortened by raising the rate (D85
(j)). With
`fingerprintTtlMs` below the replayed span (a test configuration) given-up rows are lost earlier,
again low, never high. `at` is the append's clock, and the replay assumes it grows with `seq`: a
clock step backwards ends the read early (low, never high). A large overdraft holds the tenant off
for a long time (13 minutes for 800 KB at 1 KiB/s): the `Retry-After` says so, and edge's message
names the limit. Conflict risk with the unmerged branches: none in `shard/` (the signals-on branch
changes flush, compaction, stack and design; the keys branch control and the app).

## How it was verified

```
node ../deploy/ci/component.mjs shard --setup   # what is not in git: the packages; the engines, if they are not built yet
npx vitest run --maxWorkers=2   # 120 tests in workerd, 13 files (2026-11-26, after the re-check of D72)
npx tsc --noEmit                # clean
node scripts/mutants.mjs        # on a copy outside the git checkout (see the script)
npm run bench                   # the workerd counterfactual (bench/)
BENCH=tail npm run bench        # a 20 MB tail, read whole and filtered
BENCH=registration npm run bench  # registration before writes (D61)
BENCH=signaltail npm run bench    # a span or log query against eight hours of tail; appends (D72)
BENCH=manystreams npm run bench   # appends beside thousands of registered streams that hold nothing (D111)
node --experimental-strip-types --no-warnings bench/walk.node.mjs   # the bounds walk alone (Node)
node --experimental-strip-types --no-warnings bench/skipread.node.mjs  # where the bounds are kept: bytes read to skip, rows written (workerd)
```

**D111 again, 2026-12-31 (many new streams at once; REG-11 to REG-13 of `design/reviews/d111-registration.md`, REG-14 to REG-20 of
`d111-registration-2.md`): 221 passed, 0 failed (17 files); `tsc --noEmit` clean** (a GitHub runner, `53bec4e8`).
Eleven tests more in *Ledgers that are slow, silent or failing*: 300 tenants of a shard that lost its storage are let in
together; twelve new tenants with silent ledgers do not hold up the thirteenth, and are asked one thing, not two;
ledgers that failed leave a quarter of the calls to the others, wait for the new ones, give their place back, and have
their turn even with one call at a time; new streams and those whose ledger has answered take turns, so forty tenants whose ledgers
answer and cannot log do not hold up another; a refusal after an unanswered call is looked at; the pause does not count the wait for the first call;
after the clock has stepped back an hour the next write asks at once; the defaults.

**What it does, measured here** in workerd with stand-in ledgers (0.1 s an answer, logged 0.5 s after the first question), and senders that do as
`Retry-After` says. One run each, by the reviewer's probe:

| In a shard in mode `logged` | Let in after, s, before | Now |
|---|---|---|
| 400 tenants write again within 10 s after it lost its storage (median / last) | 10.0 / 11.1 | 2.0 / 2.1 |
| 1,000 tenants | 34.2 / 42.8, each refused 26 times | 2.0 / 3.0, each refused once |
| 400 tenants whose ledgers take 1 s for the first question | 46.1 / 91.2 | 2.0 / 2.1 |
| one new tenant beside 12 whose ledgers never answer; beside 40 | 60; more than 140 | 2.0; 2.0 |
| one new tenant beside 40 whose ledgers refuse after 2 s | 80 | 2.0 |

On Cloudflare (`spikes/s27-registration/README.md`, "Second run") a shard that knew none of 300 tenants, whose ledgers had never run, had all of them registered
after 5.4 and 6.1 s with 64 calls at once, and after 64.8 s with four.

**D111, 2026-12-24 (production in mode `logged`): 201 passed, 0 failed (16 files); `tsc --noEmit` clean**
(CI, commit `72eac9c2`). New, in `test/registration.test.ts`:

- *Streams that hold nothing cost the shard's others nothing* (2). They count the SQL statements of an append, an
  alarm and `pendingTenants` in a shard with one tenant, then with forty registered streams beside it that never held
  a batch, and require the same numbers; then one of the forty is written to, and must be sealed and named to the
  cron. The timing is `BENCH=manystreams` (`bench/results/manystreams.txt`).
- *Ledgers that are slow, silent or failing* (14 then). Until D111 that code ran for lost streams only. They count the
  alarms run and set, with one silent ledger (it was 2,814 alarms in 5 s), with forty that take a while, with forty
  that have not logged yet, and with none left to ask about; require another tenant's batch to be sealed on time
  beside six silent ledgers (12 of them had delayed it from 2 s to between 18 and 28 s); end the instance in the
  middle of a call three times; look at the alarm after each way a call can end; use up every slot with ledgers that
  fail or do not answer, then register a tenant whose ledger is well; and time a stream that was asked about twelve
  times before its ledger logged it (its writes had been refused for up to 30 s more).
- The refusal's `Retry-After` ("`backpressure` with scope `registering`…") is tested for what it says since D111.

`evictDurableObject` waits for the object's calls to end. A test that needs a call lost in the middle aborts the
instance (`crash`); the one of D61 that says so had waited for the call to give up instead.

**Mutants of D111 and of D61** (`node scripts/mutants.mjs D111` and `D61`, on a GitHub runner, in a full copy of the
checkout without `.git` in which the unmutated file passed first): **30 of 30 killed.** The eleven of D61 are the ones
listed below, run again because production now depends on them. Those of D111:

| Mutant (`src/shard.ts`) | Caught by |
|---|---|
| a call in flight past its deadline leaves it there | "one silent ledger: an alarm for each deadline of its calls…", "forty new tenants at once whose ledgers take a while each…" |
| the alarm waits for the calls it starts | "silent ledgers hold up nobody else…", "a call that the alarm started is made again by the next one…" |
| the alarm asks about each registration at its own time, never about those due a moment later | "forty new tenants at once whose ledgers take a while each…" |
| a call starts without an alarm for the case that it is lost | "a fresh stream whose registration call was lost with the instance…" |
| after a call no alarm is set for the next question | "a tenant whose ledger hangs is refused at once…", "forty new tenants whose ledgers have not logged them yet…" |
| the alarm stays when the last stream is registered; a registered stream stays on the schedule; a call in flight has no deadline of its own | "streams registered ahead, and nothing else: one alarm is set, in case a call is lost…". The last two survived until that test was added |
| a call that failed keeps its slot | "ledgers that fail keep no slot…". It survived until that test was added |
| "not logged yet" waits by the number of questions; after errors it does | "however often it was asked about while its ledger had not logged it…", "…while its ledger failed…" |
| a refusal does not say when the ledger is asked again | "however often it was asked about…, and the refusals said when" |
| an append looks into every stream that holds nothing; the cron's question does; the alarm does | "those that hold nothing add no statement…" |
| the look for pending segments goes into every stream that holds nothing | "nor to an append while no segment waits to be recorded…". It survived until that test was added: the shard makes this look only while nothing of its own is sealed |
| a stream with one batch is taken for one that holds nothing | "…one that is written to is looked after as any other" |
| a first refusal says to come back before a registration can be done; every refusal says to wait for a whole registration | "`backpressure` with scope `registering`…; it says to come back when the registration is usually done, then every registerRetryAfterMs…" |

Those of 2026-12-31 (`node scripts/mutants.mjs 'D111 turns'`, `'D111: four'` and `'D111: nobody asks'`). They and all of the above were run on GitHub's runners at `53bec4e8`, on a copy in which the
unmutated file had passed: **45 of 45 killed** (34 of D111, 11 of D61).

| Mutant (`src/shard.ts`) | Caught by |
|---|---|
| four registration calls at once, as before | "a shard that has lost its storage lets all its tenants back in together…" |
| new streams always go first; those whose ledger has answered always do; the pause counts the wait for the first call | "new streams and those whose ledger has answered take turns…"; the second also "beside forty tenants whose ledgers answer and cannot log…" |
| a ledger that failed goes before the new ones; with one slot it is never asked again | "a ledger that failed waits for the new ones, and with one slot it still has its turn". Both survived the reviewer's run, before that test |
| by default the first call waits a minute; a refusal is looked at only as the first answer to the first call | "by default 64 registrations are asked at once…"; "a ledger that did not answer at first and then refuses…". Both survived until then too |
| ledgers that failed may take every call; they leave one only | "ledgers that failed the last time leave a quarter of the slots free…" |
| a ledger that failed waits among the new ones | the same |
| a failing ledger does not give back its place | "a slot that a failing ledger leaves is free for the next one that failed" |
| the first call waits as long as any; a ledger that said nothing is asked a second thing | "beside twelve new tenants whose ledgers never answer…" |
| nobody asks until a clock that stepped back has caught up | "a clock that has stepped back an hour holds up nobody…" |

**Last run, 2026-11-26, after the re-check of D72
(`design/reviews/d72-shard-bounds-r2.md`): 120 passed, 0 failed (13 files); `tsc --noEmit` clean.**
Run on the working tree after commit `cb527dc`, with this change not yet committed as a whole
(snapshot commits made while it was written carry parts of it: `cb527dc` has `src/tail.ts` and the
read's choice of statement, not the configuration check, the tests, `scripts/mutants.mjs` or this
file). Before the change, same tree: 109 of 109. The components that call the shard's tail read or
`configure`, same tree after the change, one suite at a time with `npx vitest run --maxWorkers=2`:
**query 173 passed (20 files); stack 50 passed, 1 skipped (11 files)**; edge 133 (13 files); flush
59 (7 files); janitor 33 (5 files); `npx tsc --noEmit` clean in stack and in query. Not run: the
gateway suite, the benches (`npm run bench`, `BENCH=…`), and anything on Cloudflare.

- **The re-check of D72** (`test/bounds.recheck.test.ts`, 11 tests; 2026-11-26):
  - *r2-m-1, tenants in one shard* (2; the first adopted from the reviewer's block C): two tenants
    in one traces shard with the same sequence numbers and opposite times. Each ranged read
    returns its own batches only (`A` hour 0: 1 and 3; `A` hour 5: 2; `B` hour 0: 2; `B` hour 5:
    1), with and without `signals`; `page_limit.last` counts only the reader's own batches; the
    index holds five entries and agrees with the rows; the same after an eviction. The same shape
    for log batches, and for a metrics-only ranged read of a shared metrics shard (the plain
    statement).
  - *r2-m-2, rows read* (2): the table below. The count is the `rowsRead` of every cursor the read
    itself opened (the test wraps the object's `sql.exec` for the length of one `tailRead`, on the
    live instance and on the release before D72 run over the same storage), and the test also
    checks which statement ran.
  - *r2-m-2, a read that admits only metric batches* (4), in a stream mixing the three signals
    (not what edge writes): a `signals: [1]` ranged read examines all 18 batches and returns what
    the release before D72 returns on the same storage, the whole page compared (batches byte for
    byte, `through`, `scannedBatches`, `scannedBytes`, `next`); a range that cuts a batch keeps
    only the rows inside; a read that admits spans or logs as well (`[1, 2]`, `[1, 3]`, `[2, 3]`,
    `[2]`, `[3]`, none) still skips the eight bounded batches outside the range unexamined; 84
    paged reads (batch windows of 1, 2, 5, 17, 18, 19 and 32,768; a scan budget of 1 byte and of
    32 MiB; three page sizes; with and without an eviction between pages) return the same rows,
    every cursor naming a later batch, `through` fixed, no call examining more than its window; a
    cursor of another range or of other signals is `invalid`; a later append is not in the read;
    `page_limit` says `last` only for the tail's last batch; with the index `batch_time` dropped
    the metrics-only read answers the same, while a span read with a range throws (`no such index`)
    and never falls back to the rows.
  - *r2-m-3, configuration* (3): `tailScanMaxBatches` given as `undefined`, `NaN`, 0, −1, 1.5, ±∞,
    2^53, a string, `null`, `true` or an object is refused each time, and after each a ranged read,
    a filtered read without a range and the unfiltered read all return the three batches (the
    review's reproduction returned none), also after an eviction; a call with one bad field
    applies none of its fields; an unknown field and a configuration that is not an object are
    refused. Every one of the 24 numeric fields refuses those eleven values, the ten sizes and
    counts refuse 0 as well, and `registration` refuses seven values that are not `lazy` or
    `logged` (281 refusals, nothing changed by any). The fourteen fields that take 0 take it, and
    0 does what the README says: `tailScanMaxBytes` 0 answers an `ok` without a batch whose `next`
    is not null, `maxInFlight` 0 refuses an append as `overload`. A stored configuration holding
    `null` (what `NaN` was stored as), 0, a negative, a non-integer, a string, an object, an array
    or `true` for the window is read with the default; a valid stored value and an unknown stored
    field are kept.
- **Rows read by a ranged read, measured here** (local workerd, 2026-11-26, the cursor's
  `rowsRead`, one run; the numbers are counts, the same on every run of the test; tails of 200
  batches of one row each). How Cloudflare counts and bills these lookups is **not measured**.

  | Read of a 200-batch tail | The release before D72 (frozen, same storage) | As reviewed at `afd0deb` | This change |
  |---|---|---|---|
  | metrics, `signals: [1]`, a range holding every batch (200 returned) | 200 | 400 | **200** |
  | metrics, `signals: [1]`, a range a day before the tail (0 returned, 200 examined) | 200 | 400 | **200** |
  | metrics, `signals: [1]`, no range | 200 | 200 | 200 |
  | the same metric tail, `signals: [1, 2]` or no `signals`, a range | not run | 400 | 400 |
  | spans `[2]` or logs `[3]`, no range (200 returned) | not run | 200 | 200 |
  | spans or logs, a range holding every batch (200 returned) | 200 | 599 | 599 |
  | spans or logs, a range holding the first 100 (100 returned) | not run | 500 | 500 |
  | spans or logs, a range a day before the tail (0 returned) | 200 (it returns all 200, reading every payload) | 400 | 400 |

  The `afd0deb` column: for the metric tail it is `TIMED_TAIL_SQL`, which that commit ran for
  every ranged read, run over the same batches in the same test (the re-check's block K measured
  the same 400); for spans and logs it is this change's own figure, whose span and log path is the
  reviewed one (block K: 599 and 400). So: **a metrics-only read reads one row per batch, as before
  D72. A span or log read with a time range reads 2 rows per batch it skips and 3 per batch it
  keeps** (2 for a kept batch without bounds: workerd counts the lookup in `batch_time` also when
  it finds no entry), where it read 1 per batch before D72 and reads 1 without a range; one call considers at most
  `tailScanMaxBatches` batches, so at most about 98,000 rows (modelled: 3 × 32,768). What it buys
  is in the tables below: the skipped batches' payloads are not read (20 KB instead of 33 MB to
  skip 48 batches) or returned. **Modelled**, at the list price recorded in
  `research/02-cloudflare-compute-platform.md` ($0.001 per million rows read past 25 billion a
  month): one more row per batch considered is $1 per billion batches considered. The re-check's
  example (its workload is invented: 100 queries a second over 4 shards of 100 tail batches, 104
  billion batches considered a month) is about $104 a month, which is what metrics queries no
  longer pay and what span or log queries of that volume would pay once or twice over. The
  experiment that settles it: the same reads against a deployed shard, rows read taken from
  Cloudflare's analytics API (`design/VERIFICATION.md` §4).
- **What migration 3 reads when it builds `batch_time`** (re-check of D72, r2-n-2; the reviewer's
  `migrate.py`, Python's SQLite 3.53.1, **not workerd's**; bytes are the process's `rchar` and were
  identical in the reviewer's run and in one run here, times are the range of the two; tails at
  schema 2, all rows without bounds, so no entry is written):

  | Tail at schema 2 | Read by the migration | Time |
  |---|---|---|
  | 48 batches of 0.4 to 1 MB (34.5 MB) | 0.15 MB | 7–18 ms |
  | 2,000 of 20 KB (40 MB) | 8.2 MB (one page per row) | 10–16 ms |
  | 20,000 of 2 KB (40 MB) | 41.1 MB (the whole table) | 17–23 ms |
  | 200,000 of 200 B (40 MB) | 48.2 MB | 32–85 ms |

  So "it reads the rows' headers, not their payloads" holds only for batches larger than a page;
  a payload under about 4 KB sits in the page with its row's header. **Modelled** from those
  rows (linear in the tail, the file in the operating system's cache): `shardMaxBytes` (512 MiB)
  of such small batches takes about 0.2 to 1.1 s, inside the 30 s of COMPATIBILITY §2.2. Not
  measured in workerd or on Cloudflare.

**The run before it, 2026-11-26, after the review of D72: 109 passed, 0 failed (12 files); `tsc
--noEmit` clean.** Run on the working tree at commit `76e065b` with this change's later edits to
`src/tail.ts` (comments), `README.md`, `bench/` and `scripts/mutants.mjs` uncommitted; `shard/`'s
code and tests are as in `76e065b`, whose snapshot carries them (review m-7: the runs below this one
are tied to no commit). Stack, same tree: `npx tsc --noEmit` clean; `npx vitest run --maxWorkers=2`
50 passed, 1 skipped (11 files); the gateway suite 4 of 4.

- **The review of D72** (`design/reviews/d72-shard-bounds.md`; 2026-11-26):
  - *M-1, deciding a skip* (`bounds.test.ts` "deciding a skip, and what one call reads"): the
    index `batch_time` holds the bounds of exactly the span and log batches that have them (not a
    metric batch, not one the walk refuses) and is partial; the read's plan uses it as a covering
    index, and `TIMED_TAIL_SQL` never names the payload in its WHERE (there it would read every
    row's record: 140 KB instead of 20 KB, measured below). With `tailScanMaxBatches` 3 a hull
    read and an unranged read return the same batches as one call, each page only from its own
    three batches, some pages empty and still moving on.
  - *n-1*: `page_limit` carries `last` true when only skipped batches follow, false when a kept one
    does, false without a range unless the batch is `through`, false when the look stops at the
    batch window.
  - *m-1* (`bounds.test.ts` "a batch of a layout the walk does not know…", and
    `bounds.edge.test.ts` R2): flags 1, reserved 0x80 at 6 and 7, a non-zero byte in the padding
    before and after the `entry` column, `n_entries` 0 with rows (twice, once with every other
    byte zero): no bounds, the engine's strict decoder refuses each too, stored and kept by a range
    holding none of their times. The review's modelled later layout (flag 1, a u64 after the entry
    table): no bounds, and a read of exactly its last row's millisecond returns it (it returned
    nothing before); the same bytes with the flag cleared still get wrong bounds, which is why
    BATCH.md requires a later layout to signal itself.
  - *m-6* (`bounds.edge.test.ts`, adopted from the review's R1 and R5b): 180 random OTLP/JSON
    traces, OTLP/JSON logs and Loki push requests with adversarial content, decoded and encoded by
    edge's own code: the walk equals the engine's flush on every batch, none unbounded; a batch at
    the entry limits; the most expensive shapes edge builds for the walk (every span its own
    resource of 128 attributes; every record its own stream), near 1 MiB.

- **Time bounds of span and log batches** (`test/bounds.test.ts`, 11, D72). Span and log batches
  come from the engine's test encoder (no code shared with the shard or edge; a resource
  attribute of type 5 is patched in, which that encoder cannot write), and bounds are checked
  against the engine's flush (`encodeSpans`/`encodeLogs`: the files' `minNs`/`maxNs`), an
  independent reader:
  - *recorded at append*: six span and six log batches of up to 40 rows over an hour each, plus
    one whose times lie in one millisecond and one straddling a millisecond by a nanosecond:
    the stored bounds equal the flush's floors, after an eviction; a metric batch has none; 150
    random batches (1 to 3 entries, every attribute type, times from 0 to 2^63 − 1, on and next
    to millisecond edges) give the flush's bounds; a batch cut inside its entry table, one with a
    negative start, one whose `n_rows` the batch cannot hold and an empty one are stored with
    none, accepted, and kept by a hull that holds none of their times;
  - *read by a hull*: a six-hour span tail of twelve batches of this release and two written by
    the release before (frozen) in between: for 161 hulls (each bounded batch at both edges,
    touching and one millisecond off, 60 random ones, open-ended ones, far ones) the read returns
    exactly the overlapping batches and every unbounded one, in order, byte for byte;
  - *traces (D62)*: 200 random nanosecond bounds (on, one below and one above span starts, and
    anywhere), passed as `msRange` passes them: every span starting inside a bound is in a
    returned batch (the test requires more than 500 such span and bound pairs);
  - *logs*: 100 random bounds over ten batches: every record inside is in a returned batch, and
    the batches returned are exactly the overlapping ones; without a range every batch;
  - *signals with a hull*: in a stream mixing the three signals, `[2]`, `[3]` and `[2, 3]` keep
    only their overlapping batches; `[1]` keeps metric rows by `ts`, which the engine selects as
    from the metric batches alone; no `signals` applies each rule to its own signal;
  - *pages and refusals*: the same batches at page sizes of one and two batches; skipped batches
    are not counted as scanned; the scan budget (one batch a call) continues correctly; a cursor
    of another hull, or of no hull, is `invalid`; the same after eviction; `page_limit` names the
    first KEPT batch, not a larger skipped one; a discard between pages is `stale_watermark`, as
    is a read below the fence; another incarnation is `incarnation_mismatch`;
  - *rollback*: storage this release wrote (schema 3) is opened by the release before D72
    (frozen, `bench/prebounds/`, at `fd4b75a`) on the same storage without lowering its version;
    it serves every span batch whole whatever the hull, takes appends, seals and serves the
    segment to flush; after the roll-forward its batches have no bounds and every hull keeps
    them, this release's are still skipped by bounds, and new appends are bounded again;
    *upgrade*: storage at schema 2 made by that release migrates to 3 once (rows unchanged,
    bounds NULL, served, kept by every hull; not migrated again on the next open).
  - The D61 rollback test now expects the current schema version (3), and the adoption test checks
    that adopted rows have no bounds.
  - **Stack** (which bundles the shard), 2026-11-19 after this change: `npx vitest run
    --maxWorkers=2` 50 passed, 1 skipped (11 files); the gateway suite 4 of 4. Its `tsc --noEmit`
    failed in the shared tree on two lines of `publisher/src/log.ts`, which another builder had
    uncommitted edits in at the time; on a scratch copy with the committed publisher and this
    shard it was clean.
- **Measured here** (local workerd, 2026-11-19, three runs at load average 3.0 to 3.9;
  `bench/results/signaltail.txt`): eight hours of tail, one batch per ten minutes of start time,
  48 batches; spans 18.74 MB (1,500 spans a batch, about 300 B each), logs 16.79 MB (2,000
  records a batch). Before any bytes were compared, each read held, byte for byte, every batch
  in which the engine's flush finds a row inside the read's nanosecond bound, and only batches of
  the tail. Times are medians of five reads around the RPC calls, in one process.

  | One-hour query (04:00 to 05:00) | Batches | Bytes the shard returns | Read (median, three runs) |
  |---|---|---|---|
  | spans, before: what query sends today (`signals` only) | 48 | 18,736,064 (over `maxFetchBytes`, 16 MiB: refused) | 25–35 ms |
  | spans, after: span-local query (tags, span-local metrics), the hour | 6 | 2,343,888 | 8 ms |
  | spans, after: search, whole-trace metrics, by ID with a hint: the hour ± 2 h margin | 30 | 11,719,440 | 19–22 ms |
  | spans, after: an hour a day before the tail | 0 | 0 | 5–6 ms |
  | logs, before | 48 | 16,791,072 (over 16 MiB: refused) | 19–31 ms |
  | logs, after: the hour | 6 | 2,100,928 | 8 ms |
  | logs, after: an hour a day before the tail | 0 | 0 | 4–5 ms |

  Appends, as a counterfactual: the same 96 batches (35.5 MB) appended one after another to this
  release and to the release before (frozen), three runs alternating which goes first, each
  checked to have stored exactly what it was sent: 362–457 ms against 369–497 ms for the 96,
  median 3 ms each on both; no difference beyond the spread. Nothing was tuned. The walk alone,
  timed in Node 22 (workerd's clock does not move during synchronous work): 7.5–35 µs per batch of
  0.4 to 1 MB, 0.3–1 µs for a one-row batch (typical shapes only: up to 1.5 ms for edge's worst,
  review m-4, below). What these do not show: the bytes and times are for a
  tail whose batches each cover ten minutes; batches whose spans span hours (late senders, long
  spans) skip less. On Cloudflare the reads and the walk over SQLite's overflow pages to the
  bounds are not measured (experiment: the same tail and reads against a shard on Cloudflare, from
  a query Worker).
- **Measured here after the review of D72** (2026-11-26):
  - *Where the bounds are kept* (`bench/skipread.node.mjs`, local workerd through a Durable
    Object, three runs, identical in bytes, `bench/results/skipread.txt`; every layout returned the
    same batches for every read). Bytes: what the workerd process read (`rchar`) during one read
    after SQLite's page cache was filled with other pages. 48 batches of 0.4 to 1 MB:

    | Layout | Rows written per append (bounded / not) | Skip all 48 | One hour (8 kept) | Everything |
    |---|---|---|---|---|
    | as first built: in the row, after the payload | 3 / 3 | 33,004 KB, 7–10 ms | 37,532 KB | 65,870 KB |
    | **partial index `batch_time` (built)** | **4 / 3** | **20 KB, under 1 ms** (0.05–0.09 warm) | 4,568 KB | 33,006 KB |
    | the same, `payload IS NOT NULL` in the WHERE | 4 / 3 | 140 KB | 4,668 KB | 33,006 KB |
    | full covering index | 4 / 4 | 16 KB | 4,564 KB | 33,002 KB |
    | table of bounds | 4 / 3, and 2 rows per discard | 20 KB | 4,568 KB | 33,007 KB |
    | bounds before the payload (table rebuilt) | 3 / 3 | 136 KB | 4,664 KB | 33,002 KB |

    2,000 batches of about 200 B: skipping all read 580 KB as first built and 176 KB as built now,
    but took 1.3 ms warm against 0.3–0.7 ms (about 0.65 µs per batch for the index lookup). Why the
    partial index: D72 in `design/DECISIONS.md`. Billed: one more row written per span or log
    append (modelled at list price: $1.00 per million such appends past the included 50 million
    rows a month); none per metric append. Rows READ, which are billed too: one or two more per
    batch a span or log read with a time range considers, none more for a metrics read (measured
    here and modelled above, "Rows read by a ranged read"; the bench's own `rowsRead` in
    `bench/results/skipread.txt` shows the same: 50 as first built, 100 and 147 as built).
  - *End to end* (`BENCH=signaltail`, this change against the first build from a scratch copy at
    `cd41a86`, alternating, two runs each, load average 8 to 11; `bench/results/signaltail.txt`):
    an hour a day before the tail 4–9 ms → 1 ms; the hour 6–10 → 3 ms; the hour with the margin
    20–26 → 15–18 ms; appends of the 96 batches against the release before D72: 582–737 ms against
    455–1,004 ms, no difference beyond the spread. Each read held every needed batch, byte for byte.
  - *The walk* (`bench/walk.node.mjs`, Node 22, three runs; review m-4): 10–25 µs for typical 0.4 to
    1 MB batches; **1.27–1.49 ms** for the worst shape edge builds (1,289 resources of 128
    attributes, a span each, 1 MiB) and 0.19–0.23 ms for 12,465 one-label streams; shapes edge never
    builds up to 2.4 ms. Linear, paid once per append by the sender's own bytes: documented, not
    capped (a cap would only switch skipping off for such senders; D72 (i)).

Last run, 2026-11-19: **78 passed, 0 failed**; `tsc --noEmit` clean. The suite now runs with
the ledger in the same script (`wrangler.test.jsonc`; its drain only when a test asks).

- **Stage 2, spans and logs** (`test/signals.test.ts`, 7, 2026-11-19; batches written by the
  engine's test encoders `engine/wasm/test/signal.ts` and `vzb1.ts`, metric pages read back by
  the engine): a `…/traces/0` and a `…/logs/0` shard store, deduplicate, seal, list, serve
  (`readSegment`, unfiltered and filtered reads) and record span and log batches; a filtered
  read with their signal returns them whole and in order whatever the time range, one with
  `signals: [1]` or a series filter returns nothing; registration before writes (D61) refuses a
  new `…/traces/1` stream until the ledger has logged it, then accepts; in a stream mixing all
  three signals (not what edge writes) a metrics read gets only metric rows, which the engine
  selects exactly as from the metric batches alone, with and without a time range, a metric
  name and small pages, and a metric filter without `signals` drops the span and log batches;
  several signals at once and pages; a cursor bound to its signals; malformed `signals` refused
  `invalid`; a filter without `signals` keeps its pre-stage-2 cursor binding; a batch of an
  unknown signal (9) skipped by `signals: [1, 2, 3]` and failing a read that admits it, after
  eviction too, while the unfiltered form returns it as before.
  **Last run (2026-11-19): 85 passed, 0 failed (10 files); `tsc --noEmit` clean.**
- `test/registration.test.ts` (16, D61), each tied to a trace of the protocol model or a
  finding of `design/reviews/registration-before-writes.md`:
  - **spec test 1, shard half** (`R1_safety`): a new stream's appends are refused
    `registering`, nothing stored, while the ledger has only committed the registration; the
    retry is accepted once it is logged; the shard and the ledger are evicted between every
    step; a ledger rebuild that rolls a committed registration back is re-registered and still
    refused until logged; after the shard is accepted the ledger, emptied and rebuilt, still
    names the stream.
  - **review M-1**: with one tenant's ledger hanging (since 2026-12-09 until the test releases
    it, at the end; before, 3 s per call with the answers timed), 40 appends of that tenant are
    all refused and 40 appends of another tenant of the same shard, with 10 more of the first,
    are all answered while it hangs; one ledger call for the 50; nothing in flight, pending or
    stored. A sender hammering a new stream makes at most 1 + t / 250 ms calls in the t its 100
    appends take; concurrent reads after a loss and concurrent `ensureStream` calls share one call.
  - **review M-2, the shard's side**: the refusal is `backpressure` / `registering` with a
    `Retry-After` that says when a registration is usually done, then every 500–1000 ms (D111;
    until then 500–1000 ms from the first on), never one of the scopes of a full buffer or a rate.
  - **spec test 3, shard half** (`LIVE_R2`): after a storage loss a read naming the lost
    stream is answered with a fresh, newer stream that the ledger already has; concurrent reads
    get the same one; read from 0 it is empty; once logged it takes writes. A registration call
    lost with the instance is made again by the alarm, from storage.
  - **review m-1** (alert), **m-5** (at most `maxRegistrations` calls in flight), **m-7** (S5
    heals a stream holding nothing; one holding rows is never renumbered).
  - **skew and rollback**: a ledger of the release before D61 (frozen,
    `ledger/bench/prereg/`) answers without `logged` and is never taken as logged; the shard
    release before D61 (frozen, `bench/prereg/`) run on the same storage (schema 2 opened by
    code that knows 1), then the roll-forward: every stream accepts, a confirmed registration
    stays confirmed. Without a `LEDGER` binding the shard is lazy and answers as before.
- The integration traces (shard + ledger + flush + a reader following the coordinator's
  protocol) are in `flush/test/registration.test.ts`; the F16 and F15 traces with the janitor
  in `janitor/test/registration.test.ts`; the soak in `stack/test/soak.test.ts` runs the
  shards in mode `logged` (400 steps, seeds 20261118, 1, 7, 42: passed).

**Measured here** (local workerd, 2026-11-19, load average 2.6–3.4 on 4 cores;
`bench/results/registration.log`):

- **A new stream's first acknowledgement**, from the sender's first send, the ledger draining
  on its own (200 ms after a commit), 30 streams each: with the shard's `Retry-After`
  (500–1000 ms), **519–1007 ms, median 702** (one refusal each); with it rounded up to whole
  seconds, as edge writes the header, **1006–1013 ms** (one refusal each). Local R2 PUTs take
  milliseconds, so these are lower bounds for Cloudflare: the spec's **modelled** 0.5–1.5 s
  assumed a 180–494 ms segment PUT and a 0.5 s Retry-After; with edge's whole seconds the
  modelled figure is **1–2 s** (review m-9), each refusal one shard→ledger round trip that is
  **not measured from a shard** (15–47 ms Worker→ledger on Cloudflare, s4). **Measured on Cloudflare
  since** (S27, 2026-12-24, idle ledgers): 100 first writes to new streams of tenants that had no
  ledger yet, each told to come back after 2 s, were acknowledged 2.4 s after the first send (median;
  at most 2.6), one refusal each. A ledger under eight writers was not tried.
- **Appends per second of established streams**, this release in mode `logged` (streams
  confirmed) against the release before (frozen, `bench/prereg/`), same clients and batches,
  4 s, three runs each, every run storing exactly what it acknowledged: 1 client 748 / 771 /
  703 against 767 / 806 / 708; 16 clients 2,866 / 2,815 / 2,525 against 2,788 / 2,838 / 2,742;
  64 clients 3,452 / 2,977 / 3,035 against 3,427 / 3,025 / 3,027. No difference beyond the
  run-to-run spread (the path adds one boolean test per append). Nothing was tuned: no
  parameter of this release touches that path.

- `test/tail.test.ts` (8): a tail of 24 random batches written with the engine's own test
  encoder (`engine/wasm/test/vzb1.ts`), with duplicate `(series, ts)` and staleness markers,
  read back by the engine (WASM `select`), never by the shard's filter: for one series, a
  series lacking a label, two metrics in two minutes, a time range, no filter, and the four
  key ranges of a split, the pages hold exactly what the engine selects from the whole tail,
  and the same as from the tail flushed to Parquet by the engine (storage-location
  invariance, VERIFICATION.md I17; the key ranges partition the series); a batch kept whole
  is byte-identical; refusals (`page_limit`), the scan budget, a fixed `through`, cursors of
  other reads, versions, a discard between pages, eviction.

- `test/shard.test.ts` (isolation, sequencing, fences, R-10), `test/pool.test.ts` (routing,
  names), `test/trigger.test.ts` (the seal notification, its outbox, the marker; the
  message's golden), `test/series.test.ts` (the active-series window and limit),
  `test/groupcommit.test.ts` (group commit, early refusal, a random property: under random
  load, evictions and refusals every acknowledged append is stored exactly once and nothing
  refused is; R-11(a)), `test/review.test.ts` (R-6, ported from the reviewer; spec F12),
  `test/compat.test.ts` (versioned storage and formats, COMPATIBILITY §8).
- Older mutants of the isolation tests (tenant filter, tenant cap, discard fence, fair
  share) and of triggering and the limit: `stack/scripts/mutants.mjs` (`trigger`, `limit`).

**Counterfactual, measured in local workerd** (`bench/saturation.bench.test.ts`, results in
`bench/results/`): one shard under C clients, as built and with early refusal and group
commit, same clients and batches; before any rate is compared each run must have stored
exactly the batches it acknowledged, each once, and none it refused. At 64 clients: as built
133 acknowledged per second, median 372 ms; this shard 1,174 per second, median 37 ms. The
workerd numbers put clients, shard and SQLite on one thread; the tuning runs (window, limits)
are in `bench/results/tuning.log` and D37.

**Measured on Cloudflare** (`spikes/s3-ingest-throughput/`, 2026-11-19, three 10-second runs
per cell, 50-series requests, one shard): at 64 clients 864–1,056 acknowledged per second,
median 50–59 ms, 99th 129–148 ms, against 301–340, 157–178 ms and 446–493 ms for the
as-built shard the same day; at 200 clients refusals came back in 0–7 ms at the median and
acknowledged requests kept a 99th of 137–276 ms. Not checked there: that the stored
batches equal the acknowledged ones (the workerd counterfactual checks it).

**Tail reads, whole against filtered** (measured here, in local workerd,
`bench/tail.bench.test.ts`, 2026-11-19, three runs of five reads each at load average 8–11;
raw lines in `bench/results/tail.txt`). The tail: 100,000 series of one metric
(`http_requests_total{job, instance}`, 20 jobs) at 60 s for seven minutes, 22.4 MB in 23
stored batches of about 1 MB, all unsealed. "Before" is the read every caller makes today
(no options); "after" the read each query needs. Before any time was compared, the engine
selected the same samples, bit for bit, from what each read returned. Times are medians per
run, around the RPC calls, so they include building and passing the answer in one process.

| Read | Calls | Bytes returned | Series | Time (median, three runs) |
|---|---|---|---|---|
| before: the whole tail | 1 | 22,351,120 | 100,000 | 55–105 ms |
| one series, `rate(m{instance="10.0.164.66:9100"}[5m])` | 1 | 248 | 1 | 37–142 ms |
| selective, `sum(rate(m{job="job-7"}[5m]))` over the last 3 minutes | 1 | 715,616 | 5,000 | 30–74 ms |
| one split leaf of 8 (its key range) | 1 | 2,782,832 | 12,448 | 55–86 ms |
| no filter, paged (16 MiB pages) | 2 | 22,351,120 | 100,000 | 78–123 ms |

What it says: the bytes a query takes from a shard drop with its selectivity (90,000× for one
series, 31× for the selective query, 8× for a leaf of 8), so a query no longer pays for the
whole tail against `maxFetchBytes` (16 MiB), and no answer passes one RPC message (32 MiB).
Time does **not** drop here: the shard still reads every stored batch from SQLite and scans
its series table and rows, which costs about what passing the whole tail costs in one local
process (the first version decoded every label value as a string and took up to 273 ms for
one series; comparing bytes instead brought it to the table's range). On Cloudflare, where
the 22 MB would cross the network to the query Worker, the "before" read is modelled at
0.2–1 s more than here (training knowledge of Durable Object RPC bandwidth, not measured);
**experiment that settles it:** the same reads from a query Worker against a shard on
Cloudflare. Skipping whole batches by time or metric without scanning them needs per-batch
metadata at append (not built).

### Mutation checks

`node scripts/mutants.mjs` on a copy of `contracts/` and `shard/` in a scratch directory
(the script refuses to run in the git checkout); each mutant against the test files named in
the script. Run of 2026-11-19: **17 of 20 killed**, each by the test named in its line of the
run's output. Killed: early refusal without the in-flight limit, without `Retry-After`, never
releasing in-flight appends; a failed group answered `ok`; an append answered before its group
commits; a retry in the open group stored again; one transaction per append; R-6, R-10,
R-11(a); F12's incarnation and range checks; the name rule (shard and pool); the flush
message without `v`; no `sealed_at` migration; an unreadable series window starting empty.
**Survived, then addressed:** "the check reads the fingerprint first" (the test named "a
refused append reads nothing" never stored the batch it retried; it now does) and "the tenant
cap ignores bytes waiting in the group" (no test sent concurrent appends past the cap; one does
now, `groupcommit.test.ts` "the tenant cap counts what waits in the open group"). Both were
re-run on the final code and **killed** by those tests: 19 of 20 in all. **Survived, equivalent:** "R-12: fingerprint expiry names no
tenant": every tenant has the same fingerprint TTL, so deleting other tenants' expired rows
changes nothing observable; the rule (every statement names its tenant) is met by reading.

**Run of 2026-11-19, filtered and paged tail reads** (the 12 `tail:` mutants with the 20 above,
on a copy of `contracts/`, `shard/` and `engine/wasm/{js,test}`): of the 20, the same 19 killed
and R-12 survived (equivalent, above; R-10's pattern was updated for the new code). Of the tail
mutants, killed by `test/tail.test.ts`: the time range ignored; series keys compared as signed;
a label with another value, and a wanted label the series lacks, not excluding it; a page
passing its budget; a batch that does not fit an empty page dropped instead of refused; a cursor
not bound to its filter; a later page reading to the current end instead of the first page's
`through`; the scan budget ignored; the metric names ignored and a paged read not checking
the discard fence (both re-run after their first patterns proved wrong: one changed only an
initial value the loop overwrites, the other targeted a check that can never fire, because the
fence is checked against the read's watermark on every page first; that dead check was removed).
**Survived (1): "values copied as numbers"** (`getFloat64`/`setFloat64` instead of a byte
copy): V8 keeps a NaN's bits through that path, signalling NaNs included, so the test of the
staleness marker cannot tell; the byte copy is what BATCH.md asks for and is right by reading.
In all: **30 of 32 killed**, R-12 and this one surviving.

**Run of 2026-11-19, stage 2 of traces and logs** (a scratch copy of the tree; against
`test/signals.test.ts`): **"metrics tail reads returning span batches"** (the `signals` check
removed from `filterBatch`, so a read with `signals: [1]` keeps span and log batches) is
**killed** by "a metrics read (`signals: [1]`) gets only metric rows…" and by both derived-pool
tests ("a traces shard … like a metrics shard", "a logs shard …"). 1 of 1.

**Run of 2026-11-19, registration before writes (D61)**, on a copy of `contracts/`, `shard/`,
`ledger/`, `flush/`, `janitor/`, `compact/`, `publisher/` and `engine/wasm/` in a scratch
directory, each mutant against the registration tests of the components named (the shard's are
in `scripts/mutants.mjs` as `D61:`; the others in `ledger/` and `janitor/`'s scripts):

| Mutant | Killed by |
|---|---|
| acknowledge before logged: a committed registration taken as logged | shard spec test 1 (both); flush "spec R1" |
| acknowledge before logged: a new stream accepted unregistered | shard spec test 1; flush "spec R1", "spec F6(b)" |
| an append parks on the registration instead of being refused | shard M-1 (both) |
| 429 instead of a retryable scope (`tenant`) | shard spec test 1, M-2 |
| a read naming a lost stream does not start and register a fresh one (as before D61) | shard spec test 3; flush "spec R1", "spec F6(b)" |
| an answer without `logged` (an older ledger) taken as logged | shard skew |
| no single-flight | **survived** the first run (appends alone cannot see it: `kick` has its own guard); killed after adding "concurrent reads … share one ledger call" |
| no cap on registration calls in flight (m-5) | shard m-5 |
| S5 not healed (m-7) | shard m-7 |
| the alarm does not retry registrations | shard spec test 1 (both) |
| a new stream's registration not rebuilt from storage | shard spec test 1, spec test 3 |
| R-10's pattern, updated for the new code (a read of a lost stream answers an empty `ok`) | shard.test.ts |

**11 of 11 D61 mutants killed** (one after a test was added), plus R-10 re-checked. The
ledger's and the janitor's D61 mutants are listed in their READMEs.

**Run of 2026-11-19, review M-5 (the base-pool rule shared with edge and control)**, on a copy of
the tree in a scratch directory outside git whose unmutated suite passed 87 of 87, against
`test/pool.test.ts` (`node scripts/mutants.mjs "names:"`): **3 of 3 new mutants killed**, and
the two older `names:` mutants run again, killed. "A base pool ending in /logs is valid" (the
suffix check narrowed to `/traces`): killed by "a base pool is a valid pool name that does not
end in a derived pool's suffix" and "the dedicated pool of every tenant id is a valid base pool,
except for the ids traces and logs". "A base pool may contain `_`" (`POOL_NAME` dropped from the
rule): killed by the first. "`dedicatedPool` keeps `_`": killed by "treats a dedicated tenant as a
pool of its own" and the second. The same rule is mutated from control's suite (control README,
94–97 and 144–145) and from edge's: edge's three base-pool mutants, pointed at
`../shard/src/pool.ts` in the copy, were killed by edge's own tests (a pool outside `POOL_NAME`,
and a base pool ending in `/traces` or `/logs`, refused with 503).

**Run of 2026-11-19, time bounds of span and log batches (D72)**, on a copy of `contracts/`,
`shard/`, `ledger/{src,bench}` and `engine/wasm/{js,test}` in the session's scratch directory
(outside git) whose unmutated suite passed 98 of 98; `node scripts/mutants.mjs "D72:"`, each
against `test/bounds.test.ts` (the migration's against `test/compat.test.ts`): **13 of 13
killed**.

| Mutant | Killed by (`bounds.test.ts` unless named) |
|---|---|
| hull lower edge off by one (`max_ts > minTs`) | "returns exactly the batches whose bounds overlap the hull…"; "traces (D62): every span that starts inside a nanosecond bound…" |
| hull upper edge off by one (`min_ts < maxTs`) | the same two |
| recorded min one ms late | "a span or log batch's row holds the floor in ms…"; "random batches…: the walk agrees with the flush" |
| recorded max one ms early | the same two |
| recorded bounds rounded up, not floored | the same two |
| old rows (no bounds) dropped instead of kept (`min_ts IS NULL OR …` removed) | "a batch the walk cannot follow is stored without bounds…"; "returns exactly the batches…" |
| the signal filter ignored (`signals` check removed from `filterBatch`) | "signals still choose batches when the read has a hull…" |
| span bounds read from `end`, not `start` | "a span or log batch's row holds the floor…"; "a batch the walk cannot follow…" |
| log bounds read from `observed_ts`, not `ts` | "a span or log batch's row holds the floor…"; "random batches…" |
| a type-5 resource attribute not walked | the same two |
| a batch the walk cannot follow refuses the append (throws) | "a batch the walk cannot follow is stored without bounds, and accepted…" |
| bounds computed but not stored (nothing skipped) | "a span or log batch's row holds the floor…"; "returns exactly the batches…" |
| migration 3 adds no column | `compat.test.ts` "a fresh shard records shard.Shard at the latest version…", "adopts dc2a1c3 storage…" |

Run again on the same copy because their code moved: the twelve `tail:` mutants (11 killed; "values
copied as numbers" survives, as before, equivalent: above), "group commit: an append is answered
before its group commits" (its pattern re-anchored to the new `Pending` field; killed) and the three
`versions:` mutants (killed). The other mutants of the script were not re-run for this change.

**Run of 2026-11-26, the review of D72** (`design/reviews/d72-shard-bounds.md`), on a copy of
`contracts/`, `ledger/`, `edge/src/` and `engine/wasm/{js,test}` at `e90eee1` and this `shard/`, in
the session's scratch directory (outside git), whose unmutated suite passed 109 of 109;
`node scripts/mutants.mjs "D72"`, each against `test/bounds.test.ts` and, where named,
`test/bounds.edge.test.ts` or `test/compat.test.ts`. The thirteen D72 mutants above, three of them
re-anchored to the new SQL (both hull edges and "old rows dropped": now `t.max_ts <= ?`,
`t.min_ts >= ?`, and `b.min_ts IS NOT NULL` added to `TIMED_TAIL_SQL`): **13 of 13 killed**. The
review's: **13 of 13 killed**, one after a test was added.

| Mutant | Killed by (`bounds.test.ts` unless named) |
|---|---|
| M-1: migration 3 creates no index `batch_time` | `compat.test.ts` golden; every ranged read ("a batch the walk cannot follow…", others: `no such index`) |
| M-1: the index not partial (metric appends write an entry) | `compat.test.ts` golden; "the decision is made from the partial index…" |
| M-1: the skip decided from the row, as first built | "the decision is made from the partial index…" (the plan) |
| M-1: `payload IS NOT NULL` in the timed WHERE | the same (its WHERE) |
| M-1: no per-call batch window | "one call considers at most tailScanMaxBatches batches…" |
| M-1: a call ending at its window does not continue the read | the same |
| m-1: flags and reserved not checked | "a batch of a layout the walk does not know…"; `bounds.edge.test.ts` R2 (both) |
| m-1: reserved not checked (flags only) | the same |
| m-1: padding before the `entry` column not checked | "a batch of a layout the walk does not know…" |
| m-1: padding after the `entry` column not checked | the same |
| m-1: a batch with rows and no entry walked | **survived** the first run (the test's only such batch was also caught by the padding check); killed after adding one whose other bytes are all zero |
| n-1: `page_limit` always says `last` | "page_limit says whether its batch is the last…" |
| n-1: a look that stops before `through` says `last` | the same |

The twelve `tail:` mutants (one re-anchored to the new `page_limit`) and the three `versions:`
ones, run again on the same copy because `tailPage` and migration 3 changed: 11 of 12 and 3 of 3
killed; "values copied as numbers" survives, equivalent, as before. The other mutants of the
script were not re-run for this change (no code they target moved).

**Run of 2026-11-26, the re-check of D72** (`design/reviews/d72-shard-bounds-r2.md`), on a copy of
`contracts/`, `ledger/`, `edge/src/`, `engine/wasm/{js,test}` and this `shard/` in the session's
scratch directory (outside git; the shared tree was never mutated), whose unmutated suite passed
120 of 120 and whose sources equalled the tree's before and after. `node scripts/mutants.mjs`, the
whole script, on the final code: **87 mutants, 84 killed, 3 survived, all three equivalent** (R-12
and "values copied as numbers", as in every run above, and one of the new ones, below). Of those:
the 26 D72 mutants of the two runs above, **26 of 26 killed** again, by the same tests; the
re-check's 16 new ones, each against `test/bounds.recheck.test.ts` (four with
`test/bounds.test.ts` as well), **15 of 16 killed, 1 survived (equivalent)**:

| Mutant | Killed by (`bounds.recheck.test.ts` unless named) |
|---|---|
| r2-m-1: the skip's subquery does not name the tenant (one tenant's batch hides another's rows; survived the 109 tests before) | "two tenants with the same sequence numbers and opposite times…"; "the same for log batches…" |
| r2-m-1: the ranged read does not name the tenant (survived the shard's 109 tests before) | the same two |
| r2-m-1: the look for `last` does not name the tenant in its outer WHERE | **survived, equivalent** (run against the whole suite): the subquery names the tenant and decides every row the outer WHERE would add, because a stream's sequence numbers are contiguous up to `through`, so the tenant has a batch of its own at each one looked at. Right by reading; listed so that it is reported |
| r2-m-2: a metrics-only ranged read runs the timed statement again (`byBounds = timed`) | "a metrics-only ranged read reads the rows it read before D72 (one per batch), not two…"; "skips nothing: every batch above the watermark is examined…" (also "does not need the index…") |
| r2-m-2: an unranged read runs the timed statement | "a span or log read with a time range reads 2 rows per batch it skips…" (the statement and the rows read without a range); "does not need the index batch_time…" |
| r2-m-2: no read skips by bounds (`byBounds = false`) | `bounds.test.ts` "returns exactly the batches whose bounds overlap the hull…", "logs: the same, by `ts`…" |
| r2-m-2: a log read does not skip by bounds | `bounds.test.ts` "logs: the same, by `ts`…", "signals still choose batches when the read has a hull…" |
| r2-m-2: a span read does not skip by bounds | `bounds.test.ts` "returns exactly the batches…", "signals still choose batches…" |
| r2-m-2: a read without `signals` does not skip by bounds | `bounds.test.ts` "signals still choose batches…"; "two tenants with the same sequence numbers…" |
| r2-m-3: `configure` stores whatever it is given | "tailScanMaxBatches that is not a positive integer… is refused and changes nothing…"; "the sibling limits…" |
| r2-m-3: a field given as `undefined` is skipped by the check and stored | the same two |
| r2-m-3: a stored value that breaks its rule is used | "a stored configuration with a value that breaks its rule… is read with the default in its place…" |
| r2-m-3: `tailScanMaxBatches` may be 0 | "tailScanMaxBatches that is not a positive integer…"; "the sibling limits…" |
| r2-m-3: a non-integer or an infinite number passes | the same two |
| r2-m-3: a negative number passes | the same two |

Not mutated: the look for `last` in a read that admits only metric batches (`lastKept`'s
`!f.byBounds`). Looking in the index there too would change no answer in a stream of one signal,
and in a mixed stream both answers are allowed ("Contract issues" 2), so no test pins it.

### Reservations (D77, 2026-11-28)

Measured here (local workerd, the Workers test runtime). `npx tsc --noEmit` clean.

- `npx vitest run --maxWorkers=2 test/reserve.test.ts`: 10 passed.
- **The whole suite**: 130 passed on a copy of this tree outside the git worktree (the engine's
  WASM built from the same `engine/` tree, sha256 `df0ed811…`), and 120 of 120 on the same copy of
  the release before (375e9ba). **In the git worktree itself 15 tests that load the engine's WASM
  (`bounds`, `bounds.edge`, `signals`, `tail`) failed with `engine: module ABI 2, binding expects 4`**
  although the `viz_engine.wasm` there is the same file and answers ABI 4 when instantiated directly:
  the test runtime loaded a module from somewhere other than the tree (it did so even before the file
  was copied in). Not caused by this change (none of those tests touch reservations, and they pass
  outside the worktree); not explained either.
- **Rows written** (`spikes/s15-ingest-atomic/rows.test.ts`, both span shards of a tenant, every
  `sql.exec`'s `rowsWritten` summed): one realistic 8,200-span request accepted, **24 rows before and
  24 after**; its retry, 0 and 0; the same shape refused with one shard full, **10 rows before (the
  half that was stored) and 0 after**. A grant writes no row.
- **Mutants** (`scripts/mutants.mjs`, "reserve (D77)", applied to a copy in the scratch area; each
  must fail `test/reserve.test.ts`). First run: 10 of 12 killed; **S2 (grants not counted in the
  shard budget) and S10 (a granted append refused for load) survived**: the fair-share test passed
  without the grant (the tenant was over its share anyway), and a granted append's own bytes leave
  the grant before the load check, so the bound held by construction. Two cases were added (a tenant
  under the budget without the grant and over it with it; limits lowered after the grant), and the
  second run killed all 12:

| Mutant | Killed by |
|---|---|
| S1 grants not counted in the tenant's room | a grant holds room against the tenant cap |
| S2 grants not counted in the shard budget | counts grants in the shard-wide budget (after the added case) |
| S3 a token admits another tenant | release gives the room back; a token of another tenant… |
| S4 a token admits another batch | the same test |
| S5 a token admits more bytes than granted | the same test |
| S6 grants never expire | a grant expires after `reservationTtlMs` |
| S7 a probe (`hold: false`) holds | `hold: false` answers without holding anything |
| S8 duplicates need room at reserve | batches the stream holds or has waiting need no room |
| S9 grants not counted in the in-flight limit | a granted append is not refused for load; the grant counts in the in-flight limit |
| S10 a granted append refused for load | the same test (after the added case) |
| S11 release ignored | release gives the room back |
| S12 room never checked for an append without a grant | a grant holds room against the tenant cap |

### The review of D77 (2026-11-28)

Measured here (local workerd); vitest with `--no-cache` and `--fsModuleCachePath` of the tree's own
(`--no-cache` alone loaded an ABI-2 `viz_engine.wasm` from vitest's shared module cache and failed the
15 engine tests: review m-6). `npx tsc --noEmit` clean; the whole suite **138 passed of 138** (14 files; 130 before);
`test/reserve.test.ts` 18 (8 added, and the in-flight test now uses `maxInFlight: 1`, since a grant
of two batches is one append). Every added test failed on a copy of 01e2770 (9 failed there in all).

**Mutants** (`scripts/mutants.mjs 'reserve (D77'`, on a copy, against `test/reserve.test.ts`): S9 and
S10 re-anchored to the new load check; S13–S21 added for the fixes; three older early-refusal patterns
that no longer applied re-anchored (all three killed by `groupcommit`). First run: **20 of 21 killed;
S19 (the fair share checked against the whole request instead of its first batch) survived**: the m-1
test's tenants held nothing, so the held-nothing rule admitted them either way. A case was added (a
tenant holding 300 whose first batch fits its share and whole request does not), and the rerun
killed it. `node scripts/mutants.mjs --check`: all 108 patterns apply.

| Mutant | Killed by |
|---|---|
| S13 a grant loads its sum of bytes, not its largest batch (M-1) | M-1: a grant counts against the in-flight limits as one append of its largest batch… |
| S14 a grant counts every batch against `maxInFlight` (M-1) | the same; a granted append is not refused for load… |
| S15 a refusal under a grant keeps the rest of it (M-2) | M-2: a refusal under a grant drops what is left of it at once… |
| S16 a throw under a grant keeps the rest of it (M-2) | M-2: an append under a grant that throws… |
| S17 a grant expires from `reserve`, not from its last use (m-3) | m-3: a grant lives reservationTtlMs from its last use… |
| S18 a tenant holding nothing is held to its share at `reserve` (m-1) | m-1: a request larger than its fair share is admitted… |
| S19 the fair share checked against the whole request (m-1) | the same (after the added case) |
| S20 a tenant holding only a grant is not a sharer (m-2) | m-2: a tenant that holds only a grant is counted among the sharers… |
| S21 a probe of an unknown tenant creates its stream (n-1) | n-1: a probe (hold: false) of a tenant the shard does not know… |

## Not implemented yet

- **Reservations (D77) are memory only**: lost with the instance; `reserve` does not meter active
  series ("Reservations: room for a request before it appends").

- **Rows read are not measured on Cloudflare** (re-check of D72, r2-m-2): the counts above are
  local workerd's `rowsRead`. Whether Cloudflare counts an index lookup that finds no entry, and
  what a span or log read with a time range is billed, needs the experiment named there.
- **A read that admits only metric batches consults no bounds at all**, `page_limit`'s `last`
  included: in a stream that mixes signals (edge writes none) it says `last` only for the tail's
  last batch, where BATCH.md's wording would allow `true` earlier ("Contract issues" 2).
- **Configuration is checked field by field only** (r2-m-3): no rule ties fields together
  (`registerBackoffMs` may exceed `registerBackoffMaxMs`, `sealBytes` may exceed `tenantMaxBytes`),
  and there is no upper bound below 2^53. `configure` has no caller outside tests.

- **Filtering rows inside span and log batches**: a batch the range keeps is returned whole, with
  any rows it holds outside the range (the reader selects rows). Batches whose spans spread over
  hours (late senders, long spans) are kept whole for any range they touch.
- **Bounds of stored rows**: nothing is backfilled; rows from before schema 3, and rows the release
  before writes after a rollback, are read by every range until they leave the tail.

- **Skipping metric batches without scanning them.** A filtered metrics read decodes the series
  table of every batch above the watermark. The same columns could hold a metric batch's time
  bounds (its `ts` column is found from the end of the batch) and let a read skip batches outside
  the range; not done (D72 (g): D48 measured that metric batches span most of a tail's times).
  Metric names per batch are not recorded either.
- **Key ranges of a split that leaves labels out** (`sum without (…)`): the split key is then a
  hash of the other labels, not `series_id`; a filtered read cannot select it, and the
  coordinator keeps cutting such tails itself (`engine.splitTails`).
- **Regular-expression matchers** in the filter: only exact values, so a filter is a superset
  of what a query with `=~` selects (the engine still applies the query's matchers).

- **Map-epoch handover**: draining shards and moving fingerprints on a map change.
- **The default mode is still `lazy`** ("Rollout"): a deployment that does not set
  `SHARD_REGISTRATION` keeps F6(b) possible for appends. viz's own configurations all set it (D111).
  What is on in every mode: reads and the janitor register a lost stream's fresh incarnation (spec
  F6 liveness, F16).
- **A forgotten registration is not re-registered** (review m-2). `stream.registered` is kept
  for ever; it can be wrong only if the ledger forgets a LOGGED registration, which the
  protocol never does: only a lost or replaced log (a tenant deleted and created again under
  the same id, a point-in-time restore of the ledger, a log looked for under another cell).
  None is built. Re-registering the same incarnation would not recover (the ledger would
  start it at 0 against the shard's recorded prefix: `not_contiguous` for ever), and starting a
  fresh incarnation drops the stream's unrecorded rows, a declared loss (`LedgerChange.lost`) for an
  operator to decide. Out of scope, stated in DESIGN §4.3; the code before D61 is stuck the same way.
- **Streams are never retired** (review m-3). A read naming a lost stream, and the janitor,
  create a stream row and a ledger registration; nothing drops a stream. After a pool is
  retired the first query of each tenant that wrote there creates a stream in the retired
  shard, and every query wakes it. Not built because pool retirement and tenant deletion are
  not built; the fix is a stream-retirement change in the ledger (a new `LedgerChange` kind:
  a log format change, readers first, two releases), after which the read path no longer
  creates anything for a stream the ledger has dropped, and deletion must fence both paths.
- **Registration ahead of senders is control's** (review m-4, done by D111): a new tenant's streams and
  those of a changed pool map. Nobody registers ahead for a tenant created before D111 that writes to a
  slot it never used, for a change of the deployment's `DEFAULT_POOL`, or for a shard that lost its
  storage: the first write there is refused for about two seconds, or for a few more when hundreds of
  tenants come at once (1,000 within three seconds here, 300 within 5.4 and 6.1 s on Cloudflare; "Tests",
  D111 of 2026-12-31).
- **Long-poll** (the review's suggestion that the ledger answer once logged): not done. The
  shard asks a few times, 250 ms apart, for a stream nobody registered ahead, and the sender's
  `Retry-After` dominates its first acknowledgement.
- **CPU fairness.** Byte budgets and the in-flight limit are per shard; a tenant sending many
  tiny requests still shares the object's single thread with its neighbours. Not measured.
- **Tuning on Cloudflare.** The in-flight limit (64), pending bytes (16 MB) and group window
  (end of event) were chosen in workerd and confirmed, not tuned, on Cloudflare.

## Known risks

- **Span and log bounds are only as good as the walk** (D72). The shard derives them from the
  bytes every reader decodes, and a batch it does not accept gets none (kept by every range). It
  accepts only the layout BATCH.md defines up to the time column, with flags and reserved zero; a
  later revision that changes that layout WITHOUT signalling it in the header would get wrong
  bounds and skipped rows (BATCH.md requires the signal, or the shard updated first; the reader
  list in COMPATIBILITY §3.3 does not name the shard yet: "Contract issues" 1). Tested
  against the engine's flush on 150 random batches of the engine's test encoder and 284 of edge's.
  The walk does not check label or attribute contents (empty names, UTF-8): a batch edge never
  builds can get bounds from a layout the strict decoder refuses, which then refuses it at flush.
- **Rows written, rows read and SQLite's reads are measured in local workerd only.** On Cloudflare
  neither the extra index row per span or log append, nor the rows a ranged span or log read is
  billed (2 to 3 per batch considered here, against 1 before D72), nor the bytes read to skip are
  measured (experiment: appends and reads against a deployed shard, rows written and read from the
  analytics API).
- **A span or log read with a time range fails if the index `batch_time` is missing** (it throws:
  `INDEXED BY` never falls back to the rows). Migration 3 creates it; storage at version 3 without
  it does not exist by the repository's records (the first build of migration 3 never shipped).
  Metrics reads no longer depend on it (re-check of D72, r2-m-2).
- **`configure` now throws where it used to store** (r2-m-3): a caller that passes an unknown
  field, or a field as `undefined`, is refused whole. No component calls `configure`; the tests of
  query, stack, edge, flush and janitor that do were run and pass. A stored value the check would
  refuse is read as the default without a log line.
- **A tail of many tiny span or log batches is decided about 1 ms per 2,000 batches slower** than
  as first built (the index lookup per batch), while reading a third of the bytes; bounded per call
  by `tailScanMaxBatches` (about 21 ms at most, modelled).

- **A filtered read costs the shard CPU in proportion to its whole tail** (above; for a span or
  log read with a time range, the batches it keeps, D72, plus the index entries of those it skips), once per query per shard, on the object
  that acknowledges appends. 22 MB took 30–140 ms here. A tenant
  with many concurrent queries over a large tail adds that much to its shard's thread each.

- **A sealing group's acknowledgement waits for the queue send**, and once per marker
  period for a KV write (`deliver` runs before the answers go out). Neither is R2; the S3
  re-run includes them. Moving them behind the acknowledgement is a small change if they
  measure slow.
- **The early refusal limit is per object, not per tenant**: a tenant flooding a shared
  shard gets other tenants refused as `overload` too (byte budgets stay per tenant).
- **A ledger that cannot log refuses its tenant's new streams without bound** (D61, mode
  `logged`): a new tenant cannot write, a shard that lost its storage takes nothing for that
  tenant, a map change stops the moved keys. Fails closed and retryable, reported (the alert
  after 60 s; `logStatus().registrationsPending`), and after R2 recovers the drain's backoff
  (up to 60 s) is added. Existing streams keep accepting, as before.
- **Calls into one Durable Object share its six outbound connections** (measured on Cloudflare,
  `spikes/s34-object-calls/`; review m-5). A shard uses them for the seal notification (one queue send) and
  the marker (one KV write) only: its calls to ledgers take none.
- **The registration's round trip from a pooled shard to a ledger elsewhere is not
  measured**: a pooled shard serves tenants whose ledgers may be on another continent.
- **Every append asks SQLite two or three questions about each stream of the shard that ever held a
  batch** (`arm`, after every group commit; the alarm and `pendingTenants` too): about 13 µs a stream
  here, so 7 ms an append in a shard with 500 such tenants (measured before D111's exemption for
  streams that hold nothing, which cost the same: `bench/results/manystreams.txt`). A shared pool with
  hundreds of tenants that write feels it. The fix would be to keep each stream's next deadline in
  memory; not built.

## Contract issues

Texts in `contracts/` that this component may not edit (AGENTS.md, "Contracts first"). Each is
the exact text proposed; none changes what the shard does.

**Both were applied on 2026-11-26**, in a contracts commit of their own before this change's commit
("contracts: the shard is a reader of the span and log batch layout; last for metric-only reads").
They are kept here as the record of what was asked.

1. **`contracts/COMPATIBILITY.md` §3.3 does not name the shard as a reader of the span and log
   batch layout** (review of D72, m-1; re-check r2-n-1; still open). `BATCH.md` ("The one layout a
   shard reads") carries the rule and points at §3.3, whose list of readers has no line for it.
   Add, after the sentence "A new R2 or KV format: every reader (publisher, ledger rebuild, query,
   janitor, edge) before the writer.":

   > A change to the `VZB1` layout of spans (signal 2) or log records (signal 3) up to the
   > `start` or `ts` column: every reader of that layout before the writer (edge), and since D72
   > the shard is one of them, with the engine in flush and in query: at append it walks the entry
   > table by its length fields and reads that column (`batchTimeBounds`). The one exception is a
   > change that signals itself in the header (a new magic, a new signal number, or a non-zero
   > `flags` or `reserved` byte): a shard of this release records no bounds for such a batch and
   > keeps it by every time range, so it needs no shard release first (`BATCH.md`, "The one layout
   > a shard reads, and how a later one must say so").

2. **`contracts/BATCH.md`, "Pages": `last` for a read that admits only metric batches** (new with
   the re-check's r2-m-2). The text says `last` is "`true` when no batch after it, up to
   `through`, can hold a row the read keeps by its time bounds". A read that admits neither spans
   nor logs no longer consults bounds, so the shard answers `last: true` for such a read only when
   the batch is the tail's last (`seq = through`). In a stream that holds one signal, which is
   every stream edge writes ("Streams per signal"), the two rules give the same answer (no metric
   batch has bounds); they differ only in a stream mixing signals, where the shard now says
   `false` ("one may") for a metric batch followed only by span or log batches outside the range.
   `false` never overstates: a reader treats it as "at least this many bytes". Add after the
   sentence that ends "`false` when one may.":

   > A read that admits only metric batches (`signals` without 2 and 3) consults no bounds: it
   > examines every batch above its watermark, as before D72, and its `page_limit` says `last`
   > only for the tail's last batch.

## Needed changes elsewhere

### The re-check of D72 (2026-11-26)

Not edited here (only `shard/` is this change's); the exact text for each owner. **Items 1 to 3 were
applied on 2026-11-26** (`design/DECISIONS.md` D72 and `design/REVIEW.md`); item 4 is true of the
page on main since pull request #9's design commit.

1. **`design/DECISIONS.md`, D72, "Cost of it", its sentence on `last`** (r2-n-1). It reads
   "`last` on `page_limit` is used only once query reads it (`shard/README.md`, "Needed changes
   elsewhere")." Query reads it. Replace with:

   > `last` on `page_limit` is read by query (`query/src/tail.ts` `readPages`, which sets
   > `overLast` from it; `query/src/coordinator.ts` keeps it), so a 422 for a tail whose later
   > batches are all skipped gives the exact size (`query/test/review-r2.test.ts`, "n-1").

2. **`design/DECISIONS.md`, D72, "Cost of it": rows read** (r2-m-2; the lead's decision to keep
   metrics reads on the statement from before D72 belongs in the entry). Add after the sentence
   that ends "rows written read from the analytics API).":

   > Rows read are billed too. Deciding from the index costs a ranged read 2 rows per batch it
   > skips and 3 per batch it keeps, where a read before D72 read 1 per batch (the cursor's
   > `rowsRead` in local workerd, `shard/test/bounds.recheck.test.ts`: 400 and 599 rows for 200
   > span batches skipped and kept, against 200; Cloudflare's count and bill are not measured). So
   > only a read that can skip something pays it: a read with a time range that admits spans or
   > logs. A read that admits only metric batches, which every metrics query sends, runs the
   > statement from before D72 and reads 1 row per batch as before (re-check r2-m-2; as first
   > reviewed every ranged read ran the index statement, which doubled the rows read of every
   > metrics query: 400 against 200). Modelled at the list price of $0.001 per million rows read
   > past 25 billion a month: $1 to $2 per billion span or log batches considered by ranged reads.

   in "Would change if", add: "rows read show in the bill (then (c2), the full covering index,
   which `shard/bench/results/skipread.txt` measured at 1 row read per batch, at the price of a
   row written on every append);". And in "Decision", replace "A filtered tail read with
   `minTs`/`maxTs` skips, in its SQL, a batch whose bounds lie wholly outside them" with:

   > A filtered tail read with `minTs`/`maxTs` that admits span or log batches (no `signals`, or
   > 2 or 3 listed) skips, in its SQL, a batch whose bounds lie wholly outside them

   and add after "A batch with NULL bounds has no entry and is always kept.": "A read that admits
   only metric batches runs the statement from before D72 and consults no bounds (re-check
   r2-m-2)."
3. **`design/REVIEW.md`, the row of `reviews/d72-shard-bounds-r2.md`**: its last cell says "Fix in
   progress in `shard/`". When this change is committed, replace that sentence with: "Fixed in
   `shard/`: r2-m-1 the reviewer's two-tenant test adopted, both mutants killed by it (the third,
   in the look for `last`, is equivalent); r2-m-2 a metrics-only ranged read runs the statement
   from before D72 (200 rows read for 200 batches, as the release before D72; a span or log read
   with a range 2 to 3 per batch, measured in local workerd, not on Cloudflare); r2-m-3 `configure`
   refuses a value that breaks its field's rule and a stored one reads as the default; r2-n-1 and
   r2-n-2 corrected in `shard/README.md` (the D72 sentence and the COMPATIBILITY §3.3 line are
   proposed there, not applied)".
4. **`design/artifact/viz-design.html`, the "Paged tail reads" row** says "The query service does
   not read it that way yet; that change is in progress". Query reads the tail in pages
   (`readPages`) and sends each span or log read's time range (D72); the row's owner should say
   so, or say what remains.

### Time bounds of span and log batches (D72; review m-3, and the review of D72)

1. **`query/`: done by its owner** (not edited here). `readSignalTail` sends each read's
   nanosecond bound as the shard's time range (`msRange`); the review's query-side findings (m-2,
   de-duplicate after the window; m-3, an empty range reads no tail) are that builder's. The
   proposal that stood here (2026-11-19) is in this file's history.
2. **`query/`: reads `last` from `page_limit`: done by its owner** (review of D72, n-1; found done
   by the re-check at `afd0deb`: `query/src/tail.ts` `readPages`, `query/src/coordinator.ts`, and
   the test "n-1" in `query/test/review-r2.test.ts`). The proposal that stood here is in this
   file's history.
3. **`contracts/COMPATIBILITY.md` §3.3**: still open; the exact line is "Contract issues" 1.

### Registration before writes (D61)

1. **Done (edge/README.md, "Registration before writes").** **`edge/`: answer `registering` with 503, never 429** (review M-2; must ship in release A,
   before anything sets `SHARD_REGISTRATION`). In `edge/src/route.ts`, where the per-shard
   results are folded (the loop over `results` that reads `scope === 'overload'`):

   ```ts
   // An overloaded shard, or a stream whose registration is not yet logged (D61), is a 5xx:
   // Remote Write senders MUST retry 5xx and MAY drop 429. A full buffer stays 429.
   if ((r as { scope: string }).scope === 'overload' || (r as { scope: string }).scope === 'registering') overloadMs = Math.max(overloadMs, r.retryAfterMs, 1)
   else retryAfterMs = Math.max(retryAfterMs, r.retryAfterMs, 1)
   ```

   and do NOT call `noteOverload` for `registering` (it is one stream, not the shard: the
   early refusal of the tenant's next request must stay keyed to overload). The answer is then
   `edge/src/index.ts`'s 503 with `Retry-After` (whole seconds, `retryAfter`), and the ruler's
   entrypoint (`edge/src/recorded.ts`) refuses it as `overloaded` (retryable). A message of its
   own ("ingest stream is being registered; retry the whole request") is better than
   "overloaded" if the outcome gets its own status. **Test** (`edge/test/overload.test.ts`):

   ```ts
   it('a stream being registered (D61) is 503 with Retry-After, never 429; nothing is stored; the retry once registered is stored once', async () => {
     const t = await tenant()
     const proto = Shard.prototype as unknown as { append: Shard['append'] }
     const real = proto.append
     let refuse = true
     proto.append = async function (this: Shard, req) { return refuse ? { status: 'backpressure', scope: 'registering', retryAfterMs: 700 } : real.call(this, req) }
     try {
       for (const res of [await postWrite(t.key, series(3)), await postOtlp(t.key, otlp(), 'application/x-protobuf')]) {
         expect(res.status).toBe(503)
         expect(res.headers.get('Retry-After')).toBe('1')
       }
       expect((await tailOfSlot(t.map, 0, t.tenant)).batches).toEqual([])
       refuse = false
       clearCaches()
       expect((await postWrite(t.key, series(3))).status).toBe(204)
       expect((await postWrite(t.key, series(3))).status).toBe(204) // a retry: stored once
       expect((await tailOfSlot(t.map, 0, t.tenant)).batches).toHaveLength(1)
     } finally {
       proto.append = real
     }
   })
   ```

   (in the file's `describe('an overloaded shard', …)`, whose `tenant()`, `series()` and
   `otlp()` it uses). Mutant: map `registering` like `tenant` (429): the test fails on the
   status. A Remote Write request split over two shards of which one refuses `registering`
   is refused whole (503) after the other stored its batch; the sender's retry is deduplicated
   by fingerprint, as for any partial refusal (contracts/BATCH.md).
2. **`query/`: no code change for R2.** The coordinator as built already learns a newer
   incarnation from `incarnation_mismatch`, re-plans, and reads a learned stream from 0; it
   answers a shard that names a LOWER incarnation as "behind the ledger" (503), which a fresh
   stream never is (it is started above the incarnation the read names). **Tests to add** in
   `query/test/fence.test.ts`, against the real coordinator (the same traces run in
   `flush/test/registration.test.ts` against a reader that follows `readTail`):
   - *spec F6(b)*: shard configured `{ registration: 'logged' }`; ingest (retry the request
     until 204); seal; `hooks.afterPlan` on the first attempt: flush the tenant until logged
     (`flushAll` and the ledger's `drain()`), then `deleteAll` and evict the shard; expect the
     exact answer, `Plan-Attempts` 2. Mutant: shard in mode `lazy`: the answer lacks the rows.
   - *spec F6 liveness*: ingest (registered, logged), do not flush, `deleteAll` and evict the
     shard; the query answers 200 (without those rows: the declared loss) with `Plan-Attempts`
     2, and the next query 1. Mutant: the shard's read path answering `incarnation_mismatch(0)`
     (as before D61): 503 after 4 attempts.
   The existing test "a shard whose stream was recreated … a shard behind the ledger is 503"
   is unchanged by D61 (it rewrites an existing stream's incarnation in memory; the read path
   creates a stream only when the shard holds none).
   **Done**: `query/test/fence.test.ts`, "registration before writes (D61)", with the shards in the
   mode production runs, by the Worker's var; the two mutants are the last two of
   `query/tools/mutants.mjs` (query/README.md, "Mutation check").
3. **Release B: done (D111)**, `stack/wrangler.jsonc` `vars`. The floor is a rule in
   `deploy/workers.json` (deploy/README.md, "Rollback floors", the third rule), and the release
   record names it.
4. **Tenant creation and pool maps** (review m-4): **done (D111)**. control asks viz-ingest's
   entrypoint `TenantStreams` (contracts/ingest.ts, `edge/src/streams.ts`), which calls
   `ensureStream(tenant)` on every slot of the tenant, in the metrics pool and both signal pools,
   until each answers `registered: true` or four seconds have passed. Differing from what stood
   here: the map is published also when they are not all registered by then (one 503 for a sender is
   less than a map change that cannot be made while a ledger is down), and control asks again later.

### Filtered and paged tail reads (D48)

**`query/`** (the coordinator and the leaves; not edited here). What makes a query read only
the tail it needs, and split leaves fetch only their key range:

1. **Coordinator, `readTail`** (`query/src/coordinator.ts`). Call
   `stub.tailRead(c.tenant, incarnation, above, opts)` with `opts` from the query's selectors
   (`engine.selectors(...)` / the plan's `FetchRange`s): `minTs`/`maxTs` the hull of every
   selector's range including lookback; `metrics` the `__name__` equality values if EVERY
   selector has one (else none); `labels` only the equality matchers that ALL selectors share
   (a value `""` means absent); `maxBytes` the fetch budget still left, at most
   `TAIL_PAGE_MAX_BYTES`; then follow `r.page.next` as `cursor` until null, concatenating
   `batches` in order and counting their bytes against `maxFetchBytes` as they arrive
   (refuse with `max_fetch_bytes` as soon as it is passed). Keep the handling of
   `stale_watermark` and `incarnation_mismatch` exactly as now: they can come on any page, and
   either means re-plan from the ledger (the pages read so far are dropped). New statuses:
   `page_limit` is `max_fetch_bytes` (a single kept batch is larger than the budget left);
   `invalid` and `unsupported_version` are a retryable `unavailable`, like any status it does
   not know. **Release skew** (COMPATIBILITY.md §3.3, callee first): an `ok` WITHOUT `page`
   comes from a shard that predates this; its batches are the whole tail, unfiltered and
   unpaged, and the coordinator uses them as it does today (the engine applies the matchers and
   ranges anyway; for a split, `engine.splitTails` still cuts them). Do not rely on `page`
   until every `viz-ingest` version running sends it. **An answer without `page` in the middle
   of a paged read** (a rollback or a gradual deployment between two pages; review of D47, D48
   and D55, P-9): it is still the whole tail. A reader either drops the pages already read and
   uses that answer alone, or refuses retryably and plans again (query does the second, D54);
   never a mix. Appending it would count every row twice against `maxFetchBytes` and the
   sample budgets. **A new filter field**: the same review asked that one come with `v` 2,
   because a `v` 1 shard ignores fields it does not know (COMPATIBILITY.md §3.2) and still
   answers with `page`, a superset that looks filtered. The two fields added since, `signals`
   (D63) and the time range that skips span and log batches (D72), stayed in `v` 1
   (`TAIL_READ_VERSION`) and are made safe at the caller instead: they are sent only to the
   signal's own shards, every batch that comes back is checked by its header, and the engine
   selects the same rows whether or not the shard skipped any (D62, 4.). A field whose
   superset a caller could not tell from a filtered answer still needs `v` 2.
2. **Split leaves** (`query/src/leaf.ts`, `runSplit`). When the split key has no `without`
   labels, each leaf reads the tail itself: the coordinator passes each shard's
   `(shard, incarnation, above)` it planned (including what `known` learned) to the leaf, and
   leaf `j` of `L` calls `tailRead` with the coordinator's `opts` plus
   `keyRange: splitKeyRange(j, L)` (exported by `shard/src/shard.ts`; the same bounds as the
   engine's `SplitKey::part_of`), following pages as above. The coordinator then no longer
   holds the tail at all for such queries; a leaf's `stale_watermark` or
   `incarnation_mismatch` makes the coordinator re-plan. Keep `engine.splitTails` for splits
   with `without` labels and for shards that answer without `page`.
3. **Label endpoints and the cardinality report**: pass `metrics` (when a matcher names the
   metric) and the time range, so `/label/…/values?match[]=m` and the report read only `m`'s
   tail.
4. **`query/README.md` "Needed changes" 3** (paging and a filter in `shard/`) is done on the
   shard's side by this change; items 1–3 above are what remains in `query/`.
