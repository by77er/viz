---
path: /docs/query
title: Query
description: The Prometheus HTTP API, Tempo's and Loki's query APIs, what each supports, what a query cost, and what is not supported.
order: 40
group: Look at data
---

Every query path takes an API key with the `read` scope, as `Authorization: Bearer <key>` or as the password of Basic auth, and a `timeout`, which can only shorten the time a query may take. A POST has its parameters in an `application/x-www-form-urlencoded` body. Grafana's Prometheus, Tempo and Loki data sources work with the URL `https://viz.bitcru.sh` (the Loki data source adds `/loki` itself) and the key as a bearer token or Basic password.

## Prometheus API {#prometheus}

{{block:query-metrics}}

Times are Unix seconds or RFC 3339. `range`, `lookback` and `step` are durations: seconds, or Prometheus' form (`15s`, `1m30s`). `match[]` may be given several times. Answers are Prometheus' envelope, `{"status":"success","data":…}`, with `warnings` when there are some.

```sh title=A_range_query check=curl
curl -sS https://viz.bitcru.sh/api/v1/query_range \
  -H "Authorization: Bearer $VIZ_KEY" \
  --data-urlencode 'query=sum by (route) (rate(http_server_requests_total{status=~"5.."}[5m]))' \
  --data-urlencode "start=$(( $(date +%s) - 3600 ))" \
  --data-urlencode "end=$(date +%s)" \
  --data-urlencode 'step=60'
```

### Plan before you run {#plan}

`/api/v1/plan` takes a query's parameters and answers how it would run (`execution`: one place, split over workers, or nothing to read), how many files and bytes it would read, how many series it selects and how many samples it may decode, the `refusal` a limit would give, `warnings` about limits it may pass, and in `limitsChecked` which limits were compared. The series it counts are those of the files: one whose samples in a file lie on both sides of the range counts although the query does not load it. No sample is read. Rows that arrived in the last minutes and are not in files yet are not counted. An agent or a dashboard editor can check a query's cost before running it.

```sh title=Plan_a_query check=curl
curl -sS https://viz.bitcru.sh/api/v1/plan \
  -H "Authorization: Bearer $VIZ_KEY" \
  --data-urlencode 'query=rate(http_server_requests_total[5m])' \
  --data-urlencode "start=$(( $(date +%s) - 86400 ))" \
  --data-urlencode "end=$(date +%s)" \
  --data-urlencode 'step=300'
```

`lang=traceql` or `lang=logql` plans a trace or log query instead; `query` holds its text. The answer has the files and bytes it would read, and:

| Field | What it says |
|---|---|
| `returns` | `traces`, `lines` or `numbers` |
| `rowsAtLeast` | Spans or log lines that the query reads into memory for certain |
| `rowsAtMost` | The most it could read from files |
| `rowsLimit` | The most that one query may read |
| `refusal` | Why viz would refuse it; `null` when no limit is passed for certain |
| `partial` | `true` for a query that needs whole traces, as a search does. Their spans outside the range are not counted, and `rowsAtMost` is `null` |

Data of the last minutes may not be in files yet and is not counted. So a query without a `refusal` can still be refused when it runs.

```sh title=Plan_a_log_query check=curl
curl -sS https://viz.bitcru.sh/api/v1/plan \
  -H "Authorization: Bearer $VIZ_KEY" \
  --data-urlencode 'lang=logql' \
  --data-urlencode 'query={service_name="checkout"} |= "timeout"' \
  --data-urlencode "start=$(( $(date +%s) - 3600 ))" \
  --data-urlencode "end=$(date +%s)"
```

### What a query cost {#cost}

The answer to a query, also to one that was refused, says in headers named `X-Viz-…` what the query read: `X-Viz-Files-Read` and `X-Viz-Bytes-Read`, `X-Viz-Series-Loaded` and `X-Viz-Samples-Loaded`, `X-Viz-Engine-Ms`, `X-Viz-Execution` (`single` or `split`), and more. A 401 or a 403 has none: nothing was read. A web page of another origin can read them only if the operator of this viz has allowed that origin. They are for understanding a query, not a contract: names may be added or changed.

### Errors {#errors}

{{block:errors-query}}

`execution` covers PromQL evaluation errors and every limit (series, samples, bytes read, bytes of labels); `unsupported` is valid PromQL that viz does not implement. `unavailable` and `timeout` are worth retrying with backoff; the others are not.

A query over many series is split over workers by itself. One worker holds at most 8 MiB of label text, counting 40 bytes more for each label; a query whose parts are larger, with as many parts as there can be, is refused and the message names `max_label_bytes`. With ten ordinary labels a series, that is from about 475,000 series on (computed). It comes earlier while very much recent data is not in files yet: the message then also names `max_tail_read_parts`, and the same query may be answered a few minutes later. Select fewer series with another label matcher, aggregate fewer of them in one query, or send fewer or shorter labels.

## Tempo API (traces) {#tempo}

{{block:query-traces}}

`start` and `end` are Unix seconds; the two paths of TraceQL metrics also take Unix nanoseconds and RFC 3339, and `since`, a duration before now, in place of both. A trace comes as JSON, or as protobuf with `Accept: application/protobuf`. Tempo's answers have no envelope, and its errors are plain text.

Is the first or the last point of a TraceQL chart too low? Points lie at multiples of the step. Where `start` or `end` lies between two of them, the point there counts only a part of its step. Give `start`, `end` and `step` yourself, with both times a multiple of the step.

```traceql title=TraceQL
{ resource.service.name = "checkout" && span.http.response.status_code >= 500 }
```

## Loki API (logs) {#loki}

Grafana's Loki data source takes the URL `https://viz.bitcru.sh`; it adds `/loki/api/v1/…` itself.

{{block:query-logs}}

Times are Unix seconds, Unix nanoseconds or RFC 3339; `since` is a duration before `end`, in place of `start`. Errors are plain text. Live tail, volume, patterns and index statistics are not served.

```logql title=LogQL
sum by (severity_text) (count_over_time({service_name="checkout"} |= "timed out" [5m]))
```

`severity_text` is the level of a record that came as OTLP ([what log records become](/docs/ingest#otlp-logs)). Lines pushed in Loki's format have the labels they were pushed with, often `level`.

### Charts of log lines {#log-charts}

A chart that adds lines up has one series for each group, whatever else the lines carry: a trace id beside each line, or a field that `| json` finds, makes none. That holds for `sum` directly around `count_over_time`, `rate`, `bytes_over_time`, `bytes_rate` or `sum_over_time`, for `min` around `min_over_time`, and for `max` around `max_over_time`.

A chart that is refused for too many series (the message says `maximum of series` or `more than … series`) makes one of every distinct set of labels: of nearly every line, where each carries a value of its own. That is what a range without an aggregation does, and any other aggregation directly around it, such as `avg` or `topk`. Put a `sum by (<labels>)` between them, as in `topk(5, sum by (path) (count_over_time(…)))`. Or put `| keep <labels>` before the range, with the labels that the chart needs and the one that it unwraps.

A chart over lines that a parser cannot read is refused, even for one such line, so that a count never leaves them out silently. Name `__error__` to count them, or leave them out with `| __error__=""`.

```logql title=How_many_lines_did_not_parse
sum by (__error__) (count_over_time({service_name="checkout"} | json | __error__!="" [5m]))
```

### Differences from Loki {#loki-differences}

- A number divided by zero is `+Inf`; in Loki it is `NaN`.
- The points of a chart lie at `start` plus whole steps; Loki moves them to multiples of the step.
- A `sum` without labels over lines that did not parse is refused, unless the query names `__error__`; Loki counts them.
- `unwrap` over lines that did not parse is always refused; Loki gives a number for each `__error__`. Leave them out with `| __error__=""`.

## Not supported {#unsupported}

- Prometheus: native histograms, exemplars (`/api/v1/query_exemplars`), metric metadata, remote read, deleting series, `/api/v1/targets`, and query statistics (`stats`). Alerting and recording rules are [monitors](/docs/monitors); `/api/v1/rules` and `/api/v1/alerts` answer in Prometheus' shape.
- PromQL: the functions `info`, `limitk`, `limit_ratio`, `histogram_avg`, `histogram_count`, `histogram_sum`, `histogram_stddev`, `histogram_stdvar`, `histogram_fraction`, `histogram_quantiles`, `start()`, `end()`, `step()` and `range()`, and the modifiers `anchored` and `smoothed`. A query with one of them is refused with its name.
- LogQL: `approx_topk`, refused in the same way.
- TraceQL: `compare()`, `parent` and the `nestedSet…` numbers, except `nestedSetParent < 0`, refused in the same way.
- The parameter `lookback_delta` is ignored: an instant selector looks back five minutes. A subquery without a step (`[1h:]`) has one of a minute.
- Prometheus' hints about a doubtful query (a `rate` of something that is not a counter, a histogram without `le`) are not given.
- Queries are never answered in part: a query over a limit is refused with the limit named. `/api/v1/plan` says so beforehand where the list of files shows it. The text of a query, in any of the three languages, is at most 16 KiB (`max_query_bytes`).
- Results are not cached; only the stored files are.
