# viz — design review and response

Draft 2 of `DESIGN.md` was given to two reviewers who had not seen its reasoning, with
instructions to break it. Their full reports are in `reviews/`. Neither ran code; both are
paper reviews.

| Review | Lens | Findings |
|---|---|---|
| [`reviews/correctness.md`](reviews/correctness.md) | Distributed-systems correctness: interleavings that lose, duplicate or hide data | 6 critical, 13 major, 9 minor |
| [`reviews/platform.md`](reviews/platform.md) | Platform limits, query realism, cost arithmetic, scope | 5 critical, 11 major, 13 minor |

## What changed in draft 3

| Finding | Draft 2 | Draft 3 |
|---|---|---|
| Visibility state lived in Iceberg snapshots: a catalog outage stalls ingest in minutes; metadata grows with tenants × days; 60 s freshness floor (correctness 7–10, platform C3) | Per-table committer; watermarks in snapshot summaries | Per-tenant ledger is the authority; Iceberg is an asynchronous publication |
| WAL truncation guarded by a grace period; a slow query or stale cached head sees a silent hole (correctness 1, platform M5) | Grace period | Fence: shards record how far they have discarded and refuse stale watermarks; the query re-reads the ledger |
| Watermark "highest sequence contained" can pass uncommitted rows; storage reset reuses sequence numbers (correctness 2) | Highest sequence | Contiguous-prefix watermark; atomic flush units; shard incarnations |
| Seal boundary not durable; retries could overwrite a committed file with different bytes (correctness 3) | Deterministic key, overwrite | Seal persisted first; `If-None-Match: *` PUTs |
| Shard-map changes had no boundary: dual ownership, missed tails (correctness 5) | "Takes effect at a sequence boundary" | Map epochs owned by the ledger; shards reject stale epochs; change only after old shards seal |
| Tail evaluated as a separate leaf: wrong `rate()` across the seam, double counts (correctness 6) | Tail as "one more leaf input" | Lake and tail rows for a key range merged and de-duplicated in one evaluator |
| Series-hash routing fans every request and every query to all shards (platform C1) | Hash by `series_id` | Route by sender-stable resource key; shards per tenant bounded |
| Sorting and encoding a 60 s segment in a 128 MB object, blocking acknowledgements (platform C2, correctness 15) | Shard encodes 16–32 MB or 60 s | Seal on decoded bytes; stateless `flush` Worker encodes |
| Cost table quoted figures derived for a different design (platform C4) | $5.20 / $250 / $18–25k | Ranges recomputed for the design as drawn; hosted and self-deployed floors stated separately |
| Trace-by-ID read hundreds of bloom filters (platform C5) | `trace_index` gives a time window | `trace_index` rows carry file and row-group references; hour partitions for spans |
| "Rules rarely touch R2" contradicted the seam (platform M1) | One cost figure | Rules classified tail / recent / rollup at save time, cost shown |
| Series row and samples could become visible separately (correctness 13) | Separate table commits | One ledger transaction per flush unit across tables |
| Late data invalidates rollups and cached results (correctness 11, platform m1) | Unstated | Accept window; hours close after it; rollups written at close |
| Compaction could resurrect files removed by retention (correctness 12) | Replace commit | Compaction succeeds only if all inputs are still live |
| "Ledger + R2 can rebuild" was not true (correctness 16) | Asserted | Every ledger change appended to an immutable R2 log |
| Shared tables readable by external engines expose other tenants (correctness 17) | "Readable by any Iceberg engine" | Direct Iceberg access only for dedicated cells |
| Cache API treated as global and permanent (platform M6, correctness 18–19) | "Cached forever" | Accelerator only; content-addressed keys; bounded lifetime; "closed" defined by the accept window |
| Marginal hosted tenant cost about $6.50 (platform C4) | Shards per tenant | Shared shard pools for small tenants, now implemented in `shard/` (D13) |
| Component count understated (platform M11) | "Five Workers and five Durable Object classes" | Full inventory with wake cadence |
| Scope gaps: deployment model, Prometheus/Tempo APIs, scrape discovery and credentials, tiered retention, log and trace monitors (platform M10) | Missing | Added; launch scope cut into phases |
| Spike order started with the catalog, which has a fallback (platform sequencing) | Catalog first | Billing behaviour, connection semantics, flush-in-isolate and a vertical read slice first |

## Still open after draft 3

These were raised and are not resolved by design text alone.

1. **Durable Object duration billing for periodic wakes.** Decides the floor. Unmeasured.
2. **Six-connection semantics across service bindings.** Decides the leaf topology.
3. **First-load latency on flat rows.** The reviewer's walk-through of a 24-hour query on a
   1M-series tenant counted 250–400 object reads on first load, against "tens" in the
   research. Draft 3 adds minor compaction, locality-prefixed series ids and hourly rollups,
   but the result has to be measured.
4. **TraceQL structural search and unindexed log search at 100 GB/day.** Draft 3 bounds them
   and returns partial results; it does not show they are fast.
5. **Ledger throughput for a very large tenant.** Draft 3 names the escape (ledger per shard
   group) without specifying it.
6. **Shared shard pools** isolate bytes, sequencing and reads per tenant (implemented and
   tested in `shard/`). CPU fairness on the shared thread is unmeasured.
7. The minor findings in the two draft-2 reports were not individually dispositioned.

## Re-review of draft 3

A third reviewer attacked only what was new in draft 3
([`reviews/draft3-correctness.md`](reviews/draft3-correctness.md): 4 critical, 8 major). It
judged the core sound: the fenced seam, the contiguous watermark, compaction against
retention, the single publisher chain and catalog independence. The problems were at the
edges, and draft 3.1 amends the text for each:

| Finding | Amendment in draft 3.1 |
|---|---|
| A per-partition index updated outside the ledger transaction could drop a file while its watermark advanced | Index fragments live in the ledger row, admitted in the same transaction; only compaction consolidates |
| The ledger's R2 log had no ordering or recovery rule | Outbox; shards discard only what is committed and logged; ledger incarnations; checkpoints |
| Deterministic keys plus the orphan sweeper could describe the wrong bytes or delete a file mid-retry | Content hash in the key; sweeper bound to the logged watermark |
| In shared shards, sequences and fingerprints were per shard, not per tenant | Everything is per stream `(shard, tenant, incarnation)` |
| The fence could livelock at high seal rates | Bounded retention after recording; per-split retry |
| Map change on "sealed" rather than "recorded"; fingerprints did not move | Change takes effect after final units are recorded and fingerprints handed over; draining shards stay in plans |
| Sender routing does not guarantee one series, one shard | Stated as locality only; evaluation groups by key range across shards |
| Incarnation change had no handshake | New incarnation registers first; the loss boundary is recorded and alerted |
| One file per table, but segments span partitions | One file per table-partition |
| An hour "closed" by clock while rows sat in a tail | Close also requires every stream's watermark past the hour |
| Publisher queue ordering, loss, deletion against pinned snapshots | Queue is a nudge; apply in ledger-version order from the R2 log; delete after snapshot expiry |
| `trace_index` physical references die at compaction | Logical references to hour partitions |

These amendments are text. They have not been re-reviewed, and the protocol now has enough
moving parts (streams, incarnations, epochs, outbox) that the Quint model in
`VERIFICATION.md` is the next real check, not another reading.

## Reviews of the built system (2026-11-19)

Each review was done by someone who did not build what they reviewed and was not given the
authors' reasoning. The full findings and dispositions live with each review; this is the
index.

| Review | Scope | Findings | Disposition |
|---|---|---|---|
| `reviews/write-path-completion.md` | The completed write path (snapshot of the first full build) | 0 blockers, 4 majors (R-1 retention fallback, R-2 adopted output swept, R-3 unbounded rebuild under `blockConcurrencyWhile`, R-4 429 at the series limit), 8 minors | All fixed, each with a test that failed before; R-2 by decision D30. Dispositions appended to the review |
| `spec/README.md` (protocol model) | Two independent models of the write and read protocol, checked against the invariants | F1–F15; F14 critical and F13 major (compaction), F11 incarnation reuse, F12 flush bound to an incarnation, F15 sweep | F11–F15 fixed and re-checked: no counterexample to the 10 safety invariants within bounds (up to 31 steps, about 19 M states). Final run (2026-11-19): D30 and the segment log as built pass within bounds (segment log exhaustive with 3 ledger losses). Found open then: F6 liveness (major: after a shard loses its storage nothing re-registers its stream, so every query fails), F6(b) (major: I4, one silently wrong answer) and F16 (minor: under D30 an orphan output whose input is a lost incarnation's flush file is never swept unless the tenant writes to that shard again). Built since (D61, reviewed in `reviews/registration-before-writes.md`, below): a read or the janitor makes a shard register a fresh incarnation, which closes F6 liveness and F16 in every mode; F6(b) is closed for appends only in mode `logged`, which production does not run yet (`SHARD_REGISTRATION`, the release after this one: `shard/README.md`, "Rollout"). Open: F8 |
| `reviews/segment-log-and-compaction.md` | The ledger's batched segment log and the compaction redesign (D30), on the pull-request snapshot | 0 blockers, 2 majors (S-1 rollback then roll-forward stops the log and a rebuild skips per-change objects; S-2 whole-state checkpoints), 7 minors; D30 and F15 found safe | S-1 fixed (explicit refusals, and a restart from SQLite that the model reproduced and checked); S-2 mitigated with a 16 MiB state guard, then fixed in the ledger by checkpoints in parts (D47; the publisher re-bases in bounded memory, D55, but production keeps 16 MiB: review of D47/D48/D55, P-2 and P-3, below); S-3 and S-5 to S-9 fixed, S-4 documented, S-6's leak documented |
| `reviews/registration-before-writes.md` | The proposed fix for F6, F6(b) and F16 (`spec/README.md`, "Proposed fixes": R2 with the F16 fix) against the code as built; a design and code plan, nothing built | 1 blocker (B-1: the planned `logged_inc` column is kept only by the new release, so a rollback and roll-forward refuses a stream's writes for good), 2 majors (M-1: the append path awaits the ledger outside D37's early refusal; M-2: edge answers the new `registering` refusal 429, which Remote Write senders may drop), 9 minors. The safety core held, also in extra bounded model runs (two shard losses, two ledger losses with a new invariant, the F16 fix with two shards and two tenants, re-registration only where the code would call) | Verdict: build R2 with changes. **Built (2026-11-19, D61); dispositions:** **B-1 fixed**: `logged` and `loggedIncarnation` derived from the outbox at call time, no column; the rollback to the release before and roll-forward on the same storage is tested with that release's code (`ledger/test/registration.test.ts`), the stored-flag mutant killed. **M-1 fixed**: refused at once, registration in the background (single-flight, ≤ 4 calls per shard, backoff from the one alarm); one tenant's hanging ledger does not slow another's appends (`shard/test/registration.test.ts`); the parking mutant killed. **M-2 fixed**: the refusal is its own scope and edge answers it 503 (`edge/src/route.ts`; its test and two mutants in `edge/README.md`); the shard sends the scope only in mode `logged`, which production turns on in a second release, once the release in which edge maps it is live everywhere (`shard/README.md`, "Rollout": one Worker, Durable Objects updated lazily). Until then production registers lazily and F6(b) stays possible for appends. **m-1 fixed**: error line after 60 s, `stats().registering`/`registeringForMs`, ledger `logStatus().registrationsPending`/`pendingSince`. **m-2 not done, scope stated** (DESIGN §4.3): a forgotten logged registration needs a lost log; re-registering cannot recover. **m-3 open**: no stream retirement (needs a new log change kind, readers first; retirement and deletion not built). **m-4 open**: `ensureStream` built, map change and tenant creation do not call it yet (needed in control/edge). **m-5 fixed** (cap of 4 calls; the sharing of six connections still unmeasured). **m-6 fixed**: a missing `ensureStream` keeps files and the sweep goes on; exact shard names. **m-7 fixed** for a stream holding nothing (renumbered above the ledger's, read from `loggedWatermarks`, no contract change); a stream with rows from before stays refused, as before. **m-8 fixed**: `LoggedWatermark` and `RegisterResult`, `Watermark` untouched. **m-9 fixed**: measured here 0.52–1.01 s (shard's Retry-After) and 1.01 s (whole seconds) with local R2; modelled 1–2 s on Cloudflare |
| Automated review on pull request #1 (`nest-projects/review`) | The first pull request to `main` | Stale lockfiles; a ledger snapshotted mid-change; a mutation-testing mutant captured by a snapshot; a genuine overflow in `anomaly`; `COMPATIBILITY.md` §3.6 claiming the segment log was built; a CI exclusion that hid query's HTTP tests; design text behind the code; protocol changes without their review | Each fixed in the branch; `AGENTS.md` gained "mutate a copy" and "snapshot only what is green"; the review above was run because of it |
| `reviews/d47-d48-d55.md` | Checkpoints in parts (D47), filtered and paged tail reads (D48), the publisher's re-base from checkpoints (D55), on pull request #5's tree | 1 blocker (P-1: a table whose publisher cursor is below the newest checkpoint silently skips the changes in between, reproduced), 2 majors (P-2: rollback or gradual deployment across the pin removal stops ingest above 16 MiB and can run the release before out of memory; P-3: 300 MiB shipped before rebuild and first-publication CPU is measured on Cloudflare), 7 minors (P-4: a surviving in-flight pre-image mutant, test supplied), 5 nits; D47's mechanism and D48 found sound | Done 2026-11-19. P-1 fixed: `plan()` re-bases a table whose cursor is below the checkpoint read, and `planFromCursor` refuses a log that starts above its cursor (unreachable with the first change, so its mutant is equivalent; kept as defence in depth); the review's test failed 2 of 2 before and passes, publisher 101 of 101. P-2 and P-3 closed by keeping production at 16 MiB, to be lifted in a release whose rollback floor has D47 and D55 once a rebuild and a first publication above it are measured within the CPU limit on Cloudflare. Measured since (S11, `spikes/s11-large-ledger/`, 2026-11-19): both fit at 64 and 150 MiB, 300 MiB extrapolates over the limit; S11 recommends 64 MiB; not lifted. P-4's test adopted (ledger 110 of 110). P-9 written into `shard/README.md` and D48. P-5 to P-8, P-10 and the nits open, each in its component README. Dispositions appended to the review |
| `reviews/d44-d52-d53-d60.md` | OAuth 2.1 for MCP clients (D44), recorded samples through `RecordedSamples` with a Remote Write fallback (D52), the deploy-generated `OAUTH_CLIENT_KEY` (D53), compact anomaly state written readers first (D60), on pull request #6's tree | 0 blockers, 2 majors (M-1: viz-mcp's `Tenant` binding lets it act as admin in any tenant, and `approver()` treats a subject that is not a key as live, reproduced; M-2: forged credentials reach the named tenant's object without a check and each costs two billed `setAlarm` writes, reproduced, contradicting the README's "writes nothing"), 13 minors (among them: the entrypoint rejects without a refusal word, so the ruler falls back to Remote Write; the key in wrangler's debug log when sanitising is off, reproduced with wrangler 4.164.0; a new key after a rollback across its creation; an undetected missing version 2 block). D60's score equality and its gate held, including a mutant | Done on pull request #6's tree, 2026-11-19. M-1 fixed: viz-mcp binds control's new `OAuthIntrospection` entrypoint (one method, tenant from the token, `props.caller` checked) and no Durable Object class of control's, which `configure.mjs` now refuses (`binds_classes`); `Tenant.invoke` accepts only API-key identities, and an approver that is not a key is refused and its grant ended. M-2 fixed: a credential carries an HMAC tag checked in the Worker, so a made-up one reaches no object (measured here, local workerd: 1.50–1.69 → 0.13–0.18 ms, 1 → 0 object calls, 2 → 0 `setAlarm` per forged token request; a live token's introspection pays one service-binding hop, 0.6–0.9 ms here), and a request that changes nothing writes nothing; the Rate Limiting binding was read and not used (approximate, per location, keyed by IP or tenant only), a rate limit stays required before public exposure. m-1, m-2, m-3, m-6, m-9, m-10, m-12 fixed with tests; m-5's warning extended to every redirect; m-8 written exactly into `ruler/README.md` "Needed changes" 8 for edge/ (not carried by #6); m-4, m-5's root cause, m-7, m-11, m-13 open in their components' Known risks. Each fix has a mutant, run on a scratch copy. Dispositions appended to the review |
| `reviews/d54-d56-d59.md` | The query coordinator's filtered, paged tail reads and the parts reading the rest (D54), label endpoints over leaves and `limit` (D56), split readers reading series files by id range with the foreign check (D59), on pull request #7's tree | 1 blocker (B-1: during a deploy a previous-release reader does not report foreign series, so an id-range reader's miss goes unseen and the split answers 200 without the series; reproduced), 3 majors (M-1: parts that read to the shard's end see different appends, one scrape half visible, reproduced; M-2: the coordinator and parts hold the cap once per shard and the split path holds the tail twice, and the engine cut kept for tails that fit measured at 6.2x in WASM; M-3: L + 1 whole-tail scans per split on the shard that acknowledges writes, modelled), 7 minors (m-1, m-2 and m-3 reproduced spurious 422s), 4 nits; D54's filter and paging and D56 found sound (416 byte-identical differential calls) | Done 2026-11-19. B-1, M-1, M-2, m-1 to m-5, m-7 and n-4 fixed, each with a test that failed on the reviewed tree and passes (`query/test/review-d54.test.ts`, 15 of 15 failing before), and mutants on a scratch tree; M-3 bounded (`maxTailReadParts`, 16) and the scan timed locally, its Cloudflare experiment not run; m-6, n-1 and n-3 open in `query/README.md`; n-2 no change. D54 and D59 rewritten, DESIGN §6.2 updated. Ported over D62 onto the tree with the traces and logs query side, which reached `main` in pull request #9 (the span and log tail reads share the one budget and the per-page checks; mutants renumbered 81 to 97). Dispositions appended to the review |
| `reviews/signals-end-to-end.md` | Spans and logs end to end (D57, D58, D62–D64, D66, D67): tenant isolation, signal confusion, loss, upgrade and rollback, resource bounds, outside readers | 1 blocker, 6 major, 5 minor; D62 rejected as written, D58 approved, the rest approved with changes | All fixed (the commit ids are the development branch's). B-1, M-5 and m-1 fixed (d773122, each with tests and mutants); m-2 fixed in the contracts and DESIGN (7c01cd4, c928e6b), its query parts with M-1; M-3 fixed (2afd7c5, D71: hostile bodies 43-159 -> 0.1-6.0 MiB, measured here); M-4 and m-5 fixed in deploy (D69, under its own review); M-6 fixed (800b926); M-1 (a margin around the window, the engine told the bound), M-2 (a decoded-bytes budget the engine counts, resources held once, caps re-derived), m-3 (limit stated; tail rows outside a query cost no row or byte) and m-4 (Loki seconds, plain-text errors, `/api/echo`) fixed in query and `engine/wasm-query` ABI 7, D62 rewritten, dispositions appended to the review. D62 was reviewed again (next row); `QUERY_SIGNALS` stays off |
| `reviews/signals-end-to-end-r2.md` | Re-review of D62 (margin and byte budget): completeness, budget bypasses, the margin's cost, trace by ID | 0 blockers, 4 major, 5 minor; M-1 fixed as stated; D62 approved with changes; `QUERY_SIGNALS` stays off until R2-M1 to R2-M4(a) are fixed (Loki label endpoints unbudgeted; derived structures and metric answers charged late; the margin's cost and unfixable refusals; trace by ID refused above 18,000 spans per row group), then the Cloudflare trial and a Grafana run | Fixed in query, `engine/wasm-query` ABI 8, `engine/traceql` and `engine/logql` (contract first; D62 rewritten a second time; `query/README.md` "The re-review" has each disposition with before/after measurements): R2-M1, R2-M2, R2-M3 (passes and ranges, margin kept at 2 h), R2-M4(a) fixed; R2-M4(b) and R2-m1 stated with numbers (modelled); R2-m2, m-3, m-5 fixed; m-4 fixed in deploy/ on 2026-11-26 (the gateway routes `/api/echo`). The narrow re-check of the four fixes was done on 2026-11-26 and closes all four (next row). Spike S10 ran on the build before them and found every trace query refused above about 240,000 spans in an hour; `QUERY_SIGNALS` stays off for the reasons in the next row |
| `reviews/signals-end-to-end-r3.md` | Narrow re-check of D62 (ABI 8): R2-M1 to R2-M4(a), ranges, cut-before-dedup, stated ceilings | 0 blockers, 0 major, 4 minor (text); all round-2 majors closed and reproduced (measured here, not on Cloudflare); D62 approved; `QUERY_SIGNALS` for tenants under the ceilings after S10 is re-run on ABI 8 and the Grafana run | r3-m1 to r3-m4 corrected in D62's text (2026-11-26, "Corrections from the narrow re-check"). `QUERY_SIGNALS` stays off until S10's realistic and fat shapes are re-run on Cloudflare with ABI 8, Grafana has run against a staged gateway, and the owner accepts the stated ceilings for the tenants in question |
| `reviews/d70-rate-limits.md` | Rate limits in front of OAuth (D70): the Rate Limiting binding keys (source, client, tenant, bearer, bearer tenant), failing open, the exact per-grant refresh limit, the `too_many_requests` / `rate_limited` refusal, on the development branch at `3cbabb8` | 1 blocker (B-1: anyone holding one dead credential of a tenant spends its tenant-wide budgets — the per-client key is the unverified presented `client_id`, revocation has no narrower key, tags never expire — denying all its agents token refresh, revocation and `/mcp` in a location at 5 req/s (50 for `/mcp`), and Python-SDK clients then discard their tokens; reproduced), 2 majors (M-1: the source limit counts genuine credentials and every Worker-hosted MCP client shares `2a06:98c0:3600::103`, reproduced at unit level; M-2: "required before public exposure" is enforced nowhere and a release turns OAuth on without layer 1), 8 minors (m-1: 3 s/2 s added per request during a limiter brownout, reproduced; m-2: absent bindings fail open silently despite "it logs"). Layer 2 (exact per-grant limit), the refusal shape for the TS SDK, the contract's additivity and the measured numbers held | Fixes made 2026-11-19 and reviewed again in rounds 2 to 4 (next rows; round 4 approves). B-1 fixed: codes and tokens carry their expiry under the tag (credential layout 2 within version 1; both release skews tested) and the Worker refuses an expired one before any limit or object; the narrow key is the presented credential (no per-client key); the tenant keys are fuses near one object's capacity (6,000 and 30,000 a minute proposed), which take 1,200 or 25 distinct unexpired credentials to spend; no negative cache (D70 (i), residual recorded). M-1 fixed: a genuine credential is never counted by network, and the Workers address is not counted. M-2: absent or failing bindings logged once per isolate and listed by `/healthz`; the deploy gate restated in `control/README.md` (Needed changes elsewhere 3) and built since in deploy/ (D70's gate, D69: a production viz-control is refused without the six bindings, and the OAuth key is not put on a version without them). m-1 (one 100 ms budget a request, skip for 10 s; 105–129 ms then 2–14 ms measured here, against 3,035 and 2,005), m-2, m-3, m-5 to m-8 fixed or written; m-4 recorded (nothing reads `x-real-ip`). R1–R5 are regression tests in which the victim is served (`control/test/ratelimit-review.test.ts`: 8 of 12 fail on the reviewed code, 12 of 12 pass). Dispositions appended to the review |
| `reviews/d70-rate-limits-r2.md` | Re-review of D70 after its rewrite (credentials carry their expiry; credential-first keys; tenant fuses) | 0 blockers, 3 majors (R2-M1: a skipped or unbound narrow limiter leaves the tenant fuse asked alone, so one dead credential spends it again; R2-M2: refresh tokens collected at the per-grant cap stay unexpired for 30 days and can trip the token fuse after revocation, with no per-tenant remedy; M-2 still open: no deploy gate), 4 minors, 2 nits; round 1's B-1 and M-1 closed; approve with changes | Fixed in control: R2-M1 (wider keys not asked once a narrower one was skipped), R2-M2 (a KV dead-credential list; per-tenant not-before rejected as D70 (p)), m-1, m-2, m-4, nits; M-2 and m-3's floor are the deploy's, built since (the gate and the `oauth-public` floor, D69, reviewed in `reviews/d69-deploy-safety-r2.md`); the narrow re-check of the round-2 fixes is round 3 (next row) |
| `reviews/d70-rate-limits-r3.md` | Narrow re-check of D70's round-2 fixes (the dead-credential list, no fuse asked alone) | 1 blocker (R3-B1: revoking a rotated refresh token under another client id lists it as dead, so the owner's later use never reaches the object and reuse detection no longer ends a stolen grant; reproduced), 1 major (R3-M1: the same path tells an unauthenticated caller whether a refresh token is live), 3 minors; R2-M1 closed, R2-M2 closed but for a bounded residual; reject until R3-B1 is fixed (one clause in revokeToken) | Fixed in control: R3-B1 (revocation under another client id no longer reports a rotated token dead; the rule 'nothing is listed whose later presentation must reach the object' stated and checked at every recording point), R3-M1 (live, rotated and listed tokens answer alike), m-1 (per-credential limit, then the list, then the fuse), m-2 (a slow read times out its key only), m-3 recorded; the new order and timeout were checked in round 4 (next row) |
| `reviews/d70-rate-limits-r4.md` | Last narrow check of D70's round-3 fix (control side) | 0 blockers, 0 majors, 2 minors, 1 nit; approve: no recording point lists a token reuse detection must see, the new order reopens neither R2-M1 nor B-1, the per-key timeout cannot keep a listed token unlisted, and the test-config workaround hides no real failure | m-1 (a control test tying the shipped ratelimits block to the source) added; m-2 and n-1 recorded |
| `reviews/d69-deploy-safety.md` | D69: format versions in release records, the rollback floor `INGEST_SIGNALS` raises (COMPATIBILITY §6 "a floor raised by a switch"), run marks (m-11), rollbacks across the OAuth key (S9), on the development branch at `9958cb3` | 0 blockers, 2 majors (M-1: format rollbacks judge only the record's Workers, so a record without viz-control, the README's way round the rotation refusal, rolls readers back under a format viz-control keeps writing, and undeclared readers are never judged; M-2: "redeploy an older commit" runs that commit's pre-D69 tooling, so no floor is checked on the path the deploy-time floor refusal claims to cover), 9 minors (switch evidence ages out of the 100-version window; a secret-typed switch unseen; floor Workers outside the release unjudged at switch-on; check-then-act against a concurrent deploy; m-11 refusal in phase 2 is exit 1 with Workers promoted; "set but not carried" has no non-destructive exit; upload re-read waits for existence only; one off-floor Worker refuses every release, remedy undocumented; claims drift). All but M-1 (c), m-8's rename case and m-7's wall-clock bound reproduced against the fakes; D69 approved with changes | Fixed: M-1 (left-out Workers judged; every Worker declares its reads), M-2 (production deploys only from main with main's tooling), m-2, m-3, m-7, m-8 in code; m-5, m-9 in text; m-1, m-4, m-6 Known risks |
| `reviews/d69-deploy-safety-r2.md` | Round 2 of the deploy tooling (2026-11-26, at 2930782): the D69 fixes, the OAuth gate and floor, the first release over the 2026-11-19 production | 0 blockers, 2 majors (M2-1: after the first release over fb77292 no Worker, even with --only, can be rolled back, because of r2.dead-letters, which fb77292 itself reads at 2; M2-2: the Rate Limiting bindings meet Cloudflare first in production, and if the version API names their id otherwise every deploy after the first stops at resources.mjs), 4 minors; round 1's M-1, M-2 (pending the environment rule), m-2, m-3, m-5, m-7, m-8 and m-9 closed, m-1, m-4 and m-6 accepted; approved with changes | M2-1 fixed (fb77292's real format reads from its sources; six Workers can each go back alone, viz-control and the whole release stay refused by the oauth-public floor), m2-1 (an unreadable foreign binding blocks only a first allocation), m2-2, m2-3, m2-4 fixed; M2-2 open: the stage trial (spikes/s13-upgrade-trial) is prepared and not run, waiting for the owner's permission to deploy the stage |
| `reviews/d72-shard-bounds.md` | D72: span and log tail batches skipped by a read's time range (bounds recorded at append, migration 3) | 0 blockers, 1 major (M-1: the bounds columns sit after the payload, so deciding a skip reads the whole payload; D72's 'without reading' false; decide the layout before migration 3 ships), 7 minors (m-1 walk ignores flags and reserved bytes; m-2 skipping changes tags, tag values and span-local metrics; m-3 the query change can send minTs > maxTs, a 503 on every retry), 1 nit; no in-range row dropped in any test (284 adversarial batches from edge's real encoders); approve with changes | Fixed 2026-11-26. Shard side: M-1 by a partial index over the bounds (`batch_time`, part of migration 3), so a skip is decided without reading a payload; m-1 fixed (`shard/README.md`, "The review of D72"; D72 rewritten). **Re-checked on 2026-11-26 (next row): approved with changes.** Query side: m-3 fixed (an empty range reads no tail), m-2 fixed by option (a) (span-local calls cut to their window before de-duplication, D62 3.), each with a test in `query/test/review-r2.test.ts` |
| `reviews/d72-shard-bounds-r2.md` | Narrow re-check of D72 after its review, at `afd0deb`: the partial index `batch_time`, migration 3, the skip decided from the index, the per-call batch window (`shard/src/tail.ts`, `shard.ts`, `contracts/BATCH.md`), and the query-side fixes of `0f314ea` | First review: M-1, m-1, m-2, m-3, m-4, m-6, m-7 and n-1 closed (skipping 48 batches reads 8.3 KB against 33,120 KB in SQLite and 20 KB against 33,004 KB in workerd, measured here; the first review's R2 and R3 no longer show their faults; the m-3 guard removed gives the 503 again); m-5 open (the fix and its contract text arrived in snapshots again). New: 0 blockers, 0 majors, 3 minors (r2-m-1 the tenant terms of the new statements are untested: a mutant that drops the tenant from the skip subquery, so one tenant's batch hides another's rows, survives the shard's 109 and the query's 173 tests; r2-m-2 every ranged read, metric reads included, reads 2 to 3 billed rows per batch where it read 1, unstated; r2-m-3 a `tailScanMaxBatches` that is not a number answers an empty `ok`), 2 nits. Held: 0 rows inside a range in a skipped batch over 1,400 reads at the edges (0, ms edges, 2^63−1), batches without bounds always kept, two tenants in one shard isolated, rollback to `fb77292` and to the release before D72 and forward, eviction, paging over runs of skipped batches, the plan and bytecode in workerd, the author's 26 mutants killed again. Approve with changes | Lead decisions (2026-11-26): r2-m-2, the timed statement only for reads that admit spans or logs, so metric reads cost what they did before; r2-m-1, r2-m-3 and the nits as the re-check asks. Fixed in `shard/`: r2-m-1 the reviewer's two-tenant test adopted, both mutants killed by it (the third, in the look for `last`, is equivalent); r2-m-2 a metrics-only ranged read runs the statement from before D72 (200 rows read for 200 batches, as the release before D72; a span or log read with a range 2 to 3 per batch, measured in local workerd, not on Cloudflare); r2-m-3 `configure` refuses a value that breaks its field's rule and a stored one reads as the default; r2-n-1 and r2-n-2 corrected in `shard/README.md`, D72 and `contracts/COMPATIBILITY.md` §3.3. m-5 (the first fix arrived in snapshot commits) stands as recorded; this fix has its own contract, shard and design commits |
| `reviews/publisher-steps.md` | The publisher's work in steps (caps per publish, re-bases and lost-table rebuilds resumable across invocations; storage migrations 6 and 7), at a4d3475 | 0 blockers, 5 majors (M-1: the commit of a stepped re-base is not the only work of its publish; M-2: locationPrefix can change while manifests are written ahead; M-3: a commit cut off after its metadata write never releases the tombstones its re-base staged; M-4: the frozen release the tests use was never deployed, production is storage version 3; M-5: four mutants of the new protocol survive), 6 minors; no interleaving produced a wrong snapshot (433 cut-offs equal the twin); approve with changes | Fixed 2026-11-26 (publisher/README.md, D55 and D67): M-1 nothing admitted once a commit is chosen; M-2 prefix refused while manifests are written ahead; M-3 tombstones and transient keys recorded before the metadata write too, cut tests compare `removed` and `safeToDelete` with the twin on three starts; M-4 the n1 upgrade, rollback mid-staging and mid-write-ahead and roll-forward in the suite, text corrected (n1 production, m6 and D64 never deployed); M-5 tests kill X2, X5, X7, X11 (38/38 mutants killed); m-1 text corrected, m-2 and m-5 fixed, m-3 cut test on three starts, m-6 stale file deleted, m-4 recorded under Not implemented |
| `reviews/d74-gateway-app.md` | Adversarial review of D74 (2026-11-27, at `7a4cdfe`): viz-gateway serves the web app's build by `app/serve.json`; raw requests against local workerd, the kept-files chain, the build gate, D69 interplay, mutants on a scratch copy | 0 blockers, 2 majors (M-1: the app's build runs third-party code that can read the Cloudflare token from a parent process and rewrite files later steps run, although the variable is removed from its environment; reproduced with a dummy, and no test holds even the stated property; M-2: the first contact with Cloudflare would be production, in a forward-only release, and "a stage first" is enforced by nothing), 10 minors (the commit gate fails open without git; a linked install accepted for production unrecorded; the entity tag ignores the document's headers; serve.json can put files in front of the API; a build over about 50 files silently keeps nothing; no way to drop a bad build's files from the workflow; asset bytes not compared after upload; a failed app check hides the data check; twelve mutants survive; the export is built inside the checkout), 7 nits; locally no path gets a page in place of the JSON 404 and no 404 is cacheable; approve with changes | Dispositions in the review file (2026-11-27; nothing deployed). **M-1 fixed**: the app is built by a workflow job that is given no secret and no environment and handed over as an artifact; the deploy job verifies it as data against its own checkout (source hash, serve.json, every file's SHA-256) and runs no npm and no app code; no job has a secret in its `env`, the token is on the steps that call Cloudflare, the other installs run without secrets and without install scripts; the README says what trust remains (the app's locked dependencies decide the page; the deploy tooling's run beside the token; `deploy.sh` by hand only scrubs the environment). **M-2 fixed by a refusal, not by a deploy**: the first production release with the app is refused before upload unless `deploy/records/app-stage-evidence.json` holds a complete entry for the release's serving fingerprint, or the owner overrides with a reason that is logged and recorded; no stage has been deployed, so the push that merges this will be refused until one of the two happens. **Minors 1 to 8 and 10 fixed**, each with a test; **m-9**: every named survivor now killed except one reported equivalent (the document before the router). Nits 1 to 4, 6, 7 fixed; n-5 left to serve.json and the backends. **Open**: everything on Cloudflare (no stage yet), the workflow's new shape on GitHub, and the mutants from before this change were not all rerun (the README says which were) |
| `reviews/d77-ingest-reservations.md` | D77: room reserved on every shard before a multi-batch request appends (`Shard.reserve`, grants in memory for 5 s), a 429 stores nothing, a refused body refused before decoding while its shards still refuse it | 0 blockers, 2 majors (M-1 grants count a request's whole one-shard total against D37's in-flight limits for its whole append sequence: a request of more than 64 batches or 16 MiB to one shard is refused 503 forever, reproduced at default limits, and two ~8.5 MiB requests can no longer share a shard; M-2 grants of batches never sent after a mid-slot refusal (series limit, stale epoch) are not released: 4 grants and 123 KB held after a 429, another tenant refused `overload`), 6 minors (fair share starves requests larger than the share; grant-only tenants not sharers; TTL from reserve; 8 of 9 edge mutants survive, among them a 429 after a stored part in the third series round; the refused-body cache bounded by count; the "ABI 2" failures are vitest's module cache in the shared `node_modules`, which serves another tree's engine), 3 nits. Held: no 429 after a stored batch on any path read or tested, eviction covered by the 503 rule, grants bounded by `maxInFlight`, cache keyed by the credential's tenant. Approve with changes | M-1 fixed as suggested (a grant is one append of its largest batch for load, its sum for room; contract `cd3b09b`, shard `6eee4c3`); M-2 fixed at both ends (the shard drops a grant on any refusal or throw under it, edge releases a slot's grant when it stops early; `e8cea6f`); m-1, m-2, m-3, m-5, n-1 fixed; m-4: the nine mutants rerun against the whole edge suite, 7 survived, a test added for each, all killed on the rerun; m-6 confirmed and widened (`--no-cache` does not turn vitest 5's module cache off; `--fsModuleCachePath` does; the shared tree's own engine is the ABI-2 build); n-2, n-3 not fixed, with reasons. Every M-1 and M-2 reproduction is a test that fails on 01e2770. S15's stage run on Cloudflare after the fixes: no refused request's trace found (0 of 15), no 503 in 323 attempts, refused attempts p50 4 ms of CPU (S10: 198). Dispositions appended to the review |
| `reviews/d77-ingest-reservations-r2.md` | Re-check of D77's fixes (`7fb102b`) for the first review's findings, and S15's stage evidence | M-1 and M-2 fixed (bounds hold given edge's one-at-a-time sending; every outcome releases or drops its grant; R1a–c, R2 pass); m-1, m-2, m-3 (no grant outlives its last append by more than its TTL), m-5, n-1 fixed and agreed; m-6 resolved; n-2, n-3 agreed. New: 0 blockers, 0 majors, 2 minors (N-1 the double count halves the in-flight limits for multi-batch traffic, reproduced: a third request 503 with 2 of 4 slots really in use, a retry's own duplicate refused for load; N-2 two surviving mutants, a `grantedLoad` leak that nothing observes and the group term of the fair share), 2 nits (an orphaned grant after a lost `reserve` answer refuses its own request for up to 5 s; D77 understates what exact counting saves). Suites 138/138 and 162/162, `tsc` clean in both. S15 supports "no 503 and nothing findable at S10's load" with first-trace-only sampling; metrics, many batches per shard and evictions not exercised on Cloudflare. Approve with changes | |
| `reviews/d81-signals-read.md` | D81 (ABI 9 and 10): bloom filters named in fragments, certain-row pre-checks, span calls cut to ranges, `trace_index` in waves as an engine session, trace by ID as protobuf | 0 blockers, 2 major, 6 minor, 3 nits; no wrong answer found; format compatible both ways (old fixtures 41 of 41; pyarrow and DuckDB read the new files, DuckDB's bloom probe agrees with `bf`, 0 false negatives); protobuf decoded by `opentelemetry-proto` 49 of 49; D81 approved with changes: M-1 (a coordinator engine reset by another request loses a live extent session, 500) and M-2 (the session's `maxDecodedBytes` plus a wave fill the 48 MiB isolate budget: 503 beside any query, permanent for larger limits) to be fixed before `QUERY_SIGNALS` relies on waves; P4 is caught by `review-r2.test.ts`, not a survivor | dispositioned 2026-12-05 (M-1, M-2, m-1, m-3 to m-6, n-1 fixed or corrected; m-2 shown on Cloudflare; n-2, n-3 accepted); the fixes and ABI 11/12 not re-reviewed |
| `reviews/d82-signals-write.md` | D82: recorded payloads give way to appends (reclaim), flush pipelines a stream and runs three streams at once under one R2 limit and waits for the log, compaction priced in modelled CPU (8 s a step, 15 s an invocation) | 0 blockers, 3 majors (M-1 the reclaim keeps recorded payloads zero seconds at the cap and gives up all of a tenant's at once, removing spec F5's "attempt < retainRecordedMs" bound: queries refused once per recorded segment and 503 after four, unmeasured since S18 ran no query; M-2 a refused append, reserve or probe still gives up every tenant's recorded payloads: a tenant over its share refused three times made another tenant's reader refused three times, and a probe from an unknown tenant did the same; M-3 the closed-day kill D82 cites as fixed was not run, and the model is priced on compressed bytes with merges measured at up to 2.9× its price), 7 minors (budget not deducted when a run throws after merging, reproduced; `segment_incomplete` on duplicate flush runs; the limiter covers R2 PUTs only; the log wait's polling and slot holding; design text and PR claim more than measured; a shard test failed once in four runs; 3 of the reviewer's mutants survive: the reclaim's fence not persisted (a hole after eviction), conflicts not charged to the CPU budget, in-flight writes not settled; 3 more not settled because a reused module cache served an earlier mutant's code), 2 nits. Held: nothing unlogged given up, no hole for a reader, `retainedBytes` kept and rebuilt on every path, D77's order of checks, flush admission order. Approve with changes | Done 2026-12-05 (dispositions appended to the review). M-2 fixed: a reclaim is priced from `retainedBytes` and discards only when it admits the request, a probe never; M-1 fixed in the code (own oldest segments first, then other tenants' oldest, only as far as needed, a 5 s floor) and the bound restated in spec F5/S8, DESIGN §4.3/§6.2 and D82 (attempts under 5 s at a shard under write pressure are never refused; the query experiment is not run, named in D82's "Would change if"); the model checker not re-run (only the assumption's constant changes); M-3: a closed day compacted on stage s18 (measured on Cloudflare: level-2 merges at most 7.4 s, 0.68 of the price; open-day up to 1.22× the bytes price; none killed; stage deleted, inventory unchanged), merges now priced by rows as well (spans 65, trace_index 12 ms per thousand rows; not yet run on Cloudflare); m-1 to m-6, n-1, n-2 fixed (m-3: Durable Object calls left outside the limiter, with the reason); m-7: 20 of 20 mutants killed, X13 after one assertion added. Tests R1–R4 adopted, each failing against a mutant that restores the code before |
| `reviews/d82-signals-write-r2.md` | Re-check of D82's fixes (`8c9894a`) for the first review's findings, S18's second stage run, and faults the fixes introduced | M-2 fixed for room refusals (price = freed by argument and by a 250-step random test with evictions; a refused room check, reserve or probe gives up nothing); M-1 fixed in the code, the restated F5 bound (attempt < `reclaimMinAgeMs`) true of it, no model rerun needed (the model's `discard` is any recorded prefix); M-3 partly (closed day run for spans only; rows price and charge-at-start correct); m-1–m-4, m-6, n-1, n-2 agreed (no wrong `already_admitted`, no limiter deadlock); m-5 not fully. New: 0 blockers, 1 major (N-1 the head's own stage run had 59 of 359 attempts 429 at about 23,000 spans/s where the pre-floor run had 0 of 160 at 23,600/s, first 429 5.6–10.9 s into each phase; D82, DESIGN and the PR still quote the pre-floor 28,800/s as current; the floor's counterfactual not run), 4 minors (N-2 a metric append refused `series_limit` or `invalid` after the room check has already given up another tenant's recorded payloads, reproduced; N-3 "the run S10 lost" overstated: spans only, logs still bytes-priced and never closed-day measured; N-4 a closed day's spans step is mostly a one-file rewrite at the rows price and three texts still say one level-2 file per hour; N-5 four surviving mutants: the floor across tenants, the metric merge's `charge`, the log-stall clock's restart, `onFlushed` under the limiter), 2 nits. Shard 160/160 with the reviewer's 4; flush, compact, stack files 54/54, 26/26, 2/2; builder's mutants 4 of 4 re-run killed, Y8 survives the whole compact and stack suites. Approve with changes || Done 2026-12-05 (dispositions appended to the re-check). N-1 measured on a stage (S18's third run: with the 5 s floor one tenant sustained 21,200–25,800 spans/s at 4 × 40 with 27 % of attempts 429, against 24,300–27,300 and 11 % with none; 8 × 30 about 25,000 against 27,200–30,500), the floor kept at 5 s in D82 with the read side still unmeasured, and every pre-floor figure labelled; N-2 fixed (`admit` discards only after its last refusal; Z1, Z1b inverted); N-3 and N-4 the text says what was measured (spans only, logs unmeasured, several level-2 files an hour; the lift's worth open); N-5 the four survivors killed (10 of 10 with the moved code's mutants); n-1 fixed, n-2 said in DESIGN |
| `reviews/d81-signals-read-r2.md` | Re-check of D81's fixes (`4efc8b4`) and review of ABI 11 (span session) and ABI 12 (tag set ids) | M-1 fixed as reported, but its gate opens N-1; M-2 fixed for both reproductions (200 beside 16 MiB and at `maxDecodedBytes` 48 MiB; concurrent waves answer as alone or 503 with `Retry-After`); m-1, m-3, m-4, m-5, m-6, n-1 fixed and agreed; m-2 accepted, still a test gap; n-2, n-3 agreed. No wrong answer: span waves, splits, `maxSpans` and tag set ids answer as at once. New: 0 blockers, 1 major (N-1: a search ended by the timeout race or a client abort between waves never runs its clean-up, so its session stays open, the coordinator never resets its engine again, and its reservation stays held, reproduced in workerd), 3 minors (N-2: the 65th concurrent session evicts one, a 500 "binding bug"; N-3: `checkServable` gives PromQL and Loki 422 at `maxFetchBytes` 64 MiB, which silently disables `tail.bench.ts`'s comparison, and does not check the sum, so a query alone can still be refused mid-query; N-4: survivor X5 is not harmless, killed by a 1,000 × 60 KB probe, 63.0 MB against 41.9 MB), 1 nit (D81 8. wording). Suite 202/202, Rust 38 + 2 ignored. Approve with changes: N-1 before `QUERY_SIGNALS` relies on waves | Dispositions at the end: N-1 fixed (leases ended by the request's end, its abort signal or its deadline; tests from R2-P6/P7 inverted), N-2 fixed (503 past 64, the engine refuses instead of evicting), N-3 fixed (scoped; waves cut a part again; D81 8. states when a query alone fits), N-4 killed, N-5 corrected. Not re-reviewed |
| `reviews/d85-limits.md` | Adversarial review of D85 (per-tenant span and log ingest rates at the shard, span and log query limits), `0da1b27` | Approve with changes: nothing acknowledged then dropped, no cross-tenant counting found in the code, contract additive; M-1 the rate window grows without bound once edge stops sending the field, M-2 a request larger than the allowance never gets in under steady traffic, M-3 `LIMIT_CEILINGS` does not cap a tenant with no limits record, M-4 three mutants survive (two of tenant scope); seven minors. Dispositions (in the review file): the four majors and six minors fixed (M-2 by a contract change: an overdraft below the allowance; M-3 by applying `LIMIT_CEILINGS` where edge reads the rate), m-5 recorded, not fixed (an operator-only record is a contract change of its own); 24 mutants after the fix, all killed |
| `reviews/d85-limits-r2.md` | Re-check of D85's fixes (`9e12d7d`) | Approve with changes: M-1 to M-4 fixed, 8 of 8 mutants killed; M-5 the overdraft lets one request per window through whatever the rate (a low rate does not bound a day), M-6 a malformed `LIMIT_CEILINGS` refuses every tenant's traces and logs and nothing checks it before deploy; three minors. Dispositions (in the review file): M-5 fixed by a contract change (the count is a leaky bucket in bytes: an overdraft holds the tenant off for its bytes at the rate; at most rate x T + burst + one request per shard), M-6 by one fail-closed parser in `contracts/limits.mjs` used by control, edge and `deploy/configure.mjs`, m-8 to m-10 fixed; 33 mutants, all killed (H4 and N3 after a test each) |
| `reviews/d85-limits-r3.md` | Second re-check of D85 (`ebc18b8`): the leaky bucket and the shared ceiling parser | Reject (one blocker): M-6, m-9, m-10 fixed, M-5 holds while the object lives, 6 of 6 mutants killed; B-1 the rebuilt level replays batches stored without a rate (and charges history at the new rate), so a tenant given a rate after unlimited traffic is refused for as long as those bytes take to drain, and an eviction changes the answer (P1 to P3 measured: about 1,943 s); m-11 Retry-After unbounded, m-12 a rate change drains elapsed time at the new rate. Dispositions (in the review file): B-1 fixed by a contract change (a batch row records its rate, schema version 4; the level held in time, each batch charged at its own rate, the rebuild replaying only rated rows with the cache's arithmetic), m-11 bounded at edge (`Retry-After` at most 900 s, the whole wait in the message), m-12 fixed by B-1's rule; P1 to P3 and the cached-equals-rebuilt check are tests; 16 mutants, all killed |
| `reviews/d85-limits-r4.md` | Third re-check of D85 (`98f80bc`): the level held in time, the row's rate, the Retry-After bound | Approve: no blockers or majors; B-1, m-11 and m-12 fixed (P1 to P3 admitted before and after an eviction), 4 of 4 mutants killed; m-13 the rebuild's early stop assumes one rate among concurrently granted bytes (at most one window low) and relies on `reservationTtlMs` < `rateWindowMs`, m-14 an operator cannot forgive a debt by raising the rate. Dispositions: in the review file |
| `reviews/d89-retention.md` | Adversarial review of D89 (control asks for a maintenance run after a retention change; an idle tenant's signals come due by their own retention), `23b6c69` | Approve with changes: no way found to delete early; M-1 a failing queue send stops the tenant's whole KV outbox (key disables included), M-2 a run that reads the old record from KV applies it and acknowledges; minors on untested branches, the undo window, `kv:"pending"`'s meaning and evidence wording. Dispositions (in the review file): M-1 fixed (the request leaves the outbox; an owed flag sent by the same alarm), M-2 fixed (the request names the record's revision; a run on an older copy is retried, bounded, then logged), m-1, m-2, m-3, m-5, m-6 fixed, m-4 kept with evidence in D89 |
| `reviews/d90-flush-recheck.md` | Adversarial review of D90 (flush re-reads the ledger watermark before each segment, `0b5e460`), the logs price by rows, the `FLUSH` stage var and D91's switch plan | Approve with changes: no blocker; M-1 three D90 mutants survive (skipped segments still written, reported recorded, another stream's watermark), M-2 the 5 s-floor measurement left out, M-3 the re-read scans every `metric_series` row once per segment, M-4 "nothing lost" inferred, not measured; minors on the rows price, mutant cache, log line, `FLUSH` bounds, D91's ceilings. Dispositions (fix pass, same day): M-1 fixed (the reviewer's tests adopted in `flush/test/recheck.test.ts`, R1–R3 in `mutants.mjs`, killed; 27 of 27); M-2 measured at 5 s on the shipped commit, 3 rounds an arm alternated: the re-read was lower in every pair, so it ships off (D90 rewritten); M-3 fixed (the range [2^53 − 1, 0]; local rows pinned, stage measured with 3 live series files; with D90 off, release 1 only narrows the existing read; D91 says so); M-4 measured (acknowledged = stored, exactly, per tenant and signal; D91 relabelled); m-1, m-5 into D91; m-2, m-3, m-4 fixed (fresh cache per mutant; exception logged by class; `FLUSH` bounded and refused in production config) |
| `reviews/d89-retention-r2.md` | Re-check of D89's fixes (`5210498`) | Approve with changes: M-1 fixed (an owed request survives eviction and blocks nothing); M-2 fixed for a stale longer record; r2-M1 the stale check is untested against a stale shorter record, and the give-up path expires on a stale record, which can delete what the current policy keeps. Dispositions (in the review file): r2-M1 fixed (give-up expires nothing; the reviewer's test added; T1 and the give-up mutant killed), r2-m1 fixed (one read), r2-m2 and r2-m3 recorded as known |
| `reviews/d95-rule-health.md` | Adversarial review of D95 (rule health persisted in `rule_health`, `7ac1da9`, PR #27) | Merge after fixes: no blocker; H-1 (major) the first heartbeat after a roll forward trusts rows of groups not yet re-evaluated (stale health shown as current after the next restart, reproduced with two groups); H-2 a chunk past a group's end overrides the current one; H-3 the rollback window understated; H-4 the ruler's own error messages change every tick, so a rule over its limit writes every tick; H-5 six surviving mutants (M5, M7, M8, M9, M11, M17); H-6 orphan rows | Dispositions (in the review file): H-1 fixed (a distrusted load deletes the rows, the first tick's heartbeat sets the flag; the reviewer's F1 ported, fails before and passes after); H-2 fixed (positional check and deletion at load; F2 ported); H-3 text corrected (undetectable window, until the group's next evaluation); H-4 fixed (errors compared with digits masked; F4 ported, 0 rows a tick); H-5 each survivor killed by a new test; H-6 fixed (orphans deleted at load). Round 2 (`c37820e`, same file): merge after fixes, no blocker or major; R2-1 masking every number hid 429 → 400 after a restart, R2-2 the roll-forward delete's tenant untested, R2-3 the flag compared by equality. All three fixed: only the ruler's own counts masked (the reviewer's probes ported), a test with another tenant's row, any flag from 1 up |
| `reviews/d83-keys-r2.md` | Re-check of D83's fixes and D84 (`bc90905`) for the first review's findings, and what the fixes add | B-1 fixed (control refuses overlap < 3600 s on the last usable admin key, dry runs included; the app never offers "end it now" for it or for the tab's own key; E1 rerun 409/409/200); M-1 fixed (Escape refused at the key, the dialog reopened whenever the browser closes it, Back blocked, reload asked; no secret in history, the address or storage, tried in Chromium 157); m-1, m-2, m-4 to m-7, n-1 to n-5 fixed and agreed; M-2, m-3 and m-9 partly fixed. New: 0 blockers, 2 majors (N-1 an admin key expiring in more than an hour still counts, so a 90-day admin key replacing the owner key locks the tenant out when it expires, reproduced with 2 h, and D84's "not a lock-out" is wrong; N-2 a `--key-file` that cannot be created loses the first key after provisioning and skips the secret removal, reproduced with a missing directory and a racing file), 2 minors (DESIGN.md gives the owner key `write`; the guard counts admin keys the page knows have no received secret), 4 nits. control 15/15, deploy 21/21 and 11/11, app e2e 33/33; reviewer mutants 13 killed, 1 equivalent. Reject (narrowly): fix N-1 (one non-expiring admin key kept, or recovery through the existing bootstrap secret) and N-2 | |
| `reviews/d83-keys-r3.md` | Re-check of round 2's majors and the new standing-admin rule (`aa322a5`) | N-1 fixed (the last enabled admin key with no expiry cannot be disabled, deleted or rotated under 3600 s; E2b/E2c rerun 409; no sequence found that loses it, concurrent calls included, as ops are serialized in `transactionSync`); N-2 fixed (key files created before the secret is set; a failed write prints the key; removal in `finally`; R1/R3 rerun: nothing done); N-3 to N-8 fixed or agreed. New: 0 blockers, 1 major (N3-1, not introduced by the fixes: a key expiring after 2038-01-19T03:14:07Z overflows workerd's 32-bit KV `expiration`, the in-order outbox stops for good, and later deletes and disables never reach edge while the API says "pending"; reproduced), 1 minor (a floor tenant with only expiring admin keys is not told, and E2b is allowed there), 2 nits (path trusted after the open; two `keyfile.mjs` lines untested). deploy 28/28, control 16/16, app 17/17; reviewer mutants 22 killed, 3 survived (1 equivalent). Reject (narrowly): cap `expiresAt` and set aside refused outbox rows, with a test | |
| `reviews/d83-keys-r4.md` | Re-check of N3-1 to N3-4 and an attack on D88 (`6feb769`) | N3-1 fixed (`expiresAt` capped at 3650 days, so 2099 gets 422; a pre-cap key is clamped to KV's 2^31−1 and publishes; a later delete reaches KV; W2 rerun); N3-2 to N3-4 fixed, with round 3's two surviving mutants now killed. D88 attacked: no known refusal can block the queue again; a set-aside never leaves a key record live (L1). New: 0 blockers, 0 majors, 2 minors (N4-1: if a transient KV failure arrives as a TypeError, the only admin key's new secret is set aside, never republished, and the tenant locks out when the overlap ends; reproduced with an injected fault; fix: check KV's limits before the put and retry anything KV throws, and have the app honour `kv: "refused"`. N4-2: the 3650-day cap passes 2^31 s from 2028-01-22, after which expiries are clamped silently), 1 nit (the `revocation:` record is a put and can be set aside, contrary to D88's wording; nothing reads it). The hanging mutant is not a kill as recorded; a test whose fake KV rejects after a timer, with a 5 s timeout, fails it cleanly in 5 s. control 19/19, deploy 39/39, app 18/18; reviewer mutants 26 killed, 1 equivalent. Approve with changes | |
| `reviews/d83-keys-r5.md` | Re-check of N4-1 to N4-3 and the hanging mutant, and an attack on the rewritten D88 (`e2e29c6`) | N4-1 fixed (no error is classified; `kvLimitBroken` decides before the write; M1 replayed: `pending`, then the new secret works); N4-2 fixed (`maxExpiryMs` is the earlier of now + 3650 days and 2038-01-12); the hanging mutant is killed by a 5 s test, and the drain is bounded per run. N4-3 is fixed as worded but opens N5-1. D88 attacked: no valid row is set aside at local workerd's boundaries (512 B and 2^31 − 1 accepted; 513 B and 2^31 refused). The alarm, tenant scoping and D84 hold. New: 0 blockers, 0 majors, 1 minor (N5-1: a `revocation:` row that breaks a limit is never set aside, so it blocks every later KV write, key deletions included, for good and silently. This is the N3-1 fault, now by design and asserted by a test; unreachable today; P1 reproduces it with a forced row), 3 nits (N5-2: the 2038 bound is untested through `create`; N5-3: the 32-bit expiration is called documented but is measured only, and README row 73 is stale; N5-4: `kvLimitBroken`'s boundaries are untested). control 239 of 239 (236 plus 3 reviewer probes), tsc clean. Mutants: the author's 12 of 12 killed (1 by timeout); the reviewer's 2 of 5 killed, 3 survive on the full suite. Approve with changes |  |
| `../design-system/reviews/app-keys/review-r5.md` | Design re-review, round 5, of keys in Settings (`09cf542`): speed by the session rule beside main, the deferred keys section, the round-4 items, the kv-refused create flow | Approve with changes: no blockers; R4-B1 and the five round-4 minors resolved. M5-1 (major): a create KV refused still asks the person to save a secret that does not work, and the row then reads Enabled with no note. m-r5-1 column heads shift when the rest of the rows arrive; m-r5-2 the kv-refused words are internal; m-r5-3 the phone Settings shell's margin is thin (7–9 ms at the median above main) |
| `../design-system/reviews/app-keys/review-r6.md` | Design re-review, round 6, of keys in Settings (`bab26b7`, app as `53de647`, `main` `5bf8146` merged): M5-1 and m-r5-2 on the new images and the running view, speed after the change to the load path, two sessions beside main | Approve: no blockers or majors; M5-1 and m-r5-2 resolved; every speed row met in both sessions (phone Settings shell 82.5 and 86.6 against main 86.4 and 79.6, +4.1 ms at the paired median); the `secretPaint` drop confirmed a shift in the harness's arrival stamp, not a gain. m-r5-1 to be kept open with its fix (add the length tokens, AGENTS.md design rule 8). New minors: m-r6-1 the row state says rotate while the note says delete, and "made" twice; m-r6-2 at 400 px the note's mark sits mid-paragraph; m-r6-3 the harness should take arrival from Resource Timing `responseEnd` (`firstPaint` reads 15–20 ms low) |
| "Security review of MCP clients added by URL", below | Adversarial security review of D99–D105 (CIMD, loopback redirects, the vis resource, the eviction bound, the dashboard tools), `091c543` | Merge after fixes: no blocker; A1 (medium) the per-host fetch budget drained by failing paths; A2–A8 low (an arbitrary fetch's status shown, an older snapshot rolling a client back, an evicted registration stuck, pre-D75 vis grants back, a writer's cursor writing again, consent wording, K10 and K30) | All fixed in one revision (`198b0b9`, `44d35a2` and the documents after them); 54 of 54 mutants killed, one after a test was strengthened |
| "Security review of MCP clients added by URL, round 2", below | Re-check of the fixes, `4e8abf2` | Merge after fixes: A2, A5–A8 hold; B1 (medium) a `no-store` document (VS Code's) blocked by one network; B2 the stale copy pinned after its owner withdraws it; B3 a cached copy signed later rolls a client back (A3 compared the signing time); B4 registrations over 24 h old fill the tenant for up to 7 days; B5 N3, N5, N20 survive; B6 the writers advertise `cursor` | All fixed in one revision (`9b9b140`, `13af188`, `edd1a0e`, `e680606` and the documents after them): per-network URL budget, stale copy only on the URL's own failure and for 3 h and said on the page, the fetch time signed as `fetched`, eviction falls back to any client with no live grant; a test for each of N3, N5, N20; control mutants 52 of 52 killed (N3, N5, N20 among them), mcp 14 of 15 with M14 now equivalent |
| `../design-system/reviews/mcp-consent-a7/review.md` (also copied below) | Design review of the consent page's wording (A7), `4e8abf2` | Reject (re-image and review again): 4 majors, no blocker, all wording (C1 the published-on host in a URL, C2 the NOTE repeating the WARNING, C3 the dry-run answer carrying less than the page, C4 capitals); C5–C10 lower | C1–C6, C9, C10 fixed (C3 by a contract change in its own commit); C7, C8 recorded as known risks; re-imaged against `091c543` and `origin/main` (`design-system/reviews/mcp-consent-a7/README.md`). Round 2 (`343f1f5`, same file, also copied below): approve with changes, no blocker; R2-1 (major) the approval answer omits the stale-copy sentence, R2-2 (major) the stale state not imaged, R2-3 to R2-6 lower. R2-1 to R2-5 made (R2-1 by a contract change in its own commit, `a0e0494`: `stale` signed, `publishedOn.readAt`), the stale state imaged (`compare-stale/`); R2-6 left to the HTML page C7 names. No third review needed, as the reviewer said |
| "Security review of MCP clients added by URL, round 3", below | Re-check of the round-2 fixes, `343f1f5` | Merge after fixes: B2 to B6 hold; C1 (medium) the per-network share counted per IPv6 /64, so one /48 (or ten /64s) spends a `no-store` document's whole budget at a location; C2 (low) P3, P4, P11, P12, P14 survive; C3 (info) the approval answer does not carry the stale notice | All fixed in one revision (`a0e0494` contracts, `f4f6577` control, and the documents after them): the share counted per /48 (`documentNetwork`), with an HTTP test through `/oauth/authorize` sending `CF-Connecting-IP`; a test for each survivor; C3 by the design review's R2-1. Mutants: control 67 of 67 killed (P3, P4, P11, P12, P14 among them; new C48–C55), mcp 14 of 15 (M14 equivalent), G1, G2 killed; control 409 of 409, mcp 250, deploy 418 and 246 (node, after merging main) |
| `reviews/platform-2026-12/README.md` | What every part of viz does for its users, the interface, the code and the documents, on `main` at `c98a86f` and a stage of it (2026-12-24) | Area by area there: 3 blockers (MON-F1, MON-F2, QRY-F1), 63 majors, 95 minors | Until it is repaired, each finding is a `todo` test in `e2e/suites` or a row in `open.md` there |
| `reviews/shard-forget.md` | The rows a shard keeps for retries: which are read when they are forgotten, when their alarm comes, where a discard starts (#36, `44df2dda` and `2af0a74b`) | Approve: 0 blockers, 0 majors, 2 minor (F-1 an alarm for each tenant and minute; F-2 two mutants survive), 2 nits | All four repaired in `6baeb4b6`, before the merge |
| `reviews/d108-histograms.md` | D108: OTLP histograms and summaries as Prometheus' series (`d3ec0f37`) | Approve with changes: what is stored of a histogram is right, compared with Prometheus 3.17.0 and three SDKs; 6 majors around it (HR-1 to HR-3 and three not in the file), 4 minors, 8 of 23 mutants survived | All repaired but HR-7, which is stated as a risk |
| `reviews/d108-histograms-2.md` | D108 again, the repairs (`65954fae`), by a second reviewer | Approve with changes: 2 majors that are not in the file, 4 minors, nits. No wrong value, no split histogram and no wrong count in some 5,500 random requests at the limits; 4 of 14 mutants survived | The majors repaired in #54, the minors here; HR-9 is stated as a risk |
| `reviews/d108-histograms-3.md` | D108 again, the series of a point found again by its own attributes (`4254ae30`), by a reviewer who had not seen it | Approve with changes: no point got another series than on `main` in 64,008 comparisons; 3 minors (a number in the changelog page, three tests that were missing, a sentence on the limit) and a note | All repaired; the limit stays |
| `reviews/d109-ci-suites.md` | D109: browser suites in CI, "End to end", the bootstrap, the smoke test, the mutation harnesses (#37), with the design review of its two small changes | At first 0 blockers, 4 majors, 10 minors; approve at `09604d5b` | CI-1 to CI-14, CI-16 and CI-17 repaired (CI-14 in #75); open: CI-15 (minor), a named limit of the app |
| `reviews/d111-registration.md` | D111: registration before writes switched on, and a tenant's streams registered ahead (`1620e408`, and the repairs up to `72eac9c2`) | Approve with changes: no blocker, no major left; minor: REG-12 and REG-13 | REG-1 to REG-13 repaired or recorded, REG-10 withdrawn; the repairs of 2026-12-31 (REG-9, REG-11 to REG-13) in the next row |
| `reviews/d111-registration-2.md` | D111 again: many registrations at once, and whose turn it is (`d3504dae`), by a second reviewer | Approve with changes: no blocker, no major; minor: REG-14 to REG-17, nits REG-18 to REG-20 | All repaired or said on the branch |
| `reviews/d112-notifications.md` | D112: a destination has been told what it accepted, and is decided anew at every tick until then (`8cb07db6`) | Approve with changes: 2 blockers (RUL-1 a changed receiver was told nothing for 4 h, RUL-5 corrected settings did not reach a message that waits), 2 majors, 4 minors and nits. Some points are not in the file | All repaired but RUL-18, which is stated as a risk, and the app, which does not show `lastFailure` yet |
| `reviews/d112-notifications-2.md` | D112 again, with what a read shows, by another reader (`afa3bb0f`, and the repairs at `938c81ac`) | Two rounds, both approve with changes. First: 2 majors (R2-1 a redirect ended the repeats, R2-2 control did not apply the rule for addresses) and 6 minors; then 4 minors (R2-9 to R2-12). In 1,020 random histories with redirects no firing alert was left untold, but for ones that somebody had acknowledged | R2-1 to R2-9 and R2-12 repaired, R2-7 by stating it. Open and stated in D112: R2-10, R2-11 and one like them, ends that are not told when the settings change while a receiver is away |
| `reviews/d112-notifications-3.md` | D112, points 7 and 8 and the two sections after them: the alarm loop, routes that move, the default route, alerts that rules share (`e9e74431`) | Approve with changes: 1 major (N2-1 after the upgrade, `resolved` for a `groupKey` of which another alert fires) and 5 minors. In 196 random histories of the new release alone no receiver was left with a wrong belief. Nothing ran on Cloudflare. The repairs, read again by the same reader (`d1d869b6`): approve, with two new minors (N2-7, N2-8) | All six repaired. N2-7 (an address that redirects gets an end again at every change of `status`, in the hours after the upgrade) and N2-8 (a line without a test) are recorded in `ruler/README.md`. Stated as a risk: two routes that are swapped and whose receivers are renamed in one save tell again what fires |
| `reviews/d113-storage-maintenance.md` | D113: storage maintenance goes on when a merge fails, merges come last and are priced by what their files hold (`c83da9b4`, `8f7933e5`, `1f751242`) | Three rounds: approve with changes (3 majors, F1 to F3; then one, N1), approve. No way found to lose or hide a row | F1 to F6, N1 to N3 and T1 repaired; recorded as limits: a kind of which a third of all new files fail is not merged until that stops; prices measured with the engine of `c98a86f1` |
| `reviews/d114-keys-queue-and-history.md` | D114 (a), (d) and (e): the end of a secret in its record, a queue for each KV name, and what is kept of dashboards and proposals (`9952d39a`, and the repairs up to `e415c456`) | Two rounds: approve with changes (2 majors: M-1 states of a dashboard that went before they were a week old, M-2 a save that read dashboards times open proposals), approve. Nothing found in the queue (120 random runs with crashes and refused writes) or in the end of a secret | M-1, M-2, m-1 to m-3, m-5 and m-8 repaired; m-7 given a test; m-4, m-6 and n-1 accepted and stated in D114; n-2 left: older rows of a name set aside are held by a test that reads the source |
| `reviews/d117a-slo-buckets.md` | D117a: an SLO's bucket is the difference of a counter's values at its two ends (`5ed08d4a`) | Approve with changes: no blocker, 3 majors (SLO-1 a healthy `{ good, total }` paged when the good count came after the total, SLO-2 two refused reads left a rule blind for late samples, SLO-3 an `{ error_ratio }` stays silent with seldom samples), 4 minors, a nit; 8 of 13 mutants survived. The counting agreed with Prometheus 3.8.0 in 9,380 buckets | SLO-1, SLO-2, SLO-4 and SLO-5 repaired; SLO-3 warned of when saved; SLO-6 to SLO-8 stated; the eight mutants killed. The repairs are in the next row |
| `reviews/d117a-slo-buckets-2.md` | D117a again: the repairs (`a2e48e9b`), by the same reader | Approve with changes: 1 major (S2-1 after two refused reads a healthy `{ good, total }` paged again), 3 minors (S2-2 a refusal forgotten by an eviction, S2-3 a try for more cost a bucket, S2-4 what is given up was not said) | S2-1 to S2-3 repaired, S2-4 said; these repairs were not reviewed again |
| `reviews/d120-operations.md` | D120: deploying and operating viz: what a deploy goes back to, what the smoke test asks with a key, what a release takes away, bootstraps in turns, `/healthz`, `RUNNING.md` (`749f3cbf` against `05659f62`) | Approve with changes: 0 blockers, 3 majors (OPS-1 a failed read after the last promotion left the release unchecked, OPS-2 a key that does not work, or the repair of a viz in trouble, rolled a healthy release back, OPS-3 a mix was recorded as having passed), 7 minors. Nothing found that lets the checks reach another tenant or show a key | OPS-1 to OPS-10 repaired, with a test for each repair of code and for the three mutants that had survived. The repairs were reviewed again (next row) |
| `reviews/d120-operations-2.md` | D120 again: the repairs, the merge and the logs of the stage of S32 (`56a6fe8d`), by the same reviewer | Approve with changes: 0 blockers, 1 major (OPS2-1 over a viz that refuses every key the same broken release passed and took the place of the last good one on record), 2 minors (OPS2-2 a repair that stayed is put back by the next deploy that fails, and the summary did not say so; OPS2-3 four statements of S32's README) | OPS2-1 to OPS2-3 repaired, with tests and mutants for the code. These repairs were not reviewed again, and have not run on Cloudflare |
| `reviews/d138-many-series.md` | D138: a query over very many series, the plan that foresees a limit, typing errors with a place (`a3029212`, and the repairs up to `734a30f2`) | Two rounds: approve with changes both times, no blocker, no major. No wrong answer found in some 6,000 comparisons with `main` | BQ-1 to BQ-7 and SL-1 to SL-4 repaired; nothing ran on Cloudflare |
| `reviews/d139-control-api.md` | D139: the control API does what a request asks for or refuses it (`5a988e57`) | Approve with changes: no blocker, no major, 4 minors (m-1 a change refused when the most that may go at once went in the last dashboard with history) and 4 notes. 207 expressions put to the real query service: none that runs was called unreadable | m-1 to m-4 repaired, n-1 to n-3 said in the text, n-4 recorded as a limit |
| `reviews/d140-names-and-values.md` | D140: names and values built up to their limits (`c5722b0e`) | Approve: 69 shapes of requests hold a few MiB at most, 10,800 random requests are stored byte for byte as before; 7 of the reviewer's 11 mutants survived the tests | SL-1 repaired with a test and a mutant for each; SL-2: the first case is in the contract now, the second stays; SL-3 followed |
| `reviews/d140-log-metadata.md` | D140: the metadata of a resource and a scope is checked, measured and written once for all their log records (`01821183`) | Approve: 24,000 random log requests and 5,409 of the other signals are stored byte for byte as before; 4 of the reviewer's 5 mutants caught, the fifth changes nothing | LG-1, a note: left as it is |
| `reviews/d115-log-charts.md` | D115: a chart of log lines has one series for each group (`a597d601`) | Approve with changes: 1 major (F1 the order of a `sort` is lost under whatever stands around it), 4 minors, 4 nits. No number of 12,000 random queries differs from `main` beyond the last digits of a sum; 7 of the reviewer's 14 mutants survived | F1 to F8 repaired or said in the text, a test for each mutant; F9 follows with the log scan |
| `reviews/d110-agent-tools.md` | D110: agents read traces and logs (`e24cfb2a`) | Approve with changes: 2 blockers (MT-1 `search_telemetry` said there were no logs when there were, MT-2 the cost of a list of log lines), 12 majors, mostly answers that made an agent believe something wrong, 13 minors and nits | All repaired, a mutant for most; a few nits left as they are. Dispositions beside each finding |
| `reviews/d110-agent-tools-2.md` | D110 again: the repairs, approvals given under the earlier words, and the sentences of the answers (`01545846`), by another reader | Approve with changes: the repairs hold but for a part of MT-10; 4 majors, each a sentence that was not so in an ordinary case (MT2-1 a trace whose rest began more than two hours later was "none failed"), 6 minors, 2 nits; 3 of the reviewer's 11 mutants survived | All repaired, a mutant for each (131 to 157 of `mcp/`); these repairs were not reviewed again |
| `reviews/d116-ingest-rest.md` | D116: one item refused and not the request, `/api/v1/push`, what a log record has beside its attributes, Loki pushes that held nothing, "Send data" (`bf8bb4d9`) | Approve with changes: 1 major of one line (IR-1 an end-to-end suite still sent a push without streams), 3 minors, a note and a nit. 8,000 log requests agree with the reviewer's own model, 13,500 others with `main`; 1 of the reviewer's 8 mutants survived | IR-1 to IR-6 repaired or said in the text |
| `reviews/d116-ingest-rest3.md` | D116, its last part: long log values behind a setting, how many attributes an event or a link left out, units that begin with `1/` (`45a00300`) | Approve with changes: 4 minors or nits and a note, no blocker or major. 21,600 random requests are as on `main`, 69,604 with long values and 840 with counts agree with the reviewer's own models; 5 of the reviewer's 13 mutants survived and showed a missing test, one more a nit | L-1 to L-4 repaired, L-5 known and left |
| `reviews/platform-2026-12/security.md` | The platform review's security part (2026-12-24, on a stage of `c98a86f1`), as somebody with valid keys of one tenant: keys, scopes, tenants, OAuth, webhooks, what tenants' texts can do, headers | No way into another tenant, no unauthenticated write, no way round a scope; 1 major (SEC-F1), 11 minor | Repaired in #41, #43, #45, #48, #50 and the pull request that published it; open: the number of requests a tenant may send (SEC-F10) |
| `reviews/d107-approval-page.md` | D107: the page a person approves an MCP client on, `/connect`, and the forms of `/oauth/authorize` (`f3ca54e9`), with a stage of it | Approve with changes: no blocker, 2 majors (P-1 words of a stranger in viz's own sentence, CON-11 an unticked permission given all the same), 10 minors, 7 nits; 13 of the reviewer's 25 mutants survived | All repaired: those that concerned `main` in #38, #39 and #45, before the page |
| `reviews/d107-approval-page-2.md` | D107 again, the repairs and `main` up to #58 (`70dc2f4d`) | Approve with changes: every earlier finding closed; 3 minors (m-1 "Nothing was allowed" while an approval is on its way that then succeeds), 3 nits | All repaired |
| `reviews/storage-memory.md` | A merge is bounded by the memory it takes (D113, point 10), at `6e057d4c` | Approve with changes: in 680 merges no row was lost, doubled or changed; 1 major (M1: the bound was not one for the widest data), 5 minors (m1 the figure for a flush beside a merge, m2 and m3 texts that were not so, m4 merges write files that count as too large, m5 four properties without a test), 1 nit | M1, m5 and the nit repaired in code and tests; m1 to m4 in the texts, and part of m1's cause. That a large day keeps up to twice as many files is a known risk (`compact/README.md`). Dispositions beside each finding |
| `reviews/d113-storage-rest.md` | Storage when something goes wrong (D113, points 9 and 11 to 15), at `31062866` | Approve with changes: upgrade and rollback against `main`'s own code held; 1 major (M-1: an engine that fails counted as a batch that cannot be read, so a healthy one could be set aside), 6 minors (m-1 quiet tables that the release before left without a deadline, m-2 and m-3 what the log says of a retention record that cannot be read, m-4 rows said to be lost that were in files, m-5 a line of edge outside the log's rule, m-6 nine promises without a test), 5 nits | All repaired, each with a test and a mutant. Two corners are left open and said: a cell rolled back and brought forward again (D113, point 13), and a batch that goes bad while it is being flushed (`flush/README.md`) |

Design reviews of the interface are kept under `design-system/reviews/`. Design system v4, v5 and v6 were
rejected and revised up to v9; v9 was rejected by its reviewer on one blocker (at 400 px with a
coarse pointer a reload often comes back at another scroll position; `spikes/s12-reload-on-a-phone/`
puts the pages where a phone can show whether it is real). A second reviewer waived that blocker
(`design-system/reviews/system-v9/second-review.md`: the measuring tool's touch emulation makes
the miss; no real phone was tested), and a confirmation review approved v9 on 2026-11-26, the
blocker waived, not withdrawn, with eight minors recorded (`confirmation.md` there). The app's move
onto v9 was rejected by an independent review (`design-system/reviews/app-v9/review.md`); the fixes
are verified (`response.md` there). Its blocker B1, a result of many series painted late, has a
second reviewer's conditional waiver at 37 to 200 series in Explore (`design-system/reviews/chart-speed/
second-review.md`). One reopen rule tripped in the conditions' second session; a third review
(`third-review.md` there) kept the waiver, replaced the two reopen rules R1 and R2 with R1′, R2′ and a
session rule (two sessions agree, or a third and all runs pooled), and added C5: B1's unwaived rows met
by that rule. After it the desktop's 36-series row read 92 and 99.7 ms (met, by the author's
measurement, not yet judged by a reviewer), and the phone's chart to table at 36 and 200 series did not
meet it (101.1 and 103.1 ms pooled over three sessions). So the waiver never took effect, and it lapsed on
2026-12-31; version 10 of the chart meets the budget without it (D118c,
`design-system/reviews/chart-v10/README.md`). Explore, dashboards read-only and monitors were then reviewed again,
together, by a reviewer who wrote none of them (round 3, `design-system/reviews/app-v9/rereview.md`):
Explore, Help, Settings and the palette **rejected on one speed row only** ("Show 50 more", 102 / 105 ms
against 100, the author's figures), everything a person sees there at approve level; dashboards and
monitors **rejected** (speed blockers, and an agent-written dashboard shown unmarked); the waiting line's
one-frame change **approved** from its records. The app merged on the owner's decision of 2026-11-28
(D78), not on an approval: Explore, Help and Settings are listed, dashboards and monitors are served
but unlisted until their fixes pass re-review, and the open speed rows are known issues
(`app/README.md`, "Released in this version").

## Public docs and agent discovery (D98): security review (2026-12-10)

An adversarial review of the docs branch at `e2d1f69` by a reviewer who had not seen the reasoning. Full report:
`reviews/d98-public-docs.md`. Verdict **merge after fixes**: no auth bypass, no XSS, `/mcp`'s 401/405 and the
protected-resource metadata unchanged; one medium process finding (S1), one medium test gap (S2), four lows. The fixes are in the
revision after `a98624c` (contract) on the same branch; the design review of the same change is
`../design-system/reviews/public-docs/review-1.md`.

| Finding | Disposition |
|---|---|
| S1 (medium): the change broke `deploy/scripts/mutants-app.mjs` (206 of 213 applied) and `deploy/gateway/scripts/mutants.mjs` (threw at m-4); its own mutants were kept outside the repository | **Fixed.** Every anchor is moved to the new text: app harness 224 of 224 apply, gateway 95 of 95. The gateway harness takes `site.ts` as a second file and holds G1–G8, the S2 to S6 mutants and the R6 ones; `mutants-app.mjs` holds the smoke, build and rollback ones (S1–S9 of the earlier external run); the docs generator's D mutants are `docs/scripts/mutants.mjs` (`npm run mutants`, 28 mutants). Each gateway mutant now gets its own vitest module cache. `deploy/test/mutants-check.test.mjs` runs all three harnesses' `--check` in the deploy suite, so an anchor that stops applying fails CI instead of being found by the next reviewer. Results, on a copy outside git under the lock: gateway **95 of 95 killed** (each with a fresh vitest module cache); docs **28 of 28 killed**; app **224 of 224 killed**, in the two passes the script describes (215 by the suites without `app-serve.test.mjs`, the other 9 by it or, for one, by a new test): the one real survivor was S9, `--no-docs` ignored on the command line, which no test held (tests called `smoke()` with the option directly); `test/smoke.test.mjs` now runs the command line against a gateway from before D98, and it is killed. |
| S2 (medium): `matches()` always true, the origin from the request, `POST /` with Markdown, no `Vary` on a 304 survived | **Fixed** with tests in `deploy/gateway/test/site.test.ts` ("review of D98"): a tag that does not match, and the twin's tag sent with `Accept: text/html`, get 200; a request on `https://other.example` names only `PUBLIC_URL`'s origin in every text file; `POST`, `PUT` and `DELETE` on `/` with `Accept: text/markdown` are the JSON 404; a 304 on a page and on negotiated `/` carries `Vary: Accept`. Each of the four is a mutant in the gateway harness and is killed. |
| S3 (low): the CORS files fail a preflight | **Fixed.** `OPTIONS` on a path whose kind carries CORS (every Markdown file and `llms.txt`, `openapi.json` and `tools.json`, the server card, the API catalog) answers 204 with `Access-Control-Allow-Origin: *`, `-Methods: GET, HEAD`, `-Headers: Content-Type, If-None-Match, Accept`, `-Max-Age: 86400` and `Allow`; a page, robots.txt and the sitemap still answer 405. Contract: `contracts/site.json`. |
| S4 (low): a stage advertises itself as canonical and is crawlable | **Fixed.** When the serving origin is not `PUBLIC_URL`'s canonical one, robots.txt is `User-agent: *` / `Disallow: /`, every site answer (including the 405 and the trailing-slash 308) carries `X-Robots-Tag: noindex`, and `rel="canonical"` and the twin's canonical `Link` keep the canonical origin. |
| S5 (low): no CSP on the non-HTML files | **Fixed.** Every non-page kind carries `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'; sandbox` and `X-Frame-Options: DENY`; a test pins the directives on GET and HEAD of every such file. |
| S6 (low): negotiation relies on no shared cache in front | **Fixed** as suggested: every answer chosen by `Accept` (`/` and `/docs/*` in Markdown) is `Cache-Control: private, max-age=300`; the `.md` files, which do not vary, stay public. The constraint (no cache rule or CDN in front of the gateway may store site answers) is written in `deploy/README.md`. |
| B: HEAD answers with a body | **Equivalent at runtime** (workerd strips the body of a HEAD answer); a test asserts HEAD bodies are empty on every non-page file and on the 404. Not added as a mutant. |
| H: the site answered before `routeOf` | **Equivalent** while no site path is routed, which `site.test.ts` holds for every path in `site.json`; not added. |
| J, L: CORS on pages; a 308 for any file with a slash | **Not security-relevant**, as the reviewer says; S3's tests now pin that a page answers 405 to a preflight. Not added. |

The reviewer's "Not checked" stands: nothing here was measured on Cloudflare. Production's robots.txt was seen on 2026-12-10
to carry a comment block the zone prepends (`deploy/README.md`); the site's robots test now holds that our fields keep their
meaning after such a block.

## Security review of MCP clients added by URL (D99–D105, 2026-12-10)

An adversarial security review of the branch `claude/cloudflare-observability-platform-ibaqya-mcpauth`
at `091c543`, by a reviewer who did not write it and was given only what the repository records.
Verdict: **merge after fixes**. The review is copied whole below, headings demoted. Its mutation logs,
`results.tsv` and the probe copy stayed in the reviewer's scratch area and are not in the repository.
Every finding was fixed in one revision (`198b0b9` control, `44d35a2` mcp, and the decisions and
documents after them); nothing was deferred. The reviewer's second round (below) found the fixes of A1, A3 and A4 incomplete; the
dispositions here describe the first revision, and round 2's say what replaced them.

### Dispositions

| Finding | Disposition |
|---|---|
| A1 (medium) CIMD fetch budget drained per host | **Fixed** as the reviewer proposed (D99 point 6). The low budget is keyed by the document URL's digest (`d:u:…`, `OAUTH_RL_SOURCE`, 120 a minute per location); only a failed fetch also spends a per-host budget (`d:f:<host>`, `OAUTH_RL_SOURCE_48`, 1,200 a minute), and once that refuses, the host is refused in that isolate for the rest of the window. A valid document is kept for up to 24 h past its cache lifetime and served when the limiter refuses or a fetch fails transiently (stale-if-error); it is dropped when the document turns invalid or says `no-store`. The reviewer's reproduction is a test: five failing paths on one host, then the real document URL there is fetched and served. Residual risk, stated in D99 and `control/README.md`: some 1,200 failing requests a minute for one host from one location (several addresses, or Workers egress, which is not counted by source) still block a *first* fetch from that host there for the minute; a document already held keeps serving. Pre-seeding the known clients' documents was not done. Mutants C25–C29 |
| A2 (low) the page reports an arbitrary fetch's status | **Fixed.** Without a credential the page says only that the document "could not be read just now" (503, `Retry-After`) or that the address "does not serve a usable client metadata document" (400). The fetch's reason goes to the operator log (`console.error`, without the URL). A test sends 404, 401, 302, HTML, invalid JSON and an oversized body and gets one page; 503 and 429 get the other. A client id URL that breaks the URL rules is still named, since that is about the request, not the remote host. Mutant C30 |
| A3 (low) an older snapshot rolls a bound client back | **Fixed** (D99 point 7). A document client's row keeps its snapshot time in `registered_at`; an approval rewrites the row's name and redirect URIs only from a snapshot at least as new, and otherwise checks the redirect URI against what is stored. The cache lifetime was not shortened: with the stored time, an older copy can no longer replace a newer one. Test: "an older snapshot does not roll a bound client back". Mutant C31 |
| A4 (low) an evicted registered client is stuck behind 422 | **Fixed by delaying eviction** (D101 rewritten, saying it replaces the earlier text). A registered client is evictable only once its last grant ended (or, with none, its last use) more than `OAUTH_LIMITS.clientEvictableAfterDays` (7) days ago; a document client, or a registration under 24 h old, is evictable as soon as it has no live grant, since both can bind again at once. The authorize-page refusal was not chosen: the page knows no tenant, so it cannot tell a registration bound elsewhere from a stale one. The remaining case (a client that keeps a registration evicted after 7 idle days) gets a 422 whose text tells the person to remove viz from the application and add it again; recorded in `control/README.md`. Mutants C32, C33 |
| A5 (low) pre-D75 vis grants come back | **Fixed by a cutoff** (D102 point 5): `ALIAS_GRANTS_NOT_BEFORE_MS` (2026-12-10T00:00Z, `contracts/oauth.ts`). A grant for the vis resource created earlier is refused at the code exchange and at refresh (`invalid_grant`, so the gateway lists the token dead and the client authorizes anew) and is `audience`-inactive at introspection; origin grants are not affected. No vis grant could be created between D75's release and D102's, so the cutoff separates the two exactly; a migration was not chosen because it would need an audit row per grant for an outcome the cutoff gives without writing. **The contradiction:** production has served the OAuth endpoints since 2026-11-19 (`fb77292`, with `OAUTH_CLIENT_KEY` set and `/oauth/register` advertised) and since 2026-11-28 `375e9ba`, whose metadata answered 200 and `/oauth/register` 201, measured on Cloudflare (`deploy/README.md`, "The first release over the 2026-11-19 production"); D75 was deployed after that. `control/README.md` and `mcp/README.md` said otherwise and are corrected. Whether any client was approved in production is not recorded. Mutants C34, C35 |
| A6 (low) following a writer's cursor writes again | **Fixed: writers do not page.** `propose_dashboard_change` and `apply_dashboard_change` issue no cursor; a truncated result says the tool does not page and that `preview_dashboard_change` with the same arguments lists every item. A cursor sent to either is refused with `invalid-arguments` before anything is written. Test: "writers do not page (review A6)" counts open proposals and compares snapshots. Mutants M13, M14 (new numbering; the reviewer's M13 is below) |
| A7 (low) consent wording | **Fixed.** The page says "viz read the application's description there. That shows only who published it: anyone who can publish files at <host> could have written it", and adds "NOTE: the code goes to <redirect host>, not to <host>, which published the description" when the hosts differ (always so for a loopback redirect). Before and after images, both themes, 1500 and 400 px: `design-system/reviews/mcp-consent-a7/compare/`. The page is `text/plain`, with no CSS; `check.mjs control/src/oauth-http.ts` passes (773 of 773, no literal values). No expert design review has been done yet (AGENTS.md, "Design changes" step 5). Mutant C36 |
| A8 (low) K10 and K30 survived | **Fixed.** The snapshot variants (missing, forged, another client's, too old) now run again after a first approval has bound the client; single-label hosts (`https://printer/client.json`, `https://intranet-wiki/oauth/client.json`) are in the refused list, and a test pins the reason. K10 killed (1 test), K30 killed (3) |
| K6, K13, M13 (the reviewer's) | **Accepted as equivalent**, for the reviewer's reasons: the URL parser and `href !== id` refuse what the printable-ASCII check refuses; the object holds one tenant and the code names it; the dispatcher checks the tool's scopes, which include `dashboards:apply` |


### Mutants after the fixes

The author's mutants for D99–D105 and the fixes were all rerun on a fresh copy outside git, one at a
time, each with its own module cache, at most 2 workers, under the machine lock: 54 of 54 killed.
Control C1–C36 and the reviewer's K10 and K30 ran against `cimd`, `loopback`, `alias`, `oauth` and
`moved` (180 tests); mcp M1–M14 against `clients`, `oauth`, `annotations`, `protocol` and `write`
(74); the gateway's G1 and G2 against `hosts.test.ts` (103). One was killed only on a second run: C21
(eviction takes the most recently used client) survived the first, because the rewritten D101 test
checked which clients were evicted but not their order; the test now checks the order, and C20, C21,
C32 and C33 were rerun on it. Tables: `control/README.md` and `mcp/README.md`, "Verification".
The reviewer's other mutants were not rerun.

### Adversarial security review: MCP OAuth (D99–D105)

Branch `claude/cloudflare-observability-platform-ibaqya-mcpauth`, head `091c543`, reviewed against `origin/main`
on 2026-12-10. The reviewer did not write the change and read only what the repository records (AGENTS.md,
D70, D75, D99–D105, DESIGN.md, control/README.md, mcp/README.md, the diff). The worktree was not edited.
Mutants and probes ran on a `git archive` copy under this directory, each run with its own vitest
`--fsModuleCachePath`, at most 2 workers, under the machine lock, with the Cloudflare variables unset.

#### Verdict

**Merge after fixes.** No finding lets an attacker get a token, reach another tenant, widen a grant,
bypass `agentsMayApply` or make the server follow a redirect or read past its bounds. One medium finding
(A1) needs fixing first: any single network can stop Claude, ChatGPT and VS Code from connecting by URL
at its Cloudflare location. Fix it, and add the two missing tests (A8). The low findings can be fixed
now or recorded as known risks in `control/README.md` and `mcp/README.md`.

#### Findings

##### A1. Medium: anyone can drain the per-host CIMD fetch budget and block the real clients' documents

- **Where:**
  - `control/src/cimd.ts:204`, the `limitDocumentFetch(env, host)` call;
  - `control/src/cimd.ts:202`, where an expired cache entry is dropped before the limiter;
  - `control/src/ratelimit.ts:315`, which keys the budget `d:<host>` in `OAUTH_RL_SOURCE`, 120 per 60 s per location;
  - `control/src/ratelimit.ts:265`, the pre-existing rule that Workers egress is not counted by source.
- **Attack:** the budget is keyed by host alone, and fetches that fail count against it just as fetches that succeed do.
  1. From one IPv4 address, send `GET /oauth/authorize?client_id=https://claude.ai/x<i>&redirect_uri=https://a.example/cb&...`
     120 times a minute, with a different `i` each time.
  2. Each request is a cache miss (a 404 is never cached), so each one spends a unit of `d:claude.ai`.
  3. 120 requests a minute is also exactly what the per-source limit allows that address, so the attacker's own budget is not the limit.
  4. For the rest of the minute, at that Cloudflare location, every person whose isolate does not hold
     `https://claude.ai/oauth/claude-code-client-metadata` gets a 503 page: "fetched documents from
     claude.ai too often".
  5. The same works against `chatgpt.com` and `vscode.dev`, and against every tenant at once.
  6. From a Worker it is cheaper still: requests from Workers egress are not counted by source at all.

  The client never sees the 503: it is a page for the person, so the client does not fall back to DCR.
- **Reproduced:** with the test limiter (limit 5), five `clientDocument` calls for 404 paths on one
  host, then the real document URL on the same host: `{"ok":false,"transient":true,"why":"This server
  fetched documents from claude….example.com too often in the last minute.","retryAfterS":60}`.
  The probe file was removed afterwards.
- **Fix:**
  - Key the low budget by URL (`d:<sha256(url)>`), and keep a larger host budget that only failed fetches spend.
  - When the limiter refuses, use the last valid copy (stale-if-error): keep the expired entry until a
    new fetch succeeds, and drop it only when the document turns invalid.
  - Optionally, pre-seed or pin the known clients' documents.
  - Add a test: N failing paths on one host must not block a URL on it that was valid before.

##### A2. Low: the unauthenticated authorization page reports the status of an arbitrary https fetch

- **Where:** `control/src/cimd.ts:216–237` (`why` strings) and `control/src/oauth-http.ts:266`.
- **Attack:** `GET /oauth/authorize?client_id=https://target.example/any/path` answers, with no credential, with one of:
  - "HTTP 404", "HTTP 401" or "HTTP 403";
  - "answered with a redirect (HTTP 302)";
  - "not served as JSON";
  - "larger than 5120 bytes";
  - "not valid JSON";
  - "names another client_id".

  This lets anyone probe paths on any public https host from Cloudflare's egress addresses. Hosts that
  allowlist Cloudflare, or that rate-limit by client address, see viz instead of the prober. The
  amount is bounded by A1's limits, and port 443 only. The draft says the result of a failed fetch must
  not go back to the client. Here it goes back to the browser, which is the attacker.
- **Fix:** for an untrusted requester, answer two messages only: "could not be fetched, try later"
  (transient) and "is not a usable client document" (terminal). Log the detailed reason for the operator
  without the URL, or show it only for a 2xx JSON response.

##### A3. Low: an older snapshot can roll a bound CIMD client back to redirect URIs it has since dropped

- **Where:** `control/src/ops-oauth.ts:261–266` (age check only) and `:322–325` (UPDATE from the snapshot).
- **Attack:**
  1. A client removes a redirect URI from its document, for example a host it lost.
  2. Within 60 minutes of an earlier authorization page, a request handle carrying the older snapshot is approved.
     The person may approve an older pending link, or an attacker may send one.
  3. The approval rewrites the bound row's `redirect_uris` and `name` to the older document.

  The isolate cache can be up to 3,600 s old when the snapshot is made, so the URIs approved may be up to about 2 hours stale.
  Existing grants are not affected, and a person still approves.
- **Fix:**
  - Store the snapshot's `iat`, or a document hash with its `iat`, on the client row.
  - Refuse, or ignore for the UPDATE, a snapshot older than the stored one.
  - Do not cache a document past the next authorization for a client already bound. Alternatively, cap `cacheMaxSeconds` for this use at the 300 s default.

##### A4. Low: D101 can evict a DCR client that keeps its client id, and it then cannot be approved again

- **Where:** `control/src/ops-oauth.ts:273–279` (eviction), and the 24 h check at `:268–270`, which applies only to unbound clients.
- **Failing input:** a DCR client that persisted its `vzk1.` id more than 24 hours ago, whose grant has ended,
  in a tenant at 50 clients. Another approval evicts it, which is now possible at any time after its grant ends
  (before D101 it was kept for 30 days). Its next approval fails 422 `registration-expired` ("Ask the
  application to connect again"). That error reaches the approving person, not the client. The authorize page
  does not check the age, so the client is never told to register again.

  Grants of the evicted client stay as rows with no client and show as "unknown application" until they are deleted.
- **Fix:**
  - Evict only clients whose last grant ended more than some days ago, or prefer CIMD clients and DCR clients
    registered in the last 24 hours, because both can bind again.
  - Alternatively, make the authorize page refuse an unbound registration older than 24 hours, so the client
    re-registers when its user retries.
  - Record the remaining case in the README.

##### A5. Low: D102 brings back any grant approved for `https://vis.bitcru.sh/mcp` before D75, without a person acting

- **Where:** `control/src/ops-oauth.ts:445` and `:477`, where `servedResource` now accepts the alias resource.
- **Attack:** a refresh token for such a grant was answered `invalid_grant` from D75 on. Under D102 it is
  accepted again, at vis only, if the grant has not expired (90 days) and was used within 30 days
  (the idle sweep). People who reconnected after D75's notice probably left the old grant unrevoked. A copy of its
  refresh token, if one leaked, works again. The repository contradicts itself on whether this can happen in production:
  - `control/README.md` says the OAuth endpoints have not run on Cloudflare;
  - DESIGN.md says control was deployed to production on 2026-11-28.
- **Fix:** accept alias-resource grants only if they were created after the D102 release (a `created_at`
  cutoff in `servedResource` for grants), or revoke pre-D75 vis grants in a migration with an audit row.
  Then state in D102 which of the two is true.

##### A6. Low: following the cursor of `propose_dashboard_change` stores another proposal

- **Where:** `mcp/src/tools/write.ts:164` (`cursorOf`) and `:282–291`. Paging re-runs the whole call, including `POST …/proposals`.
- **Reproduced:**
  1. `propose_dashboard_change` with 12 named changes and `max_tokens: 200` returned "Truncated… Call again with cursor …".
  2. Calling again with that cursor returned a second "proposal … created".
  3. `GET /proposals` listed 2 open proposals.

  An agent that follows the cursor duplicates proposals and can fill `maxOpenProposalsPerDashboard`.
  `apply_dashboard_change` with a cursor re-applies too, and is stopped only by the stale base (409) or by `dashboard-exists`.
  The behaviour predates the branch (it was `write_dashboard`), but D105 claims each tool's effect is true
  of every call.
- **Fix:** a writer does not page its own write. Either:
  - put the proposal or revision id in the cursor and, when a cursor is present, re-read the result from it instead of writing again; or
  - return the bounded summary without a cursor, and say `idempotent: false` with a note.

  Add a test that counts proposals after following a cursor.

##### A7. Low: the consent page says the document's host is verified without saying what that is worth

- **Where:** `control/src/oauth-http.ts:320–323`.
- **Attack:**
  1. A document at `https://<user>.github.io/claude/client.json`, `*.pages.dev`, `*.workers.dev` or `*.vercel.app`
     names itself "Claude Code". These hosts serve user files as `application/json`.
  2. The page says "viz fetched the application's description from <user>.github.io: that address is verified".
  3. Conversely, `client_id=https://claude.ai/oauth/claude-code-client-metadata` with
     `redirect_uri=http://localhost:<any port>/callback` (D100) shows "claude.ai … verified", while the code goes to
     whatever listens on that port.

  The loopback warning is present. Nothing says that the redirect host differs from the document host.
- **Fix:**
  - Change the wording to "fetched from X; anyone who can publish files at X could have written this".
  - Add a line when the redirect URI's host differs from the client id's host. The draft recommends showing this.

##### A8. Low: tests with no teeth (mutation survivors, below)

- **K10:** if the snapshot and its age were required only for unbound CIMD clients, no test would fail. The
  test "approve refuses … missing, forged, for another client, or older than the limit" runs before the client is bound.
  - Fix: run the same variants again after a first approval has bound the client (`cimd.test.ts:505`).
- **K30:** the "at least two DNS labels" rule (`control/src/cimd.ts:78`) has no test of its own. `https://printer/x`
  passes every test when the rule is weakened.
  - Fix: add single-label, non-special names to the refused list.

#### Mutants

The mutants were applied one at a time to the copy, never to the worktree, and the copy was restored after each one.
Each mutant ran against two groups of suites, each with a fresh module cache:
- control: `cimd`, `loopback`, `alias`, `oauth`, `moved` (169 tests; the unmutated copy passed 169 of 169);
- mcp: `oauth`, `annotations`, `write`, `clients`, `protocol` (73 tests; 73 of 73 unmutated).

These mutants are mine; they do not repeat the author's C1–C24. Results are in `results.tsv` and the logs in `logs/`.

| # | Mutant | Result (tests failing) |
|---|---|---|
| K1 | per-host limit keyed by the whole URL | killed, `cimd` per-host limit (1) |
| K2 | cache entry used after its expiry | killed, `cimd` cache (2) |
| K3 | cache keyed by path only (cross-host poisoning) | killed, `cimd` cache LRU (1) |
| K4 | body read without the deadline | killed, `cimd` trickling body (1, after 60 s) |
| K5 | normal-form check `u.href !== id` removed | killed, `cimd` URL rules (3) |
| K6 | printable-ASCII check removed | **survived: equivalent.** Tabs and newlines are stripped and spaces and non-ASCII characters percent-encoded or punycoded by the parser, so `href !== id` refuses the same inputs |
| K7 | `client_secret` in a document accepted | killed, `cimd` (1) |
| K8 | shared-secret method accepted | killed, `cimd` (1) |
| K9 | `none` method not required | killed, `cimd` (1) |
| K10 | bound CIMD client: snapshot presence and age not checked | **survived: real gap (A8)** |
| K11 | bound CIMD client keeps its stored redirect URIs | killed, `cimd` end to end (1) |
| K12 | eviction DELETE omitted | killed, `oauth` D101 (2) |
| K13 | eviction DELETE without `tenant` in WHERE | **survived: equivalent.** One tenant per object; the code as written names the tenant |
| K15 | eviction counts an expired grant as live | killed, `oauth` D101 (1) |
| K16 | eviction not recorded in the audit row | killed, `oauth` D101 (1) |
| K17 | client bound checked with `>` (51 clients) | killed, `oauth` D101 and bounds (3) |
| K18 | introspection accepts any served resource (a vis token at viz) | killed, `alias`, `moved` (2) |
| K19 | grant stores the origin's resource, not the one requested | killed, `alias` (1) |
| K22 | authorize: `redirectProblem` pre-check removed | killed, `loopback` (1) |
| K25 | per-host limiter skipped | killed, `cimd` (1) |
| K30 | single-label hosts accepted | **survived: real gap (A8)** |
| K36 | code exchange skips the served-resource check | killed, `moved` (1) |
| M1 | `resourceConfig` ignores the alias host | killed, `clients` (3) |
| M2 | `resourceConfig` trusts any Host | killed, `clients` and others (15) |
| M3 | OAuth step-up 403 skipped | killed, `oauth` (3) |
| M4 | dispatcher scope check removed | killed, `oauth`, `write` (3) |
| M5 | apply: `mayApply === false` check removed | killed, `write` (1) |
| M6 | apply: both `mayApply` checks removed | killed, `write` (3) |
| M7 | preview of an edit is not a dry run | killed, `write`, `annotations` (7) |
| M8 | preview of a new dashboard is not a dry run | killed, `annotations`, `write` (2) |
| M9 | `write_dashboard` resolves to the apply tool | killed, `annotations` (1) |
| M10 | apply tool needs only `dashboards:write` | killed, `annotations`, `write` (3) |
| M11 | OAuth lists only the grant's tools (D104 reverted) | killed, `annotations`, `oauth` (3) |
| M12 | root PRM answers /mcp's document | killed, `clients`, `oauth` (2) |
| M13 | apply tool's own `dashboards:apply` check removed | **survived: equivalent.** The dispatcher checks the tool's scopes, which include `dashboards:apply` |
| M16 | introspection always asks for the origin's resource | killed, `clients` (2) |

36 mutants: 31 killed, 5 survived. Of the 5, two are real gaps (K10, K30) and three are equivalent (K6, K13, M13).
No mutant was run on the gateway: the author's D102 gateway mutants cover it, and this review read its code.

#### What I checked and found sound

##### CIMD URL parsing (`clientIdUrlProblem`)

The only check is `new URL(id).href === id`, together with an ASCII-only rule, and the parser that checks
the string is the one `fetch` uses. So every rewriting form is refused, as probed with the WHATWG parser:
- backslashes (`\@`, `https:/\`) and tabs or newlines;
- percent-encoded hosts and percent-encoded dot segments (`%2e%2e`);
- upper case, `:443`;
- `0x7f.1`, `127.1`, `2130706433`.

Also:
- `[…]` literals, including IPv4-mapped addresses, are refused; IPv6 zone ids do not parse.
- A trailing dot leaves an empty label, which is refused.
- Userinfo, query, a bare `?` and a bare `#` are refused.
- Special-use TLDs are refused, and so are the deployment's own hosts, compared exactly.

A query is never allowed, so a fetch cannot re-enter `/oauth/authorize`. A name on another account that
points at viz by CNAME is refused by Cloudflare itself. Stage deploys expose only the gateway on workers.dev,
and that is the stage's `PUBLIC_URL`, which is refused as an own host.

##### The fetch

- Only `redirect: "manual"` is used, and every 3xx is refused.
- One AbortController deadline covers both the headers and the streamed body; mutant K4 proves the second part.
- The body is capped while it streams, after decompression. `Content-Length` is checked first, and a header that is not a number falls back to the stream cap.
- 200 only. JSON media type only, either `application/json` or `+json`.
- The body is decoded as strict UTF-8.
- Errors are never cached. No body content is echoed back.

`global_fetch_strictly_public` is the default from compatibility date 2026-08-04: I read this from the
workerd 1.20261117.1 binary's flag table, so it is secondary evidence. Control's compatibility date is 2026-10-01, so
same-zone fetches go through the front door rather than straight to an origin. Resolution to private
addresses cannot be checked in a Worker, and D99 says so honestly.

##### Cache

The cache is keyed by the exact URL, holds only valid documents, and is bounded by entry count, TTL and LRU.
The documents are public, so there is nothing to poison across tenants.

##### Snapshot

- It is HMAC-SHA-256 under a key derived by HKDF with its own salt, separate from the registration and credential keys.
- `vzd1.` cannot be confused with `vzk1.`.
- It is verified in constant time with `crypto.subtle.verify`.
- It signs `{v, cid, name (cleaned), uris, iat}`. `cid` must equal the request's `client_id`, and the age is at most 60 minutes, checked for bound and unbound clients alike.
- It may be replayed across tenants, which is harmless because the document is public.
- `redirect_uri`, scope and challenge are not signed. They are checked again at approval against the snapshot's URIs and the approver's key, as for DCR.
- The approval fetches nothing, so there is no TOCTOU between what the person read and what is bound.
- The token endpoint takes the URL as an opaque string that must equal the grant's client.

##### Loopback any-port rule (D100)

- It applies only to `localhost`, `127.0.0.1` and `[::1]`, with the same host as registered and the same path and query.
- `localhost.evil`, `127.0.0.2`, `LOCALHOST`, `[0::1]`, `localhost:1@evil` and `:99999` all fail. Some fail the regex, some fail `redirectProblem` (which still runs at approval in `decodeRequest`), and some fail URL parsing.
- The code is bound to the exact URI, and the token endpoint compares it exactly.

##### Audience and issuer (D102)

- Each grant stores one resource, and introspection compares it exactly. A vis token is `audience`-inactive at viz and the reverse is also true; K18 shows the test catches this.
- The token endpoint refuses another `resource` as `invalid_target`.
- There is one issuer, and `iss` is that issuer.
- The PRM on vis names viz as the authorization server, and the AS paths on vis are 308 to viz, so there is no mix-up.
- The host only selects the audience string. The tenant still comes from the credential.
- An unreadable alias list fails closed in control, mcp and the gateway.
- `configure.mjs` gives the list only to Workers that declare it, writes `[]` in stages, and refuses overrides from stage vars.

##### Root PRM 404 (D103)

It is correct under RFC 9728 §3.3, and every 401 names the path form.

##### Eviction (D101)

- It is inside the approval's transaction and rolled back by `dryRun` and by any later refusal.
- `tenant` is named in every WHERE: the DELETE, the subquery and the UPDATE.
- A pending code implies a live grant, so it is protected, and so is a suspended grant.
- Only an admin person's approval can trigger an eviction.
- The audit row carries `evictedClient`.

##### Tools (D104 and D105)

- Listing more tools grants nothing. Step-up returns 403 before dispatch, and the dispatcher checks scopes again, so an oversized or batched body that skips step-up still hits the dispatcher.
- Preview is a control-plane `dryRun`: a rolled-back transaction, with no proposal or audit written. M7 and M8 are caught.
- Apply needs `dashboards:apply`, a `mayApply === true` answer from `whoami`, and control's own agent-to-proposal rule. These are three independent layers.
- The annotations match behaviour, and the old name `write_dashboard` fails closed with a pointer to the new tools on both MCP and REST. No other reference to it remains outside tests and docs.

##### Protocol era

- The 401 comes before version negotiation and the header checks.
- A mismatched `Mcp-Name` or `Mcp-Method` is -32020, and the tool is not run.
- Step-up reads the same body the SDK dispatches, so a header that disagrees cannot bypass a scope check.

#### Housekeeping

The scratch tree, which held symlinked `node_modules` and its caches, was deleted at the end. This file,
`mutants.json`, `mutate.mjs`, `results.tsv` and `logs/` remain under this directory. No server was
started, nothing was deployed, and `/home/user/viz-mcpauth` is unchanged (`git status` is clean).

## Security review of MCP clients added by URL, round 2 (2026-12-10)

The same reviewer re-checked the fixes at `4e8abf2` (diff `091c543..4e8abf2`), with probes and mutants
on a fresh copy. Verdict: **merge after fixes**: A2, A5, A6, A7 and A8 hold; A1 is fixed except for
documents served `no-store` (B1, medium); the stale copy A1 added can be pinned (B2); A3 compared the
signing time, not the fetch time (B3); B4 to B6 lower. The review is copied whole below, headings
demoted; its probes, `results.tsv` and logs stayed in the reviewer's scratch area. Every finding was
fixed in one revision (`9b9b140` contracts, `13af188` control, `edd1a0e` mcp, `e680606` a test, and the
documents after them), together with the design review of the consent page below.

### Dispositions, round 2

| Finding | Disposition |
|---|---|
| B1 (medium) a `no-store` document blocked by one network | **Fixed** as the reviewer proposed first (D99 point 6). The per-URL budget is keyed by URL and source network (`d:u:<hash>:<network>`, `OAUTH_RL_SOURCE`, 120 a minute), then by URL from every network on the larger binding (`d:U:<hash>`, `OAUTH_RL_SOURCE_48`, 1,200 a minute per location), so one network spends only its own share and a botnet still cannot make viz fetch one URL without bound. The network is the one the page already limits (D70's `sourceNetwork`: an IPv4 address, an IPv6 /64, or `workers`). The reviewer's reproduction is a test: five fetches of a `no-store` document from one network, then another network's request is fetched and served; and eight in all from several networks then refuse. Residual: requests from Workers egress share one network key (`workers`), as everywhere in D70; some 1,200 a minute from many networks still refuse one URL at a location for the minute. Mutants C37, C38 |
| B2 (low-medium) the stale copy pinned | **Fixed** as proposed. A URL whose copy this isolate holds is fetched under its own budget even while its host's failure budget refuses, so a withdrawn or changed document is seen at the next request for it. The stale copy is served only when that URL's own fetch fails transiently or its own budget refuses. `CLIENT_METADATA.staleMaxSeconds` is 3 hours (was 24). The page says when it shows a stale copy: "This is the copy viz read at HH:MM UTC. viz could not read the address again just now." Tests: the withdrawn-document probe (the held URL is fetched past the host's spent failure budget, finds 404, and its copy is dropped), the own-budget stale test, and the page test. Mutants C39, C40 |
| B3 (low) a cached copy rolls a client back | **Fixed** as proposed. `Cached` carries the content's fetch time; the snapshot signs it as its own field `fetched` (never after `iat`; required, refused when missing or later than `iat`; `id.oauth-client-document` 1 gains the field before format 1 is released, and the golden file was regenerated in Node independently of the Worker's code). Bound-client updates are ordered by `fetched`, and `registered_at` stores it. The reviewer's reproduction is a test: the older content, signed later from another isolate's cache, changes nothing and its dropped redirect URI is refused. The optional refusal of a snapshot much older than its signing was not added: the stale line on the page says it instead. Mutants C41 to C43 |
| B4 (low) registrations fill the tenant again after 24 h | **Fixed** as proposed (D101 rewritten, saying it replaces the second form). When no client with no live grant qualifies under the 7-day rule, the least recently used one is evicted all the same; 409 only when all 50 hold a live grant. The "never fills the tenant" text in D101 and `contracts/oauth.ts` is corrected. Test: the reviewer's case (50 registrations three days old, grants revoked two days ago) evicts one; 50 live grants refuse. Mutants C44, C45 |
| B5 (low) N3, N5, N20 survive | **Fixed: a test for each.** N3: a held copy, then a valid `no-store` answer, then a failing fetch serves nothing stale. N5: the B3 test approves two successively newer snapshots and then an intermediate one, which changes nothing. N20: a code whose grant's creation time is set before the cutoff is refused at the exchange with `invalid_grant`. All three are among the mutants below |
| B6 (info) writers advertise `cursor` | **Fixed.** `propose_dashboard_change` and `apply_dashboard_change` have their own input schema without `cursor`; the preview keeps it; the runtime refusal stays. Test: "the writers do not advertise cursor; the preview does (round 2, B6)". Mutant M15. The A2 oracle (503 or 400, and the time) is accepted as the reviewer says |

### Mutants after round 2

All mutants were rerun on a fresh copy of `e680606` outside git, one at a time, each with its own
module cache, at most 2 workers, under the machine lock. Control (C1–C47, the first reviewer's K10 and
K30, and the second round's N3, N5 and N20, against `cimd`, `loopback`, `alias`, `oauth` and `moved`,
188 tests): **52 of 52 killed**; N3, N5 and N20 by the tests B5 asked for. mcp (M1–M15, 75 tests):
**14 of 15 killed**; M14 (a writer accepts a cursor) survives and is **equivalent** after B6: the
writers' schema no longer has `cursor` and refuses unknown arguments, so the argument check refuses a
cursor first with the same answer, and nothing is written. Gateway G1 and G2: killed. The new
mutants, C37–C47 and M15, are one or more per fix (B1: C37, C38; B2: C39, C40; B3: C41–C43; B4:
C44, C45; C2: C47; C3: C46; B6: M15). Tables: `control/README.md` and `mcp/README.md`,
"Verification". Suites at the pushed head: control 406 of 406, mcp 250 of 250, deploy 374 of 374 and
237 of 237 (node), `tsc` clean in each. The reviewer's other round-2 mutants were not rerun.

### Round 2: re-check of the fixes (head `4e8abf2`, diff `091c543..4e8abf2`)

I read the dispositions in `design/REVIEW.md` and D99, D101 and D102 as rewritten, and the source diff.
Probes and mutants ran on a fresh `git archive` copy under `round2/`. Each run had its own module cache,
at most 2 workers and the machine lock, with the Cloudflare variables unset. The unmutated copy passed
180 of 180 control tests (`cimd`, `loopback`, `alias`, `oauth`, `moved`) and 74 of 74 MCP tests
(`oauth`, `annotations`, `write`, `clients`, `protocol`). The probe files were deleted after their runs,
and the worktree is unchanged.

#### Verdict, round 2

**Merge after fixes.** A2, A5, A6, A7 and A8 are fixed, and the fixes hold. A1 is fixed for documents a
cache may keep, but not for documents served `no-store` (B1, medium). The stale copy that A1 added can be
pinned by an attacker after its owner withdraws or changes it (B2). The A3 fix compares the time a
snapshot was signed, not the time the content was fetched, so a cached or stale copy still rolls a client
back (B3, reproduced). Fix B1 to B3, and add the tests named in B5. B4 and B6 can be recorded as risks.

#### The earlier findings

| Finding | Round 2 |
|---|---|
| A1 | **Partly fixed.** The made-up-path attack on a host is gone: failing paths spend only `d:f:<host>`, and my mutant N18 (key by host again) is killed by the reviewer's own reproduction. The residual the author states holds: some 1,200 failures a minute block a *first* fetch on that host, per isolate that saw a failure. Two new problems remain, B1 and B2 |
| A2 | **Fixed.** One text for every terminal failure and one for every transient one; the detail goes only to the log, without the URL. Mutant N13 is killed. What is left is a two-way oracle, low and acceptable: a 503 means 5xx, 429, a timeout or the network, a 400 means anything else, plus the response time |
| A3 | **Fixed for snapshots made at different times, but not for content fetched at different times (B3).** Mutant N4 is killed; mutant N5 survives (B5) |
| A4 | **Fixed as designed, with a cost the decision does not state (B4).** Mutants N8, N9 and N10 are killed |
| A5 | **Fixed.** `grantServed` applies the cutoff at code exchange, at refresh and at introspection. Origin grants are unaffected, and the cutoff falls exactly between D75's release and D102's. The production claim holds as far as the repository records it (secondary): `deploy/README.md` ("The first release over the 2026-11-19 production") says the owner deployed fb77292 on 2026-11-19 with `OAUTH_CLIENT_KEY` set and `/oauth/register` advertised, and fb77292's `control/wrangler.jsonc` has `PUBLIC_URL` `https://vis.bitcru.sh`. So any grant from then until 2026-11-28 is for the vis resource, and the cutoff refuses it. Mutants N6, N7 and N19 are killed. N20 (the cutoff skipped at code exchange) survives, but is unreachable today: a code lives 12 minutes, and every pre-cutoff code expired before the cutoff was written |
| A6 | **Fixed.** A writer refuses a cursor before anything is written, and issues none. Mutants N16 and N17 are killed. One small leftover is noted in B6 |
| A7 | **Fixed.** The wording is right, and a NOTE line appears when the redirect host differs from the publisher's host (always so for loopback). Mutant N15 is killed |
| A8 | **Fixed.** K10 is killed (1 test) and K30 is killed (3 tests), rerun here |

#### New findings

##### B1. Medium: a `no-store` document, such as VS Code's, can still be blocked by one network

- **Where:** `control/src/cimd.ts:222` (`limitDocumentFetch(env, id)`, keyed `d:u:<hash>` in `OAUTH_RL_SOURCE`, 120 a minute per location).
- **Attack:** a document served `no-store` is never cached, so every authorization for it is a fetch, and every fetch spends the one per-URL budget that all networks share.
  1. Request `GET /oauth/authorize?client_id=https://vscode.dev/oauth/client-metadata.json&…` 120 times a minute from one IPv4 address. That is exactly that address's own per-source limit.
  2. This spends `d:u:<vscode url>` at that location.
  3. Every VS Code user there then gets the 503 "try later" page.

  The stale copy does not help, because `no-store` keeps none. The author's own record (`cimd.test.ts:366`) says VS Code's document is `no-store,no-cache,max-age=0`. From Workers egress, which is not counted by source, it is free.
- **Reproduced:** with the test limiter (5), five fetches of a `no-store` document, then the victim's request: `{"ok":false,"transient":true,"why":"This document was fetched too often in the last minute.","retryAfterS":60}`, with 5 fetches made.
- **Fix:** key the per-URL budget by source network too (`d:u:<hash>:<network key>`), so a network can spend only its own share. The target host stays bounded by each network's limit and the failure budget. Otherwise, give URLs whose last fetch succeeded a much larger budget. Add the probe above as a test.

##### B2. Low-medium: the stale copy can be pinned after its owner withdraws or changes the document

- **Where:** `control/src/cimd.ts:214–223` and `:240`, `STALE_MAX_MS` = 24 h at `:140`.
- **Attack:** the failing-host gate at `:219` stops *every* fetch on the host, including a URL whose held copy is past its freshness, and then serves that copy.
  1. The owner of `https://h/client.json` takes the document down (404) or narrows its `redirect_uris`, for example after losing a redirect host.
  2. Anyone keeps `d:f:h` spent with failing requests for made-up paths on `h`: about 1,200 a minute per location, or free from Workers egress.
  3. Every isolate holding the old copy keeps serving it without ever fetching again, for up to 24 h past its freshness.

  With no attacker, the next fetch would see the 404 and drop the copy. The same applies to a document that turns `no-store`. It also applies to poisoning: a copy fetched during a short compromise of the client's host, or a poisoned CDN entry there, lives up to 25 h instead of 1 h, and can be held there on purpose.
- **Reproduced:** a document was fetched with `max-age=300`, then the owner served 404. Nine failing paths on the host followed, 400 s later. A request for the document then returned `{"ok":true,…,"fromCache":true,"stale":true}`, and no fetch of it was made.
- **Fix:**
  - Let a URL with a held copy bypass the failing-host gate, so it is fetched under its own per-URL budget. A refusal by that budget can only come from requests for the URL itself, and in the isolates they reach those requests find the withdrawal.
  - Serve the stale copy only when the URL's own fetch fails transiently, or when its own budget refuses.
  - Shorten `STALE_MAX_MS` (1–6 h).
  - Say on the consent page when the description is a stale copy (`stale: true` is returned but never used).

##### B3. Low: the A3 fix is bypassed by a cached or stale copy, because a snapshot is stamped when it is signed, not when the content was fetched

- **Where:** `control/src/oauth-http.ts:319` (`iat: Math.floor(Date.now() / 1000)` for content that may come from the cache) and `control/src/ops-oauth.ts:284` (`newer` compares that `iat` with `registered_at`).
- **Attack:**
  1. Isolate X holds the old document (URIs A and B, `max-age=3600`). The owner then drops B.
  2. A person approves a request whose snapshot came from another isolate with the new document, which sets `registered_at`.
  3. Any authorization page served by X signs the old content with the current time. It is "newer", so approving it rewrites the client to A and B again and issues a code for B.

  The window is the cache lifetime (up to 1 h), or up to 25 h with B2's stale copy.
- **Reproduced:** row `New, [A]` after the fresher approval. Then authorize, redirecting to the dropped `https://app.example.com/dropped`, was served from X's cache and approved with **201**. The row became `Old, [A, B]`.
- **Fix:** carry the content's fetch time in `Cached`, and sign it in the snapshot as its own field (`fetched`) beside `iat`. Order bound-client updates by `fetched` and store that in `registered_at`. Optionally refuse a snapshot whose `fetched` is more than a short time older than `iat`, or show it as stale.

##### B4. Low: after the A4 change, a client that re-registers on each connection fills the tenant again once its registrations are over 24 hours old

- **Where:** `control/src/ops-oauth.ts` `inertClient`. D101 "Why" and `contracts/oauth.ts:110` still say such a client "never fills the tenant".
- **Failing input:** a tenant with 50 registered clients, registered three days ago, each with its grant revoked two days ago. This is a client that registers anew on each connection and disconnects cleanly, more than 50 times within a week.
- **Reproduced:** a new client's approval is refused **409 `too-many-clients`**, and keeps being refused until the oldest grant ended more than 7 days ago. Before A4 it would have evicted one; before D101 the refusal lasted 30 days.
- **Fix:** when no client qualifies, fall back to evicting the least recently used client with no live grant instead of refusing. That client, if it keeps its id, then gets the 422 whose text now says to remove viz from the application and add it again. That is less harmful than refusing every new client for up to 7 days. If the trade-off is kept as it is, correct the D101 "Why" and the contract comment, and add a test for the case over 24 h.

##### B5. Low: tests with no teeth around the fixes

- **N5:** if the approval did not advance `registered_at` after binding, every test would still pass. The A3 test never approves two successively newer snapshots and then an intermediate one. Add one.
- **N3:** if a valid `no-store` answer did not drop a held copy, every test would still pass, although the disposition claims that it does. Add a test: a held copy past freshness, then a `no-store` answer, then no stale copy served.
- **N20:** the cutoff at code exchange has no test. It is unreachable today because codes live 12 minutes. A unit test with a forged old code row would pin it.

##### B6. Info

- The writers' input schema still advertises `cursor` (`mcp/src/tools/write.ts:110`, the `INPUT` shared with the preview), though they always refuse it. Give the writers their own schema without it.
- A2's 503-or-400 split and the response time are what is left of the oracle. That is acceptable.

#### Mutants, round 2

21 were run (K10 and K30 again, and N1 to N20 around the new code): 18 killed, 3 survived.

| # | Mutant | Result |
|---|---|---|
| K10 | bound CIMD client: snapshot not required | killed (1) |
| K30 | single-label hosts accepted | killed (3) |
| N1 | a terminal failure keeps serving the stale copy | killed (1) |
| N2 | the stale copy is served with no age bound | killed (1) |
| N3 | a `no-store` success keeps the held copy | **survived (B5)** |
| N4 | A3: every snapshot counts as newer | killed (1) |
| N5 | A3: the UPDATE does not advance `registered_at` | **survived (B5)** |
| N6 | A5: introspection ignores the cutoff | killed (1) |
| N7 | A5: the cutoff is ignored everywhere | killed (1) |
| N8 | A4: the 7-day rule is off (any registered client can be evicted) | killed (1) |
| N9 | A4: document clients are not evictable early | killed (1) |
| N10 | A4: young registrations are not evictable early | killed (2) |
| N11 | A1: the failing-host gate is removed | killed (1) |
| N12 | A1: the failure budget is never spent | killed (1) |
| N13 | A2: the terminal page reveals the reason | killed (2) |
| N15 | A7: the NOTE line is removed | killed (1) |
| N16 | A6: writers accept a cursor | killed (1) |
| N17 | A6: writers issue a cursor | killed (1) |
| N18 | A1: the per-URL budget is keyed by host again | killed (3) |
| N19 | A5: refresh ignores the cutoff | killed (1) |
| N20 | A5: code exchange ignores the cutoff | **survived** (unreachable today; B5) |

Results are in `round2/results.tsv` and the logs in `round2/logs/`.

## Security review of MCP clients added by URL, round 3 (2026-12-10)

The same reviewer re-checked the round-2 fixes at `343f1f5` (diff `4e8abf2..343f1f5`), with probes and
mutants on a fresh copy. Verdict: **merge after fixes**: B2 to B6 are fixed and hold; B1 is fixed for
IPv4 but not for IPv6 (C1, medium); five mutants survive (C2); the approval answer does not carry the
stale notice (C3, information, the design review's R2-1). The review is copied whole below, headings
demoted; its probes, `results.tsv` and logs stayed in the reviewer's scratch area. Every finding was
fixed in one revision (`a0e0494` contracts, `f4f6577` control, and the documents after them),
together with round 2 of the design review of the consent page below.

### Dispositions, round 3

| Finding | Disposition |
|---|---|
| C1 (medium) one IPv6 /48 spends a URL's whole budget | **Fixed** as the reviewer proposed first: the network a document fetch is counted by is the IPv6 /48 (`documentNetwork` in `control/src/ratelimit.ts`: the /48 key D70 already computes, an IPv4 address as it is, `workers` for Workers egress), so `d:u:<hash>:<network>` (120 a minute) is per /48, and one /48 or one IPv4 address spends at most 120 of a URL's 1,200 at a location. Blocking a URL there for everyone takes ten distinct /48s or IPv4 addresses keeping it up all minute. The page's own source limits are unchanged (120 per /64, 1,200 per /48). The "one network spends only its own share" wording in D99 point 6 and `control/README.md` "Still possible" now says what one /48 can do. Tests: `documentNetwork`'s answers in `ratelimit.test.ts`; in `cimd.test.ts` an HTTP test through `worker.fetch` and `/oauth/authorize` with `CF-Connecting-IP` and the test limits: five authorizations of a `no-store` document from one /64 are fetched and spend its /48's share (5 under the test limits), a sixth from another /64 of the same /48, which the page's own limits still let through, gets 503 with no fetch, and then an IPv4 address and another /48 are each still fetched and served. Mutant C48 (the /64 again) |
| C2 (low) P3, P4, P11, P12, P14 survive | **Fixed: a test for each.** P3 and P4 by the C1 HTTP test above. P14 by an end-to-end test: the document served with `max-age=300` is authorized and approved; newer content (a hand-signed snapshot fetched a second later) is approved; then, two seconds on, the page authorizes again from its cache, and its snapshot signs the first fetch time with `iat` at least two seconds later and `stale: false`; approving it leaves the client's name and `registered_at` at the newer content. P11 and P12 by the B3 test's advancing steps, which now sign `iat` 20 seconds after `fetched` and check that `registered_at` is the fetch time |
| C3 (info) the answer does not carry the stale notice | **Fixed** by the design review's R2-1 (below): the snapshot signs `stale`; the answer's `warnings` carry the page's stale sentences, and `publishedOn.readAt` says when the content was read. The second point of C3 (Workers egress can make viz fetch distinct public URLs 1:1) is unchanged and documented in `control/README.md` |

### Mutants after round 3

All mutants were rerun on a fresh copy of `cd09653` outside git, one at a time, each with its own
module cache, at most 2 workers, under the machine lock; the copy was checked unchanged afterwards.
Control (C1–C55, the first reviewer's K10 and K30, the second round's N3, N5 and N20, and this
round's P3, P4, P11, P12 and P14 as the reviewer defined them, against `cimd`, `loopback`, `alias`,
`oauth` and `moved`, 191 tests): **67 of 67 killed**. The five survivors of round 3 are killed by the
tests C2 asked for: P3, P4 by the HTTP test through `/oauth/authorize`; P11, P12 by the B3 test's step
with `iat` after `fetched`; P14 by the end-to-end cache test. The new mutants, one or more per fix:
C48 (C1: the share per /64 again), C49 to C52 (R2-1: `stale` not signed, the answer without the stale
sentences, a snapshot without `stale` accepted, `readAt` the approval time), C53 (R2-3: the stale line
without its age), C54 (R2-4: the sign-in sentences joined), C55 (R2-5: the URL-rule page's old last
sentence). mcp (M1–M15, 75 tests): **14 of 15 killed**; M14 is equivalent, as round 3 agreed.
Gateway G1 and G2 (103 tests): killed. Table: `control/README.md`, "Verification". Suites at `cd09653`:
control 409 of 409, mcp 250 of 250, deploy 418 of 418 and 245 of 245 (node), docs 24 of 24 and
`npm run check` (site.json current), `tsc` clean in each; after merging `origin/main` (`3baaeee`, PR
#32), deploy 418 of 418 and 246 of 246 (node), `tsc` clean, docs 24 of 24 and `npm run check`.

### Round 3 (head `343f1f5`, diff `4e8abf2..343f1f5`)

I read the dispositions in `design/REVIEW.md`, D99 point 6 and point 7, and the source diff of `contracts/oauth.ts`, `control/src/{cimd,ratelimit,ops-oauth,oauth-http}.ts`, `mcp/src/tools/write.ts` and `deploy/gateway/src/index.ts`. I set aside the docs merge, except where it touches auth. `site.json` claims no `/oauth` or `/.well-known/oauth-*` path, and the site answers only when `routeOf` is null. `MCP_OAUTH_PATHS` still holds the bare `/.well-known/oauth-protected-resource`.

How I ran it:
- A fresh `git archive 343f1f5` copy under `round3/tree`, with node_modules symlinked from the worktree.
- Each run had its own module cache, at most 2 workers and the machine lock, with the Cloudflare variables unset.
- Unmutated baselines: control 188 of 188 (`cimd`, `loopback`, `alias`, `oauth`, `moved`), mcp 75 of 75 (`oauth`, `annotations`, `write`, `clients`, `protocol`).
- Probes are in `round3/logs/probe3.log`, and their description is in `round3/probe3.test.ts`.
- Mutants are in `round3/results.tsv` and `round3/logs/`.

#### Verdict, round 3

**Merge after fixes.** B2 to B6 are fixed and hold.

B1 is fixed for IPv4, but not for IPv6 (C1, medium). The per-network share is counted per /64. One /48, or any delegation of 10 or more /64s (a /60 is enough), may send 10 × 120 = 1,200 requests a minute, which is exactly the per-URL total. So one home or VPS IPv6 prefix still blocks VS Code's `no-store` document at a location.

The fix is small: count the share per /48 for IPv6, and add an HTTP-level test. Two tests are missing:
- nothing checks that the authorization page passes the network at all (P3 and P4 survive);
- the B3 ordering is untested on its main path, a fresh cache hit (P14 survives).

#### The round-2 findings

- **B1. Partly fixed: see C1.** The details:
  - `firstRefusal` checks `d:u:<hash>:<network>` (120) before `d:U:<hash>` (1,200). A request refused by its network's share therefore does not spend the total, which is right.
  - Workers egress maps to one network, `workers`. It is not counted by source, but it can spend only its own 120 of the total. Probe P2: 5 allowed, then 503, and a victim on another network was still served afterwards. Workers egress is no lever on the total.
  - A missing header maps to `none` and an unparseable one to `unparsed`. Neither happens behind Cloudflare.
  - The IPv6 text is normalised: `2001:0DB8:…` and `2001:db8:…` give the same /64. `::ffff:a.b.c.d` maps to the IPv4 address.
- **B2. Fixed.**
  - A URL held in its stale window bypasses the failing-host gate and is fetched under its own budget (P5 and P6 killed).
  - The stale copy is served only on its own URL's transient failure or budget refusal (P7 killed).
  - `staleMaxSeconds` is 3 h.
  - The notice appears on the page. Probe P3 printed "This is the copy viz read at 03:55 UTC. viz could not read the address again just now." (P16 killed.)
  - The residual: the budget refusal can be forced (C1), so a withdrawn document's copy can still be served for up to 3 h past its freshness at that location, with the notice. Accepted as documented.
- **B3. Fixed; the test misses the main path (C2).** `fetched` is inside the HMAC payload, so it cannot be forged without `OAUTH_CLIENT_KEY`. `verifyDocument` requires it to be a safe integer no later than `iat` (P8 and P9 killed).
  - A replayed snapshot keeps its own `fetched`. It is therefore never "newer" than a later bind, and it is checked against the stored URIs (P10 killed).
  - A tie within the same second counts as newer. Two different contents fetched in the same second in two isolates are negligible.
  - A stale copy reports its original fetch time (P15 killed).
- **B4. Fixed, and it reopens A4 by design, only at the margin.** The LRU fallback runs only when no client with no live grant qualifies under the preference rules (P17 and P18 killed).
  - A DCR client that keeps its id and is evicted then gets the 422 "registered more than 24 hours ago… remove viz from the application and add it again".
  - This requires 50 clients without a live grant, every one of which a tenant admin approved. An outsider cannot cause evictions, since every new client needs an admin approval.
  - A client with a live grant, or with an unexchanged code, whose grant is live, is never evicted.
  - The 409's text ("each with a live grant") is now true. The trade-off is acceptable.
- **B5. Fixed.** N3, N5 and N20 are killed by the new tests.
- **B6. Fixed.** The writers' schema has no `cursor`, and `additionalProperties: false` is enforced by `mcp/src/args.ts`.
  - P19 (the schema restored) is killed by "the writers do not advertise cursor".
  - P20 (the schema restored and the runtime check off) is killed.
  - M14 is equivalent, as the author says.
  - The new `publishedOn` comes from `req.client_id`, which the page verified, never from the document.

#### New findings

##### C1. Medium: B1 is not fixed for IPv6. One /48 (in fact any 10 /64s) spends the whole per-URL total

`control/src/ratelimit.ts:318-320` (`d:u:${u}:${network}` with `network = sourceNetwork(...)`, which is a /64) and `control/src/oauth-http.ts:292`.

**The attack.** The per-network share is 120 a minute per /64. The total is 1,200 a minute per URL and location. The source limits on `/oauth/authorize` let one /48 send 120 per /64 and 1,200 per /48. So an attacker holding 10 /64s of one /48 sends 120 authorization requests a minute from each, for VS Code's `client_id`, at the victim's location. That spends `d:U` for the minute. Everyone else at that location then gets the 503 "could not be read just now", for as long as the attacker keeps it up (20 requests a second).

10 /64s is a /60 delegation, which home ISPs commonly hand out. Free tunnel brokers hand out /48s, and many VPS hosts do too. So the cost is "one IPv6 subscriber", not the ten independent networks the disposition assumes.

**Reproduced.** Probe P1 sent requests through the real `/oauth/authorize`, using the test limits: 5 per /64 and `d:u`, 8 per /48 and `d:U`.
- 2001:db8:77:1::/64 got 5 × 200, then 429.
- 2001:db8:77:2::/64 got 3 × 200, then 429 (the /48 was spent).
- A victim on 203.0.113.5 got 503.
- A victim on another /48 got 503.

**Fix.** For IPv6, count the URL's per-network share per /48:
- either make `network` the /48 for v6 in `limitDocumentFetch`;
- or add `d:u48:<hash>:<48>` on `OAUTH_RL_SOURCE` at 120 after the /64 key.

One /48 then spends at most 120 of the 1,200, and blocking takes 10 distinct /48s or IPv4 addresses. Legitimate traffic from a carrier /48 is far below 120 authorizations of one client a minute at one location. Also add a test through `/oauth/authorize` with `CF-Connecting-IP` (see C2), and correct the "one network spends only its own share" wording in D99 point 6 and in `control/README.md` "Still possible", so they say what one /48 can do.

##### C2. Low: tests with no teeth around B1 and B3

1. **P3 and P4 survive.** The authorization page can pass a constant network (`'none'`), or none at all, and all 188 tests pass. B1's protection lives entirely in `sourceNetwork(req.headers.get('CF-Connecting-IP'))` at `oauth-http.ts:292`, and no test sends a `CF-Connecting-IP` to `/oauth/authorize` with the document limits bound. A refactor that drops it silently restores round 2's B1.
   - Fix: an HTTP test. Two source addresses with the test limits: the first spends its share, and the second is still served (shaped like probe P1/P2).
2. **P14 survives.** A *fresh* cache hit reporting `fetched: now` passes every test. That is the main path B3 was about: a copy cached for up to `cacheMaxSeconds` (1 h) in another isolate, signed now. The author's B3 test builds the snapshots by hand with `signDocument`, so the page's own cache path is covered only for stale copies (P13 and P15 are killed by "a stale copy is shown as one").
   - Fix: an end-to-end test. Serve the document with `max-age=300`, authorize once (cached), change the document, approve that, then authorize again from the cache with a later clock. Assert that the second page's handle signs the first fetch time, and that approving it changes nothing.
3. **P11 and P12 survive.** INSERT or UPDATE storing `iat` instead of `fetched`. They fail closed: `registered_at` comes out too late, so newer content fetched in between is refused until a fresher fetch. This is a liveness gap, not a safety one.
   - The test's advancing steps all use `iat == fetched`. Use `iat > fetched` in one of them and assert `registered_at` is the fetch time.

##### C3. Info

- The dry-run and approve answer does not carry the stale notice, or when the content was read. The page does, and the answer could show it from the signed `fetched`. This is wording only, and the design review's C3 concern applies.
- Pre-existing and already noted in round 1: requests from Workers egress are not counted by source. A Worker can therefore make viz fetch any number of *distinct* public https URLs. The bounds are the 5 KB and 5 s limits, 1,200 failures per target host per location, and 120 per URL. Probe P2 fetched 12 distinct hosts and got 12 × 200. The rate is 1:1 with the attacker's own requests, so there is no amplification, but viz's address is used. Documented in `control/README.md`.

#### Mutants, round 3

23 mutants, each applied to the copy, one at a time, with its own module cache. The copy was verified restored afterwards. **18 killed, 5 survived** (P3, P4, P11, P12, P14: C2).

| Id | Mutant | Result, killing test |
|---|---|---|
| P1 | per-network URL key dropped | killed: "round 2, B1: one network spends only its own share" |
| P2 | per-URL total removed | killed: same |
| P3 | authorize passes the constant `'none'` | **survived** |
| P4 | authzClient does not pass the network | **survived** |
| P5 | held URL refused by the host gate | killed: "a failing host gets no fetch… (round 2, B2)" |
| P6 | round-2 host gate (serves stale) restored | killed: same |
| P7 | a budget refusal serves no stale copy | killed: "a held copy is served stale when its own URL's budget refuses" |
| P8 | `fetched > iat` accepted | killed: snapshot round-trip test |
| P9 | `fetched` not required | killed: same |
| P10 | `newer` compares `iat` again | killed: "an older copy signed later does not roll a bound client back" |
| P11 | INSERT stores `iat` | **survived** (fails closed) |
| P12 | UPDATE stores `iat` | **survived** (fails closed) |
| P13 | the page signs `fetched = now` | killed: "a stale copy is shown as one" |
| P14 | a fresh cache hit reports `fetched = now` | **survived** (reopens B3 on its main path) |
| P15 | a stale copy reports `fetched = now` | killed: 2 tests |
| P16 | stale notice not shown | killed: "a stale copy is shown as one" |
| P17 | LRU fallback removed | killed: both D101 tests |
| P18 | preference removed (pure LRU) | killed: "D101: at the client bound…" |
| N3 | rerun: a no-store success keeps the held copy | killed (B5 test) |
| N5 | rerun: UPDATE does not advance `registered_at` | killed (B3 test) |
| N20 | rerun: code exchange ignores the cutoff | killed (alias and moved tests) |
| P19 | writers advertise `cursor` | killed: "the writers do not advertise cursor" |
| P20 | P19 plus the runtime check off | killed: 2 write tests |

#### Not checked

- Nothing was measured on Cloudflare.
- The real per-location behaviour of the Rate Limiting bindings was not observed; the attack in C1 is modelled from the configured limits.
- The gateway and deploy suites were not rerun.
- The docs merge was read only for auth paths.

## The answers and the counts of the OAuth endpoints (2026-12-24)

Two findings of the security review of a new approval page, which is still being built, concerned `main` as well and were repaired there first, in pull
request #38: what an answer may repeat of a request, and what a request is counted as (D70, "A network's requests are counted for each use"). The report
itself is published with that page. The review of the pull request turned down a part of the first version, a count for each kind of sender: taken out,
with a test that no header a sender writes gives it another count.

## Design review of the OAuth consent page (security review A7, 2026-12-10)

An expert design review of the consent page's wording at `4e8abf2`, by a reviewer who did not write
it and was given the images, the running view and the design system (AGENTS.md, "Design changes",
step 5). Verdict: **reject (re-image and review again)**: four majors, no blocker, all wording (C1
the published-on host buried in a URL, C2 the NOTE repeating the WARNING for loopback, C3 the dry-run
answer carrying less than the page, C4 capital labels), and six lower findings. The review is copied
whole below, headings demoted, and also kept at `design-system/reviews/mcp-consent-a7/review.md`; its
renders stayed in the reviewer's scratch area. Every finding was fixed or recorded in the same revision
as the security review's round 2; the dispositions, the reading-order and presence-test table, and the
new before and after images (against both `091c543` and `origin/main`) are in
`design-system/reviews/mcp-consent-a7/README.md`. In short: C1 to C6, C9 and C10 fixed (C3 by a
contract change in its own commit, `9b9b140`); C7 (the 400 px label column) and C8 (no touch path)
recorded as known risks, as the reviewer advised. (2026-12-24: the page of D107, `/connect`, answers C7, C8 and
R2-6: `design-system/reviews/mcp-approval-page/`. The text form still loses its columns at 400 px.)

The same reviewer reviewed the re-imaged change at `343f1f5`: **approve with changes**, no blocker,
two majors (R2-1 the approval answer omits the stale-copy sentence; R2-2 the stale state is not
imaged) and four lower findings; no third review needed for the two majors. Round 2 is copied whole
at the end of this section, headings demoted. Dispositions (also in
`design-system/reviews/mcp-consent-a7/README.md`, with the images):

| Finding | Disposition |
|---|---|
| R2-1 (major) the answer omits the stale-copy sentence | **Fixed** as proposed. `contracts/oauth.ts` first, in its own commit (`a0e0494`): `ClientDocument.stale` (signed, since `fetched < iat` cannot tell a fresh cached copy from a stale one) and `OAuthApproveAnswer.publishedOn.readAt`. The answer's `warnings` carry the page's stale sentences right after the published-on sentence, with the age measured when the answer is made. The golden `id.oauth-client-document.v1.json` was regenerated with `stale` by an HMAC computed independently in Node. Test: "the dry run says what the page says" stages the stale state and checks the page's sentences, the answer's warning and `readAt` against the signed snapshot. Mutants C49 to C52 |
| R2-2 (major) the stale state not imaged | **Fixed:** `design-system/reviews/mcp-consent-a7/compare-stale/`, both themes, 1500 and 400 px, round 2 against round 3, staged as the test stages it; measured at 400 px with a coarse pointer (0 px overflow, 13 px smallest text, no hit areas) |
| R2-3 (minor) a clock time with no age | **Fixed** with the reviewer's words: "viz could not read the address again just now. This is the copy it read 3 h 40 min earlier, at 22:50 UTC." then "The description may have changed since." The same words in the answer (`staleCopySentences` in `control/src/cimd.ts`, used by both). Mutant C53 |
| R2-4 (nit) a 140-character line | **Fixed:** "There is no sign-in page yet." on its own line; the page test checks that no line but addresses, the `curl` command and `request:` runs past 125 characters. Mutant C54 |
| R2-5 (nit) the URL-rule page invites a retry that fails | **Fixed** for that page only: "Nothing was stored. Connecting again will fail the same way until the application's publisher fixes its address." Mutant C55 |
| R2-6 (nit) a hyphenated host breaks at 400 px | **Not changed**, as the reviewer says: part of C7, which the HTML sign-in page will fix |

### Design review: OAuth consent page wording (security review A7)

Reviewer: independent; did not write the change; given no author reasoning.
Branch `claude/cloudflare-observability-platform-ibaqya-mcpauth` (worktree `/home/user/viz-mcpauth`, read only), head `4e8abf2`,
diffed against `origin/main`. Page: `control/src/oauth-http.ts`, `authorize()`, lines 324–353 (`text/plain`).
Rubric: `design-system/project/review.md`; rules: `README.md` (Principles, Type, Words), `method.md`; `AGENTS.md` "Design changes".

#### Verdict: reject (re-image and review again)

The change is an improvement in substance. It removes a false claim ("that address is verified"), and it adds a line the
OAuth client-metadata draft recommends. No finding is a blocker. But the rubric gives four findings the level major
(C1, C2, C3, C4), and three or more majors is a reject. All four fixes are changes to text, about 20 lines in total.
The wording I would use is below, rendered in both themes at 1500 and 400 px. If the fixes land as proposed, or as
something equivalent, I expect to approve the re-imaged change.

The 400 px problem that predates this change (the label column is lost) should **not** block this change. See C7.

#### What I looked at

- The author's eight compare images in `design-system/reviews/mcp-consent-a7/compare/`: both scenarios, both themes,
  1500 and 400 px. I read each one. I also read the page texts in `text/before|after/` and the scenarios.
- The diff of `control/src/oauth-http.ts` and the approval answer in `control/src/ops-oauth.ts` (lines 348–356),
  which the page sends the approver to ("With "dryRun": true it shows exactly what would be granted").
- My own renders, in the scratch area. `gen/gen.mjs` rebuilds the page text from the template. Its output for both of
  the author's scenarios is **byte-identical** to the author's `text/after/*.txt` (checked with `diff`). I used it to
  add two scenarios the author's images do not cover:
  - `impostor-github-io`: the A7 attack itself. A document at `https://alice-tools.github.io/claude/client.json`
    names itself "Claude Code" and uses a loopback redirect.
  - `https-other-host`: the NOTE line for a non-loopback redirect to another host.

  I rendered both, plus my proposed wording for all four scenarios, with `design-system/tools/shots.mjs scenario`
  under the machine lock: light and dark, 1500 px, 400 px, and 400 px with a coarse pointer and `measure`. I composed
  the results with `shots.mjs compare`. Output:
  `/tmp/claude-0/-home-user-viz/3c79101e-93fd-5a8e-90a7-fca4d8b40aab/scratchpad/consent-review/compare/`
  (left: branch head; right: proposed).

#### Answers to the questions asked

**Truth, plain words, order.** The new text is true in substance, and the removed "that address is verified" was
misleading. Three problems remain:

- the one verified fact, the host, is not set out where the eye lands (C1);
- "shows only who published it" still claims more than viz knows (C5);
- the normal Claude Code page now stacks two capitalised alarms that say nearly the same thing (C2).

The decision rule ("Approve only a connection you started yourself") is the most useful sentence on the page. It
sits seventh in the indented block under "Returns to", where it reads as a remark about the redirect (C6).

**Prominence versus alarm.** For loopback the NOTE adds nothing the WARNING does not already say, and every Claude Code
connection gets it. That is noise on the normal path. It teaches people to skip the block, which defeats the one case
where the line matters: an https redirect to a different host. See C2.

**Hierarchy, type, spacing, themes, contrast.** The page is `text/plain`: one monospace face at 13 px, and Chromium's
own light and dark plain-text styles. No token can apply, so `check.mjs` passing proves nothing either way. Contrast
holds in both themes: black on white, and light grey on near-black, judged by eye and far above 4.5:1. Hierarchy can
only come from line order, labels, blank lines and indentation. C1, C2 and C6 are about those.

**44 px hit areas.** There are no approve or deny controls. Approval is a `curl` command run by an admin, and refusal is
"close this page". `shots.mjs measure` with a coarse pointer at 400 px reports 0 hit areas, 0 under 44 px, 0 links in
sentences, and 0 px sideways overflow, in both themes and in every scenario. So the Touch row passes vacuously. Nobody
can approve from a phone at all. That predates the change and is the "no sign-in page yet" gap (C8).

**400 px.** See C7. Its severity is major for the page, but it predates this change and the change does not make it
worse in kind, so it should not block. This change does add one avoidable defect at 400 px: a line break hard-coded
in the middle of a sentence. That defect is fixed as part of C5.

#### Findings

##### C1. Major. Hierarchy (and Consistency within one screen)

- **Images:** author `compare/consent-claude-code-loopback-1500-light.png` and `-400-light.png`; reviewer
  `compare/impostor-github-io-1500-light.png` and `-400-light.png`.
- **Problem:** the only thing about the application that viz checked is the host that serves its description. On the
  page that host appears only inside a full URL (`Published at: https://alice-tools.github.io/claude/client.json`).
  Even there it shows up only after the unverified name, which is the first value the eye reaches ("Claude Code").
  The "Returns to" row already uses the right pattern: host first, then the full URI under it. "Published at" does
  not follow it.
- **Why it matters:** in the A7 attack, the page shows "Claude Code" in the value column. The tell, `alice-tools.github.io`
  instead of `claude.ai`, sits in the middle of a URL. At 400 px the URL also breaks across lines
  (`https://claude.ai/oauth/claude-` / `code-client-metadata`).
- **Fix:** label the row with the host, and give the URL its own line under it, as "Returns to" does:
  `Published on: claude.ai` followed by `https://claude.ai/oauth/claude-code-client-metadata`. Use "on" rather than
  "by" (C5).

##### C2. Major. Purpose (a single element whose answer another element already gives)

- **Images:** author `compare/consent-claude-code-loopback-1500-light.png` and `-dark.png`, and `-400-light.png` and
  `-400-dark.png`, all after.
- **Problem:** for a loopback redirect, the new line
  `NOTE: the code goes to localhost, not to claude.ai, which published the description.` sits directly above
  `WARNING: a program on the computer that opens the approval link. Any program listening there can receive the code.`
  Both say that the code goes to a local program. The NOTE adds only "not claude.ai", which is true of every loopback
  client and always will be. The normal Claude Code page now carries:
  - two capitalised labels;
  - seven indented caveat lines under "Returns to" (four before);
  - at 400 px, ten wrapped lines between the redirect URI and "Asks for".

  The WARNING also predates this change and is a sentence fragment, with no verb. The change builds on it.
- **Fix:**
  - For a loopback redirect, drop the NOTE. Replace both lines with one plain statement in two sentences:
    `That is a program on the computer that opens the "redirect" link (below), not claude.ai.`
    `Any program listening on that port can receive the approval code.`
    The approval answer in `ops-oauth.ts` already uses nearly these words ("The code goes to a program on the computer
    that opens the link"). Use the same words on both.
  - Keep the different-host line for https redirects only, without a label:
    `The approval code goes to login.acme-cloud.example, not to acme-tools.example, which published the description.`
  - Update the test strings in `control/test/cimd.test.ts:532,535` and `oauth.test.ts:101`, and mutant C36, to match.

##### C3. Major. Text form (the structured form carries less than the visual form)

- **Images:** author `compare/*-after*`: the page's line `With "dryRun": true it shows exactly what would be granted`.
  The approval answer is JSON and has no image.
- **Problem:** the page tells the approver that the dry run is the consent preview, and the approver may not be the
  person who saw this page. The page says "a person with an admin key ... sends". The answer's `warnings`
  (`control/src/ops-oauth.ts:349–353`) carry the unverified name, the redirect host and the loopback warning. They do
  **not** carry where the description was published, or the different-host sentence. So the person who actually
  approves, reading only the curl answer, never sees the one verified fact, or the case A7 says to call out. The page
  and its structured form disagree on what a person is told before granting access.
- **Fix:** add `publishedOn: { host, uri }` to the answer when the client is identified by a document. Push the same
  two sentences as the page:
  - `The description was read at <uri>. That shows only where it is published: anyone who can put files on <host> could have written it.`
  - the different-host sentence from C2 when the hosts differ.

  The snapshot (`registration`, `d.cid`) already holds the URL. This is a contract-visible change to the approve
  response (`contracts/`, then `control/`, per AGENTS.md).

##### C4. Major (by the rubric's level for the Type row). Type: "No capitals"

- **Images:** author `compare/consent-claude-code-loopback-*-after` (the `NOTE:` line); reviewer
  `compare/https-other-host-1500-light.png`.
- **Problem:** the change adds a capitalised `NOTE:` label. `README.md` says: "Do not set text in capitals anywhere".
  The existing `WARNING:` broke the same rule before this change. In `text/plain`, capitals are the only emphasis there
  is. But a label in capitals on every normal connection is exactly the alarm the brief asks about.
- **Fix:** the C2 fix removes both labels. No separate work is needed. I list this separately because the rubric gives
  each failure one row. If the author keeps a label for the https different-host case, write it in sentence case at
  the start of the sentence ("The approval code goes to …"), with no prefix word.

##### C5. Minor. Words: true and plain (Principle 5, "every answer is true")

- **Images:** author `compare/consent-chatgpt-same-host-1500-light.png` and `-400-light.png`, after; reviewer
  `compare/impostor-github-io-400-light.png`.
- **Problems:**
  1. "That shows only who published it" claims more than viz knows. It shows only *where* the description is published.
     On a shared host, `raw.githubusercontent.com` or a `*.pages.dev` project for example, the host names a platform,
     not a publisher. The next clause then says anyone at that host could have written it. Read together, the two
     halves sound contradictory ("shows who published it" / "anyone could have written it").
  2. "the code" is never defined, and the page's own words for links multiply: "the approval link", "the application's
     link", "a link to this page", the answer's "redirect". Use "approval code" throughout, and name the link once, as
     the answer's "redirect" link.
  3. The parenthetical is hard-wrapped in the middle of a sentence. At 400 px this leaves "it:" alone on a line, and
     the continuation, "anyone who can publish files at claude.ai …", starts at the indent, where it looks like a new
     item. The same is true of the older WARNING ("listening" / "there can receive the code").
  4. "the application's own description of itself; viz has not verified it" appears next to "viz read the application's
     description there". The word "description" means two things a line apart. Say "The name the application gives
     itself. viz has not checked it."
- **Fix:** use the wording below. Break source lines only **between** sentences, never inside one. Then the 400 px wrap
  falls at word boundaries, and the 1500 px layout keeps its column. In the proposed texts the longest lines run to
  125 characters: the two footer lines, and the different-host sentence with two long hosts. The branch head's longest
  is 112, and 122 in the different-host case. All of these fit on one line at 1500 px; I checked
  `compare/*-1500-*`. My first attempt, one sentence per line, wrapped to the left margin at 1500 px with a long host,
  so splitting at sentence boundaries is the right rule. The footer lines can be split at their full stops if 125 is
  thought too long.

##### C6. Minor. Hierarchy: the decision rule is buried (predates; made worse)

- **Images:** author `compare/consent-claude-code-loopback-1500-light.png` and `-400-light.png`.
- **Problem:** "Approve only a connection you started yourself, in the application you mean to connect" is the one
  instruction that defeats a forwarded link. It is the last indented line under "Returns to", where it reads as a remark
  about the redirect. This change moves it further down: seventh line of the block on the Claude Code page.
- **Fix:** put it right under the title as its own two-sentence paragraph (see the wording below). The reading order is
  then: what to check, then who is asking (name, verified host), then where the approval code goes, then what is asked.
  The author gave no reading order or presence-test table, which `review.md` asks for. Please add both on re-imaging.

##### C7. Minor for this change (major for the page, predates, does not block). Detail / Narrow

- **Images:** author `compare/consent-*-400-light.png` and `-400-dark.png`, before and after alike; reviewer
  `compare/*-400-coarse-*.png`.
- **Problem:** at 400 px Chromium wraps plain text to the left margin. The label column disappears, indented values
  start mid-line, and the curl URL breaks inside a word (`…/oauth/appro` / `ve'`). By the rubric's own tests, the
  Narrow and zoom row passes: 0 px sideways overflow; smallest text 13 px, above `micro` (11 px); no columns hidden
  behind a scroll; measured in every scenario. So it is a Detail failure, which the rubric rates minor. My own judgment
  is that it is a major usability problem *for the page*: the page asks for a security decision, and phone browsers are
  where ChatGPT connections are often started. But it is not caused by this change, the change does not make it worse
  in kind, and the fix is a different design: an HTML page built from the design system's key-value list, which the
  plain-text page cannot do. It should not block A7.
- **Fix now:** break lines only between sentences (C5.3). That removes the one regression this change adds (the
  orphaned "it:").
- **Follow-up:** record it as a known risk in `control/README.md`, and track an HTML consent page, which would also
  answer C8. Also untested, by me and by the author: Chrome on a real phone, where a `text/plain` document has no
  viewport meta and may be laid out at desktop width and scaled down rather than wrapped at 400 px.

##### C8. Minor (predates; information). Touch / main path

- **Images:** author `compare/*-400-*` and reviewer `compare/*-400-coarse-*`: measure reports 0 hit areas.
- **Problem:** there are no approve or deny controls, so the 44 px question does not arise. But the approval path cannot
  be followed on a touch device at all: it needs `curl` and an admin key. Refusal is "close this page", which is
  honest. This is the "no sign-in page yet" gap, not this change.
- **Fix:** none for A7. When a sign-in page replaces the curl step, its approve and deny buttons get `control-touch`
  hit areas, and "Approve" is the one blue button.

##### C9. Minor. States: pages added on the branch are not imaged

- **Images:** none exist. That is the finding.
- **Problem:** compared with `origin/main`, the branch adds new person-facing pages and lines, and none of them is imaged:
  - the 503 page "the application's description could not be read just now. … connect again in a minute";
  - the 400 pages "… identified by <url>, but that address does not serve a usable client metadata document" and
    "… cannot accept applications identified by a URL";
  - the URL-rule messages from `clientIdUrlProblem`;
  - the "Approve within 60 minutes" line.

  The A7 images use `091c543` as "before", so they show only the A7 delta, not the branch's delta against `main`.
  Read as text, the wording of these pages is good: what happened, that nothing was stored, what to do. The rubric's
  States row makes a missing error state a blocker for a change that touches it. A7 does not touch these pages, so for
  this review I rate it minor.
- **Fix:** before the branch merges, image the error pages (both themes, 1500 and 400 px) under the same review
  folder, or record why plain-text error pages are exempt.

##### C10. Nit. System

- **Problem:** the design system has no rule for `text/plain` pages, so `check.mjs` "773 of 773, 0 literals" is vacuous
  for this file. I could not rerun it: in the worktree, `tools/lib/lint.mjs` fails with `MODULE_NOT_FOUND`, because
  `node_modules` is not installed. I did not install it, since the worktree is read only for this review.
- **Fix:** add a short "Plain-text pages" note to `README.md`, Words:
  - labels in sentence case, followed by a colon;
  - line breaks only between sentences;
  - a host before its URL;
  - no capitalised prefixes;
  - the decision rule first.

  Or decide that person-facing pages are always HTML.

#### Wording I would use

The page, client identified by a URL. `<host>` is the client id's hostname. Values are aligned at column 15, as now.

```
viz: an application asks to act on your tenant

Approve only a connection you started yourself, in the application you mean to connect.
Anyone can make a link to this page and send it to you.

Application:  Claude Code
              The name the application gives itself. viz has not checked it.
Published on: claude.ai
              https://claude.ai/oauth/claude-code-client-metadata
              viz read the application's description there. That shows only where it is published.
              Anyone who can put files on claude.ai could have written it.
Returns to:   localhost:53123
              http://localhost:53123/callback
              That is a program on the computer that opens the "redirect" link (below), not claude.ai.
              Any program listening on that port can receive the approval code.
Asks for:
              read             query and search your telemetry (metrics)
              ...
```

- **https redirect to a different host**, in place of the two loopback lines:
  `The approval code goes to login.acme-cloud.example, not to acme-tools.example, which published the description.`
- **Same host (ChatGPT):** no line under the redirect URI.
- **A registered client** (no document): no "Published on" row, and the loopback line without ", not <host>".
- **Footer**, with colons used as sentence joins replaced by full stops (`README.md` Words):
  ```
  Approve within 60 minutes. After that, start the connection again in the application, so that viz reads its description anew.
  The answer's "redirect" is a link for this browser. Open it within 10 minutes to hand the application its approval code.
  To refuse, close this page. Nothing has been stored.
  ```
- **Approval answer** (C3), when the client is identified by a document: `publishedOn: { host, uri }`, and
  `warnings` gains
  `The description was read at <uri>. That shows only where it is published: anyone who can put files on <host> could have written it.`
  and, when the hosts differ and the redirect is not loopback, the same different-host sentence as the page.

The rendered proposal is in
`/tmp/claude-0/-home-user-viz/3c79101e-93fd-5a8e-90a7-fca4d8b40aab/scratchpad/consent-review/compare/`:

- `claude-code-loopback-*.png`
- `chatgpt-same-host-*.png`
- `impostor-github-io-*.png`
- `https-other-host-*.png`

Each set has light and dark at 1500 px, 400 px, and 400 px with a coarse pointer. The texts are in `text/`.

#### What I did not do

- I did not run the control test suites or change any test. The brief is the design.
- I did not rerun `check.mjs` (C10).
- I did not test on a real phone browser (C7).
- I judged contrast by eye, not by sampling pixels. Both are Chromium's own plain-text styles and well above the floor.
- I did not measure speed. Nothing on this page is interactive, and the change adds lines of static text.
- No server was started. Playwright ran only inside `shots.mjs`, which exited.

### Round 2

I reviewed head `343f1f5` against `4e8abf2`: `control/src/oauth-http.ts`, `contracts/oauth.ts` (`OAuthApproveAnswer`,
`ClientDocument.fetched`, `staleMaxSeconds`), `control/src/ops-oauth.ts` (the approval answer), `control/src/cimd.ts`
(the stale copy), the new design-system rule, the known risks in `control/README.md`, and every image in
`design-system/reviews/mcp-consent-a7/`. That is `compare/` (8 scenarios), `compare-main/` (2) and the measurements file.
I read at least one width and theme of every scenario, and both themes of the loopback, impostor, https-other-host
and error pages. I read the author's README dispositions but did not take them as fact.

**How I verified the images match the code.** I transcribed the new page template into
`round2/gen2.mjs`. Its output is **byte-identical** to the author's `text/after/` for all five consent scenarios
(`claude-code-loopback`, `chatgpt-same-host`, `impostor-github-io`, `https-other-host`, `registered-loopback`), so the
author's texts and images are what the code prints. The images match those texts.

**The stale state, which the author did not image.** I rendered it from the same transcription: a copy read at
22:50 UTC, shown 3 h 40 min later, across midnight UTC. That age is possible: a copy can be fresh for up to
`cacheMaxSeconds` (1 h) and stale for up to `staleMaxSeconds` (3 h). I rendered it in both themes at 1500 px, 400 px,
and 400 px with a coarse pointer:
`/tmp/claude-0/-home-user-viz/3c79101e-93fd-5a8e-90a7-fca4d8b40aab/scratchpad/consent-review/round2/shots/stale-*/`.
The coarse-pointer measurement found 0 px sideways overflow, 13 px smallest text, and 0 hit areas.

**Not done.** I did not run `check.mjs` or the control tests. The worktree has no `node_modules`, and I did not install
anything into a read-only tree. I checked by reading that the tests the author cites exist:
- `cimd.test.ts:599`, "the dry run says what the page says";
- `cimd.test.ts:617`, "a stale copy is shown as one".

#### Verdict: approve with changes

There are no blockers. Two majors remain, and both are small:
- R2-1: the approval answer omits the stale-copy sentence.
- R2-2: the stale state is not imaged.

The change may merge once the author agrees to and makes those two fixes. No third review is needed for them.

Every round 1 finding is fixed as proposed, or recorded where I asked for it to be recorded. The impostor page now
reads correctly at a glance: `Published on: alice-tools.github.io` sits directly under "Claude Code". The normal
Claude Code page carries two plain sentences where it used to carry two capitalised alarms.

#### Round 1 findings, checked

| Finding | Status at `343f1f5` | Evidence |
|---|---|---|
| C1 (major) host buried in the URL | **Fixed.** `Published on: <host>`, URL on the line under it, as `Returns to:` does. At 400 px the host line stays whole even where the URL breaks | `compare/impostor-github-io-1500-dark.png`, `compare/https-other-host-400-light.png` |
| C2 (major) NOTE repeats WARNING for loopback | **Fixed.** One two-sentence statement for loopback (", not <host>" only when there is a document). The different-host sentence appears for https only | `compare/claude-code-loopback-*`, `compare/registered-loopback-1500-light.png`, `compare/https-other-host-*` |
| C3 (major) dry run carries less than the page | **Fixed for the normal states.** `OAuthApproveAnswer.publishedOn` is in `contracts/` (own commit `9b9b140`), and `warnings` carry the page's sentences in the page's order. **Not** for the stale state: see R2-1 | `ops-oauth.ts:351-366`, `cimd.test.ts:599` |
| C4 (major) capitals | **Fixed.** No `NOTE:` and no `WARNING:` remain on any page | all `compare/*` after |
| C5 (minor) words | **Fixed.** "That shows only where it is published", "The name the application gives itself", "approval code" throughout, lines broken only between sentences | `compare/chatgpt-same-host-400-light.png` |
| C6 (minor) decision rule buried | **Fixed.** It is under the title. A reading order and a presence-test table are in the folder README, and they agree with the images | `compare/*` after |
| C7 (minor here; major for the page) 400 px label column | **Recorded** as a known risk: `control/README.md` lines 2565–2573, plus the new Words rule. It names the fix (an HTML sign-in page) and says it was not tried on a real phone | — |
| C8 (minor) no touch path | **Recorded** in the same known-risk entry ("there is no touch path to approve") | — |
| C9 (minor) error pages not imaged | **Fixed.** Three error pages are imaged before and after, and `compare-main/` shows the branch against `main`. The one exception, "cannot accept applications identified by a URL", is stated with a reason. I accept it: it can only appear on a deployment without `OAUTH_CLIENT_KEY`, and its text is one sentence | `compare/error-*`, `compare-main/*` |
| C10 (nit) no plain-text rule | **Fixed.** `project/README.md`, Words, "Plain-text pages". The `check.mjs` pass is the author's claim; I did not re-run it | — |

#### Remaining findings

##### R2-1. Major. Text form (the answer carries less than the page in the stale state)

- **Images:** `round2/shots/stale-claude-code-loopback/*` shows the line on the page. The answer is JSON and has no image.
- **Problem:** in the stale state the page says "This is the copy viz read at HH:MM UTC. viz could not read the
  address again just now." The approval answer's `warnings` (`ops-oauth.ts:351-366`) say nothing of it. That is so
  even though:
  - the snapshot the answer is built from signs `fetched` (`ClientDocument.fetched`);
  - the contract's own comment says `warnings` holds "the page's included".

  The approver, who may not have seen the page, would approve a copy up to about 4 hours old without being told. That
  is the gap C3 was about.
- **Fix:**
  1. Sign `stale: true` in the snapshot, or the copy's freshness deadline. `fetched < iat` alone does not separate a
     fresh cached copy from a stale one.
  2. When the copy is stale, push the page's stale sentence (with the change in R2-3) into `warnings`.
  3. Optionally add `publishedOn.readAt` (ISO time).
  4. Extend the "dry run says what the page says" test with the stale case.

##### R2-2. Major. States (a degraded state that is designed but not imaged)

- **Images:** none from the author; mine are in `round2/shots/stale-*`.
- **Problem:** the folder README says the stale line "needs a document fetch that fails after a held copy goes
  stale, which the capture scenarios do not stage". But `cimd.test.ts:617-628` stages exactly that: `max-age=1`, a
  1.2 s wait, then a 503. The author's scratch test, which already calls `authorize` with a stubbed `fetch`, can do the
  same.
- **Rendered by me:** the line reads correctly. It sits under the "Published on" block, at the indent, on one line at
  1500 px. At 400 px it wraps to three lines, like its neighbours, with no sideways overflow.
- **Fix:** add a `stale-claude-code-loopback` scenario to `compare/`: both themes, 1500 and 400 px, against `091c543`
  (which has no such line) or shown after-only.

##### R2-3. Minor. Words (the stale line: a clock time with no age, and no consequence)

- **Images:** `round2/shots/stale-claude-code-loopback/*-1500-dark.png` and `stale-https-other-host/*-400-light.png`.
- **Problems:**
  - "22:50 UTC" asks the reader to know the current UTC time to tell how old the copy is. A copy can be about 4 h old,
    so the time may be from the previous UTC day, with no date shown. Under a day, `README.md` Words states ages as
    durations ("3 h 40 min"). The page is generated per request (`no-store`), so an age measured against the page's
    own time stays true while the page sits open.
  - The line does not say why the age matters.
- **Proposed text** (two sentences per line, broken only between sentences, at most 120 characters with the indent):
  ```
                viz could not read the address again just now. This is the copy it read 3 h 40 min earlier, at 22:50 UTC.
                The description may have changed since.
  ```
  Use the same sentences in the answer (R2-1).

##### R2-4. Nit. System (the page breaks its own new rule)

- **Images:** `compare/claude-code-loopback-1500-light.png` (the joined "There is no sign-in page yet …" line).
- **Problem:** the new Words rule says "A line may run to about 125 characters". The joined line is 140. It fits at
  1500 px, so nothing is visibly wrong.
- **Fix:** break it at its sentence boundary, after "There is no sign-in page yet.", or state the rule's number as
  what fits at 1500 px.

##### R2-5. Nit. Words (error pages; predates, unchanged by this change)

- **Images:** `compare/error-url-rule-*`, `compare/error-not-usable-*`.
- **Problem:** both pages end "Go back to the application and connect again". For a client id that breaks a URL
  rule, connecting again fails the same way.
- **Fix** for the permanent case: "Nothing was stored. Connecting again will fail the same way until the application's
  publisher fixes its address." Not blocking.

##### R2-6. Nit. Narrow (part of C7)

- **Images:** `compare/https-other-host-400-light.png`.
- **Problem:** at 400 px a hyphenated host breaks at its hyphen inside sentences ("acme-" / "tools.io"). The
  "Published on" and "Returns to" host lines stay whole, so the fact a person checks is intact.
- **Fix:** none here; this is covered by the HTML page that C7 records.
