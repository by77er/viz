# Review of the agent tools for traces and logs (D110)

Independent review. Branch `claude/cloudflare-observability-platform-ibaqya-mcptools` at `e24cfb2a` against
`origin/main` (`c98a86f1`), and the three commits after it (`18f24b65` documentation, `48810c80` and `f3771956` tests), which change no
source file. Line numbers are those of `e24cfb2a`; paths without a directory are in `mcp/src/`.

How the runs were made. **Real**: `mcp/test/real/world.ts`, that is the branch's edge, shards, flush, ledger and query service in one workerd with
the tools in front (this machine). **Node**: the branch's own `callTool` and tools, bundled unchanged, with a stand-in for the query service that
answers as the finding says. **Read**: from the code, not run.

## Verdict: approve with changes

The shape is right, and much of what I tried held (end of this file). MT-1 and MT-2 must not reach production. MT-3 to MT-10 (but MT-5), MT-22 and MT-23
make an agent believe something wrong, each in a common case; the repairs are small and local. MT-2 and MT-5 were reported apart. MT-11 is a decision for the owner, and the branch
of D107 already has the means for it. MT-24 is text. The rest can follow.

**What became of it.** Each finding below ends with a line that says so. The author repaired them in `ad93c7b5` (the tools), `b877ea88`
(approvals), `39d3b724` (tests against the real services) and `ac6271dd` (documentation); `mcp/README.md`, "Mutation checks", has a mutant
for most of them (numbers 77 to 106). A second reader looked at the repairs: `d110-agent-tools-2.md`.

## Blockers

**MT-1. `search_telemetry` with `signal: "logs"` says "There are no logs in this range" when there are, and leaves lines out of its totals without a
word.**
*Reproduce* (real, in the shards and in files): two streams, `{application="shop", env="prod", level="error"}` with 50 lines and the same with
`level="info"` and 900: `0 sources, 0 streams, 0 lines. There are no logs in this range: widen it, or check that logs are sent.`, and in the data
block below it `labels: application, env, level`. `query` over the same range: `950 lines matched`. In a store with `service_name`, `app` and
`host="h1"` (25 lines, no other label): `host="h1" | 1 | 0 | -`, and the 25 lines are missing from "273 lines". A stream with none of the known
labels beside others is not mentioned at all (Node).
*Should:* D110 point 4 (an empty answer says which services have data); the tool's own description ("what is there"). This is the tool that the
server's instructions name first.
*Cause:* `tools/discover.ts:161,181` know eleven label names and take five of them; no known label means no source, and `:260` turns that into "no
logs". `:210` counts lines for the first two labels only, `:241` shows the others as `0`, and the total (`:247`) leaves them out.
*Fix:* (a) "no logs" only when `/labels` is empty. (b) When streams are left over, group them by the label most of them have, or say "N more streams
have none of the labels …; their labels are …". (c) Count every label that is listed, or show `-` and say that the total is of the first two. Loki's
documented list for `service_name` also has `application`, `name`, `component`, `workload`, `app_kubernetes_io_name`: take it whole.
**Repaired**: "no logs" is said only when no label is there; streams that have none of the known labels are grouped by the label most of them have; every label that is listed is counted (mutant 77).

**MT-2.** The cost of one call that lists log lines. Reported apart.
**Repaired.**

## Major

**MT-22. The p95 that `search_telemetry` shows for an operation can be a hundred times too low, exactly when a few calls are slow.**
*Reproduce* (real): 100 calls of one operation, of which most take 10 ms and the others 5 s:

| Calls that took 5 s | p95 duration, as shown | The 95th call took | Mean and longest, by `avg_over_time` and `max_over_time` |
|---|---|---|---|
| 6 | 47.5 ms | 5 s | 309 ms, 5 s |
| 8 | 174 ms | 5 s | 409 ms, 5 s |
| 12 | 638 ms | 5 s | 609 ms, 5 s |

With all calls alike it is off by less, and the other way: 100 of exactly 70 ms are shown as 130 ms. This is the column by which an agent decides which operation is slow.
*Should:* "p95 duration" is the 95th percentile, or the answer says what it is. Nothing does: not the column, not the tool's description, not
`viz://docs/traceql`, which recommends `quantile_over_time(duration, 0.5, 0.95)`, and not the public documentation.
*Cause:* `tools/discover.ts:89` asks TraceQL's `quantile_over_time`. By Tempo's method, which the engine follows on purpose, that is an estimate from
buckets of powers of two, and it interpolates from the bound of the previous bucket *that has spans* (`engine/traceql/README.md:110`): with calls of
10 ms and of 5 s, from 16.8 ms to 8.6 s.
*Fix:* the engine stays as it is. In `search_telemetry`, take what is exact: the slowest call (`max_over_time(duration)`) and the mean, or make the
percentile from `histogram_over_time(duration)` and print it as what is known ("p95 between 4.3 s and 8.6 s"). In `query` and in `viz://docs/traceql`,
one sentence: trace percentiles are estimates from powers of two; far off when the slow calls are few; compare with `max_over_time`.
**Repaired**: `search_telemetry` shows the mean and the longest duration, which are exact, and no percentile (mutant 95); `viz://docs/traceql` says that TraceQL's percentiles are estimates.

**MT-23. `get_trace` with `view: "logs"` leaves out the lines that say the trace id in their text as soon as one line carries it as a label, and says
nothing of it.**
*Reproduce* (real): a failed checkout over three services. `web` logs one `info` line with the label `trace_id`; `payments` logs two `error` lines with the id in
their text (`charge failed: card processor refused the connection trace_id=dddd…`); `ledger` logs one `error` line, `deadlock detected`, with the label `traceID`. The view says
`1 log line has its trace id (from 60 s before the trace to 60 s after it, in the logs of its services)` and shows the `info` line. The three errors are missing.
With the line of `ledger` alone it says `No log line has its trace id, as a label or in its text`, although `query` shows that line with this trace id beside it and
proposes `get_trace` for it. The same within one service: two `info` lines with the label are shown, two `error` lines with the id in the text are not.
*Should:* the header's own sentence ("N log lines have its trace id"). Services that send OTLP logs beside services that print the id is the normal
state of a system that is being instrumented, and the ones that only print are often the ones that fail.
*Cause:* `tools/trace.ts:356-369`: the id is looked for in the text only when no line has the label; the label is only `trace_id` (`:334`), although
`logs.ts:147` knows six spellings of it, `traceID` among them.
*Fix:* always ask both ways and merge by time (both read the same rows; the answer has at most 1,000 lines). Until then the header says "with the label
trace_id; lines that have it only in their text were not looked for", with the query that finds them.
**Repaired**: the id is looked for as a label, in every spelling the log tools know, and in the text, always both; the lines stand in one list by time (mutants 89, 90).

**MT-3. "Where the time went" drops a call whose span ends a moment after the next one starts, and gives its time to the parent.**
*Reproduce* (real): a request of 1 s makes five calls of 200 ms, one after the other, and each span ends 1 ms after the next one starts: `where the 1s went: shop: GET /page
398ms (40%); shop: step 1 201ms (20%); shop: step 3 201ms (20%); shop: step 5 200ms (20%)`. Steps 2 and 4 are gone, and their time is called the page's own. Without
the overlap it is five times 200 ms, as it should be. One microsecond is enough, and longer overlaps do the same (Node): a call from 0 to 900 ms and one from 800 to 1,000:
`root 800ms (80%); B short 200ms (20%)`.
*Should:* the comment over `criticalPath` (`traces.ts:189-196`): "what no child covers is the span's own time". Spans of calls made one after the
other overlap a little all the time: a client span ends when its body is closed or its callback has run, and the next call has started by then. An agent
concludes that the parent's own code is slow.
*Cause:* `traces.ts:230`: a child still running at the moment looked at is dropped for good (`f.k++`), also for the time before.
*Fix:* do not drop it: count it up to that moment (`end = min(c.end, f.at)`), as is done for a child that outlives its parent. For calls that truly run
side by side this names the one that ran, where Jaeger's critical path names the parent; if the author wants Jaeger's answer there, an overlap that is small
against the shorter of the two still has to count as "one after the other".
**Repaired**: a child that is still running is counted up to the moment the next one begins (mutant 79).

**MT-4. Levels that are numbers are read upside down: debug lines are shown as errors, error lines as "no level".**
*Reproduce* (real): 40 lines of pino at level 20 (debug), 40 at 30 (info), 6 at 50 (error), `{app="api"} | json`: `error 40`, `no level 46`; the debug
pattern comes first, marked `error`, the six failed payments last, marked `-`. Streams with syslog's `severity="3"` (error) and `"6"` (info) become
`trace` and `debug`.
*Should:* D110 point 2 ("exact counts by level", "errors first").
*Cause:* `logs.ts:57-61`: every number from 1 to 24 is taken for an OTLP `severity_number`, whatever the label; pino and bunyan (10 to 60), Python (10
to 50) and syslog and GELF (0 to 7) use others. In the text of a line (`:66`) numbers are not read at all.
*Fix:* numbers as OTLP only for `severity_number`. For the other labels: 10, 20, … 60 as pino and Python have them (they agree on all but trace); 0 to
7 in `severity` and `level` are syslog's or nothing: `other` is honest, `trace` is not. Also in the line's text.
**Repaired**: a number is OpenTelemetry's only in `severity_number`; elsewhere 10 to 60 are read as pino writes them, and any other number is shown and not interpreted (mutant 80).

**MT-5.** Text written by strangers in the answers of `get_trace` and of a trace search. Reported apart.
**Repaired.**

**MT-6. `get_trace` with `view: "logs"` says it looked "in every stream" when that search was refused.**
*Reproduce* (real, `log_query_max_rows` 700, 1,000 lines of `app="…"` in the minute of the trace): `No log line has its trace id, as a label or in its
text (looked from 60 s before the trace to 60 s after it, in every stream).` The search in `{app=~".+"}` that this sentence is about was answered
`query exceeded limit max_rows`. Any busy store does that. An agent ends an investigation with this sentence.
*Cause:* `tools/trace.ts:372-376`: a refused wide query is dropped (`if (more.ok) res = more`), but `label` stays set, and `:394` words the header by
`label`. "Every stream" is not right either when it worked: only streams with the first of ten labels are read.
*Fix:* keep `label` only when the query was answered, and say it otherwise ("streams without a service name were not searched: more than one query may
read"); word it `in the streams with the label app`.
**Repaired**: the header names only the streams that were searched, and says when a search was refused (mutant 82).

**MT-7. `validate_query` says "It would find nothing" of queries that find something.**
*Reproduce* (real; first `validate_query`, then `query` over the same range). All of these get `valid …; 1 warning(s). It would find nothing. The query
names something this range has no data for`:

| Query | What `query` then answers |
|---|---|
| `{app="api", nosuch=~".*"}`, `{nosuch=~"\|x", app="api"}` | 86 lines |
| `sum(count_over_time({app="nosuch"}[5m])) or sum(count_over_time({app="api"}[5m]))` | 1 series |
| `{ resource.service.name = "nosuch" \|\| resource.service.name = "cp" }`, `{ span.nosuch = "x" \|\| resource.service.name = "cp" }` | 1 trace |
| `{ resource.service.name = "nosuch" } \|\| { resource.service.name = "cp" }` | 1 trace |
| `{ resource.service.name = "cp" && span.nosuch = nil }`, `{ resource.service.name = "cp" && !(name = "nosuch") }` | 1 trace |
| `{ resource.service.name = "cp" } \| count_over_time() by (span.nosuch)` | 1 series |
| `{ resource.service.name = "cp" } \| select(span.nosuch)` | 1 trace |

It also says so when the names were looked up in a shorter range than the query's (Node: a job that ran in the first half of the hour: "It would find
nothing … (looked at its most recent part …)", and `query` finds its line).
*Should:* an agent throws a good query away; a wrong sentence is worse here than none.
*Cause:* `tools/validate.ts:280` takes any unknown name (`tools/names.ts:105`) for a query without an answer; where the name stands (a condition that must
hold, one side of `||` or `or`, `by`, `select`, a negation, a matcher that also matches the empty string) is not looked at.
*Fix:* say what is known: "No data in this range has: …; a condition that needs it finds nothing." Keep "would find nothing" for the case that is
certain without a parser: no service has data at all, and the whole range was looked at. (`{… && span.nosuch != "x"}`, which does find nothing, is then
worded right too.)
**Repaired**: it says which names this range has no data for and which braces match no stream, and never what the query would find (mutant 84).

**MT-8. `validate_query` says "Within the limits." of queries that are then refused.**
*Reproduce* (real, limits of 700 lines and 2,500 spans; seven queries over 60, 30 and 15 minutes, before and after the flush): of 37 "Within the
limits." **19 were refused** by `query` with `max_rows` or `max_spans`. One of them: `0 to 1,369 lines to hold. Within the limits.` (the limit is 700).
Before the flush: `0 of 0 files to read, 0 B, 0 lines to hold. Within the limits.` for a range that holds twice the limit. All five "It would be
refused" were right.
*Should:* `query/README.md:955` "No refusal is not a promise"; `contracts/engine.ts` says the same of `refusal`.
*Cause:* `tools/validate.ts:283` has two sentences for three cases.
*Fix:* "Within the limits" only when `rowsAtMost` is below the limit, and then "as far as it is in files"; between the two: "It may be refused: the query
holds between 0 and 1,369 lines, and may hold 700". The plan has to carry the limit for that (a field `rowsLimit`, additive).
**Repaired**: the plan carries `rowsLimit`, and the third case has its sentence, "may be refused" (mutant 85).

**MT-9. A LogQL count that fails on a line it cannot parse is explained as another failure, with a fix that cannot help.**
*Reproduce* (real): `rate({service_name="payments"} | unwrap order_id [5m])`: `Error query-failed: The query gives more series than one query may. Fix: Group
by fewer labels, or keep the largest with topk().`, and in the data block the engine's `pipeline error: 'SampleExtractionErr' for series: …`. The same for
`sum(count_over_time({…} | json [5m]))` over lines of which one is not JSON (Node, with the engine's text from `engine/logql/src/eval.rs:369`).
*Should:* `viz://docs/logql` ("a count over such lines is refused until they are removed: | json | __error__=""") and `tools/upstream.ts:154`, which has
that very hint and is not reached, because the message has the word "series" in it. That hint in turn is given where it is wrong: `{service_name="payments"} |~ "("`,
a regular expression that does not parse, gets `add | __error__="" before the aggregation` (real).
*Cause:* `tools/upstream.ts:149` looks for the word `series` in the error; `:154` takes every other failure for lines that could not be parsed.
*Fix:* match the texts that mean it (`more than \d+ series`, `maximum of series`; `pipeline error`), otherwise only "the detail says why"; put a test on
each with the real engine. `topk()` does not help against too many series either: `{ } | rate() by (name) | topk(5)` gets the same refusal with the
same advice (real), because the engine counts the series before it (`engine/traceql/src/metrics.rs:408`; LogQL likewise, read: `engine/logql/src/eval.rs:508`).
**Repaired**: each of the engine's texts has its own advice, tested with the real engine (mutant 86).

**MT-10. A trace longer than two hours is answered in part, as if it were whole, by the very call viz proposes.**
*Reproduce* (real): root `nightly` of 6 h, `step one` in the first minute, `step last` in the last one, failed with "the disk is full". `get_trace` with
`at` = its start, which is what a search and a log line propose under "Next:": `2 spans of 1 service over 6h …; none failed.` Without `at`: `3 spans …; 1
failed, the errors start in 1.`
Viz's own proposals lead there: the search for failed spans finds the trace by this very step (`1 span matched: step last 59s status=error`) and ends with
`Next: get_trace {…, "at": "2026-12-23T20:41:00.000Z"} reads it`; that call says `none failed`, and with the `span_id` of the step: `Error not-found: The trace has no
span aaaaaaaaaaaaaaa3.`
*Should:* the answer says how complete it is (`mcp/README.md`, and the instructions: "never cut short").
*Cause:* the query service reads two hours around `at` (`traceMarginMs`, D62), and `tools/trace.ts:454-455` does not look at whether what came back fits
in.
*Fix:* when a span that was read starts before or ends after what was read (`at` ± 2 h), read once more without `at`; when that is refused, say "Only spans
that started within two hours of "at" were read; the trace goes on after them".
**Repaired**: the trace is read again without `at` when a span that was read reaches past the two hours (mutant 87). A case was left, which the second look found (MT2-1 there) and which is repaired too.

**MT-11 (for the owner). Applications that a person approved for "metrics" read logs and traces after this deployment.**
On `main` the consent text of `read` is "query and search your telemetry (metrics)", and an OAuth token is good at `/mcp` only (`index.ts:185`), where it
could read metrics and nothing else. The grants stay valid, so after the deployment they read every log line. D110 point 8 gives as the reason "the same
key already reads both signals from the Tempo and Loki APIs": that is so for API keys and not for these grants, for which neither API takes the token
(read: `query/src` knows no OAuth). D110 names it under "Cost of it"; neither `docs/pages/20-mcp.md` nor the changelog says it to the people who approved.
*The branch of D107 has the answer to this* (`contracts/oauth.ts` there, `df316933`): a grant keeps the version of the words it was approved under
(`OAUTH_WORDS_VERSION`, 1 = "`read` is metrics"), introspection returns it (`wordsVersion`), and "the agent surface … serves no more than those words said".
The two branches know nothing of each other. A trial merge of the four files concerned has one conflict, in `control/src/oauth-http.ts`, about a table that D107
removed; resolved by leaving it removed, the page asks for "read your metrics", the version stays 1, nothing in `mcp/` looks at it, and the token reads logs and
traces.
*Fix:* whichever is merged second sets `OAUTH_SCOPE_WORDS.read` to metrics, traces and logs, raises the version to 2, and has `identifyOAuth`
(`auth.ts:120`) keep `wordsVersion ?? 1`: a grant under version 1 gets `query` and `validate_query` in PromQL and `search_telemetry` for metrics, and
otherwise an error that says to approve the application again. Correct the reason in point 8 in any case.
**Repaired**: an application approved under the earlier wording reads metrics only, and is told to ask for a new approval (D107 point 9, D110 point 8; mutants 103 to 105). The documentation and the changelog say it.

**MT-24. Four sentences of the public documentation (`18f24b65`) are not true.**
- `docs/pages/20-mcp.md` "a trace of 5,000 spans or 100,000 log lines come back as a page of text, with counts of what is not shown and a way to the
  rest": one log query holds at most 30,000 rows, and a tenant's setting can only lower that
  (`query/src/config.ts:179`). Real, 36,000 lines under the default limits: `Error query-failed: The query would read more than one query may (max_log_rows); nothing was
  read in part`, also with a line filter that keeps 720 of them. The next sentence of the page says it right ("a query over the limits … is refused").
- `docs/pages/40-query.md` "how many rows it … at most would hold (`rowsAtMost`)" and, at the end of the page, "a query over a limit is refused …, and
  `/api/v1/plan` says so beforehand": `contracts/engine.ts:357` has "at most these *and the unflushed ones*", and a query without a refusal in its plan "can
  still be refused". Real: the plan of a range with 36,000 lines that are not in files yet: `"rowsAtLeast":0,"rowsAtMost":0,…,"refusal":null`; the query is
  refused. See MT-8.
- `docs/pages/20-mcp.md` "With an API key … a call of another is a tool error, `missing-scope`": over MCP it is the protocol error `-32602 Tool get_trace not
  found`, in both revisions (Node, `serveMcp`; this is MCP-F12, and true once that is repaired). Over the JSON API it is right.
- `docs/pages/21-mcp-tools.md` "It holds everything the next call needs: names, ids, revisions and the cursor": MT-17.
**Repaired**: the four sentences were corrected.

## Minor

- **MT-12. A breaching panel with one failed query is no longer marked `CRIT` (production does it).** Node, the same dashboard through both: `main`: `## [CRIT]
  Latency`, `⚠ QUERY FAILED: …`; branch: `## [QUERY FAILED] Latency`; in the short form `- [NOT NUMBERS] Latency and its log lines (mixed): 1 series, top
  route=/pay=4`: nothing says that it breaches, only the "2 crit" of the head. `badge` in the structured copy likewise. Cause: `dashboard/src/digest.ts:451`
  (`unread` before `state`), `tools/common.ts:284` `badgeOf`. Fix: `CRIT, QUERY FAILED`.
  **Repaired**: the mark says first what the numbers say, then what is missing (mutant 88).
- **MT-13. Small budgets break the frame of `search_telemetry` with `signal: "traces"`.** Node, 15 services and 37 attribute names: at `max_tokens` 200 and 300
  the data block is never closed; from 200 to 400 the line with the cursor is missing though there is more. The description says "paged". Cause: `page.ts` reserves
  the prelude but cannot shorten it, and then cuts the text at its end. Fix: a prelude that does not fit is cut inside the block.
  **Repaired**: a prelude that does not fit is cut inside the block, and the cursor stays (mutant 100).
- **MT-14. A page can count an item as shown that it did not show.** Real: the digest of three patterns at `max_tokens: 200`: `…[item cut to fit max_tokens]` and
  nothing of the item, `2 of 3 items not shown`, and the cursor starts at the second. D110 point 3: "pages without loss". (`page()` did this before for metrics.)
  **Repaired**: room is kept for the beginning of the first item, and the text above it is cut instead.
- **MT-15. Log lines are said to have a trace id that they do not have.** Real: trace `00000000000000000000000000000001`: `20 log lines have its trace id in the
  text`; they are the lines with a `1` in them. `trace.ts:338` strips the leading zeros and looks for what is left. Fix: strip to 16 digits at least.
  **Repaired** (mutant 83).
- **MT-16. A level called like a property of an object breaks the counts.** Real: `level="constructor"` on 30 of 35 lines: `35 lines matched`, then only `error 5`; the
  row says `undefined`. `logs.ts:55` `WORDS[…]` without `Object.hasOwn`.
  **Repaired**: the words are a `Map`.
- **MT-17. The span of a log line is not in the text**, against D110 point 10 ("every id … that a next call takes is in it whole (a test compares it)"). Node and
  real: the structured copy has `spanId`, the text of `query` and of `get_trace` `view: "logs"` has not, so `span_id` cannot be asked for from a log line. The test
  (`budget.test.ts:134`) would see it, but its log lines have no `span_id`.
  **Repaired**: a log line says its span in the text; the test has lines with one (mutant 91).
- **MT-18. A pattern with a backslash cannot be used as the last line says**, that is, put into `|> "…"` with `\"` for a quote in it. Real, both patterns taken from the answer: `cannot read
  C:\temp\new after <_> tries`: `no line matched. … no line passes the filters after them`, of thirty that do, because `\t` and `\n` are escapes that LogQL knows; `bad expression \d+ in rule <_>`:
  400, `parse error`. The structured copy's `filter` works for both. Fix: print the pattern quoted, as `filter` has it, or say `|>` with backquotes; D110 point 2 promises "the filter that finds the
  others".
  **Repaired**: a pattern is printed quoted, as the filter takes it (mutant 92).
- **MT-19. `search_telemetry` for traces fails for good when span names hold ids.** Real, 10,050 spans that each have a name of their own: `Error
  query-failed: The query gives more series than one query may. Fix: Group by fewer labels, or keep the largest with topk().` The caller wrote no query. This refusal is not among those that make it
  take a shorter range (`tools/upstream.ts:34`).
  **Repaired**: with more names than one query may return it reads a shorter range and says which (mutant 96).
- **MT-20. `annotate`: "a call to it says why and where to put a note" (D110 point 1) holds for the JSON API only.** Over MCP both protocol versions answer `-32602 Tool annotate
  not found` (run through `serveMcp`), as for a tool the key lacks the scope for (MCP-F12); the test (`tools.test.ts:435`) only asks for any error. `write_dashboard` (D105)
  likewise.
  **Repaired in the text**: D110 point 1 says what each of the two surfaces answers.
- **MT-21. An older `viz-query` beside the new `mcp`** (a rollback of that Worker alone): its `/api/v1/plan` ignores `lang` and reads the query as PromQL, so `validate_query`
  calls every valid TraceQL query invalid (read). Fix: the answer of the new plan names `lang`; without it: "this deployment does not plan …", as `:271` does for a bare selector.
  **Repaired**: the answer of the plan names its language, and one that does not is not taken for it (mutant 98).
- **MT-25. "Errors first" does not hold for a text that is logged at two levels.** Real, 570 requests answered with 200 (`info`) and 30 with 500 (`error`): one row, `600 | 100% | info* | web | … | HTTP GET
  /cart/<_> responded <_> in <_> ms`, with an example that says `responded 200`; how many of the 600 are errors is only in the structured copy. Beside other patterns such a row stands among the `info` rows,
  by its size (Node). Serilog, and access logs in general, write like this. Cause: `tools/lines.ts` `rowOf` gives a pattern the level that most of its lines have. Fix: rank it by the worst level it
  has, print `error 30, info 570`, and take the example from the worst.
  **Repaired**: a pattern stands at the worst level one of its lines has, with the count of each (mutant 93).
- **MT-26. Coloured log lines lose their level, and mostly the errors do.** Real, lines as `tracing` (Rust) prints them to a terminal, 40 with ` INFO` and 12 with `ERROR`: `info 40`, `no level 12`, and the
  errors stand last. The letter that ends the colour code (`[31m`) stands before `ERROR`, and `logs.ts:69` wants no letter there; ` INFO` has a blank before it, because levels are aligned to five letters. Fix: take
  `ESC[…m` out before looking for a level, making patterns and printing.
  **Repaired** (mutant 94).
- **MT-27. `{} |= "error"` as LogQL is called TraceQL.** Real: `Fix: This looks like TraceQL: call again with "lang": "traceql".` The rule that is broken is that LogQL
  wants a label in the braces. Cause: `signals.ts:90` (empty braces and any `|`) comes before `:91` (`|=`). Fix: the other order, and the hint `{service_name=~".+"} |= "error"`.
  **Repaired** (mutant 97).

## Reported apart

Five findings, MT-2 and MT-5 among them, were given to the author apart from this file. All five are closed.

## Nits

- D110 point 7 "a call that worked before gives the same text": of 6,000 random calls of the metric tools on both (Node, one stand-in), 5,187 answers were the same. The others
  differ in words only: the order of warnings, the new `other-language` note, "No data" worded anew, the place of a syntax error, label values over 200 characters cut in `query`.
  All are fine; the sentence is not. In the values of the JSON API nothing is gone or changed its type (3,000 calls; some fields are new).
- `limits.test.ts:83`: every assertion of "validate_query says so before anything is read" is inside `if (refused !== null)`.
- An empty data block is printed when there is nothing to put into it.
- `query` with `format: "lines"` and a `limit` that cuts the list has `complete: true` in the structured copy (`tools/lines.ts:318`); a trace search that its limit cuts has
  `complete: false`.
- `emptyReason` says "though each value exists" and "Every service and attribute it names exists" also when a name was not looked up: a value behind `=~`, the fifth
  name of a query (Node).
- `viz://docs/traceql` says of a search "narrow it by service and status"; the refusal says "Conditions do not make a trace query smaller". The refusal is right.
- `control/test/golden/formats/id.revision.v1.json`: a golden file of a released format was edited, because its input is an example that people change. The commit says why;
  give that test a dashboard of its own (`contracts/COMPATIBILITY.md` §3.4: "with fixed inputs").
- `search_telemetry` for logs counts the streams over the range of the first look-up and the lines over the shorter one that the counts allowed; the header names only the shorter (`tools/discover.ts:185,204`).
- Nothing an agent reads (`viz://docs/traceql`, the answers) says that spans are counted as they were sent: a service that samples one trace in ten shows a tenth of its requests
  (`contracts/TRACES.md:172`: weights are proposed, not built).
- `mcp/README.md`: "225 tests in 11 files", "43 mutants" are the numbers of November; the section "Verification" has no entry for D110 yet.
- Log lines written before the trace began stand as `+-30s` in `view: "logs"` (real); the header explains the column as "time after the trace's start".
- "Next: get_trace … reads the one with the most errors" stands also when several traces have as many (`tools/found.ts:99`).
- The check of a trace query reads more than the query does: 787 kB against 506 kB, 1.18 MB against 394 kB (real, 7,814 spans in files), because names and
  values are looked up in the files as well. The server's instructions say that the check does not run the query; a word on the cost would be fair.

**What became of the nits.** Repaired: the sentence of point 7, the empty reason for names that were not looked up, the text on what makes a trace
search smaller, the sampling of spans in `viz://docs/traceql`, the numbers in the README, and "the one with the most errors". Not changed: the `if` in
`limits.test.ts` (the plan of that range may have no refusal), the golden file, the length of `mcp/README.md`, and what a check reads.

## What is there twice, or for nothing

3,628 new lines in `src/`, and I found little to take away. In the order of what it saves the next reader:

- `untrusted.ts` `CleanOptions.kind`: does nothing since before this branch (`void opts.kind`, `:79`), and its comment says that it does. The branch adds more callers that pass
  `kind: 'expr'`. Remove the option.
- `tools/common.ts:157-158` writes out `windowNs` and `stepNs` of `tools/names.ts:45,48`; `clients.ts` has a third conversion (`toNs`). They belong in `signals.ts`, beside
  `nsOf`; `names.ts` is about names.
- `tools/discover.ts:39` `wordsOf` is exported, says it is for both searches, and is used by one: `tools/telemetry.ts:75` still has its own, which does not split at `/`.
- `tools/trace.ts:347` `bySize` is not by size: it is the first fifty services in the order of the spans. Either sort, so that the fifty with most spans are searched, or call it
  what it is.
- `tools/discover.ts:161` `SOURCE_LABELS` and `tools/trace.ts:342` `OTHER_LABELS` are two lists for one question (what names the source of a line without `service_name`), and differ:
  one has `k8s_deployment_name`, the other `k8s_namespace_name`. One list, in `logs.ts`.
- `registry.ts:245` exports `cleanDeep` again; nothing imports it from there.
- `mcp/README.md` has 1,406 lines: 450 of example answers, 450 on how each earlier change was verified, with a transcript of 100 lines and four tables of mutants. What a newcomer needs (what is
  where, how to run it) is in the first 45 lines and in "Limits and budgets". Move the past to `design/reviews/`.

**What became of it.** One list of labels now (`logs.ts`). The rest of this section was left as it is.

## Mutants

**None of mine ran**, so this review says nothing about whether the tests would notice such changes. Sixteen are written, each one change to the source, to be applied to a copy; the
unmutated suites of `mcp/` were green in that copy (259 tests, and the 63 of `test/real/`), and then the shared machine's queue did not get to them before the review was closed. They
are, for whoever goes on: (1) lines counted one nanosecond late (`logs.ts`); (2) every failed span called an origin, (3) the critical path following the child that started last, (7) an attribute's
value uncleaned (`traces.ts`); (4) always "60 s" for the margin, (8) "the trace grew" never said, (11) only the first of several spans with one id (`tools/trace.ts`); (5) a shorter range taken
from the start instead of the end (`signals.ts`); (6) an empty answer that does not say that the names were looked up in a shorter range (`tools/names.ts`); (9) the next trace taken from any
line, (14) a `limit` that cuts between lines of one time, (15) an unknown level printed as it was sent (`tools/lines.ts`); (10) a refused search shortened without a word (`tools/query.ts`); (12) counts
over two ranges added up (`tools/discover.ts`); (13) the first trace proposed as the one with most errors (`tools/found.ts`); (16) the refusal of a plan without the spans outside the
range (`query/src/signals.ts`).

## What I tried that held

- **One tenant's data from another's** (real): a trace id of tenant B asked for by A in three ways is `No trace … is stored`, and nothing of B is in any answer. Keys without `read` are
  refused by all four tools (JSON API: 403 `missing-scope`; MCP: the tools do not exist for them).
- **MCP-F1 to MCP-F4**, which this branch was to repair, are repaired. The quantile check was tried with 17 expressions: right for 16; `count_values("le", …)` gets a warning it does not need.
- **Which traces a search lists** (real): with `limit: 10` the ten newest of sixty, in the shards and in files, newest first, and the header says that there can be more.
- **Counts by level** (real): the digest of 1,309 lines, of which 1,000 were read, has the numbers of a direct count (212, 1, 1,096).
- **The plan against the query**: all five "would be refused" were refused, and the ranges proposed were answered. `query/test/sigplan.test.ts` compares files, bytes and rows with what
  the query then reads, for every kind of query.
- **Line breaks** in log lines, attributes, span names and messages become ` ⏎ `: no value can make a row of its own. Zero-width, tag and direction characters, `<|…|>`, `[INST]`, fences,
  markdown links and images, `https://` and `\nSystem:` inside a JSON string are broken.
- **Large and hostile traces**: 18,000 spans, one parent, one chain, all failed: 46 to 97 ms of CPU for `summary` and `span_id`, 360 to 560 ms for `spans` (Node, this machine); the answers
  stay inside the budget.
- **Patterns**: no line found that takes longer than 1.4 ms; 5,000 lines of 60 random words 0.7 s.
- **Paging of log lines**: 600 random stores with many equal times, random `limit` and budgets: every line exactly once, in order.
- **Units and steps** (real): a TraceQL point is over the step that ends at it, a LogQL window is open at its start: as the text says.
- **Arguments**: compared tool by tool with production's. Only optional ones are new, enumerations only gained values, scopes and marks are the same; `annotate` is gone from the list and
  `get_trace` new. Every description is under 2 kB.
- **The protocol** (MCP 2026-07-28, read against server/tools and basic/patterns/subscriptions): `subscriptions/listen` is acknowledged first and ended with a result, `listChanged` is not promised, errors of a
  tool are results, those of the protocol are JSON-RPC errors, the list does not depend on the connection.
- **The three later commits**: the new tests ask for what they name; the two texts they pin are true. The documentation: MT-24.

## What I did not check

- Anything on Cloudflare: CPU time and memory inside the Worker, and the deployed stage. The CPU times above are of Node on a shared machine.
- Real applications (Claude, ChatGPT, Codex, VS Code): what they do with the text and with a missing structured copy. `test/clients.test.ts` drives the official SDKs through sign-in and `tools/list`, not
  through a tool's answer.
- Cancelled calls. MCP 2026-07-28 (basic/patterns/cancellation) says that a server MUST treat a client's disconnect as cancellation. `mcp/` has no code and no test for it and leaves it to the platform,
  which "may" cancel what belongs to the request (Cloudflare's page on limits); `query/` does listen for its caller going away (`enable_request_signal`, D81). As on `main`; read, not run.
- Whether the branch's tests have teeth: see "Mutants".
- `deploy/configure.mjs` and the order of a deployment, old and new Workers together: read, not run.
- `test/fake/signals.ts` line by line: I took the real query service instead.
- The spike's results: not there yet.
