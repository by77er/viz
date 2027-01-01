# On-call report, 2027-01-01

> The report of the agent that was on call in [S26](README.md), as it wrote it on 1 January 2027. It had the tools' answers and nothing
> else. What became of the points under "What was awkward" is in the README.

Tool calls are written as: tool, arguments, what I learnt, why the next one.

## Where I did not follow the rules, and what I brought with me

- "One call at a time": I often sent two to five calls in one go, before reading the answers to the earlier ones in the group. They were separate commands, not loops, and nothing was filtered. Calls sent together are marked with the same letter. For those, "why next" is why I sent the group.
- I sent four `describe` calls together at the start, then `describe describe_metric` later. Each tool was described before its first use.
- I knew PromQL, TraceQL and LogQL syntax beforehand (`count_over_time() by`, `quantile_over_time`, `increase`, `rate`, `|~`). No answer taught me `quantile_over_time`, `increase` over a custom window, or LogQL's line filters beyond `|=` and `|>`.
- My session had project instructions for a repository loaded from the start. I did not use them. I read no files.

## Task 1: the alert

### Answer

**What fails.** `POST /checkout` on web answers 502. Checkout gets 503 from payments. Payments gives up after 2,000 ms of waiting for a free connection to its database `ledger-db`.

**Where it starts.** In the span `pool.acquire` in payments. The message is "timed out after 2000 ms waiting for a connection to ledger-db (pool size 4, all in use)".

**Since when and what changed.** Payments 1.42.0 was replaced by 1.43.0 at 11:57:00 UTC. The new version logged "configuration changed since 1.42.0: ledger.pool.max 40 -› 4". The first failure was at 11:57:30.

**How many.** 92 of 276 checkouts failed between 11:57 and 12:22 (33 %). From 12:15 to 12:20 it was 25 of 50. The alert's "1 in 10 checkouts" is too low. The checkouts that succeed are slow too: in 1.43.0 the median wait for a connection is 0.71 s, and it was 0.2 ms in 1.42.0.

**What I would do now.** Roll payments back to 1.42.0, or set `ledger.pool.max` back to 40. Then watch the 502s on `/checkout` and the `pool.acquire` time. Afterwards find out why the value changed.

### Evidence

| Statement | Call | Words of the answer |
|---|---|---|
| The failure starts in payments | `get_trace` d28c8cd0… | "6 failed, the errors start in 1"; "error in payments: pool.acquire"; "pool.acquire 2s (98%)" |
| The pool went from 40 to 4 | `query` logql `{service_name="payments"}` | "configuration changed since 1.42.0: ledger.pool.max 40 -› 4", 11:56:59.500 |
| Same, from a second source | `query` promql `db_pool_connections_.*` | `db_pool_connections_max` 40, 40, 4, 4 |
| The deploy time | same logql query | "shutting down payments 1.42.0" 11:56:58; "payments 1.43.0 started" 11:57:00 |
| Only the new version fails | `query` traceql, count by version and status | there is an error series for 1.43.0 and none for 1.42.0 |
| 92 of 276 | `query` traceql, instant, 11:57 to 12:22 | `unset` 184, `error` 92 |
| Same, from metrics | `query` promql `increase(...[25m])` | status 502: 92; status 200: 180.8 |
| The database itself is not slower | `query` traceql, quantiles of `INSERT ledger.entries` | median 10.3 ms before, 10.9 ms after; p99 31.7 and 32.4 ms |
| No other service logged a restart or config change | `query` logql `started\|shutting down\|configuration`, all services | 3 lines, all from payments |

### What I could not settle

- **What holds the connections.** An INSERT takes about 11 ms and there are about 11 checkouts a minute. That alone cannot fill 4 connections. The gauge shows 3 to 5 in use over the hour, and it was already at least 3 before the deploy. So something holds about 3 connections all the time. With 40 nobody noticed; with 4 almost nothing is left. This is my inference. No answer says what the holder is.
- Whether the change from 40 to 4 was intended or a typing error.
- What else is in 1.43.0. I saw only the one configuration line.
- 92 is failed requests, not customers. I did not check for repeated attempts.
- In the failed trace, the stock reservation succeeded before the payment failed. I do not know if it is released again. Someone should check.

### What misled me or could have

- The alert says "1 in 10 checkouts". The error share of web as a whole was 14 to 22 % around 12:18 to 12:22, and of checkouts about half.
- The inventory warning "cache miss ratio 0.42 is above 0.35" appears every minute. It began before the deploy and did not change. It is noise here.
- Two `GET /product/{id}` errors, at 11:39 and 12:02. One is before the deploy. I did not look for their cause.
- The services nearest the alert (web, checkout) show the same error count as payments. By counts alone you cannot tell where it starts.

### Calls (23)

1. `list_monitors {}`. No monitors exist, so the alert is not from here. Next: search by the alert's words.
2. `search_telemetry {"q":"web checkout errors","signal":"traces"}`. 92 errors on each step down to payments `pool.acquire`. Next: the example query it gave.
3. `query` traceql, `web` and `POST /checkout` and `status = error`, `now-3h`. 20 failed traces, all alike, all about 2.03 s. Next: the trace it suggested.
4. `get_trace` d28c8cd0…. The root error and its message. Next: the span it suggested.
5. `get_trace` same, `span_id` 58f9beb6b695eaee. Stack trace and `service.version = 1.43.0`. Next: is the version new?
6. (a) `query` traceql, `pool.acquire` count by version and status, `now-6h`, 5m, table. Errors only in 1.43.0.
7. (a) `search_telemetry {"q":"payments","signal":"logs","from":"now-6h"}`. Payments has logs, 92 errors, 1 warning. Next: read them.
8. `query` logql `{service_name="payments"}`, `now-1h`. Deploy, configuration change and first error in one answer. Next: count the damage.
9. `query` traceql, `/checkout` count by status, 11:57 to 12:22, instant. 92 failed, 184 not. Next: course over time, and other possible causes.
10. (b) `query` traceql, same by 5m, series. 0 before 11:55; then 3, 11, 22, 21, 25.
11. (b) `query` logql, all services, not INFO. Only payments and checkout have errors; inventory has the steady warning.
12. (b) `query` traceql, web `GET /product/{id}` errors. Two, one before the deploy.
13. (b) `search_telemetry {"q":"ledger pool connections payments errors"}`. Names of two pool metrics. Next: read them.
14. (c) `query` promql `{__name__=~"db_pool_connections_.*"}`, `now-6h`, table. Max went from 40 to 4. Next: check the trace count against metrics.
15. (d) `describe_metric http_server_requests_total`. Labels `route`, `service`, `status`.
16. (d) `query` promql `db_pool_connections_in_use`, `now-1h`. Min 3, max 5.
17. (e) `query` promql `increase(...[25m])` for web `/checkout` by status. 92 are 502, 180.8 are 200.
18. (e) `query` promql, 5xx share of web, 2m, series. 0 until 11:56, 14 to 22 % later. Next: rule out the database, look at a good trace.
19. (f) `get_trace` 8b2334ff… (a success). 708 of 755 ms is waiting for a connection.
20. (f) `query` traceql, quantiles of `pool.acquire` by version. Median 0.2 ms, then 0.71 s.
21. (f) `query` logql `started|shutting down|configuration`, all services. Only payments. Next: is the INSERT slower?
22. (g) `query` traceql, quantiles of `INSERT ledger.entries` by version. No change. (Sent together with the first call of task 2.)
23. `query` promql `db_pool_connections_in_use`, 1m, series. Made after task 3, while writing this. 3 before 11:57, 4 after.

## Task 2: the slow report

### Answer

The trace is one `nightly report` in the service `reports`. It took 6.97 s, starting at 07:21:50.997. 5.97 s of it (86 %) went into 4,752 single `write row` steps, 48 per page on 99 pages, the longest 2 ms. 0.79 s (11 %) went into 99 `SELECT orders`. No single step is slow; there are many small ones, and the pages I saw listed ran one after another. Writing rows in batches should help most.

One step failed: row 2372, "value out of range for column "amount"", 3.5 s in. The report went on and its root span is "ok". So that row may be missing from the report. No answer says whether it is.

If the person waited much longer than 7 seconds, the rest of the wait is not in this trace.

### Calls (5)

1. (g) `get_trace` with the id, `at` 07:21. The whole answer above, apart from the row number. Next: is there more about the failure, and what are the "49 more spans"?
2. (h) `get_trace` `view: logs`. No log lines for this trace.
3. (h) `get_trace` `span_id` 4a4ab8ee743240a2. `row.number = 2372`.
4. (h) `query` traceql, `reports` count by name and status, 07:10 to 07:40. The 49 are `heartbeat`. Only one report ran in that half hour.
5. (h) `get_trace` `span_id` bf42b589d2dd601d (the root). Status "ok"; the heartbeats take 200 µs each.

## Task 3: the gateway

### Answer

The gateway logged 207 errors in that hour. All have the same form: "upstream <address> closed the connection after <n> ms". By 10 minutes, from 08:21: 39, 34, 38, 36, 30, 30. They are spread over the whole hour, with no clear start, end or burst.

It looks like one problem, not several. In the one window I listed line by line (08:21 to 08:31), all 39 errors have a different upstream address, and the times run from 8 to 888 ms. So it is not one bad server and not one fixed timeout. That points to something the upstreams share, or the gateway or network itself. This is a guess.

The share is small: 30 errors in 16,666 lines from 09:11 to 09:21. In that window every request line that begins with GET had status 200.

I cannot give the cause. There are no gateway traces in the hour, the error lines carry no trace id, and no log lines exist just before or just after the hour. So I also cannot say whether the trouble began at 08:21 or ended at 09:21.

Not checked: addresses in the other five windows, and GET statuses in the other five.

### Calls (16)

1. (i) `search_telemetry {"q":"gateway","signal":"logs"}`, 08:21 to 09:21. Only the last 10 minutes were read: 30 errors in 16,666 lines.
2. (i) `search_telemetry` same, traces. None. Next: errors for the full hour.
3. `query` logql, gateway, not INFO or DEBUG, full hour. Refused. It named a range that fits. Next: try counting instead.
4. (j) `query` logql `count_over_time` by level, full hour. Refused in the same way.
5. (j) `query` logql, errors, 09:11 to 09:21. 30, one pattern. Next: the other five windows.
6. (k) Same, 09:01 to 09:11. 30.
7. (k) Same, 08:51 to 09:01. 36.
8. (k) Same, 08:41 to 08:51. 38.
9. (k) Same, 08:31 to 08:41. 34.
10. (k) Same, 08:21 to 08:31. 39. Next: which upstreams, what is normal, and what is outside the hour.
11. (l) `query` logql, all lines, 09:11 to 09:21. The rest is ordinary requests and debug lines.
12. (l) `query` logql, errors, 08:21 to 08:31, lines. 39 different addresses.
13. (l) `query` logql, errors, 09:21 to 09:31. No logs at all.
14. (l) `query` logql, errors, 08:11 to 08:21. No line.
15. (m) `query` logql, GET lines that are not 200, 09:11 to 09:21. None.
16. (m) `query` logql, all lines, 08:11 to 08:21. No line.

## What was awkward

Most important first.

1. **An hour of gateway logs cannot be counted.** Task 3, calls 3 and 4: "query exceeded limit max_log_rows … the limit is 30000". Even `count_over_time` is refused. I needed six calls and added the numbers by hand. The suggested range is only the last 10 minutes; the answer does not say that six such ranges are needed. Helpful: counts by level that work over any range, or the full list of ranges.
2. **The same gauge gives different values depending on the step.** `db_pool_connections_in_use` before the deploy: 4 in the 15m table (task 1, call 14), 3 in every point at 1m (call 23), and min 3, max 5 at 30s over the hour (call 16). Each answer says "complete". None says that points between the steps are skipped. The 1m series alone suggests "3 before, 4 after", which is neater than the truth. Helpful: a note such as "1 of every 2 samples shown", or min and max per bucket.
3. **The table drops counts.** Task 1, call 6: "24 bucket(s) of 15m (last sample in each)" with a step of 5m. For a count this shows 5 minutes out of every 15. The error row reads 11 and 10, and the real total is 92. The header says so, but it is easy to add the row up. Helpful: add counts up per bucket, or refuse a table for a step that does not match.
4. **The digest for a single value has empty columns.** Task 1, calls 9, 17, 20, 22 and task 2, call 4: "last | min | max | mean | trend" with the same number four times. Helpful: one column, "value".
5. **"outlier z=64.38"** (task 2, call 4) on a count of `write row`. It compares different span names with each other. It means nothing here and looks like a finding.
6. **"(49 more spans of 1 kind)"** (task 2, call 1). The kind is not named. I spent a call to learn it is `heartbeat`. Helpful: the name.
7. **The root span lists 49 heartbeats one by one** (task 2, call 5), then "(98 more children)". Those are the pages, which matter more. Helpful: group equal children, as the summary does.
8. **A wrong explanation for an empty answer.** Task 3, call 16: the query was only `{service_name="gateway"}`, and the answer said "what follows them leaves nothing over". Nothing followed. It also said "services with data: gateway" and "0 rows held". I do not know if the gateway logged anything before 08:21. Helpful: "no lines in this range", and the time of the first line.
9. **Searching logs over 6 hours reads only the last one** (task 1, call 7), and over 1 hour only the last 10 minutes (task 3, call 1). The answer says so clearly. But it does not say whether the unread part has errors.
10. **"Next: get_trace … reads the one with the most errors"** (task 1, calls 3 and 12), when all the traces listed have the same number of errors. I wondered what was special about that one.
11. **The list of 20 traces is long and all rows are alike** (task 1, call 3, 5,413 characters). One line, "20 alike", and one example would do.
12. **`status="unset"`** in counts means "did not fail". I knew that; nobody told me. `get_trace` prints "ok" or nothing for what looks like the same thing.
13. **"scope instrumentation = shop 2.1.0"** next to `service.version = 1.43.0`. Two versions in one answer; you have to know which one is the service.
14. **`increase` gave 180.8** successful checkouts (task 1, call 17) and the traces gave 184. No note says that the metric value is an estimate.
15. **`list_monitors` answers "0 monitor(s): none"**, though an alert had just come. A hint that the alert must come from another system would help.
16. **Series points are in Unix seconds** (task 1, calls 10, 18, 23). I had to convert them to compare with the times in logs and traces.

## What worked well

- `search_telemetry` for traces (task 1, call 2) showed every step with 92 errors down to `pool.acquire`, and gave a query that worked unchanged.
- `get_trace` said "the errors start in 1" and put the root error with its message at the top, with the path above it. It gave the next call ready to paste.
- The digest of the payments logs (task 1, call 8) was the best answer. Rare lines were not buried under 458 ordinary ones. Deploy, configuration change and first error were all there, with times and version.
- "where the … went" answered task 2 in one call, for a trace of 5,000 spans.
- The refusals in task 3 said that nothing was read in part, and gave a range that worked.
- Grouping into patterns made it clear in each window that the gateway had one kind of error.
- Filters by version, and version on each log line, made before and after easy to compare.

## Number of calls

| Task | Calls | Needed in hindsight |
|---|---|---|
| 1 | 23 | 6: calls 2, 3, 4, 8, 9 and 22 |
| 2 | 5 | 1, or 2 with the row number |
| 3 | 16 | 8: call 1, the six windows, and the list of lines |

Besides these: 1 `tools` and 5 `describe`. 50 in all. Never described or used: `validate_query`, `search_dashboards`, `get_dashboard`, `list_revisions`, `read_dashboard`, `get_schema`, `get_monitor`, `backtest_monitor`.
