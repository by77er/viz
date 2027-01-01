# Query: Prometheus, Loki and Tempo as viz answers them, with Grafana on top

Reviewed on 2026-12-24 at `main` c98a86f: the three query APIs, every query endpoint that the documentation names or
that Grafana calls, and Grafana with viz as its data source. "The stage" is the review stage on Cloudflare. "The
originals" are Prometheus 3.17.0, Loki 3.7.11 and Tempo 3.1.2, run on the review machine as separate programs and sent
the same samples, lines and spans as the stage.

## Verdict

What viz answers is right: about 6,500 comparisons with the originals, over data in memory, in files and in both,
found no wrong number, and a write is in the first answer after its acknowledgement. One documented feature is broken:
an instant TraceQL metrics query reads 0 in Grafana, in panels and in alert rules, because viz puts the number in
another field than Tempo does. Logs and traces are answered only in small volumes (an hour of one service with ten
lines or ten spans a second is refused), and neither the documentation nor `/api/v1/plan` says so.

## Matrix

"Test" is a test of this id in `e2e/suites/query.e2e.mjs` (QRY-50: `query-soak.e2e.mjs`), run against the stage; a
known defect is a `todo` test there. "Compared" means that the same question over the same data went to the original.
Rows from QRY-60 on were checked by hand.

| Id | What a user can do | Result | Evidence |
|---|---|---|---|
| QRY-01 | Read rates and increases, also over a counter that restarted | works | Test. Compared |
| QRY-02 | See a series end when its target goes away | works | Test: at once with a stale marker, after five minutes without |
| QRY-03 | Ask a range at any step | works | Test, with steps that do not divide the range. Compared at 15, 47 and 60 s |
| QRY-04 | Read quantiles from classic histograms | works | Test. Compared |
| QRY-05 | Aggregate, join, compare, use set operators | works | Test. Compared. `topk` may pick another of several equal values, as Prometheus itself may |
| QRY-06 | Use subqueries, `offset` and `@` | works | Test. Compared |
| QRY-07 | Ask for a metric nobody sends | works | Test: an empty answer, not an error |
| QRY-08 | Give times and steps in every documented form, by GET or POST | works | Test |
| QRY-09 | List labels, values and series by matcher and time | works | Test. A list cut by `limit` carries Prometheus' warning |
| QRY-10 | Learn what was wrong with a refused PromQL request | works, with a caveat | Test. Typing errors: QRY-11 |
| QRY-11 | Be told where a PromQL typing error is | broken | QRY-F7 |
| QRY-12 | Learn that viz does not implement something in PromQL | works, with a caveat | Test: 422 with the name. The page does not list them: QRY-F11 |
| QRY-13 | Have a query over a limit refused whole, never answered in part | works | Test. By hand: eight limits, each named in the answer |
| QRY-14 | Use the other documented endpoints, and see what an answer read | works | Test |
| QRY-15 | Keep a key without `read` out | works | Test: 401 and 403 in the form each client expects |
| QRY-16 | Learn from `/api/v1/plan` that a query will be refused | broken | QRY-F4 |
| QRY-17 | Bound a query with `timeout` | works | Test: 503 `timeout`, as Prometheus |
| QRY-20 | Get log lines back exactly, in the order and number asked for | works | Test. Compared |
| QRY-21 | Filter, parse and format lines | works | Test. Compared: `json`, `logfmt`, `pattern`, `regexp`, `unpack`, `ip()`, `line_format`, `label_format`, `keep`, `drop` |
| QRY-22 | Keep and find lines that do not parse | works | Test. Counting them by error: QRY-47 |
| QRY-23 | Filter by structured metadata and go from a line to its trace | works | Test, and by hand in Grafana |
| QRY-24 | Count and measure lines | works, with a caveat | Test. Compared. Not for many lines: QRY-F2, QRY-F3 |
| QRY-25 | List log labels, values and streams | works | Test |
| QRY-26 | Give Loki's times in every form, or `since` | works | Test |
| QRY-27 | Learn what was wrong with a refused log query | works | Test: Loki's words, as plain text |
| QRY-28 | See the last lines of an hour of a service that logs ten lines a second | broken | QRY-F2 |
| QRY-29 | See lines by app or by level at the step Grafana chooses, one line a second over 40 minutes | broken | QRY-F3 |
| QRY-46 | The same after adding `keep app` or `keep level` to the query | works | Test. Nothing tells a user to do it |
| QRY-47 | Count the lines that do not parse, by their error | broken | QRY-F11 |
| QRY-48 | Be told where a bad regular expression in a line filter is | broken | QRY-F11 |
| QRY-30 | Get a trace back whole by its id, as JSON or protobuf | works | Test. Compared |
| QRY-31 | Find traces by service, attributes of every type, status, duration, events and links | works, with a caveat | Test. Compared. Not among many spans: QRY-F2 |
| QRY-32 | Use structural operators and aggregates | works | Test. Compared |
| QRY-33 | Read a search result: root, start, duration, spans matched, fields selected | works | Test. Compared |
| QRY-34 | Chart TraceQL metrics | works, with a caveat | Test. Compared. Not among many spans: QRY-F2 |
| QRY-35 | Read a single number from TraceQL metrics (stat panel, alert) | broken | QRY-F1 |
| QRY-36 | Complete tag names and values while typing | works | Test. Only what is in the window; Tempo lists more than was asked for. Values of some tags: QRY-37 |
| QRY-37 | Get the values of every tag viz lists | broken | QRY-F9 |
| QRY-38 | Find the errors of an hour of a service with two requests a second | broken | QRY-F2 |
| QRY-39 | Learn what was wrong with a TraceQL query | works | Test: line and column |
| QRY-45 | Ask that a span has a service name | broken | QRY-F8 |
| QRY-40 | Pass Grafana's "Save & test" with a bearer token or Basic password | works | Test, and by hand for the three data sources |
| QRY-41 | Find what was just written | works | Test |
| QRY-42 | Read rules and alerts in Prometheus' form | works, with a caveat | Test. Needs `monitors:read`, which the query page does not say: QRY-F10 |
| QRY-43 | Generate a client from `/openapi.json` | broken | QRY-F6 |
| QRY-50 | Get the same answer before and after data moves from memory to files, and whole answers over both | works | Test: 86 questions, the same text 585 s apart |
| QRY-60 | Explore metrics, logs and traces in Grafana | works | Code and builder, lines, log volume, log context, search, TraceQL, node graph, trace view |
| QRY-61 | Build a dashboard with variables, a histogram heatmap and logs panels | works, with a caveat | Ten variables and 13 panels, beside the same dashboard on the originals: two panels differ, QRY-F1 and QRY-F3 |
| QRY-62 | Import public dashboards | works | 1860 (Node Exporter Full), 3662 (Prometheus) and 13639 (Loki) look the same on both. All 403 expressions of 1860, 3662 and 9628 (PostgreSQL; no data) answered alike |
| QRY-63 | Go from a trace to its logs, and from a line to its trace | works | By hand: each link opened the right query, and Explore showed the trace's two lines and the line's trace |
| QRY-64 | Alert from Grafana on viz's metrics and logs | works | Rules over viz and over the originals fired together. On TraceQL metrics: QRY-F1 |
| QRY-65 | See viz's own rules in Grafana's Alerting | works, with a caveat | With a key that has `monitors:read`: QRY-F10 |
| QRY-66 | Use Grafana's Metrics Drilldown | works | By hand |
| QRY-72 | Use Grafana's Logs Drilldown | not implemented | It opens without volume, labels, fields or patterns: QRY-F10 |
| QRY-73 | Use Grafana's Traces Drilldown | broken | Every chart is an error: QRY-F8 |
| QRY-67 | Follow logs live | not implemented | 404, as documented. Grafana shows its Live button all the same |
| QRY-68 | Read exemplars, metric metadata, native histograms | not implemented | As documented; exemplars are 404 |
| QRY-69 | Ask over weeks or a year | works | 1, 7, 30, 90 and 365 days of metrics equal Prometheus (171–456 ms, measured on Cloudflare). Only the last day held data |
| QRY-70 | Aggregate tens of thousands of series | works | 22,000 to 41,562 series equal Prometheus in 0.4–1.4 s, split over workers |
| QRY-71 | Wait less than a second for a dashboard | works | See "Speed" |

### Speed

Measured on Cloudflare from one client on the shared review machine, 01:28–01:35 UTC, 100 requests of each kind one at
a time and 100 six at a time; none of 2,400 failed. Milliseconds, the network (31 at the median) included.

| Question | one at a time, p50 / p99 | six at a time, p50 / p99 |
|---|---|---|
| PromQL, one number: `sum(rate(…[5m]))` | 258 / 601 | 224 / 410 |
| PromQL, 1 h at 15 s: rate by route | 290 / 576 | 268 / 621 |
| PromQL, 1 h at 15 s: p99 of a histogram by route | 327 / 750 | 293 / 592 |
| PromQL, 1 h at 15 s: 40 pods | 327 / 679 | 283 / 604 |
| PromQL, 3 h at 60 s: rate by route | 289 / 767 | 277 / 594 |
| Label values | 196 / 431 | 198 / 391 |
| LogQL, 100 lines of 15 min | 175 / 488 | 162 / 335 |
| LogQL, rate by level over 30 min | 198 / 580 | 168 / 516 |
| TraceQL search over 30 min | 340 / 657 | 272 / 451 |
| TraceQL rate by service over 30 min | 210 / 499 | 191 / 427 |
| Trace by id | 299 / 765 | 259 / 410 |

From an acknowledgement to the answer that holds the write, 25 writes of each kind (01:11 UTC), p50 / maximum: a
sample 147 / 468 ms, a line 95 / 246 ms, a trace by id 160 / 282 ms, a trace by search 164 / 336 ms. The first
question always held it.

Against the design's targets (`design/DESIGN.md` §10): a write can be asked for far inside the 10 s, a dashboard's
query is at the 300 ms median, and a trace by id is inside one second without the time hint that the target assumes.

## Findings

### QRY-F1 (blocker): an instant TraceQL metrics query reads 0 in Grafana

- **Reproduce:** QRY-35, or `GET /api/metrics/query?q={ kind = server } | rate() by (resource.service.name)` with
  `start` and `end`. viz answers
  `{"series":[{"labels":[…],"samples":[{"timestampMs":"1798072080000","value":0.2}]},…`, Tempo 3.1.2 over the same
  spans `{"series":[{"labels":[…],"value":0.2},…`.
- **Should:** be Tempo's answer. The query page offers `/api/metrics/query` for Grafana's Tempo data source, and
  Tempo's API documentation says that it "returns a single value for the query". The field's name was observed in
  Tempo 3.1.2.
- **Happens:** Grafana 13.4.1 finds no `value` and shows 0, without an error. Explore, type "Instant": 0 for every
  service, where Tempo gives 0.119 to 0.333. A stat panel of the 95th percentile: 0 s where Tempo gives 164 to 327 ms.
  A Grafana alert on "more than 0 spans a second" fires over Tempo and stays "Normal", health "ok", over viz. No such
  alert can fire.
- **Cause:** `engine/traceql/src/json.rs:272` writes a range and an instant answer alike. `contracts/engine.ts:256`
  fixes that form ("instant: one sample per series"), and two tests expect it: `query/test/review-r2.test.ts:240` and
  `stack/test/gateway/gateway.e2e.test.ts:139`.
- **Fix:** the contract first, then `value` in place of `samples` for an instant answer, and the two tests. Nothing
  else in viz reads the instant form. Small.
- **Repaired** on 2026-12-24 (`40fb36c6`, `b79b144f`), checked against Tempo 3.1.2 for every metrics function, and looked
  at in Grafana 13.4.1 on a stage on 2027-01-01: three stat panels show their figures (`spikes/s35-notify-stage/`).

### QRY-F2 (major): log and trace queries are refused at the volume of one modest service

- **Reproduce:** QRY-28 (an hour of ten lines a second) and QRY-38 (an hour of ten spans a second). `{app="…"}` with
  `limit=2` is 422 "it would hold more than 30000 log rows"; `{ resource.service.name = "…" && status = error }` is
  422 "it would hold more than 18000 spans".
- **Should:** be answered, as Loki and Tempo do over the same data. The query page documents `limit` and names no
  ceiling.
- **Happens:** a clear refusal, never a wrong answer. But the count is of rows read, before a line filter, an
  attribute or `limit` can help. At ten lines and twenty spans a second the longest windows answered were:

  | Question | Window |
  |---|---|
  | 100 lines | 50 min |
  | 100 lines that carry OpenTelemetry attributes | 29 min |
  | `count_over_time` over those lines | 9 min |
  | TraceQL search, or `rate()` | 14 min |
  | Tag names | 15 min |

- **Cause:** one worker holds every row: 30,000 lines, 18,000 spans, 32 MiB (`query/src/config.ts:179`). Known, and
  accepted for production: D62 and D91. What is new here is how early it bites, and that no user is told (QRY-F5).
- **Fix:** read lines and traces newest first and stop at `limit`: medium, and it answers the question asked most.
  Count per file and add up, as PromQL's split does: large (the steps are in D62). Until then, QRY-F5.

### QRY-F3 (major): a chart of log lines makes a series of every line, and is refused at one line a second

- **Reproduce:** QRY-29: 2,400 lines, one a second, each with its trace id as structured metadata, as OpenTelemetry
  sends them. `sum by (app) (count_over_time({app="…"} [5s]))` over their 40 minutes at a step of 5 s, the one Grafana
  asked for in charts of 30 minutes, is 422 "more than 1410 series of 481 steps do not fit".
- **Should:** be one line on a chart. Loki answers it.
- **Happens:** lines × steps may not exceed 550,000 to 690,000, by the numbers in the refusals: the more the lines
  take, the less is left. With `| json` and `sum by (level)`, over a service with about one line a second: answered
  over 20 minutes at 5 s, refused over 30 minutes at 5 s, an hour at 15 s and three hours at a minute. Without a
  parser the trace id alone does it: 3,600 equal lines over 30 minutes at 5 s are answered without it and refused with
  it. The design knows a ceiling of about 6,000 lines at a step of a minute (`design/DESIGN.md:751`).
- **Way out:** `| keep app` or `| keep level` before the range. Such charts over 30 minutes to three hours were then
  answered, as Loki answers them without it, up to the 30,000 lines of QRY-F2 (QRY-46). The refusal advises a longer
  step or fewer labels; only the design names `keep`.
- **Cause:** each distinct set of labels becomes a series with room for every step before the `sum`
  (`engine/wasm-query/src/logs.rs:309`, refusal at 331).
- **Fix:** keep only the labels that the aggregation names before series are made, which is what `keep` does by hand:
  medium, in one place. Meanwhile name `keep` in the refusal and on the query page: small.
- **Repaired** (D115), that way: where the aggregation directly above a range is unchanged by it (a sum of counts, sizes, rates or sums;
  the least of the least, the greatest of the greatest), only the labels it keeps make a series. Other aggregations still need `keep`, and
  the refusal and the query page say so. The 30,000 lines of QRY-F2 hold as before.

### QRY-F4 (major): the plan does not say that a query will be refused

- **Reproduce:** QRY-16: a query that `/api/v1/query_range` refuses with `max_step_points` is planned with `"refusal":
  null`. By hand, six such queries, refused for `max_series`, `max_samples`, `max_step_points` and
  `max_output_points`. `seriesEstimate` was 46,396 for `up` (8 series), for `http_requests_total` (72) and for a
  metric that does not exist.
- **Should:** the query page promises "an estimate of its series and samples, and the refusal the limits would give,
  if any", and "a query over a limit is refused with the limit named, and `/api/v1/plan` says so beforehand".
- **Happens:** an agent or a dashboard editor that trusts the plan is wrong in both directions. The plan also takes
  only PromQL, while the signals with the tight limits are logs and traces.
- **Cause:** `query/src/coordinator.ts:946` checks files, bytes and stored samples only; the estimate at line 906
  counts every series of the files in range (its comment says so).
- **Fix:** say in the answer and on the page which limits the plan knows: small. Count the steps and take the metric's
  own series, which the cardinality report has: medium.
- **Repaired** (D138): the plan counts the query's own series and its steps, says which limit will refuse it, which it may pass, and which
  were compared. It still takes PromQL only.

### QRY-F5 (major): the documentation gives no number for any query limit

- **Reproduce:** search the served pages for 30,000, 18,000, 20,000 or 11,000. The one hit about queries is on the MCP
  page: 11,000 points per series in a tool call. "Errors, limits and retries" promises "where each limit is
  documented" and sends the reader to Settings. There, five of the nine query settings say "Stored; nothing reads it
  yet" and the other four "lowers the deployment's limit", without the limit.
- **Should:** tell a user before QRY-F2 or QRY-F3 does.
- **Fix:** a table on the query page made from `query/src/config.ts:161`: series, samples, steps, points, lines,
  spans, bytes and seconds, and what to do at each. Small.

### QRY-F6 (major): `/openapi.json` describes Loki's and Tempo's answers as Prometheus'

- **Reproduce:** QRY-43, or read `/api/search` there: a 200 requires `status`, errors are JSON.
- **Should:** describe the answers. Tempo's have no such envelope, and Loki's and Tempo's errors are plain text, as
  the query page says. A client generated from the file fails on every one of them.
- **Also missing:** `/api/v1/status/tsdb`, `/api/v1/status/cardinality`; 404 for a trace; `limit` on `query`,
  `query_range`, `labels`, `values` and `series`; `spss` on search; `start`, `end`, `scope`, `limit` and `q` on the
  tag paths; `start` and `end` on a trace and on `/api/metrics/query`, `since` on both metrics paths; Loki's `since`
  and `query`. `match[]` is one string, not a list; `/api/v1/plan` requires `start`, `end` and `step`, which it does
  not need.
- **Cause:** `docs/lib/openapi.mjs:20`: one helper gives every query path Prometheus' answer and errors.
- **Fix:** small.
- **Repaired** (D124): each query path has its own answer, errors and parameters. A test sends every parameter of the
  list to every path and sees which ones it reads, and QRY-43 asks a deployment for each form of an answer.

### QRY-F7 (minor): a PromQL typing error is refused without its place

- **Reproduce:** QRY-11. `sum by job (up)` gives "parse error: invalid promql query". Prometheus: `1:8: parse error:
  unexpected identifier "job" in grouping opts, expected "("`. Of 22 common typing errors viz gave that sentence and
  nothing else for 10, and never a place; Prometheus gave the place each time.
- **Should:** be as good as viz's own LogQL and TraceQL errors, which name line and column.
- **Cause:** the messages come from the parser crate, `promql-parser` 0.11 (`engine/promql/Cargo.toml:13`).
- **Fix:** find the place by lexing again up to the first token that does not fit. Medium.
- **Repaired** (D138), that way (`engine/promql/src/place.rs`): the messages have line and column.

### QRY-F8 (minor): `{ resource.service.name != nil }` is an error

- **Reproduce:** QRY-45. viz: 400 "resource.service.name cannot be compared with nil". Tempo 3.1.2 answers it, and
  refuses only `= nil`; so says `engine/traceql/README.md:102` too. `duration`, `status` and `kind` with `!= nil` are
  400 as well.
- **Why it matters:** Grafana's Traces Drilldown puts this in every breakdown. With `nestedSetParent`, which it puts
  in every query, and `compare()` (both 422 "not supported" here), nothing in that app works.
- **Cause:** `engine/traceql/src/parser.rs:960` refuses every operator, not only `=`.
- **Fix:** small for `!= nil`. `nestedSetParent < 0` alone, which means "is a root span", would be small as well.
- **Repaired** on 2026-12-24 (`cae2fcea`), both; `compare()` is still not supported.

### QRY-F9 (minor): some tags are offered and then have no values

- **Reproduce:** QRY-37. `/api/v2/search/tags` lists twenty intrinsic tags; asking for the values of twelve of them
  (`rootName`, `rootServiceName`, `duration`, `event:name` and others) is 400 "not a TraceQL attribute or supported
  intrinsic". Values of a number (v1) and of a list (v1 and v2) are an empty list.
- **Should:** Tempo 3.1.2 answers all twenty, numbers and lists too. Grafana's search builder offers what is listed.
- **Fix:** values for them, or a shorter list. Small to medium.

### QRY-F10 (minor): what Grafana shows beside the query page's instructions

- With a key as the query page says (`read`), Grafana's Alerting shows a red error for the Prometheus source: rules
  need `monitors:read`. With that scope added viz's groups appear. The page on dashboards and monitors says that
  "Grafana's alerting views read them", without the scope.
- Logs Drilldown says "Log volume has not been configured", and a service's page has no labels or fields. The query
  page says that volume and patterns are not served; it does not say that this app is therefore of no use.
- **Fix:** two sentences on the query page: the second scope, and which Grafana apps work. Small.

Every request of Grafana 13.4.1 that failed, of 1,645 (738 of them from alert rules):

| Request | Times | Answer | Where |
|---|---|---|---|
| `/loki/api/v1/index/stats` | 11 | 404 | Explore and panels; they work without it |
| `/api/v1/rules` | 8 | 403 | Alerting, with a `read` key |
| `/prometheus/api/v1/rules` | 4 | 404 | Alerting, for the Loki source |
| `/api/v1/query_exemplars` | 5 | 404 | Panels with exemplars on; they work without it |
| `/loki/api/v1/query_range` | 4 | 422 | Charts by level: QRY-F3 |
| `/loki/api/v1/query_range` with `{job=""}` | 2 | 400 | Dashboard 13639 before its variable has a value; Loki refuses it too |
| `/api/metrics/query_range`, `/api/search` with `nestedSetParent` | 4 | 422 | Traces Drilldown: QRY-F8 |
| `/api/metrics/query_range` with `!= nil` | 3 | 400 | Traces Drilldown: QRY-F8 |
| `index/volume`, `detected_labels`, `detected_fields`, `patterns`, `drilldown-limits` | 1 each | 404 | Logs Drilldown |
| `/api/v1/query_range` | 1 | 400 | A typing error made on purpose |
| `/api/v1/query` | 1 | 503 | Not viz: the outgoing proxy of the review machine lost a connection |

### QRY-F11 (minor or nit, together)

Loki and viz disagree, and Loki's answer is the useful one:

- The lines that did not parse cannot be counted. `sum by (__error__) (count_over_time({…} | json | __error__!=""
  [5m]))` is 422 "pipeline error", although it asks for exactly these lines (QRY-47). Loki answers. In viz they are
  counted after `| drop __error__, __error_details__`.
- A bad regular expression in a line filter is 422 without a place. Everywhere else in a query, and in Loki, it is 400
  (QRY-48).

Other small differences: in LogQL a division by zero is `+Inf`, in Loki `NaN`; a range of exactly 11,000 steps is
refused, Prometheus allows it; labels with `end` before `start` are 400, Prometheus answers; a range vector or a
string asked over a range is 422 `execution`, Prometheus says 400 `bad_data`.

The query page does not say:

- which functions are missing. PromQL: `info`, `limitk`, `limit_ratio`, `histogram_avg`, `histogram_count`,
  `histogram_sum`, `histogram_stddev`, `histogram_stdvar`, `histogram_fraction`, `histogram_quantiles`, `start()`,
  `end()`, `step()` and `range()`, and the modifiers `anchored` and `smoothed`, of 125 calls tried; LogQL:
  `approx_topk`; TraceQL: `compare()`, `parent`, `nestedSet…`;
- that `lookback_delta` is ignored and that `[5m:]` always means a step of one minute;
- that Prometheus' hints about a doubtful query ("metric might not be a counter", a histogram without `le`) are never
  given;
- that "Browsers can read them" (the cost headers) holds only for origins that the operator lists: a request from
  another origin gets no cross-origin headers at all.

**Repaired** (D115): both of the first list, and the query page says what the second list names. A range of 11,000 steps is answered since
D138. The other three small differences stay; the division by zero is on the query page.

`query/README.md` said "No Grafana data source has been pointed at viz" at line 1222 and reported such a run at 646 and
820.

### Where viz is right and the original is not

So that nobody "fixes" these:

- `!=` over a list attribute finds spans of which no element is equal, as Tempo's documentation says. Tempo 3.1.2
  finds the others too.
- A decimal attribute compared with a whole number (`span.payment.amount < 20`) and `!(status = error)` find nothing
  in Tempo 3.1.2.
- A size in a log query means what is written. Loki 3.7.11 rounds it to two digits: `size = 20.1KB` finds the lines of
  20KB, `size = 1KiB` those of 1KB.
- An unwrapped `avg_over_time … by (…)` leaves out the lines that did not parse, as `max`, `min`, `stddev`, `first`,
  `last` and `quantile_over_time` do on both sides. Loki refuses the average alone.
- The points of a log chart lie at `start + k·step`. Loki moves them to multiples of the step.

## Not tested, and why

- **Days that are closed.** The stage was some hours old. Ranges of weeks were asked, but only the last day held data.
- **Many people at once.** At most six requests ran at a time.
- **Other releases of Grafana**, and the older Tempo search by tags, which the page says is not supported.
- **Isolation between tenants and attacks:** another review covers them.

## What I ran

All on 2026-12-24, about 00:25 to 02:35 UTC, against the review stage only.

- **The same data twice.** A generator sent both sides, and kept sending every 15 s: a shop's counters with restarts,
  gauges, classic histograms, series that come and go, gaps and stale markers; JSON and logfmt lines, some broken,
  with structured metadata; traces of four services with errors, events and links. Besides that a real Prometheus with
  `remote_write` as documented, and node_exporter 1.11.1. For the limits: an hour of ten lines and twenty spans a
  second, and up to 41,562 series.
- **Comparisons.** 409 PromQL queries in ten runs, instant and range; 171 LogQL queries, lines and metrics, in eight;
  115 TraceQL queries in five; the 403 expressions of three public dashboards, each as range and instant. 1,618 equal
  PromQL answers, 312 LogQL and 154 TraceQL joined files and memory. Each difference was explained: ties in `topk`,
  the findings above, the original's own oddities, data that only the suite had sent, or, in the first runs, settings
  of my reference servers that I then corrected (labels that Loki adds, Prometheus' evaluation interval).
- **Memory to files.** 648 fixed questions asked three times while their data was flushed and compacted: the only
  changes came from data that arrived in between.
- **Grafana 13.4.1** in a browser, through a proxy that logged its requests. That proxy passes no WebSocket, so live
  tail was asked of the stage directly.
- **The suite.** 45 tests in about a minute. Run twice in a row (02:21 and 02:22 UTC): 34 passed, 0 failed and 11
  known defects each time, every one failing for the reason that its `todo` states. The soak passed in 606 s (02:01
  UTC): its 86 questions were answered from memory at first and from files alone 603 s after the data was sent.
- **Its teeth.** A proxy between the suite and the stage spoiled one thing at a time. All 38 were noticed:

  | Spoiled answer | Noticed by QRY- |
  |---|---|
  | Points of a range a second late; the last point missing | 03; 03 06 |
  | Values 0.01 % too high; one series of several missing | 01 04 05 06 07 08 41; 02 05 40 |
  | An ended series still shown; answers a few seconds old | 02 40; 01 02 05 41 |
  | A cut list without its warning; label values that ignore the matcher | 09; 09 |
  | Errors without words; 400 instead of 422; empty instead of refused | 09 10 12 13 27 39; 12 13 27 39; 12 13 |
  | Cost headers missing; a key without the scope let in | 13 14; 15 |
  | Log times cut to milliseconds; oldest first whatever is asked; a line lost | 20 21 23; 20; 20 21 22 23 26 41 |
  | Structured metadata lost; a count one too high | 23; 22 24 40 46 |
  | Integers as strings; events lost; links lost; a span lost | 30; 30; 30; 23 30 |
  | A search oldest first; shown spans counted as matched; one trace too many | 31 32; 33; 31 32 33 |
  | A TraceQL metric short of a point; tag values that ignore the query | 34; 36 |
  | In files alone: a sample, a line or a trace lost, the last digit of a value, an attribute or a label lost; memory never used; over the move: an increase short, a minute of lines short, a span missing, an ancestor not found | 50 |

  The lost trace went unnoticed at first, because the proxy had spoiled only a question that is asked to wait and not
  judged. Aimed at a judged one, it was noticed.
- **Cost.** Not measured. It was load on the shared stage only (some 25,000 questions, an estimate); nothing was
  deployed for it.
