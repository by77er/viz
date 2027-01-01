# viz-logql

A LogQL engine as a Rust library: it parses, validates, plans and evaluates log queries and
metric queries. No I/O, no async, no clock, no randomness: the same code runs natively, as
WASM in a Worker, and in a deterministic simulator. Written clean-room from Loki's
documentation and black-box observation of Loki v3.7.10 (`CLEANROOM.md`); Loki itself is
AGPL-3.0 and nothing of it is in this crate.

Semantics follow Grafana Loki **v3.7.10**, checked three ways: Loki's own test tables used as
a behavioural oracle, a differential run against Loki's engine on generated data, and
property tests.

```rust
use viz_logql::{query_range, LogRow, LogStream, MemSource, Options};

let src = MemSource::new(vec![LogStream {
    labels: vec![("app".into(), "web".into())],          // stream labels
    rows: vec![LogRow { ts_ns: 1_000_000_000, line: "level=error msg=boom".into(), metadata: vec![] }],
}]);
let r = query_range(&src, r#"sum by (level) (count_over_time({app="web"} | logfmt [1m]))"#,
                    1_000_000_000, 61_000_000_000, 60_000_000_000, &Options::default())?;
r.data_json();   // {"resultType":"matrix","result":[...],"stats":{...}}: Loki's HTTP API `data`
```

## Public API

| Item | Purpose |
|---|---|
| `query_range(source, query, start_ns, end_ns, step_ns, &Options) -> QueryResult` | `/loki/api/v1/query_range`. Log queries return entries with `start <= ts < end`, at most `limit`, in `direction`; metric queries are evaluated at `start`, `start + step`, … `<= end`. |
| `query_instant(source, query, time_ns, &Options)` | `/loki/api/v1/query`. Metric queries only (a log query is refused, as Loki's HTTP API does). |
| `selectors(query, start_ns, end_ns, step_ns) -> Vec<SelectorInfo>` | What each selector reads: matchers, the half-open nanosecond range (range, `offset` and step grid applied), `required` literal clauses for pruning (`contracts/LOGS.md` §6), and the line filters that run before any stage that rewrites the line. Exactly the `SelectRequest`s evaluation makes, in order (property-tested). |
| `parse(query) -> Expr` | Parse and validate, as Loki's parser does: a line filter's regular expression is not compiled yet. |
| `Feed::{range, instant}(…, &Options)`, `stream(labels)`, `reads(ts)`, `row(labels, &LogRow)`, `settled()`, `finish()` | The same evaluation, given rows instead of selecting them, in any order: for a caller that reads its store a part at a time and keeps none of it ("Rows given one at a time") |
| `trait LogSource { fn select(&self, &SelectRequest, visit) }` | The read seam (`contracts/LOGS.md` §7): rows are pushed to a visitor, so storage can stream row groups. Contract in the trait's doc comment. |
| `MemSource` | In-memory source; `prune = true` makes it skip rows that fail `required`, as a token filter would. |
| `Options` | `limit` (default 100), `direction` (default backward), `max_steps` (11 000), `max_series` (500 000), `now_ns` (the caller's clock, for the `now` template function), `ties_by_line` (default false: entries of one stream and time by line instead of by arrival, for a store that has no order of arrival), `merge` (default true: "Series are made for the aggregation above them"), and (2026-11-19) `max_bytes` (default none): the label sets a pipeline makes, the entries a log query keeps, a metric query's samples and points, and an estimate for the vector operations (their inputs' size once more per operation, twice for `label_replace`: they run on viz-promql), charged as each is made; refused with `Error::Memory` before (`eval::Meter`; design/reviews/signals-end-to-end-r2.md R2-M2). A log query lets go of the label sets no kept entry refers to when its `limit` cuts entries. `QueryResult::held_bytes` is what the result is charged. |
| `QueryResult { data: Data, stats: Stats }`, `data_json()`, `response_json()`, `error_json(&Error)` | Loki's HTTP API JSON: `streams` (`[["<ns>","line"]]`), `matrix`, `vector`, `scalar` (`[<seconds>,"<value>"]`), and a `stats` object in the documented shape (lines and bytes read, entries after the pipeline, returned; times are the caller's to fill). |
| `Error::{Parse{msg,line,col}, Unsupported, Eval, Limit, Source}`, `error_type()` | `bad_data`, `unsupported`, `execution`, `internal`. Parse errors carry line and column. |

## Implemented

- **Stream selectors** `=`, `!=`, `=~`, `!~` (regexes fully anchored, `.` matches newline),
  with Loki's rule that a selector needs one matcher that does not match the empty string.
- **Line filters** `|=`, `!=`, `|~`, `!~` (unanchored, `.` matches newline), the pattern
  filters `|>` / `!>`, `ip("…")` with `|=` / `!=` (single address, range, CIDR, IPv4 and
  IPv6), and `or` chains (`|= "a" or "b"`; `!= "a" or "b"` keeps lines containing neither).
- **Parsers**: `json` (flattening with `_`, arrays and nulls skipped, numbers as written,
  members before a syntax error kept, Loki's `__error_details__` wording for the malformed
  shapes observed), `json name="path", other` (field and index access; objects and arrays as
  text; absent keys as empty labels), `logfmt` with `--strict`, `--keep-empty` and parameters,
  `regexp` (named groups), `pattern` (anchored, `<_>`), `unpack` (`_entry`). Extracted keys
  are sanitised (non `[A-Za-z0-9_]` to `_`, a leading digit prefixed with `_`); a key that is
  already a stream label or structured metadata becomes `<key>_extracted`; a repeated key
  keeps its first value.
- **Label filters** on strings (`=`, `!=`, `=~`, `!~`), numbers, durations (Go syntax plus
  `d`, `w`, `y`), byte sizes (`KB`, `KiB`, …), `ip()`, combined with `and`, `or`, `,`, a
  space, and parentheses (left to right). A value that does not convert keeps the line and
  sets `__error__="LabelFilterErr"` with Go's message; an absent label fails the predicate.
- **`line_format`, `label_format`** (rename and template forms) with a Go `text/template`
  subset (below), **`drop`, `keep`** (names and matchers; `keep` keeps the error labels),
  **`decolorize`** (CSI, OSC and character-set escapes), and **`__error__` / `__error_details__`**
  (the first error wins; within a run of label filters, `__error__` filters run last; line
  filters after `decolorize` see the line before it, as observed in Loki).
- **Structured metadata** (`LogRow.metadata`): visible to label filters, `drop`/`keep` and
  templates, and part of the result labels.
- **Log range aggregations**: `rate`, `count_over_time`, `bytes_rate`, `bytes_over_time`,
  `absent_over_time` (labels from the selector's equality matchers). Windows are
  `(t - range - offset, t - offset]`.
- **Unwrapped range aggregations**: `rate`, `rate_counter`, `sum_over_time`, `avg_over_time`,
  `min_over_time`, `max_over_time`, `stddev_over_time`, `stdvar_over_time`,
  `quantile_over_time`, `first_over_time`, `last_over_time`, `absent_over_time`;
  `unwrap label`, `unwrap duration(label)` / `duration_seconds(label)`, `unwrap bytes(label)`,
  label filters after `unwrap`; `by` / `without` where Loki allows them. The unwrapped label
  leaves the series labels; a value that does not convert is `SampleExtractionErr`.
- **Errors in metric queries**: a sample that still carries `__error__` fails the query with
  Loki's `pipeline error: '…' for series: '{…}'` message, unless it is a line that did not parse
  and the query asks for those ("Lines that did not parse").
- **Vector aggregations** `sum`, `avg`, `min`, `max`, `stddev`, `stdvar`, `count`, `topk`,
  `bottomk` (grouping before or after the argument), `sort`, `sort_desc`; **binary operators**
  `+ - * / % ^`, comparisons with and without `bool` (between scalars they return 0 or 1),
  `and`, `or`, `unless`, with `on` / `ignoring` / `group_left` / `group_right`;
  **`label_replace`**, **`vector()`**, number literals (decimal and exponent; a sign only on
  literals; hex is refused as Loki does), ranges and **`offset`** in Prometheus duration syntax
  (`[1h30m]`, `[1d]`, also negative offsets), comments (`#`). Grouping keywords (`by`,
  `without`, `on`, …) are reserved and refused as label names, as in Loki.
- **Templates**: text and actions with `{{-`/`-}}`, comments, pipelines, fields and chains,
  variables (`:=`, `=`), literals, parentheses, `if`/`else if`/`else`, `range` (with `else`,
  `break`, `continue`), `with`. Functions: Go's `and or not len index slice print printf
  println html js urlquery eq ne lt le gt ge`; LogQL's documented `__line__ __timestamp__
  date duration duration_seconds now toDate toDateInZone unixEpoch unixEpochMillis
  unixEpochNanos unixToTime alignLeft alignRight b64enc b64dec bytes default fromJson lower
  indent nindent repeat printf replace substr title trim trimAll trimPrefix trimSuffix trunc
  upper urlencode urldecode contains eq hasPrefix hasSuffix add addf ceil div divf float64
  floor int max maxf min minf mul mulf mod round sub subf count regexReplaceAll
  regexReplaceAllLiteral`; and Go's `strings` functions Loki accepts under their Go names
  (`ToLower ToUpper Replace Trim TrimLeft TrimRight TrimPrefix TrimSuffix TrimSpace`).
  `addf`/`subf`/`mulf`/`divf` compute in decimal (division to 16 places), as Loki's do.
  Execution errors set `TemplateFormatErr` with Go's message format.
- **Regular expressions** use Go's RE2 dialect, translated for Rust's `regex` by
  `engine/goregex` (shared with viz-traceql): `\d \w \s \b` are ASCII-only, `\Q…\E`, octal
  escapes, escaped punctuation (`\<` is a literal), a `{` that starts no repetition, literal
  `[ && ~~ --` in classes, repeated and cancelled flags work as in Go; what Go refuses is
  refused (flags other than `i m s U`, unknown escapes, stacked repetitions, counts above 1000
  alone or multiplied through nesting, unbalanced parentheses). Group names follow Go's rule
  (one or more of `[A-Za-z0-9_]`): matchers and line filters only match and accept every name
  Go accepts, a leading digit (`(?P<1>…)`) and a repeated name included. The rules and their
  evidence are in `engine/goregex/README.md`.

## Not implemented

Each returns `Error::Unsupported` (or a parse error where Loki's grammar has no such form):

- `approx_topk` and the sketch functions behind it; `variants(...) of (...)` (multi-variant
  queries, behind a Loki feature flag).
- Template actions `define`, `template`, `block`, and the `call` function; Sprig functions
  that Loki's documentation does not list.
- `toDateInZone` with a zone other than UTC (the engine has no time-zone database; `Local`
  is UTC); `now` without `Options::now_ns` (a `TemplateFormatErr` on the line, as any
  function error).
- Unicode character classes in regexes (`\p{Greek}`, `\pL`): refused by the translator (a
  parse or query error, never a different match). Before the translator moved to
  `engine/goregex` they compiled with Rust's semantics: `cargo tree` shows the `regex` crate
  built with its default features in this crate (through promql-parser's `cfgrammar`), so
  the Unicode tables were linked, although this README said they failed to compile.
- Regex group names that Go accepts and the `regex` crate cannot hold (one that starts with a
  digit, `(?P<1>…)`, or a name used twice) where the names are used: `Error::Unsupported` in
  the `regexp` stage and in `label_replace`, a `TemplateFormatErr` in template functions.
  What Loki extracts for them was not observed. Matchers and line filters accept them.
- Instant log queries (Loki's HTTP API refuses them too); `interval` for log range queries;
  live tail; the label, series, volume, patterns and detected-fields endpoints (the engine
  answers queries only).
- Counting lines that did not parse under a `sum` that does not mention `__error__` (Loki counts
  them when the sum has no labels; "Lines that did not parse").
- An exact byte count of the vector operations (charged by an estimate, above). Query limits other
  than steps, series, nesting and `max_bytes`: no sample budget
  and no timeout in this crate; a caller bounds input with `selectors()`.
- Query sharding and split execution (`engine/query`'s split for PromQL has no LogQL
  counterpart yet).

## Series are made for the aggregation above them

`sum by (level) (count_over_time({app="web"} | json [5m]))` asks for one series a level. Made as it
is written, the range aggregation first makes a series of every distinct label set, and with a trace
id beside each line, or a counter in it, that is a series a line, which `max_series`
refuses. So where the aggregation directly above a range aggregation is
unchanged by it, only the labels that aggregation keeps make a series (`merges` in `src/eval.rs`):

| Above | Directly over | Why the answer is the same |
|---|---|---|
| `sum` | `count_over_time`, `bytes_over_time`, `sum_over_time`, `rate`, `bytes_rate` (also of unwrapped values) | the numbers add up over disjoint sets of samples; for a rate the numbers are added first and divided once |
| `min` | `min_over_time` | the least of the least |
| `max` | `max_over_time` | the greatest of the greatest |

- The labels kept are those that every grouping keeps: the range aggregation's own `by` or
  `without`, then the one above it (no grouping keeps none; `without` keeps all the others).
- `absent_over_time` keeps no label at all: only whether there is a sample counts.
- An error of the pipeline is looked for before a label is left out, so a line that fails the query
  still fails it.
- Everything else makes its series first: an average, a deviation or a `count` weighs the
  series; for `topk`, `bottomk` and `sort` the series are the answer; an average, a quantile, a first
  or last value and `rate_counter` belong to one series. A query like that over parsed lines can still
  meet `max_series`; `fewer_series` has the sentence for the refusal: why there are so many, and what makes
  fewer of this query's (`sum by` around the range, the range's own `by`, `| keep`, or fewer values).
- The names of a grouping, of `drop` and `keep` and of a parser's list are looked up, not compared one by one,
  and so are a line's labels once there are more than a few.
- Adding first changes the last digit of some sums of rates, to Loki's: series of 0.1 and 0.2 a second
  are 0.3 together, as Loki 3.7.11 prints, where dividing first gave 0.30000000000000004.
- A group's unwrapped values are added one after the other, as Loki adds them; `viz-promql`, which adds
  finished series, compensates for what each addition rounds off. So `sum(sum_over_time(… | unwrap v …))`
  of 0.1, 0.2 and 0.3 in three series is 0.6000000000000001, and of 1e16, 1 and -1e16 it is 0: Loki
  3.7.11's answers, where the sum of finished series gives 0.6 and 1. The plain sum is kept because it
  is Loki's.

A series of a count or a size does not hold its samples either. Once they would take more room than
the points of the grid, it holds two numbers a point instead (what each point gains and loses), so a
count over any number of lines takes the room of its answer.

`tests/feed.rs` runs 23,873 queries with and without this (`Options::merge`), every aggregation over
every range function in twelve groupings over eleven pipelines, and requires the same text.

## Lines that did not parse

A line that a parser cannot read carries `__error__`, and a metric query over it fails, so that nobody
reads a count that silently means something else. Loki makes an exception, and viz follows it where
the query says that it means those lines: they are counted when

- the query is a `sum`, with `by (…)` or without grouping, directly over `count_over_time`, `rate`,
  `bytes_over_time` or `bytes_rate` without `unwrap`, and
- `__error__` is named in the `by` list, or in a label filter that let the line pass
  (`| __error__!=""`), and
- the error is a parser's (`JSONParserErr`, `LogfmtParserErr`). A label filter, a template or an
  `unwrap` that could not be applied still fails the query: which lines it means is then not known.

Loki 3.7.11 goes further in two ways: a `sum` without labels counts such lines unasked, and
`sum by (__error__) (sum_over_time(… | json | unwrap v [1h]))` has a number for each error, where viz
refuses the query.

So `sum by (__error__) (count_over_time({app="web"} | json | __error__!="" [5m]))` counts the lines
that are not JSON, by what was wrong. viz refuses `sum(count_over_time({…} | json [5m]))`, which does not
mention them, as Loki's documentation says of metric queries.

## Rows between two windows

With a step longer than the range (`[30s]` every five minutes) most rows lie in no window. They are
not part of the query: their pipeline does not run, and a line that would fail there fails nothing.
So a query cut in two at a step has the same answer as the whole (`split_range_concatenates`, whose
seed for this is kept in `tests/props.proptest-regressions`). Loki
3.7.11 answers these queries too.

## Rows given one at a time

`Feed` is the evaluation of `query_range` and `query_instant` with the selecting turned around: the
caller says which stream comes next, asks whether a row's time is wanted, and gives the row. Rows may
come in any order, each once, and the answer is the same text. A log query keeps the best `limit`
entries at any time (and up to twice as many between two sorts); once it has them, `settled()` names
the time of the last: no row beyond it can change the answer, so the caller can stop reading.

## Reuse of viz-promql

LogQL's vector operations share PromQL's semantics, so they are evaluated by `viz-promql`,
not reimplemented. After the range aggregations are computed on the step grid, the metric
expression is printed as PromQL whose leaves are placeholder selectors (`__logql_r0`, …)
(`src/eval.rs`, `to_promql`), parsed with `viz_promql::parse_query`, and evaluated with
`query_range_expr` / `query_instant_expr` on an abstract grid (`0..n` milliseconds) with an
`EvalHooks::replace` that supplies the placeholders' values. Two LogQL rules are applied in
the translation: a comparison between two scalars gets `bool` (LogQL returns 0 or 1), and
`label_replace`'s regex is translated to the Go dialect first. Also reused: `Matcher` /
`MatchOp` and `format_float`. No change to `engine/promql` was needed.

Cost: the dependency brings `promql-parser` (most of the module size, below) and needs the
three `[patch.crates-io]` stand-ins of `engine/query/patches` for a module without imports;
inside `engine/wasm-query`, which already links `viz-promql`, LogQL adds only its own code.

## Nesting limits

A WASM isolate has a 1 MiB stack, and a stack overflow, like a panic, aborts it. Every place
the engine recurses over its input is bounded, and refuses rather than overflows:

| Input | Limit | Error |
|---|---|---|
| Query: parentheses, aggregations, function calls (parser recursion) | 100 levels | parse error "query nested more than 100 levels deep" |
| Query: syntax-tree height, so chains such as `1 + 1 + …` or `a > 0 and b > 0 and …` count | 100 | the same |
| Template blocks (`if`/`with`/`range`; each `else if` is a level) | 100 | parse error "template nested more than 100 levels deep" |
| Template parentheses within one action | 100 | the same |
| JSON in `json`, `unpack` and `fromJson` | 128 levels | `JSONParserErr` "Malformed JSON error" (`fromJson`: no value) |
| Regular expressions (all of them, through `engine/goregex`) | `regex`'s nesting limit (250) and 16 MiB compiled size; Go's bound of 1000 per counted repetition | parse error (matchers, `regexp`), query error (line filters), `TemplateFormatErr` (template functions) |
| Template execution | 1,000,000 steps; `repeat` output 1 MiB | `TemplateFormatErr` |

100 is the bound `engine/query` applies to PromQL (`Limits::max_depth`); a query at the limit
also runs `viz-promql`'s recursive evaluator over a tree of that height. `tests/limits.rs`
gives 20,000-level inputs of every kind (and 200,000-deep JSON lines) and checks each is an
error, and evaluates queries and templates just inside the limits; `wasm-check/limits.mjs` runs
the same 24 cases through the WASM module (12 refused, 12 evaluated, no trap); the
`random_deep_nesting_never_panics` property mixes the constructs at random depths up to 2,500
(500 cases). Real queries nest a few levels.

## Verification

All commands run in `engine/logql` with `CARGO_TARGET_DIR` outside the tree. Machine: Linux
x86-64, 4 cores and 16 GB shared with other builds (load average 7 to 15 during these runs),
rustc 1.97.0, Go 1.24.7 (and go1.26.10 for the harness), Node 22.23. Measured here, not on
Cloudflare, on 2026-11-19.

`cargo test` runs offline and needs no Go: unit tests (22; the regex translator's 3 moved to
`engine/goregex` with it, section (g)), `tests/api.rs` (9; the ninth, regex group names,
section (h)),
`tests/semantics.rs` (10, rules observed in Loki), `tests/limits.rs` (5, pathological
nesting), `tests/feed.rs` (10, section (i)), `tests/conformance.rs` (1; it reports itself skipped unless
`tools/oracle/fetch.sh` was run), `tests/props.rs` (8 properties) and
the doc test. The differential exporters in `tests/differential.rs` are `#[ignore]`d; the
oracle fetch, the Loki harness and the mutation run are explicit commands (below).

### (a) Conformance: Loki's test tables as a behavioural oracle

`tools/oracle/fetch.sh` fetches three test files of Loki v3.7.10 into the git-ignored
`testdata/loki-oracle/` and extracts their tables (`tools/oracle/extract.go`, standard
library only). `cargo test --test conformance -- --nocapture` runs every case as a query
over one stream (`{__oracle_stream__="1"} | <stage>`) and compares accepted/rejected, or
the result line and labels. Without the files the test says it is skipped and passes.

| table | pass | fail | skip | not extracted |
|---|---:|---:|---:|---:|
| `ParseTestCases` (accepted / rejected) | 194 | 1 | 3 | 0 |
| `TestParseSampleExpr_equalityMatcher` | 13 | 0 | 0 | 0 |
| `TestParseLogSelectorExpr_equalityMatcher` | 7 | 0 | 0 | 0 |
| `Test_jsonParser_Parse` | 11 | 4 | 0 | 1 |
| `TestJSONExpressionParser` | 27 | 0 | 0 | 2 |
| `TestLogfmtParser_parse` (non-strict and strict) | 21 | 3 | 0 | 1 |
| `TestLogfmtParser_keepEmpty` | 2 | 2 | 0 | 0 |
| `TestLogfmtExpressionParser` | 10 | 0 | 0 | 0 |
| `Test_regexpParser_Parse` | 5 | 0 | 0 | 0 |
| `Test_PatternParser` | 4 | 0 | 0 | 0 |
| `Test_unpackParser_Parse` | 9 | 0 | 0 | 1 |
| `Test_lineFormatter_Format` | 51 | 0 | 1 | 0 |
| `Test_labelsFormatter_Format` | 17 | 0 | 5 | 5 |
| **total** | **371** | **10** | **9** | **10** |

- **Fail** cases are pinned with their reason in `tests/conformance_known_failures.txt`; the
  test fails on any other failure, and on a pinned case that passes. 7 are invalid UTF-8 in
  the input (Rust strings cannot hold it; `contracts/LOGS.md` requires UTF-8, and the bytes
  arrive here as U+FFFD), 3 expect a label whose *name* is empty, which Loki's builder holds
  internally but its HTTP responses never carry (observed).
- **Skipped**: `approx_topk` and `variants` (unsupported); one case whose input label has an
  empty value (a stream cannot carry one); five `label_format` cases whose line and
  timestamp are set in the test body rather than the table.
- **Not extracted**: cases whose values are not plain data (parser hints that test an
  internal optimisation, JSON expressions built from variables, times built with
  `time.Unix`).
- Before fixes, the first run had 44 failures; the oracle found: line-filter regexes are
  validated at execution, not parse time; `d`/`w`/`y` durations in label filters; JSON keys
  that are only whitespace add no segment; field chains `.a.b` versus arguments `.a .b` in
  templates; Go's `strings` function names; decimal arithmetic in `addf`…`divf`; Go's
  "is not a method but has arguments" and "wrong number of args" contexts.

### (b) Differential run against Loki v3.7.10

`tools/lokidiff/` (README there; it links AGPL code and is test-only) runs Loki's engine on
the same data and queries. `tests/gen/mod.rs` generates the data (3 to 10 streams each, a
high-cardinality `pod` label, 10 to 70 rows per stream over minutes, nanosecond
timestamps; lines in logfmt, JSON with nesting and arrays and nulls, Unicode text, ANSI
colour codes, malformed JSON of eight shapes, nginx access lines; numeric, duration and
byte-size fields, some that do not convert) and queries covering the feature list (12 log
queries and 10 metric queries per data set, 40% of the metric ones also as instant queries,
plus literals). `tools/lokidiff/compare.py` compares and classifies.

Final run: five generator seeds (7, 11, 12, 21, 33) × 60 data sets = 300 data sets, 1,924
streams, 75,502 rows; a third of the streams put rows on whole seconds, so rows fall exactly
on window edges and on other streams' timestamps (ties at the log limit).

| queries | evaluations | agree | both fail | explained difference | unexplained |
|---|---:|---:|---:|---:|---:|
| log (range) | 3,600 | 3,564 | 12 | 24 | 0 |
| metric, range | 3,000 | 2,802 | 171 | 27 | 0 |
| metric, instant | 1,193 | 1,148 | 37 | 8 | 0 |
| literals | 102 | 102 | 0 | 0 | 0 |
| **total** | **7,895** | **7,616** | **220** | **59** | **0** |

"Both fail" is mostly metric queries whose samples carry errors (189: JSONParserErr 111,
SampleExtractionErr 37, LogfmtParserErr 25, LabelFilterErr 16), 5 many-to-one matches
without `group_left`, and 26 generated queries both reject (for example a grouping on
`sum_over_time`). Values agree within 1e-9 relative (labels, timestamps and log lines
exactly). Explained differences by class: `loki-empty-labels-without-label_replace` 30,
`oracle-merged-streams-unsorted` 13, `oracle-merged-streams` 11,
`loki-topk-ties-nondeterministic` 3, `loki-sum-ignores-parser-errors` 2.

Every difference is classified; none is unexplained. The classes (each a rule in
`compare.py` with its evidence):

| class | kind | what |
|---|---|---|
| `oracle-merged-streams-unsorted`, `oracle-merged-streams` | oracle artifact | `drop`/`keep` merges source streams into one label set; Loki's `NewMockQuerier` concatenates their entries (or returns one source) instead of merging by time as the HTTP API documents, and applies the limit in that order. Detected from the data. |
| `loki-sum-ignores-parser-errors` | Loki inconsistency | under `sum` (observed without grouping, and in one shape with `by`), Loki counts samples that carry parser or `line_format` errors instead of failing; the same range aggregation alone fails. viz fails, as the documentation says, unless the query names `__error__` ("Lines that did not parse" has the exact rule). |
| `loki-empty-labels-without-label_replace` | Loki bug | series with empty-valued labels (from `--keep-empty` or absent parser parameters) through `without (…)` or `label_replace`: Loki groups with the empty labels but outputs without them, so its result holds duplicate label sets (observed: `sum without (app)` returns two `{y="1"}` series). |
| `loki-topk-ties-nondeterministic` | Loki nondeterminism | `topk`/`bottomk` under another operation with tied values: the same query on the same data gave 8 distinct results in 10 runs of Loki. |

The first generated run (518 evaluations) had 41 mismatches and found these viz bugs, all
fixed: colons kept in sanitised keys; `| unpack != "x"` parsed as a label filter; absent
`logfmt`/`json` parameters must be empty labels (unless a label of that name exists); the
`Value is string, but can't find closing '"' symbol` and `Malformed JSON error` wording;
`|>` requires non-empty captures; `ip()` label filters search the value for addresses and
pass entries that already carry an error; `__error__` filters run after the other filters
of their run; line filters after `decolorize`. The run with whole-second rows found one
more: at the log limit, entries with equal timestamps go to the smaller label set in both
directions (viz had reversed it for backward queries). A last probe of 72 query forms for
accept/reject aligned the grammar: ranges and `offset` in Prometheus duration syntax (no
`[1.5m]`), no hex literals, grouping keywords refused as label names, `vector()` taking an
unsigned number, `bool` accepted on any binary operator, a zero range; 71 now agree and
one is the explicit `Unsupported` for a template `define`. Earlier, hand-written probes (about 320
queries) fixed the window edges, `rate_counter`, error precedence, sanitising, pattern
anchoring and the instant/range shapes before the generated runs.

`rate_counter`: Loki v3.7.10 returns `increase / range × (sampled_ns + range_ms) / sampled_ns`
(it extends the sampled interval by the range in milliseconds, added as nanoseconds; with
no extrapolation to the window edges, unlike Prometheus' `rate`). viz reproduces it, so it
is not a difference; it looks like a unit slip in Loki and is noted here in case Loki fixes it.

### (c) Property tests

`PROPTEST_CASES=300 cargo test --test props` (each case is a generated data set and its
~30 queries; all pass):

| property | |
|---|---|
| storage pruning on and off (`MemSource::prune`, rows failing `required` skipped) give identical results | pass |
| rows sharing a timestamp, reversed: metric results identical, log results the same entries | pass |
| a metric range query split at a step into two adjacent queries equals the whole (values within 1e-12 relative) | pass |
| a range query equals one instant query per step (values within 1e-12 relative) | pass |
| evaluation reads exactly what `selectors()` reports | pass |
| random tokens spliced into valid queries never panic (query and `selectors()`) | pass |
| random deep nesting (query wrappers, template blocks and parentheses, label-filter chains, JSON lines, regexes, up to 2,500 levels) never panics, and past the limits is refused (`random_deep_nesting_never_panics`, run with 500 cases) | pass |
| `query_pool_is_live`: of 523 generated queries, 511 evaluate and 236 return data, so the properties are not vacuous | pass |

The two value properties allow 1e-12 relative because `viz-promql`'s `stddev`/`stdvar` give
results that differ in the last bit when the input series arrive in another order, and `or`
orders its output differently when a series has no point at a step (a finding for
`engine/promql`, not changed here). Sample order within a series is fixed (by time, then
value), so sums and `first`/`last` do not depend on the order rows arrive in.

### (d) Mutation checks

`MUTATE_DIR=/scratch python3 -I tools/mutate.py --loki-cases cases7.json --loki loki7.json`
copies the crate to the scratch directory (never edits the shared tree), applies one
mutation at a time, runs the suites (`props` with 32 cases; `differential` re-exports seed 7
from the mutant and compares with the recorded Loki answers) and restores the copy.

| # | mutation | unit | api | semantics | conformance | props | differential |
|---:|---|---|---|---|---|---|---|
| 1 | range window closed on the left | not caught | caught | caught | not caught | caught | caught |
| 2 | rate of a log range not divided by the range | not caught | not caught | caught | not caught | not caught | caught |
| 3 | negated line filters keep matching lines | not caught | not caught | caught | not caught | not caught | caught |
| 4 | a label value that does not convert drops the line | not caught | not caught | caught | not caught | not caught | caught |
| 5 | extracted keys starting with a digit not prefixed | not caught | not caught | caught | not caught | not caught | caught |
| 6 | no _extracted suffix on collision with a stream label | not caught | caught | caught | caught | not caught | caught |
| 7 | a later error overwrites the first | not caught | not caught | caught | not caught | not caught | not caught |
| 8 | json parser keeps null members as empty labels | caught | not caught | caught | not caught | not caught | caught |
| 9 | logfmt keeps empty values without --keep-empty | not caught | not caught | caught | caught | not caught | caught |
| 10 | unwrapped label kept in the series labels | not caught | not caught | caught | not caught | not caught | caught |
| 11 | offset sign flipped | not caught | not caught | caught | not caught | caught | caught |
| 12 | log query end inclusive | not caught | caught | not caught | not caught | not caught | not caught |
| 13 | direction ignored (always forward) | not caught | caught | caught | not caught | not caught | caught |
| 14 | __error__ filters not moved after the other label filters | not caught | not caught | caught | not caught | not caught | not caught |
| 15 | pattern line filter accepts empty captures | not caught | not caught | caught | not caught | not caught | caught |
| 16 | missing label in a template prints <no value> | caught | not caught | caught | caught | not caught | caught |
| 17 | by and without swapped in range-aggregation grouping | not caught | caught | caught | not caught | not caught | caught |
| 18 | absent_over_time takes labels from regex matchers too | not caught | not caught | caught | not caught | not caught | not caught |
| 19 | line filters after decolorize see the decolorized line | not caught | not caught | caught | not caught | not caught | not caught |
| 20 | negated line filters pushed down as required literals | not caught | caught | caught | not caught | caught | not caught |
| 21 | rate_counter ignores counter resets | not caught | not caught | caught | not caught | not caught | not caught |
| 22 | equal timestamps in a backward log query tie-broken by descending stream labels | not caught | not caught | caught | not caught | not caught | not caught |

All 22 mutants are caught by at least one suite; each was applied to the copy and the copy
restored after its run. `tests/semantics.rs` catches 21; the differential run catches 14. Mutant 12 (log query end inclusive) survived the first round, because `MemSource`
already trims to the range so the engine's re-filter was never exercised;
`extra_rows_from_the_source_are_refiltered` (a source that returns extra rows, as the
contract allows) was added and catches it. The props column is weak on purpose: the
properties compare viz with itself.

Mutants of the nesting limits (section "Nesting limits"), run the same way with the
`limits` suite added (`--only 23,…,30`; the conformance oracle was not fetched for this run,
so that suite skipped, and the Loki harness was not rebuilt):

| # | mutation | unit | api | semantics | limits | props |
|---:|---|---|---|---|---|---|
| 23 | query parser recursion not bounded | not caught | caught | not caught | caught | caught |
| 24 | syntax tree height not bounded (operator and label-filter chains) | not caught | not caught | not caught | caught | not caught |
| 25 | template parentheses not bounded | not caught | not caught | not caught | caught | not caught |
| 26 | template blocks not bounded | not caught | not caught | not caught | caught | caught |
| 27 | JSON reader (`fromJson`) depth not bounded | caught | not caught | not caught | caught | not caught |
| 28 | `json`/`unpack` skip of nested values not bounded | not caught | not caught | not caught | caught | not caught |
| 29 | `json` parser object walk not bounded | not caught | not caught | not caught | caught | not caught |
| 30 | regex nesting limit lifted | not caught | not caught | not caught | caught | caught |

All 8 are caught (the unbounded versions overflow the test thread's stack and abort, or accept
what must be refused).

Mutants 31–33 (regex group names, 2026-11-19): section (h), 3 of 3 caught.

### (e) WASM

`wasm-check/` is a measurement wrapper (a 3-function C ABI over `MemSource`; not a product
module, see Integration), built with the profile `engine/AGENTS.md` asks for (fat LTO, one
codegen unit, `opt-level = 3`, `panic = "abort"`, stripped,
`RUSTFLAGS="-C target-feature=+simd128,+bulk-memory"`) and the `engine/query/patches`
stand-ins: `cargo build --release --target wasm32-unknown-unknown`. `node check.mjs <wasm>`:

| | |
|---|---|
| module (`viz_logql_wasm_check.wasm`) | **2,436,954 bytes**, **762,419 bytes** `gzip -9` (2026-11-19, with `engine/goregex`; 2,422,595 and 738,830 before) |
| imports | **0** (`WebAssembly.Module.imports` is `[]`) |
| exports | `memory`, `viz_logql_alloc`, `viz_logql_free`, `viz_logql_query` |
| instantiation with `{}` | succeeds; mean 0.5 to 0.6 ms over 200 instances (Node, module compiled once) |
| `node limits.mjs <wasm>` | the 24 nesting cases of "Nesting limits": 12 refused with an error object, 12 evaluated, no trap |
| a query (`sum by (level) (count_over_time(… \| logfmt \| __error__="" [1m]))`, 1,000 rows, first call) | 54 ms, correct values; a bad query returns the `bad_data` error object, no trap |
| linear memory after that query | 2.5 MiB |
| peak RSS of the build | 571 MB |

Most of the size is `promql-parser` and the `regex` engine, as in `engine/promql`'s measurement
(its minimal wrapper is 2.39 MB). Inside `engine/wasm-query`, which links both already, the
LogQL code adds much less than this module's size. Without the three patches the module
imports `__wbindgen_placeholder__` functions.

### (f) Benchmark

`cargo run --release --example bench 1000000`: 1,000,000 rows (97.4 MB of lines, half
logfmt, half JSON) in 200 streams over one hour, `MemSource`, best of 3, one thread, final
code. Measured with load average 10.7 to 11.5 on the 4 shared cores (other engineers'
builds); an earlier run of the same binary logic at load 13 to 15 took 2 to 3 times as long
for every case, so read these as an order of magnitude. Peak RSS 376 MB, most of it the
data set held in memory (not scaled down: it fits the 1.5 GB budget).

| case | query | best ms | M rows/s read | MB/s read | rows read |
|---|---|---:|---:|---:|---:|
| needle, log query | `{env="prod"} \|= "trace=00000000deadbeef"` | 22 | 29.8 | 2,903 | 664,867 |
| filter + logfmt + label filter, log query | `{app="api"} \|= "error" \| logfmt \| status >= 500` | 53 | 4.8 | 464 | 249,950 |
| count by app | `sum by (app) (count_over_time({env=~".+"}[1m]))` | 25 | 39.9 | 3,886 | 1,000,000 |
| rate of errors, logfmt | `sum by (app) (rate({env="prod"} \| logfmt \| level="error" \| __error__="" [5m]))` | 885 | 0.8 | 73 | 665,000 |
| JSON unwrap quantile | `quantile_over_time(0.99, {app="web"} \| json \| unwrap latency_ms \| __error__="" [5m]) by (app)` | 243 | 1.0 | 100 | 250,000 |
| line_format | `{app="db"} \| logfmt \| line_format "{{.level \| upper}} {{.status}} {{.latency}}"` | 1,154 | 0.2 | 21 | 249,950 |

A fast path for pipelines of line filters only (labels pass through, the stream's match and
series are resolved once per stream) took `count by app` from 972 ms to 80 ms and the
needle search from 146 ms to 53 ms in the earlier, more loaded run. Pipelines with parsers
build a label set per row (about 1.3 µs per logfmt row here) and templates cost about 4 µs
per line: the next things to optimise. Native, not WASM, and not measured on Cloudflare.

### (g) The regex translator moved to `engine/goregex` (2026-11-19)

`src/goregex.rs` moved, with its three unit tests, into the shared crate `engine/goregex`, which
viz-traceql now uses too, and was extended there with the Go rules that Tempo's answers
showed (`engine/goregex/README.md`). The call sites are unchanged (`crate::goregex::…` is the
shared crate); `label_replace`'s translation now reports the translator's error type as text.
Checked on the final code, against the unchanged code run first on the same machine:

| Check | Before | After |
|---|---|---|
| `cargo test -j 2 --offline` | unit 25, api 8, conformance 1, limits 5, props 8, semantics 10, doc 1: all pass | unit 22 (3 moved), the rest identical: all pass |
| Loki oracle (`tools/oracle/fetch.sh`, then `--test conformance`) | 371 pass, 10 pinned failures, 9 skipped, 10 not extracted | identical |
| Differential exports, seeds 7, 11, 12, 21, 33 at 60 rounds (7,895 evaluations, 6,187 of them with a regex) | | **byte-identical** case files, so the comparison with Loki's recorded answers (section (b)) is unchanged; the Loki harness was not rebuilt |
| WASM (`wasm-check`) | 0 imports; limits 12 refused, 12 evaluated, no trap | 0 imports; the same 24 limit cases, no trap; module 14 KB larger (the translator) |
| Mutant 30, regex nesting limit lifted (now in the shared crate, copied next to this crate's copy by `tools/mutate.py`) | caught by limits and props | caught by limits and props |

What changes for LogQL queries, from the shared rules (verified against Go's `regexp` and Tempo,
not against Loki, which compiles with Go's `regexp` too): patterns Go accepts and this crate
refused before now work (`x{,5}` and other `{` that start no repetition, `\<` as a literal,
`[a&&b]` and `[a~~b]` with literal members, `(?ii)`, `(?i-i)`, `(?)`, `a(?i)*`, `^*`); patterns
Go refuses and this crate accepted before are refused (`(?x)`, `(?u)`, Rust-only escapes
such as `\e`, a single-digit `\1`, `\Q` or `\b` inside a class, `x**`, `x{2}{3}`, counts above
1000 alone or multiplied through nesting, `[[:foo:]]`, unbalanced parentheses that a wrapper
rebalanced); Unicode classes (`\p{Greek}`), which compiled with Rust's semantics, are refused
(Not implemented). None of these occurs in the suites above.

The old translator was quadratic in one case: at every `[:` inside a class it copied and
searched the rest of the pattern for `:]`. Measured here (release build, scratch program, both
translators on `[` + `[:a` repeated + `]`): 61 ms at 16 KiB, 244 ms at 32 KiB, 1.25 s at 64 KiB
and 4.9 s at 128 KiB; the shared translator takes 0.8, 1.6, 3.9 and 10 ms.

### (h) Regex group names (2026-11-19, review nit on PR #4)

Go accepts a group name of one or more of `[A-Za-z0-9_]`, one that starts with a digit
(`(?P<1>…)`) and a name used twice included; the `regex` crate refuses those two
(`engine/goregex/README.md`). Before, every LogQL regex kept its names, so `{app=~"(?P<1>a)"}`
was a parse error with the regex crate's wording. Now matchers, label filters and line filters
(which only match) drop names and accept them as Go does; the `regexp` stage and
`label_replace`, which use the names, answer `Error::Unsupported` for such a name (before: a
parse error), since what Loki extracts for them was not observed; template functions report
it as a `TemplateFormatErr`, as before. A `label_replace` regex is now checked with its names
at parse time, as it is evaluated. The same two places now report a Unicode class (`\pL`) as
`Error::Unsupported` too, where it was a parse error carrying the translator's "not supported"
message; matchers and line filters still report it as a parse error. `tests/api.rs` `regex_group_names_follow_go`. Checked on
the final code against the code before (commit e32d27f, scratch copies, same machine):

| Check | Before | After |
|---|---|---|
| `cargo test -j 2 --offline` | (section (g)'s counts, not re-run) | unit 22, api 9 (8 and the new test), conformance 1 (skips without the oracle), limits 5, props 8, semantics 10, doc 1: all pass |
| Loki oracle (`tools/oracle/fetch.sh` into the scratch copies, then `--test conformance`) | 371 pass, 10 pinned failures, 9 skipped, 10 not extracted | identical table |
| Differential exports, seeds 7, 11, 12, 21, 33 at 60 rounds (7,895 evaluations, 436 with a named group) | | **byte-identical** case files; the Loki harness was not rebuilt |
| WASM (`wasm-check`, final code) | | 0 imports; `limits.mjs` 12 refused, 12 evaluated, no trap; module 2,443,459 bytes (no build of the code before was made to compare) |
| Mutants 31–33 (`tools/mutate.py --only 31,32,33 --suites unit,api,semantics,limits,props`, scratch copies) | | **3 of 3 caught**, each by `api` only: 31, the `regexp` stage reports such a name as a parse error; 32, `label_replace`'s regex checked without names (the name passes the parser); 33, matchers keep names (`compile_anchored` in `engine/goregex` refuses `(?P<1>…)`) |

### (i) Fewer series, unparsed lines, gaps, `Feed` (2026-12-24)

The rules of the four sections above were settled by asking Loki 3.7.11 (the released binary, run as
a separate program): what `sum(rate(…))` prints, which queries count lines that did not parse (about
200 forms), queries with a line that fails before, in and between their windows, the order of instant
answers (six requests of each query), a bad regular expression in each kind of filter, 11,000 and
11,001 steps. `tests/feed.rs` holds the answers as expectations, and compares

- 23,873 queries, each as a range and as an instant query, with and without series made for the
  aggregation above them: the same text (for `topk` and `bottomk` the same values: which of several
  equal series they take is open);
- a seventh of them, and six log queries in both directions at five limits, given to a `Feed` in a
  random order, with `query_range` and `query_instant` over a source: the same text.

Run again on 2027-01-01, on the merged tree:

- `cargo test`: 22 unit, 9 `api`, 11 `feed`, 5 `limits`, 8 `props`, 10 `semantics`, 1 doc test; with the oracle
  fetched, `conformance` 371 passing, 10 pinned, 9 skipped and 10 not extracted, as before the change.
- The differential exports of seeds 7, 11, 12, 21 and 33 at 60 rounds (7,895 evaluations) against those of the
  code without this: 7,720 the same text; 84 differ only in `stats` (rows between windows are not read), 60 only
  in the order of an instant answer, 29 only in the last digit of a rate; two that were refused are answered
  (`__error__` named). No other value differs.
- 20,000 lines of 40 senders, each with a value of its own beside it, over an hour at a step of a minute: Loki
  3.7.11 gives for `sum by (service_name) (count_over_time(…[5m]))`, `sum(count_over_time(…))` and
  `sum by (service_name) (bytes_over_time(…))` the numbers that `query/test/logcharts.test.ts` expects of viz.

Mutants (`tools/mutate.py` on a copy, suites unit, `api`, `semantics`, `limits` and `feed`): 34 to 50 are of this
change; of the earlier ones, the 11 whose code it moved (1, 2, 10 to 13, 17, 18, 20 to 22) are caught again.

| # | mutation | caught by |
|---:|---|---|
| 34 | an average over averages made as one | feed |
| 35 | the greatest of k series taken from one | feed |
| 36 | a range aggregation's own grouping forgotten where the one above it merges | feed |
| 37 | an error seen only where its label is kept | feed |
| 38 | absent_over_time looks at one of its series | feed |
| 39 | counts per point: a sample stays one point too long | api, semantics, feed |
| 40 | counts per point: the samples held so far are dropped, not carried over | api, semantics, feed |
| 41 | a row between two windows is read | feed |
| 42 | lines that did not parse counted without being asked for | feed |
| 43 | a line whose label filter failed counted too | feed |
| 44 | entries of one time and stream in order of arrival, whatever is asked | feed |
| 45 | a full answer passes over a row at the time of its last entry | feed |
| 46 | an instant answer in the order its series were made | feed |
| 47 | a bad regular expression of a line filter found only when it runs | feed |
| 48 | a range of exactly max_steps steps refused | feed |
| 49 | a full answer settles one entry early | feed |
| 50 | the slot of a stream kept when the slots move | feed |

45 and 50 survived the first run: the order of rows in `a_feed_answers_as_a_source_does_in_any_order` never put an entry that
belongs at the time of the last one behind a full answer, nor cut streams off between two rows of one.
`settling_between_rows_changes_no_answer` does both, and catches them.

### (j) The review of (i) (2027-01-01)

The reviewer's own generator compared 12,000 queries with the code before (i) and found no number that
differs by more than the last digits of a sum. Loki 3.7.11 was asked again, 31 forms with a `sort` in them over two sets of lines, eight
requests each, and the two sums of unwrapped values above: `the_order_of_a_sort_holds_through_what_stands_around_it` and
`a_sum_of_unwrapped_values_is_added_plainly` have its answers.

Mutants on a copy, suites unit and `feed`: 17, 36, 38 and 46, whose code moved, are caught again, and of the new ones 15 of
16 by the first run; 60 survived it, and a case where the left side comes in another order than its labels' catches it. 51 to 56 are
those that survived the reviewer's own run over (i). Its eighth, equal values under a `sort` left as they were made, has no
text of its own any more: `viz-promql` puts them in the order of their labels (`equal_values_of_a_sort_do_not_depend_on_their_series`).

| # | mutation | caught by |
|---:|---|---|
| 51 | a row with an `__error__` beside it counted as any other | feed |
| 52 | a line that did not parse counted where a value is unwrapped | feed |
| 53 | samples that became points not given back | feed |
| 54 | what a series held not given back at the end | feed |
| 55 | a filter on `__error__` before the parser counts as asking | feed |
| 56 | an error passed over under two groupings | feed |
| 57 | the order of a sort lost through an operator | feed |
| 58 | the order of a sort lost through topk and label_replace | feed |
| 59 | the order of a sort taken from the left under group_right | feed |
| 60 | the order of a sort on either side of an operator kept | feed |
| 61 | the names of a grouping compared one by one | feed |
| 62 | the names of drop and keep compared one by one | feed |
| 63 | a line's labels never indexed | feed |
| 64 | a stream with an `__error__` of its own counted | feed |
| 65 | unwrapped values added series by series | feed |
| 66 | the index of a label not moved with it | unit |

## Differences from Loki (by design or undecidable)

- **Equal timestamps.** Across streams, entries that share a timestamp go to the smaller
  label set first in both directions (as observed in Loki); within a stream, arrival order
  (reversed for backward), or, with `Options::ties_by_line`, the order of the lines, which is
  what `contracts/LOGS.md` fixes and viz's query service asks for: its answer then does not depend
  on which file a row lies in. Within a metric
  series, samples that share a timestamp are ordered by value, so sums and `first`/`last`
  do not depend on arrival order; Loki uses arrival order there.
- **Streams merged by `drop`/`keep`** are merged by time (the API's documented order).
- **Parser errors under a `sum` without labels** fail the query unless it names `__error__`, and under an
  `unwrap` always ("Lines that did not parse").
- **The order of an instant answer** is that of its labels, whatever it was made of, unless a `sort` or
  `sort_desc` ordered it: its order holds through an operator, `label_replace`, `topk` and `bottomk`
  (`sort_desc(…) > 10`, `topk(3, sort(…))`), and between two vectors it is that of the side whose elements the
  answer has. An aggregation of the sorted elements (`max by (p) (sort(…))`) loses it. That is Loki's order
  (3.7.11, observed; the forms are in `tests/feed.rs`), but where Loki gives one order or another from one
  request to the next: equal values under `sort`, and the answer where a `sort` stands on the other side or under
  an aggregation. viz orders those by label.
- **`topk`/`bottomk` ties** are broken by label set (viz-promql); Loki's choice varies.
- **Empty-valued labels** stay in series labels through `without` and `label_replace`.
- **Error wording.** `__error_details__` reproduces Loki's wording for the error shapes
  observed (JSON: unterminated object, string or array, missing colon, bad literal,
  non-object; logfmt; label filters; templates; unwrap); other malformations may be worded
  differently. Parse-error messages have Loki's `parse error at line L, col C:` prefix but
  not always its wording.
- **Time zones**: UTC only. **Regexes**: Go RE2 semantics translated to Rust's `regex`
  (`engine/goregex`); constructs outside the translation (Unicode classes) are refused rather
  than matched differently.

## Known risks

- Details learned by observing v3.7.10 (error wording, filter ordering, `rate_counter`,
  sanitising) can change in later Loki versions; the differential run is how to notice.
- Memory: a metric query over unwrapped values holds every selected sample (16 bytes, and the
  series' label sets); a count, a rate or a size holds at most two numbers a point and series; a log
  query buffers up to twice `limit` entries. `Options::max_bytes` bounds what is held; how much is
  read is the caller's to bound (`selectors()` gives the ranges).
- Templates: execution is bounded (1,000,000 steps, `repeat` output 1 MiB) but slow.
- A panic or stack overflow aborts a WASM isolate. Every recursion over input is bounded
  (section "Nesting limits"); the token-soup and deep-nesting properties are random testing,
  not proof.
- The oracle cannot test structured metadata (the mock querier drops it).
- Regexes follow Go's dialect through `engine/goregex`, checked against Go's `regexp` and
  against Tempo, not against Loki; Loki documents its regexes as Go's RE2 syntax, so
  the rules should hold, but no Loki probe covers the edges listed in section (g).

## Integration (outside this crate)

Built on 2026-11-19 (this crate did not change):

- **Storage**: `engine/storage` writes `logs` files (stage 1). `engine/wasm-query` (ABI 6) is the
  `LogSource` over them and over log tail batches: row groups chosen from the index fragment's
  stream list and times, rows decoded through the record API, structured metadata built as
  `contracts/LOGS.md` §3 says, duplicates on `(stream_id, ts, line, metadata)` removed with the
  later row winning, each stream's rows in `(ts, line, metadata)` order. It drops, before holding
  them, rows of streams no selector matches and rows outside every selector's range (both parts
  of the row key); it does not use `required` (no token filter builder exists).
- **WASM**: in `engine/wasm-query`'s module, beside `viz-promql`, behind `viz_q_lq_*` operations
  (as this README asked; `wasm-check/` stays a measurement wrapper).
- **Query Worker** (`query/`, behind `QUERY_SIGNALS`): `/loki/api/v1/query_range`, `/query`,
  `/labels`, `/label/<name>/values`, `/series`, with Loki's parameters and defaults (time
  formats, `limit`, `direction`, `step`; 400 for an instant log query). Labels and series come
  from the fragments' stream lists where they have one. Answers equal this crate's over a
  `MemSource` of the same rows, `stats` included, over three seeds of edge's corpus, pruning on
  and off (`query/test/signals.test.ts`).
- **Contracts**: `contracts/engine.ts` defines the LogQL result shapes since 2026-11-19
  (`LokiData`, `LokiLabels`, `LokiSeries`).

Still needed: split execution of decomposable LogQL aggregations over leaves, a streaming source
(every row a query reads is held until it is evaluated: about 1 KiB of WASM memory a row,
measured, so `maxLogRows` bounds a query to one isolate, D62), the phase-2 token filter, `stats`
times, and LogQL rule evaluation in the ruler.

## Layout

```
src/lexer.rs, parser.rs, ast.rs   tokens, recursive-descent parser and validation, syntax tree
src/pipeline.rs, labels.rs        compiled stages, stage order, label sets and error labels
src/json.rs, jsonwalk.rs          JSON reader; the json/unpack parsers with Loki's error wording
src/logfmt.rs, pattern.rs, ip.rs  logfmt scanner, pattern parser and filter, ip() matching
src/text.rs                       Go strings/durations/byte sizes/floats (Go regexes: engine/goregex)
src/template/                     text/template subset, functions, Go fmt, Go time layouts
src/eval.rs                       log queries, range aggregations, translation to viz-promql
src/feed.rs                       the same evaluation, given rows one at a time
src/source.rs, output.rs, lib.rs  LogSource and MemSource, Loki JSON, public API
tests/                            api, feed, limits, semantics, conformance (oracle), props, differential
                                  exporter, gen
tools/lokidiff/                   differential harness (AGPL, test-only) and compare.py
tools/oracle/                     fetch and extract Loki's test tables (git-ignored output)
tools/mutate.py                   mutation checks on a scratch copy
wasm-check/                       WASM measurement wrapper
```
