---
path: /docs/ingest
title: Send data
description: Send metrics with Prometheus Remote Write or OTLP/HTTP, and traces and logs with OTLP/HTTP or Loki push; limits, answers and retries.
order: 30
group: Ingest
---

Every ingest path takes an API key with the `write` scope, as `Authorization: Bearer <key>` or as the password of Basic auth (any user name). The key decides the tenant.

{{block:ingest-paths}}

## Prometheus Remote Write {#remote-write}

`POST /api/v1/write` takes Remote Write 1.0: a snappy-compressed protobuf `WriteRequest`. Remote Write 2.0 is refused with 415, so leave a sender on 1.0, which is the default.

```yaml title=prometheus.yml
remote_write:
  - url: https://viz.bitcru.sh/api/v1/write
    authorization:
      credentials_file: /etc/prometheus/viz-key
    queue_config:
      retry_on_http_429: true
```

The last two lines are there because Prometheus throws away what is answered with 429 unless it is told to send it again. viz answers 503 when it cannot take metrics for a moment, and Prometheus sends those again by itself, but a proxy on the way may answer 429.

```alloy title=Grafana_Alloy
prometheus.remote_write "viz" {
  endpoint {
    url          = "https://viz.bitcru.sh/api/v1/write"
    bearer_token = sys.env("VIZ_KEY")
  }
}
```

The answer is 204 with `X-Prometheus-Remote-Write-Samples-Written`. If some samples were refused (too old, a bad label, a new series past the tenant's active-series limit), the answer is 400, which senders do not retry: the body names what was refused and how many samples were written. Native histograms, exemplars and metadata are not stored.

## OpenTelemetry (OTLP/HTTP) {#otlp}

`/v1/metrics`, `/v1/traces` and `/v1/logs` take OTLP/HTTP as protobuf (`application/x-protobuf`) or JSON (`application/json`), optionally with `Content-Encoding: gzip`. OTLP over gRPC is not served.

```yaml title=OpenTelemetry_Collector
exporters:
  otlp_http/viz:
    endpoint: https://viz.bitcru.sh
    headers:
      Authorization: "Bearer ${env:VIZ_KEY}"

service:
  pipelines:
    metrics:
      receivers: [otlp]
      exporters: [otlp_http/viz]
    traces:
      receivers: [otlp]
      exporters: [otlp_http/viz]
    logs:
      receivers: [otlp]
      exporters: [otlp_http/viz]
```

An older Collector knows this exporter only as `otlphttp`.

```alloy title=Grafana_Alloy
otelcol.exporter.otlphttp "viz" {
  client {
    endpoint = "https://viz.bitcru.sh"
    headers  = { "Authorization" = "Bearer " + sys.env("VIZ_KEY") }
  }
}
```

### What metrics become {#otlp-metrics}

Metrics become Prometheus series, under Prometheus' names. A dot becomes an underscore and the unit a suffix: `http.server.request.duration` in `s` is `http_server_request_duration_seconds`, a metric in `By` ends in `_bytes`, and a gauge in `1` in `_ratio`.

The resource's `service.name` becomes `job`, with `service.namespace` in front of it if there is one (`shop/checkout`), and `service.instance.id` becomes `instance`. Every other resource and point attribute becomes a label, with underscores for dots. Set `service.instance.id` when several copies of a service run: without it they write the same series.

| OpenTelemetry | In viz |
|---|---|
| Gauge, non-monotonic sum (an UpDownCounter) | One series |
| Cumulative monotonic sum | A counter, `<name>_total` |
| Cumulative histogram | `<name>_bucket` with a label `le` for each bound and for `+Inf`, `<name>_sum` and `<name>_count` |
| Summary | `<name>` with a label `quantile`, `<name>_sum` and `<name>_count` |
| Exponential histogram | Not stored: send explicit buckets |
| Sum or histogram with delta temporality | Not stored: send cumulative |

Explicit buckets and cumulative temporality are the defaults of the SDKs. If yours were changed, these set them back:

```sh title=SDK_settings_viz_needs
export OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE=cumulative
export OTEL_EXPORTER_OTLP_METRICS_DEFAULT_HISTOGRAM_AGGREGATION=explicit_bucket_histogram
```

A Collector can also make delta metrics cumulative on the way, with its `delta_to_cumulative` processor (`deltatocumulative` before v0.158).

So the metrics an SDK sends by default show request latency with the usual queries. The 95th percentile by route:

```promql title=Latency
histogram_quantile(0.95, sum by (le, http_route) (rate(http_server_request_duration_seconds_bucket[5m])))
```

An instrumentation that still follows the older naming (Python's, unless `OTEL_SEMCONV_STABILITY_OPT_IN=http` is set) reports `http_server_duration_milliseconds` instead.

- **Bounds are written as Prometheus writes them for a scraped target**: `le="0.5"`, `le="1.0"`, `le="+Inf"`. Prometheus' own OTLP receiver writes `le="1"`, so a query moved from there that names a bound has to change.
- **A histogram is stored whole or not at all.** With an SDK's default buckets it is 17 or 18 active series for each combination of attributes. If there is no room for all of them, that data point is refused.
- **The library that recorded a histogram or a summary is in its labels**: `otel_scope_name`, `otel_scope_version` and, where they are set, `otel_scope_schema_url` and `otel_scope_<attribute>`. So two libraries that report the same metric stay apart, and `sum by (le)` adds them up. Prometheus writes the same labels when `promote_scope_metadata` is on.
- **Keep requests small.** One request holds at most {{n:limits.ingest.maxSeries}} series and {{bytes:limits.ingest.maxDecodedBytes}} of their labels. If a Collector batches your metrics, cap a batch at 500 data points: `sending_queue: { batch: { min_size: 500, max_size: 500 } }` on the exporter, or `send_batch_size` and `send_batch_max_size` of the `batch` processor. Gauges and sums are stored first, and the histograms that no longer fit are refused. A request that is refused as too large (413) stores nothing, and its answer says which limit it met.
- **Exemplars, a histogram's minimum and maximum, and start times are not stored.**

Gauges and sums do not have the library in their labels. If two libraries of a service send the same one with the same attributes, both are stored in one series, where of two values at the same time the last counts, and the answer says so with the metric's name. An attribute that tells the two apart makes them two series. The Collector can add it, with a processor that the metrics pipeline names:

```yaml title=Collector_processor_for_one_metric
processors:
  transform:
    metric_statements:
      - set(datapoint.attributes["otel.scope.name"], scope.name) where metric.name == "http.client.active_requests"

service:
  pipelines:
    metrics:
      processors: [transform]
```

The answer is 200. What was refused is counted in its `partial_success`, with the reason and what to change, and senders do not retry it. Not every sender shows it: the Collector logs a warning, the Node.js SDK logs it when `OTEL_LOG_LEVEL=warn` is set, and the Python SDK says nothing.

### What log records become {#otlp-logs}

Each record is a line in a stream. You select streams by the labels in the braces, `{service_name="checkout"}`, and lines by what follows them. A dot becomes an underscore here too.

| OpenTelemetry | In viz |
|---|---|
| The resource's `service.name`, `service.namespace`, `deployment.environment.name`, `cloud.region`, `cloud.availability_zone`, `k8s.cluster.name`, `k8s.namespace.name`, `k8s.container.name`, `container.name`, and the name of its Kubernetes workload (`k8s.deployment.name` and the like) | Labels of the stream |
| Every other attribute of the resource, the scope and the record | Structured metadata: for a filter after the braces, or a `by` |
| The severity, the trace and the span | Structured metadata as well: `severity_text`, `severity_number`, `trace_id`, `span_id` |

There is no label `level`: that is `severity_text`, as the sender wrote it, or `severity_number`, from 17 for an error. A record whose resource has no `service.name` is in `{service_name="unknown_service"}`. The errors of a service by route:

```logql title=Errors_by_route
sum by (http_route) (count_over_time({service_name="checkout"} | severity_number >= 17 [5m]))
```

## Loki push {#loki}

`POST /loki/api/v1/push` takes Loki's push format: protobuf with a snappy body, or JSON (optionally gzip). Loki's `X-Scope-OrgID` header is ignored: the key decides the tenant.

```yaml title=Promtail_or_Alloy_Loki_client
clients:
  - url: https://viz.bitcru.sh/loki/api/v1/push
    bearer_token_file: /etc/promtail/viz-key
```

```sh title=One_line_as_JSON check=curl
curl -sS https://viz.bitcru.sh/loki/api/v1/push \
  -H "Authorization: Bearer $VIZ_KEY" \
  -H "Content-Type: application/json" \
  -d '{"streams":[{"stream":{"service_name":"checkout","level":"error"},"values":[["'"$(date +%s)"'000000000","payment provider timed out after 2500 ms"]]}]}'
```

The answer is 204. Entries a retry would not fix are refused with 400, naming why and how many were written.

## Limits {#limits}

{{block:ingest-limits}}

Attributes of OTLP traces and logs:

{{block:otel-limits}}

A request over a size limit is refused whole (413, or 400 for a bad item, naming the limit). The tenant's own limits, such as its active series and its trace and log byte rates, are [settings](/docs/control#limits).

## Answers and retries {#retries}

| Status | Meaning | What a sender should do |
|---|---|---|
| 204 or 200 | Stored. OTLP's `partial_success` counts what was refused | Nothing; fix what `partial_success` names |
| 400 | Malformed, or partly refused; the body says what and how much was written | Do not retry the same body |
| 401, 403 | No key, a key that is not valid, or one without `write` | Fix the key |
| 413 | Over a size limit | Send smaller requests |
| 415 | A content type or encoding the path does not take (Remote Write 2.0, zstd) | Change the sender's format |
| 429 | Over the tenant's rate for traces or logs. Nothing was stored | Send all of it again after `Retry-After` |
| 503 | viz cannot take it now: the ingest buffer is full, a part of viz is unavailable, or viz is still making room for data of a kind your tenant has not sent before, which takes about two seconds, once | Send all of it again after `Retry-After` |

Sending a request again is always safe: what viz already has is not counted twice. After a 429 or 503, send all of it again. After a 400, fix what the answer names first; the rest is already stored.

The senders on this page send again by themselves after a 429 or 503. How long they go on, if you leave their settings alone:

| Sender | It tries | What waits is kept |
|---|---|---|
| Prometheus | until viz takes it | on its disk, for about 2 hours |
| Alloy, `prometheus.remote_write` | until viz takes it | on its disk, for up to 8 hours |
| Alloy, `loki.write`; Promtail | 10 times, over about 8 minutes | in memory |
| OpenTelemetry Collector; Alloy, `otelcol.exporter.otlphttp` | for 5 minutes | in memory, up to 1,000 requests |
| OpenTelemetry SDK | for 10 seconds, or not again when `Retry-After` is longer | in memory |
