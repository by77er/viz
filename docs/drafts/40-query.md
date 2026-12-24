---
path: /docs/query
title: Query
description: Read your metrics, logs and traces in the app, in Grafana or over HTTP, and find out what to do when a query is refused.
order: 40
group: Look at data
---

viz answers the query APIs of Prometheus, Loki and Tempo, so a program that reads those can read viz. The key needs the scope `read`. It goes into every request as `Authorization: Bearer <key>`, or as the password of Basic auth with any user name.

## In the app {#app}

[Explore](/explore) runs PromQL on your metrics and draws the answer. The query, the time range and the step are in the address of the page, so you can send somebody the link. The key is not in it. Logs and traces are not in the app yet.

## In Grafana {#grafana}

Add a Prometheus data source for metrics, a Loki one for logs and a Tempo one for traces. All three have the same address, `https://viz.bitcru.sh`, and Basic authentication: any user name, and your key as the password. Then press "Save & test".

- To see viz's monitors under Grafana's Alerting, the key also needs `monitors:read`.
- When you chart TraceQL metrics, leave the query type on "Range". "Instant" shows 0.
- Grafana's Metrics Drilldown works. Its Logs and Traces Drilldown do not yet.

## Metrics over HTTP: PromQL {#prometheus}

This reads the last hour of the temperature from [Your first metric](/docs/getting-started), one value a minute:

```sh title=A_range_query check=curl
curl -sS https://viz.bitcru.sh/api/v1/query_range \
  -H "Authorization: Bearer $VIZ_KEY" \
  --data-urlencode 'query=demo_temperature_celsius' \
  --data-urlencode "start=$(( $(date +%s) - 3600 ))" \
  --data-urlencode "end=$(date +%s)" \
  --data-urlencode 'step=60'
```

{{block:query-metrics}}

A time is Unix seconds or RFC 3339. A step is seconds, or a duration such as `1m`. You can send the parameters in the address, or in a form body with POST, except to the paths under `/api/v1/label/` and `/api/v1/status/`. Answers have Prometheus' form: `{"status": "success", "data": …}`.

### Ask what a query would read {#plan}

`/api/v1/plan` takes the same parameters and runs nothing. It says how many files, bytes and samples the query would read. If those are over a limit, `refusal` says so. It does not know every limit: a query can still be refused for its series or its steps when it runs.

```sh title=Plan_a_query check=curl
curl -sS https://viz.bitcru.sh/api/v1/plan \
  -H "Authorization: Bearer $VIZ_KEY" \
  --data-urlencode 'query=demo_temperature_celsius' \
  --data-urlencode "start=$(( $(date +%s) - 86400 ))" \
  --data-urlencode "end=$(date +%s)" \
  --data-urlencode 'step=300'
```

### See what a query read {#cost}

The answer to a query has headers that begin with `X-Viz-`: how many files, bytes, series and samples were read, and how long it took. They are for finding out why a query is slow. Their names may change.

## Logs over HTTP: LogQL {#loki}

This finds the lines of one service that contain a word, newest first:

```sh title=Find_log_lines check=curl
curl -sS -G https://viz.bitcru.sh/loki/api/v1/query_range \
  -H "Authorization: Bearer $VIZ_KEY" \
  --data-urlencode 'query={service_name="checkout"} |= "timed out"' \
  --data-urlencode 'since=1h'
```

{{block:query-logs}}

A log query can also count. This is how many such lines there were, by level. Lines that an OpenTelemetry SDK sent have `severity_text` in place of `level`:

```logql title=LogQL
sum by (level) (count_over_time({service_name="checkout"} |= "timed out" [5m]))
```

viz counts each different set of labels by itself before it sums them up. If a chart of logs is refused for its series, keep only the label you need: `{service_name="checkout"} |= "timed out" | keep level`.

## Traces over HTTP: TraceQL {#tempo}

This finds the requests to one service that failed in the last five minutes:

```sh title=Find_failed_requests check=curl
curl -sS -G https://viz.bitcru.sh/api/search \
  -H "Authorization: Bearer $VIZ_KEY" \
  --data-urlencode 'q={ resource.service.name = "checkout" && status = error }' \
  --data-urlencode "start=$(( $(date +%s) - 300 ))" \
  --data-urlencode "end=$(date +%s)"
```

Each trace in the answer has a `traceID`. `GET /api/traces/<traceID>` is the whole trace. Ask for a short time: viz reads every span in it, whatever the query is about, and no more than {{n:limits.query.maxSpans}} of them.

{{block:query-traces}}

Answers and errors have Tempo's form: an answer has no envelope, and an error is text.

## When a query is refused {#errors}

You never get half an answer without being told. A query that would read too much is refused, and the answer names the limit.

{{block:errors-query}}

### Limits {#limits}

A query over a limit gets `422` and `query exceeded limit`, with the name of the limit:

{{block:query-limits}}

A query runs for at most {{duration:limits.query.timeoutMs}}, and `timeout` can only shorten that. A range query has fewer than {{n:limits.query.maxSteps}} steps; with more, the answer is `400`, `exceeded maximum resolution`: take a larger `step`.

## Not supported {#unsupported}

- **Prometheus:** histograms, exemplars, metric metadata, remote read, deleting series, `/api/v1/targets`, and query statistics (`stats`). Rules and alerts are [monitors](/docs/monitors); `/api/v1/rules` and `/api/v1/alerts` list them in Prometheus' form.
- **Loki:** live tail, volume, patterns, index statistics, and `interval`.
- **Tempo:** search by tags (`tags`, `minDuration`, `maxDuration`), `q` on a single trace, and exemplars.
