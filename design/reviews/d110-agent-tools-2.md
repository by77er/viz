# Second look at the agent tools for traces and logs (D110)

Independent review by a reader who wrote neither the change nor the first review. Commit `01545846` against `origin/main` (`f07439bb`). Line numbers are those of
`01545846`; paths without a directory are in `mcp/src/`.

How the runs were made, all on this machine, nothing on Cloudflare. **Real**: `mcp/test/real/world.ts`, the branch's edge, shards, flush, ledger and query
service in one workerd with the tools in front. **Fake**: the tools with the repository's fake query service and the real control plane. **Node**: the branch's own
`callTool`, bundled, with a stand-in for the query service. **Read**: from the code, not run.

## Verdict: approve with changes

No blocker. An application approved for metrics did not reach a log or a trace in anything I tried. The repairs of the first review (`d110-agent-tools.md`) hold, with one exception:
of MT-10 a case is left (MT2-1). Four majors, all of one kind: a sentence of the server that is false in an ordinary case, so that an agent believes
something wrong. Each has a local repair. They should be repaired before the release; the minor ones can follow.

Two more minor findings were reported apart. Both are closed.

**What became of it.** Each finding below ends with a line that says so; the numbers of mutants are those of `mcp/README.md`, "Mutation checks".
The repairs were not reviewed again.

## Blockers

None.

## Major

**MT2-1. The call that a trace search proposes still answers "none failed" for a trace that failed, when the rest of the trace began more than two hours later (what is left of MT-10).**
*Reproduce* (real): `publish order` of `shop` (20 ms) and its child `process order` of `worker`, 3 hours later, failed with "card expired": a queue. The search
`{ resource.service.name = "worker" }` says `3h | shop: publish order | 2 spans, 1 error` and ends with `Next: get_trace {…, "at": "…08:22:00.000Z"} reads it.`
That call answers `1 span of 1 service over 20ms …; none failed.`, without a note. Without `at`: `2 spans of 2 services over 3h …; 1 failed`. The same before and after the flush.
*Should:* the answer says how complete it is (D110, alternative (d): "a cut answer reads as a whole one"; `docs/pages/20-mcp.md`: "never cut short").
*Cause:* `tools/trace.ts:504` reads again without `at` only when a span *that was read* ends after `at` + 2 h. Here nothing that was read does.
*Fix:* what was read cannot show this, so either say it always when `at` was used and the trace was not read whole ("Spans that started more than two hours from
"at" were not looked for"), or let the search leave `at` out, or add what it knows: a search row with a duration over two hours, or one that counts more spans than were
read, is to be read without `at`. A test with a child that starts after the margin.
**Repaired**: every view of a trace that was read around `at`, and not whole, says in its first line that only spans that started within two hours of it were looked for (mutants 131, 132), and a search leaves `at` out of its next call for a trace of two hours or more (133). A span that is not among those read is said to be that, and not to be missing (157). Tested with a child three hours later, before and after the flush.

**MT2-2. A search row says "as the one above" though the spans that matched took very different times.**
*Reproduce* (real): two traces `web: POST /pay` of 6 s. In one the matched `SELECT` of `db` took 5 s, in the other 10 ms. `{ resource.service.name = "db" }` answers
```
…3010 | 12:38:00.000Z | 6s | web: POST /pay | 2 spans, 0 errors: db 1, web 1
  1 span matched: SELECT 5s
…3000 | 12:37:00.000Z | 6s | as the one above
```
An agent that looks for slow queries reads two of them. The difference is nowhere in the text.
*Should:* point 11: "a trace that says what the one above it says is an id, a start and a duration", and this one does not say the same.
*Cause:* `tools/found.ts:61-62`: `says` leaves out "how long they took" on purpose, and no sentence of the answer tells the reader.
*Fix:* put the printed durations into `says` (rounded, say to one digit, if too few rows are short then), or write `as the one above; matched SELECT 10ms`.
**Repaired**: where the printed times differ the short row ends with its own: `as the one above; matched: SELECT 10ms` (mutant 134).

**MT2-3. "These streams have no line in this range" is said of streams that have lines in the range the answer names.**
*Reproduce* (real): 120 lines of `{app="api"}`, 40 to 38 minutes before the end of an hour.
`sum(count_over_time({app="api"}[5m]))` with `instant: true`, after the flush: `No data: … These streams have no line in this range.` The call's range is the hour and holds all 120. The same with `offset 2h` over the
hour, before and after the flush.
Before the flush the instant query gets the other sentence, `what follows them leaves nothing over`, although no filter follows: the same question, the same data, two answers, neither true.
*Should:* point 11: "A filter is blamed for an empty answer only when lines were read for it"; and the other sentence only when it is so.
*Cause:* `tools/names.ts:262`. `rows` counts what the query read for *its* window (the five minutes before the instant, or the shifted hour), and, for rows still in the shards, those of other streams too
(212 rows "held" for a stream of 120). The names were looked up over the whole range (`tools/query.ts:156-184`). Zero rows in one window says nothing of the other.
*Fix:* for an instant or an `offset`, say which time was looked at ("no line in the 5m before 12:57:00Z; the streams have lines elsewhere in the range"), or say only what was looked up. Do not derive
"no line" from `rows` unless the query's window is the range.
**Repaired**: an instant, an `offset`, windows shorter than the step and an end after the last value each say which time was looked at, and of the range only what was looked up (mutants 137 to 140). The answer is the same before and after the flush.

**MT2-4. The first and the last bucket of a TraceQL table cover only a part of their step, and the answer says that they cover all of it: a steady rate seems to fall at the end.**
*Reproduce* (real): one span a minute for an hour; a range from 11:57 to 12:57, `format: "table"`, no `step`.
`| rate()`: `0.01 0.01667 … 0.01667 0.006667`; `| count_over_time()`: `3 5 5 5 5 5 5 5 5 5 5 5 2`. The last bucket is headed `13:00:00Z`, after the end of the range. Above it stands `Each point is over the
step that ends at it.` True values: 0.01667 throughout. The same lines as LogQL: `5 5 5 … 5`.
An agent asked "since when" reads a drop by 60 % in the last five minutes. Any range that does not end on a multiple of the step does this, and `now` nearly never does. In the digest the column `last` is such a point as well (read).
*Should:* point 11: "A table without a `step` asks with the step of its buckets, so that a row holds all of a count; with … an end that no bucket reaches, it says what is missing."
*Cause:* points of TraceQL stand at multiples of the step; the query service counts the spans of the range only; `tools/numbers.ts:61-74` knows that there is one bucket more and does not say that the two at the
edges are in part.
*Fix:* say it when `start` or `end` is no multiple of the step ("the first bucket holds 3m of its 5m, the last 2m"), or ask for a range widened to whole steps and say so. The second also
repairs the rates.
**Repaired**: where the range does not begin or end on a multiple of the step, every format says how much of its step the first and the last point hold (mutants 143, 144). The range is not widened: an answer is over the range that was asked for.

## Minor

- **MT2-5. The sentence about a window shorter than the step looks at the longest window only.** Real: `increase(c_total[1m]) + increase(c_total[10m])` as a table with buckets of 5m has no such sentence, though four fifths
  of every step are not in the first term. `sum(rate(errors[1m])) / sum(rate(all[10m]))` is the usual form. `tools/numbers.ts:189`. Take the shortest window, or name both.
  **Repaired**: the shortest window decides, and is named where the windows differ (mutant 145).
- **MT2-6. The log view of a trace, when refused, gives a fix that cannot be followed.** Node, a refusal at every margin: `Fix: Or select fewer streams: more labels in the braces make a log query smaller …`: it begins
  with "Or", and `get_trace` takes no braces. For a trace longer than a few seconds it proposes `"from"` and `"to"` (read), which `get_trace` does not take either. `tools/trace.ts:415`, `tools/upstream.ts:145-150`.
  Say: `query` with `lang: "logql"`, one service and the trace id as a filter, over a short range.
  **Repaired**: it proposes `query` in LogQL with one service, the trace id and the times of the trace (mutant 147).
- **MT2-7. "There are no traces in this range: widen it" after a range was shortened by the server.** Real, 10,050 operations: `traces over 13:18 → 13:33 (the most recent part of 12:33 → 13:33: all of it is more than one query may
  read): … 0 spans … There are no traces in this range: widen it`. The caller asked for the wider range and it was refused. `tools/discover.ts:153`, and `:301` for logs (read). Say: give an earlier `"to"`.
  **Repaired**, for traces and logs (mutant 148). The number of calls a refusal names is of the whole range too (149).
- **MT2-8. Three tests are missing:** for mutants R2, R5 and R11 below.
  **Repaired**: the three tests are there; the mutants are 150 (R2), 135 (R5) and 146 (R11).

## Nits

- `1 spans, 0 errors` in a search row (`tools/found.ts:58`; `plural` is used for the errors beside it).
- "The labels in the braces match 2 streams: what follows them leaves nothing over" for `sum(A) / sum(B)`, where only A is empty: it does not say which side.

**Repaired**, both (mutants 136, 141). With two selections the answer says that it does not know which one is empty, and to ask for each alone.

## Tried, and held

**An approval from before (MT-11).** *Fake, with the real control plane*: a grant set to version 1, 213 calls over `/mcp`: `query` and `validate_query` in both languages (all formats but where the arguments are refused, instant and range), LogQL and
TraceQL sent as PromQL, `get_trace` in each view with and without `at` and `span_id`, `search_telemetry` for each signal. Every one for logs or traces: `approval-needed`, or `invalid-arguments` before it. A dashboard
with TraceQL and LogQL panels: those panels `not_approved`, the others shown; its outline, its specification and the resource of it hold no data. `/api/v1/agent/*`: 401 `wrong-audience`. Of 91 requests to the query service none was for
Tempo, Loki or a plan in another language. *The repository's tests, passing here*: no version, version 1, the present and a newer one; API keys are not held back; renewals keep the version; a grant approved by an older release has 1.
*Read*: after a rollback the older `control` records at most its own version, so a grant made then reads metrics after the next upgrade; older `mcp` has no tool for logs or traces; `mcp` asks `control` on every request and keeps no answer, so nothing
is stale. New `mcp` with old `control` reads metrics only, which is the safe side. Nobody is refused wrongly as far as I see.

**Text of strangers.** Real: service, span, attribute, resource, label, level, error and log text made of imitations of the server's sentences, fences and role names; 705 answers of `query`, `validate_query`,
`get_trace`, `search_telemetry`, `describe_metric` at 200, 400 and 4,000 tokens. None of it stood outside a data block, and every block was closed once. The first review's reproductions, rerun on this commit, no longer succeed.

**Numbers by hand** (real): PromQL `increase` over a reset (285 of 300 seconds counted: 284.2), a gap of 20 minutes (`-` in four buckets, `1 gap(s)`), one point, a hundred series (`97 more … from 0 to 96`), a range of 3,607 s (buckets of 151 s, "the last 134s … come after
them": right); LogQL counts per 5m and 1m, `unwrap` maxima, `rate` over 10m; TraceQL mean 0.2562 = 31 / 121 points, one value 31. The time of a trace: 50/20/20/10 ms for overlapping and nested spans; a lost parent, an unfinished
one; 15 + 15 children of which 3 failed (12 in the group, 420 ms in all). Thirty lines with one timestamp over pages of 250 tokens: each once.

**Repairs of the first review**, its own probes and scripts at this commit: MT-1, MT-3, MT-4, MT-6 to MT-9, MT-13, MT-15 to MT-19, MT-22, MT-23, MT-25 and MT-26 repaired; MT-2 and MT-5 too; MT-10 but for MT2-1; MT-11 as above; MT-24: the four
sentences are corrected. A trace of 6 hours with one root over all of it is read whole.

**Cost** (Node, CPU on a busy machine, one run each): a trace of 18,000 spans 60 to 210 ms in every view, also with 8 kB of error text a span; a list at 32,000 tokens 80 to 180 ms for 14 kinds of lines made to be slow; the digest of 5,000 lines of
8 kB 0.2 to 1.1 s, and that is 40 MB, which the limit of 16 MiB for one answer stops earlier. The cleaner's time grows with the length of the text for all 20 kinds of strings tried at 2, 4 and 8 kB. A page of lines makes at most four log queries (read). Every answer stayed within four characters a token.

**Suites**, before any mutant: 413 of 413 in 19 files, 78 of 78 in 5 files with the real services, `tsc` clean.

## Mutants

In my own worktree, which nobody shares, after the suites above were green; restored after each, each with a cache of its own.

| # | Change | Fate |
|---|---|---|
| R1 | a control plane that gives no version counts as a new one | killed, `oauth.test.ts` |
| R2 | an old approval may list the labels of log streams (`metricsOnly`) | **survived** (`clients.ts:139`): the tools ask for label names first and are refused there, so nothing leaks today; a test should call every method of `metricsOnly`, since D110 says a tool added later is held to it |
| R3 | "no line in this range" only when nothing follows the braces | killed, `reading.test.ts` |
| R4 | the first row of a later page says "as the one above" | killed, `budget.test.ts`, `reading.test.ts` |
| R5 | a row is shortened although its errors by service differ from the row above | **survived** (`tools/found.ts:62`, `where` and `stats`): a failed trace under a good one would be hidden |
| R6 | no note when the rest of a long trace is refused | killed, `traces.test.ts` |
| R7 | a table does not say that its last bucket ends before the range | killed, `reading.test.ts` |
| R8 | the number of calls is rounded down | killed, `reading.test.ts` |
| R9 | a finished block is not looked through for role names | killed, `injection.test.ts` |
| R10 | failed children past the twentieth are counted among the good ones | killed, `reading.test.ts` |
| R11 | the sentence about the window comes only when it is under half the step | **survived** (`tools/numbers.ts:189`): no test has a window between half a step and a step |

## The texts

D110 points 1 to 10, `20-mcp.md`, `21-mcp-tools.md` and the added part of `40-query.md` are true as far as I compared them, and plain. Point 11 promises what MT2-2, MT2-3 and MT2-4 break: repair the code, not the sentence.
`20-mcp.md` "never cut short" is not so for MT2-1.

**What became of it.** The code was repaired; point 11 stands, with what the repairs added.

## Not checked

Anything on Cloudflare; a real rollback with the two releases side by side (read, and versions set by hand); which calls a model makes with these answers; `backtest_monitor` and the tools that write, beyond their use of the query service (read);
the changes in `dashboard/` and `design-system/`; the end-to-end suite and the stage of S26; memory of a call in workerd; `mcp/README.md` outside of what D110 added to the tools and the verification; the repository's own 130 mutants were not run again;
MT-12, MT-14, MT-20, MT-21 and MT-27 were not run again by me.
