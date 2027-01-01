# How the design came to be

What was said of the design's status at the time, moved here word for word from `DESIGN.md` on 1 January 2027. Nothing here describes
viz as it is today: that is [`DESIGN.md`](DESIGN.md), and [`STATUS.md`](../STATUS.md) for what runs. The numbers after § are those of `DESIGN.md`; paths in
backticks are from `design/`, or from the repository's root where they name a component.

## The status it opened with, 18 November to 31 December 2026

Status: draft 3.1, 2026-11-18. Draft 2 was reviewed by two independent reviewers (57
findings) and rewritten as draft 3; draft 3 was re-reviewed (12 findings) and amended here.
`REVIEW.md` lists what changed and what is still open.

Status (2026-11-28, `main` after pull request #9, D75 and the web app, Explore released): the backend described here is built and
on `main`. Production has been live since 2026-11-19: it ran fb77292 (pull request #8, deployed by
the owner) from 2026-11-19 to 2026-11-28, and 375e9ba (pull request #9) from 2026-11-28, deployed by
the Deploy workflow (run 46125868615, 08:27–08:36 UTC; `/healthz` then reported 375e9ba with every
backend healthy, OAuth metadata answered 200 and `/oauth/register` 201: measured on Cloudflare); every
push to `main` deploys since. Its address is `viz.bitcru.sh` from the release that carries D75; until
that release, it was `vis.bitcru.sh`, which stays attached for data senders during a transition
(D75). Spikes S0–S5, the S3/S4 re-runs and S9–S11 were measured on
Cloudflare, and staged copies of the deployment were trialled and destroyed (`VERIFICATION.md`,
`deploy/README.md`). Figures not marked as measured are models, printed as ranges, and
`VERIFICATION.md` names the experiment that would confirm or kill each.

Spans and logs are on `main` end to end: ingest decoding, shards, flush, the ledger, compaction
(D68), Iceberg publication (D67) and the Tempo and Loki read APIs (D62), built behind
`INGEST_SIGNALS` and `QUERY_SIGNALS`, both on in production for every tenant from D91's switch
release (#21), the release after the one that carries S19's fixes (#19; §6.4). Their adversarial review
(`reviews/signals-end-to-end.md`) found a blocker and six majors, all fixed; D62 was reviewed
again (`reviews/signals-end-to-end-r2.md`, approve with changes), its four findings fixed, and
the fixes re-checked on 2026-11-26 (`reviews/signals-end-to-end-r3.md`: D62 approved, measured
here, not on Cloudflare). S10's shapes were run again on Cloudflare (S17, S18) and Grafana against a
staged gateway (S17); S19 (`spikes/s19-signals-on/`, 2026-12-05, measured on Cloudflare) answered what
was left: the 429 rate at load (a closed-loop client meeting the same capacity, nothing lost), the hot
span shard (the hotter of a tenant's two shards sets its ceiling), the `clientDisconnected` alarms
(alarms the objects moved or deleted just before they were due; no work lost), readers under write
pressure (none refused for the ledger, but recent searches refused by size at high write rates) and
logs compaction (at most 0.40 of its price, open and closed day). D91 made the switch: S19's fixes
in one release (#19), both switches in the next (#21), with those ceilings stated for the owner to
accept by merging it (§6.4).

The first release over fb77292, which put six Rate Limiting bindings on viz-control (D70), was run
on a stage before #9 merged (`spikes/s13-upgrade-trial/`, 2026-11-28, measured on Cloudflare):
Cloudflare accepted the bindings at upload and its version API lists them as `type: ratelimit`
with `namespace_id`, as the deploy reads them (review of D69, round 2, M2-2, settled; §11b, §13).

The interface (`app/`, `design-system/`, §8) is on `main` and served by viz-gateway at
`https://viz.bitcru.sh/` from the release that carries D74 (on `vis.bitcru.sh` its pages are a 308
to viz, D75). That release lists **Explore, Help and Settings**, with sign-in by API key.
**Dashboards (read-only) and monitors (the on-call slice) were built and served, but unlisted**
(`app/src/shell/released.ts`) until the fixes for their design re-review passed. The fifth
re-review (`design-system/reviews/app-v9/rereview-r5.md`, 2026-12-05) approved monitors and approved
dashboards with changes on one major (D-M4, a dashboard's colours depending on the order its
answers arrive), which is fixed (D80, amended); the pull request that carries that fix lists both
views (D78, rewritten). The owner decided on 2026-11-28 to ship Explore first, with its speed misses
recorded as known issues (`app/README.md`, "Released in this version"). So the app merged on the
owner's decision, not on an approving design review: the round 3 re-review
(`design-system/reviews/app-v9/rereview.md`) found everything a person sees in Explore, Help and
Settings at approve level but rejected it on one speed row ("Show 50 more", 102 / 105 ms against
100), rejected dashboards and monitors, and approved the waiting-line change. Blocker B1 (a result
of many series painted late) had a waiver for 37 to 200 series that never took effect and lapsed on
2026-12-31. It is not needed: since version 10 of the chart (D118c) a result of 36 or 200 series is
painted, and turned into a table, inside the 100 ms on both layouts (measured here,
`design-system/reviews/chart-v10/README.md`, "Speed"). The first release
with the app needs a stage run of the same serving code (D74 point 6): stage S16 ran it before the
merge (`spikes/s16-app-stage/`) with check 8 half made (the rollback to a version without the app
was not run: the session's permission check refused the release without the app that it needed), so
the evidence entry is incomplete and the first production release went out on the owner's logged
override, `app_without_stage_evidence` (28 November); later releases deploy from their push to main. Self-monitoring is proposed, not built.

## Traces and logs, 19 November to 5 December 2026

Section 6.4 began with this.

As built (2026-11-19, `query/README.md` "Traces and logs", D62): the query Worker answers
Tempo's and Loki's HTTP APIs behind `QUERY_SIGNALS` (off by default, on in production from #21, D91). The adversarial review of
the first version (`design/reviews/signals-end-to-end.md`) rejected it: a found trace's spans
outside the window were never read (M-1), and the caps bounded rows and compressed bytes, not
memory (M-2). Both were fixed as D62 describes, with the review's inputs as tests. The re-review
(`design/reviews/signals-end-to-end-r2.md`, approve with changes) found the budget missing from the
Loki label calls (R2-M1) and charged after the fact for derived structures and answers (R2-M2), the
margin's cost larger than stated (R2-M3) and trace by ID refused for ordinary tenants (R2-M4a);
all four are fixed as D62's second rewrite (2026-11-19) describes, with its reproductions as tests.
The narrow re-check of those four (`design/reviews/signals-end-to-end-r3.md`, 2026-11-26; measured
here on the ABI 8 module, not on Cloudflare) closes all four and approves D62, with four corrections
to stated ceilings (below, and D62 "Corrections from the narrow re-check"). The D81 branch is merged;
D91 (2026-12-05) turns `QUERY_SIGNALS` on with `INGEST_SIGNALS` in one release (#21) after the one carrying
S19's fixes (#19), with the ceilings S19 measured on Cloudflare stated for the owner to accept by merging it: ingest 22,500–30,800 spans/s a
tenant on two span shards at the 5 s floor (429 beyond it); a search of the newest seconds refused 422
while the tenant's unflushed span batches overlapping it are over 16 MiB, and any search once about
9 M spans lie in the 4 h around its window (modelled from S19); D81's ceilings for trace by ID, old
windows and span-local `rate()` (`query/README.md`, "Traces and logs"). Spike S10 (measured on Cloudflare, 2026-11-19, on the build before those fixes) found the memory
budget held (isolate at most 70.8 MiB) but every trace query refused at about 690,000 spans in five
minutes, by `maxFetchBytes` against one hour's bytes: one place serves trace by ID up to about
240,000 spans in the trace's hour, and searches up to about 620,000 spans in the window plus four
hours. D62 "What volume this serves" has the ceilings and the follow-up design (bloom filters on
`spans.trace_id`, `trace_index` read in waves, smaller row groups). **D81 (2026-11-28) built the
first and the log pre-check**: trace by ID reads each candidate row group's `trace_id` bloom filter
alone (named in the fragment, `bf`) and fetches only the groups that may hold the id, in both
tables; span calls hold only the spans inside the found traces' pieces; the row caps are checked
before a fetch on the rows certain to be held. Measured here (native, one hour of 66 units of
single-span traces at 700,000 an hour): trace by ID fetched 41.7 MB without the filters (refused)
and 2.8 to 3.4 MB with them. A search (or whole-trace metrics query) whose `trace_index` does not
fit `maxFetchBytes` at once reads it in waves (D81 5.: the engine keeps the extent passes as a
session, ABI 10; a compacted file goes over a few row groups at a time), bounded over its passes by
`maxQueryFetchBytes`; measured here, for a one-minute search over 4 h of single-span traces at 700,000
an hour (51.5 MB of `trace_index`), its extent is found in 5 waves holding 1.0 MB of ids (the span
round was not part of that measurement). The span round is read in waves the same way when the
found traces' span files do not fit at once (D81 7., ABI 11: a span session keeps the spans as they
come, in the at-once call's precedence). A session between waves never loses its instance to
another live request's reset, reserves what it holds as it grows, and belongs with its
reservations to the request's lease, which ends with the request however it ends (answered, timed
out, the client gone) and so never outlives it; past 64 sessions a query is refused 503, never by
dropping another's. Limits that could never be served are refused 422 on the span and log paths
(D81 8.). Trace by ID answers
protobuf when asked (D81 6.), as Grafana's Tempo data source asks. **Measured on Cloudflare (S17,
`spikes/s17-signals-volume/README.md`, 877,400 single-span traces in five minutes, compacted as they
arrived)**: trace by ID 200 in 0.5–1.3 s from 1.9 MB (S10: refused); a 2 s or 10 s search read its
`trace_index` in 5 waves (62 MB over the passes) and was then refused by the span round, 22.5–29.7
MB of compacted `spans` files (their row groups are cut by service, so few prune by time). **Rerun
2026-12-05 on a fresh stage at default limits with the span round in waves**: the 2 s and 10 s
searches answer 200 in 5.5–9.4 s (6 `trace_index` waves and 2 span waves, 88–97 MB read, 53 MiB of
WASM), the same traces as read at once under a raised `maxFetchBytes`; logs sent together hours
apart no longer refuse each other; Grafana 12.3 rendered trace by ID, search, TraceQL metrics and Loki as the gateway answers.
The write side of stage 2
(D63) flushes and lists the `spans`, `trace_index` and `logs` tables, and tail reads choose
batches by signal (`signals`) and, given a time range, skip span and log batches whose time
bounds, recorded by the shard at append, lie outside it (D72). Stage 3 (2026-11-19) wired the halves together: the gateway routes
Tempo's documented read paths (`/api/traces/<id>`, `/api/v2/traces/<id>`, `/api/search`, the tag
and tag-value paths in v1 and v2, `/api/metrics/query_range`, `/api/metrics/query`) and Loki's
(`/loki/api/v1/query`, `/query_range`, `/labels`, `/label/<name>/values`, `/series`) to viz-query
by exact path, one segment per path parameter; their other paths stay 404 at the gateway, and
viz-query answers these 404 while its flag is off. Tested through the gateway in front of the real
ingest and query Workers (`stack/README.md`, "Through the gateway"); answers equal to the
engines' in-memory ones over whole corpora through edge, flush and the ledger are query's own
end-to-end test (`query/test/signals.e2e.test.ts`). The engines (`engine/traceql`,
`engine/logql`, clean-room, D35, D40, D50) are linked into the read path's one WASM module
(`engine/wasm-query`, ABI 10 on the D81 branch), which reads the files `engine/storage` writes and the span and log
tail batches through the engines' read seams. The seam with the tail is the metrics one (§2):
one ledger version per query, tails strictly after the plan and above its watermarks, refusals
re-planned. Every read sends its signal to the shards (`signals`), asks only its signal's shards
(by name, for shards of a release before D63; a name is unambiguous since edge refuses base pools
ending in `/traces` or `/logs`, §4.1) and checks every tail batch's header (a batch of
another signal refuses the query, never misread).

## The phases it was planned in

| Phase | Contents |
|---|---|
| 0. Spikes | The nine experiments in `VERIFICATION.md` §4, in order |
| 1. Metrics | Remote Write and OTLP metrics, shard / flush / ledger, PromQL subset, Prometheus HTTP API, R2-native Iceberg publication, minimal UI |
| 2. Traces and rules | Spans, trace index, TraceQL subset, Tempo API, rulers, notifications, dashboards and the MCP tools |
| 3. Logs and detection | Logs, LogQL, scrape, anomaly tiers, agentic monitors |
| Later | Managed catalog publication, SQL passthrough, tenant adapter code, native histograms, foundation models, MCP Apps |

What became of them: phases 0 to 2 are built; of phase 3 logs, LogQL and the anomaly monitors are. What is not stands in `DESIGN.md` §14. Of "Later", histograms with classic buckets
arrived in December 2026 (D108); native ones have not.

## Risks that are closed

| Risk | What became of it |
|---|---|
| The engine does not fit an isolate. Planned: a spike, Workers split by role, a Container to fall back on, Parquet in plain JavaScript as plan B | It fits. The write path's module is 3.2 MB and the read path's 4.7 MB; what they hold while they work is bounded and measured (D113, `query/README.md`) |
| Periodic wakes bill as continuous duration | Measured not to: a wake bills 20–47 ms, and objects woken every 60 s ran at 0.03–0.06% duty over 24 hours against a 25% threshold (`spikes/s0-do-billing/`, measured on Cloudflare 2026-11-18 to 19) |
| First-load query latency on flat rows. Planned: a spike on reading slices before any breadth of PromQL, rows of chunks as the fallback | Rows stayed flat. A range read costs about 45 ms whatever its size below 1 MB, and leaves read in parallel (`spikes/s1-fanout-r2/`, measured on Cloudflare; §6.2) |
| ~~The ledger admits about one flush unit per second~~ (measured, `spikes/s4-ledger-scale/`) | **Fixed** (D36): it answers after the SQLite commit and logs in batched background segments; 234–422 units per second with eight writers, measured on Cloudflare 2026-11-19 |
| A shard that lost its storage and gets no new writes is never registered in its new incarnation, so queries naming the old one are refused indefinitely (spec F6); a stream registered lazily can hide acknowledged rows from a query after a storage loss (F6(b)) | **Closed** (D61, switched on by D111): a read naming a lost incarnation registers a fresh one; a new stream's registration is logged before its first write, and ahead of a new tenant's senders. Cost: one 503 and about a second on a stream nobody registered ahead; a tenant whose ledger cannot log takes no writes on new streams |
| The first release over production carries viz-control's six Rate Limiting bindings, which have never been uploaded to Cloudflare or read back from its version API (review of D69, round 2, M2-2); that release is forward-only for viz-control | **Closed** (2026-11-28). `spikes/s13-upgrade-trial/` ran the release on a stage: Cloudflare accepted the six bindings and lists them as `type: ratelimit`, `namespace_id` (measured on Cloudflare). The release was deployed to production the same day (375e9ba, Deploy run 46125868615). The other six Workers can be rolled back alone (`--only`) |
