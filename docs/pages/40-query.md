---
path: /docs/query
title: Query
description: The Prometheus HTTP API, Tempo's and Loki's query APIs, what each supports, what a query cost, and what is not supported.
order: 40
group: HTTP APIs
---

Every query path takes an API key with the `read` scope, as `Authorization: Bearer <key>` or as the password of Basic auth, and a `timeout`, which can only shorten the time a query may take. A POST has its parameters in an `application/x-www-form-urlencoded` body. Grafana's Prometheus, Tempo and Loki data sources work with the URL `https://viz.bitcru.sh` (the Loki data source adds `/loki` itself) and the key as a bearer token or Basic password.

## Prometheus API {#prometheus}

{{block:query-metrics}}

In brackets is what stands for a parameter that is left out. Times are Unix seconds or RFC 3339. `range`, `lookback` and `step` are durations: seconds, or Prometheus' form (`15s`, `1m30s`). `match[]` may be given several times. Answers are Prometheus' envelope, `{"status":"success","data":…}`, with `warnings` when there are some.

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

### What a query cost {#cost}

The answer to a query, also to one that was refused, says in headers named `X-Viz-…` what the query read: `X-Viz-Files-Read` and `X-Viz-Bytes-Read`, `X-Viz-Series-Loaded` and `X-Viz-Samples-Loaded`, `X-Viz-Engine-Ms`, `X-Viz-Execution` (`single` or `split`), and more. A 401 or a 403 has none: nothing was read. A web page of another origin can read them only if the operator of this viz has allowed that origin. They are for understanding a query, not a contract: names may be added or changed.

### Errors {#errors}

{{block:errors-query}}

`execution` covers PromQL evaluation errors and every limit (series, samples, bytes read, bytes of labels); `unsupported` is valid PromQL that viz does not implement. `unavailable` and `timeout` are worth retrying with backoff; the others are not.

A query over many series is split over workers by itself. One worker holds at most 8 MiB of label text, counting 40 bytes more for each label; a query whose parts are larger, with as many parts as there can be, is refused and the message names `max_label_bytes`. With ten ordinary labels a series, that is from about 475,000 series on (computed). It comes earlier while very much recent data is not in files yet: the message then also names `max_tail_read_parts`, and the same query may be answered a few minutes later. Select fewer series with another label matcher, aggregate fewer of them in one query, or send fewer or shorter labels.

## Tempo API (traces) {#tempo}

{{block:query-traces}}

`start` and `end` are Unix seconds; the two paths of TraceQL metrics also take Unix nanoseconds and RFC 3339, and `since`, a duration before now, in place of both. A trace comes as JSON, or as protobuf with `Accept: application/protobuf`. Tempo's answers have no envelope, and its errors are plain text.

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

## Not supported {#unsupported}

- Prometheus: native histograms, exemplars (`/api/v1/query_exemplars`), metric metadata, remote read, deleting series, `/api/v1/targets`, and query statistics (`stats`). Alerting and recording rules are [monitors](/docs/dashboards-and-monitors#monitors); `/api/v1/rules` and `/api/v1/alerts` answer in Prometheus' shape.
- Queries are never answered in part: a query over a limit is refused with the limit named, and `/api/v1/plan` says so beforehand.
- Results are not cached; only the stored files are.
