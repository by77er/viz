---
path: /docs/ingest
title: Send data
description: Send metrics with Prometheus Remote Write or OTLP/HTTP, and traces and logs with OTLP/HTTP or Loki push; limits, answers and retries.
order: 30
group: Ingest
---

Every ingest path takes an API key with the `write` scope, as `Authorization: Bearer <key>` or as the password of Basic auth (any user name). The key decides the tenant.

{{block:ingest-paths}}

Traces and logs are taken only when the deployment enables them.

## Prometheus Remote Write {#remote-write}

`POST /api/v1/write` takes Remote Write 1.0: a snappy-compressed protobuf `WriteRequest`. `POST /api/v1/push`, the path that senders to Mimir and Cortex have in their configuration, is the same endpoint. Remote Write 2.0 is refused with 415, so leave a sender on 1.0, which is the default.

```yaml title=prometheus.yml
remote_write:
  - url: https://viz.bitcru.sh/api/v1/write
    authorization:
      credentials_file: /etc/prometheus/viz-key
    queue_config:
      retry_on_http_429: true
```

The file `viz-key` holds the key and nothing else. The last two lines are there because Prometheus throws away what is answered with 429 unless it is told to send it again. viz answers 503 when it cannot take metrics for a moment, and Prometheus sends those again by itself, but a proxy on the way may answer 429.

```alloy title=Grafana_Alloy
prometheus.remote_write "viz" {
  endpoint {
    url          = "https://viz.bitcru.sh/api/v1/write"
    bearer_token = sys.env("VIZ_KEY")
  }
}
```

`VIZ_KEY` is an environment variable of the Alloy process. This block only says where to send: point what collects your metrics at it, with `forward_to = [prometheus.remote_write.viz.receiver]`.

The answer is 204 with `X-Prometheus-Remote-Write-Samples-Written`. If some samples were refused (too old, a bad label, a new series past the tenant's active-series limit), the answer is 400: the others are stored, and the body says how many were refused and why. Prometheus writes that to its log and goes on. Native histograms, exemplars and metadata are not stored.

## OpenTelemetry (OTLP/HTTP) {#otlp}

`/v1/metrics`, `/v1/traces` and `/v1/logs` take OTLP/HTTP as protobuf (`application/x-protobuf`) or JSON (`application/json`), optionally with `Content-Encoding: gzip`. OTLP over gRPC is not served.

With a Collector or Alloy, take the files below. Without one, send [straight from a program](#otlp-sdk). If you sent something and do not see it, go to [If a metric does not appear](#otlp-missing).

```yaml title=OpenTelemetry_Collector
receivers:
  otlp:
    protocols:
      grpc:
      http:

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

`VIZ_KEY` is an environment variable of the Collector. This Collector takes data from programs on its own machine, on port 4317 for gRPC and 4318 for HTTP. To take it from other machines, give `grpc` and `http` an `endpoint` each, such as `0.0.0.0:4318`. A Collector older than version 0.144 knows this exporter only as `otlphttp`.

```alloy title=Grafana_Alloy
otelcol.exporter.otlphttp "viz" {
  client {
    endpoint = "https://viz.bitcru.sh"
    headers  = { "Authorization" = "Bearer " + sys.env("VIZ_KEY") }
  }
}
```

Point a receiver or a processor at it: `otelcol.exporter.otlphttp.viz.input` in the lists of its `output` block.

### Straight from a program {#otlp-sdk}

A program with an OpenTelemetry SDK needs no Collector. It reads where to send from its environment:

```sh title=Environment_of_a_program_with_an_OpenTelemetry_SDK
export OTEL_SERVICE_NAME=checkout
export OTEL_EXPORTER_OTLP_ENDPOINT=https://viz.bitcru.sh
export OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf
export OTEL_EXPORTER_OTLP_HEADERS="Authorization=Bearer%20$VIZ_KEY"
```

Some SDKs, Python's among them, send gRPC unless the third line is there. viz does not take it, and the error looks like that of a wrong key. In the last line a space is written `%20`.

### What metrics become {#otlp-metrics}

Metrics become Prometheus series, under Prometheus' names. A dot becomes an underscore and the unit a suffix: `http.server.request.duration` in `s` is `http_server_request_duration_seconds`, a metric in `By` ends in `_bytes`, one in `1/s` in `_per_second`, and a gauge in `1` in `_ratio`. If you do not see what you sent, go to [If a metric does not appear](#otlp-missing).

The resource's `service.name` becomes the label `job`, with `service.namespace` in front of it if there is one (`shop/checkout`), and `service.instance.id` becomes `instance`. Every other attribute of the resource and of the data point becomes a label, with underscores for dots. Set `service.instance.id` when several copies of a service run: without it they write the same series.

| OpenTelemetry | In viz |
|---|---|
| Counter (a monotonic sum) | `<name>_total` |
| Gauge, UpDownCounter (a non-monotonic sum) | `<name>` |
| Histogram with explicit buckets | `<name>_bucket`, a series for each bucket, whose upper bound is the label `le`; `<name>_sum` and `<name>_count` |
| Summary | `<name>`, a series for each value of the label `quantile`; `<name>_sum` and `<name>_count` |
| Exponential histogram | Not stored: [send explicit buckets](#otlp-missing) |
| Counter or histogram with delta temporality | Not stored: [send cumulative](#otlp-missing) |

`<name>` has the unit's suffix in it. Exemplars, a histogram's minimum and maximum, and start times are not stored.

The metrics an SDK sends by default already show request latency and errors:

```promql title=95th_percentile_by_route
histogram_quantile(0.95, sum by (le, http_route) (rate(http_server_request_duration_seconds_bucket{job="checkout"}[5m])))
```

```promql title=Errors_a_second_by_route
sum by (http_route) (rate(http_server_request_duration_seconds_count{job="checkout", http_response_status_code=~"5.."}[5m]))
```

**Python** still sends the older metric, `http_server_duration_milliseconds`, in milliseconds and with the route in `http_target`. Set `OTEL_SEMCONV_STABILITY_OPT_IN=http` to get the one above, or put `http_server_duration_milliseconds_bucket` and `http_target` in the query.

### If a metric does not appear {#otlp-missing}

viz answers 200 even when it refuses part of a request. The answer's `partial_success` counts what was refused, says why and what to change, and senders do not send it again. The Collector logs it as a warning, and so does the Node.js SDK when `OTEL_LOG_LEVEL=warn` is set. The Python SDK does not show it: send through a Collector to see it.

- **Look for the name viz gives it.** The query `count by (__name__) ({job="checkout"})` lists every metric of a service.
- **Delta temporality and exponential histograms are not stored.** The SDKs send cumulative metrics and explicit buckets unless they were told otherwise; the two variables below set that back. A Collector can also make delta metrics cumulative on the way, with its `delta_to_cumulative` processor (`deltatocumulative` before v0.158).
- **Samples older than {{duration:limits.ingest.acceptBackMs}} are refused** ([Limits](#limits)).
- **New series are refused when the tenant has as many active ones as it may** ([settings](/docs/control#limits)). A histogram is stored whole or not at all, and with the default buckets it is 17 or 18 series for each combination of attributes.
- **Histograms that do not fit into a large request are refused** ([Large batches](#otlp-batches)).
- **A query moved from Prometheus may name another bound.** viz writes bounds as Prometheus does for a scraped target: `le="0.5"`, `le="1.0"`, `le="+Inf"`. Prometheus' own OTLP receiver writes `le="1"`.

```sh title=Only_if_the_defaults_of_your_SDK_were_changed
export OTEL_EXPORTER_OTLP_METRICS_TEMPORALITY_PREFERENCE=cumulative
export OTEL_EXPORTER_OTLP_METRICS_DEFAULT_HISTOGRAM_AGGREGATION=explicit_bucket_histogram
```

### Large batches {#otlp-batches}

If a Collector batches your metrics, cap a batch at 500 data points. A histogram with the default buckets is 17 or 18 series, each with all of its labels: 500 of them with 1 KiB of labels fill about half of the {{bytes:limits.ingest.maxDecodedBytes}} that one request may hold.

```yaml title=Collector_batches_of_500_data_points
exporters:
  otlp_http/viz:
    sending_queue:
      batch:
        min_size: 500
        max_size: 500
```

With the `batch` processor, set its `send_batch_size` and `send_batch_max_size` to 500 instead. A request that is larger than viz takes ends in one of two ways:

- **Some histograms are refused.** Gauges and sums are taken first. Histograms and summaries that no longer fit beside them (at most {{n:limits.ingest.maxSeries}} series and {{bytes:limits.ingest.maxDecodedBytes}} of their labels) are refused one by one, and the rest is stored. The answer is 200 with `partial_success`.
- **Nothing is stored.** The request is over another [size limit](#limits), or its gauges and sums alone do not fit. The answer is 413 and names the limit.

### Two libraries, one metric {#otlp-libraries}

You need this only if an answer names a metric that two libraries of a service send.

Histograms and summaries have the library that recorded them in their labels: `otel_scope_name`, `otel_scope_version` and, where they are set, `otel_scope_schema_url` and `otel_scope_<attribute>`. So two libraries stay apart, and `sum by (le)` adds them up. Prometheus writes the same labels when `promote_scope_metadata` is on.

Gauges and sums do not have them. If two libraries send the same one with the same attributes, both are stored in one series, and of two values at the same time the last counts. This processor gives them the label `otel_scope_name` as well, which makes them two series:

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

### What log records become {#otlp-logs}

Each record is a line in a stream. You choose streams by their labels, in the braces, and lines by what follows the braces. A dot becomes an underscore here too.

| In viz | How you use it | What is there |
|---|---|---|
| Labels of the stream | In the braces: `{service_name="checkout"}` | `service_name`, `service_namespace`, `deployment_environment_name` and the others below |
| Structured metadata: fields of one line | After the braces: `\| severity_text="ERROR"`. Or in `by (...)` | `severity_text`, `severity_number`, `trace_id`, `span_id`; `scope_name` and `scope_version`, the library that wrote the record; `event_name`; and every other attribute of the record, its scope and its resource |

The service is `service_name` here and `job` in metrics, where `service.namespace` stands in front of it. A record whose resource has no `service.name` is in `{service_name="unknown_service"}`.

The level is not a label. It is in `severity_text`, as the sender wrote it, and in `severity_number`, where 17 and above is an error:

```logql title=Errors_of_a_service
{service_name="checkout"} | severity_number >= 17
```

These attributes of the resource become labels: `service.name`, `service.namespace`, `deployment.environment.name`, `cloud.region`, `cloud.availability_zone`, `k8s.cluster.name`, `k8s.namespace.name`, `k8s.deployment.name`, `k8s.statefulset.name`, `k8s.daemonset.name`, `k8s.cronjob.name`, `k8s.job.name`, `k8s.replicaset.name`, `k8s.container.name` and `container.name`.

## Loki push {#loki}

`POST /loki/api/v1/push` takes Loki's push format: protobuf with a snappy body, or JSON (optionally gzip). Loki's `X-Scope-OrgID` header is ignored: the key decides the tenant.

```alloy title=Grafana_Alloy
loki.write "viz" {
  endpoint {
    url          = "https://viz.bitcru.sh/loki/api/v1/push"
    bearer_token = sys.env("VIZ_KEY")
  }
}
```

Point what reads your logs at it: `forward_to = [loki.write.viz.receiver]`.

```sh title=One_line_as_JSON check=curl
curl -sS https://viz.bitcru.sh/loki/api/v1/push \
  -H "Authorization: Bearer $VIZ_KEY" \
  -H "Content-Type: application/json" \
  -d '{"streams":[{"stream":{"service_name":"checkout","level":"error"},"values":[["'"$(date +%s)"'000000000","payment provider timed out after 2500 ms"]]}]}'
```

The answer is 204. If some lines cannot be stored, it is 400: the others are stored, and the body says how many were refused and why. Sending the same lines again does not help.

Promtail still works with viz, but Grafana ended its support on 2 March 2026 and points to Alloy:

```yaml title=Promtail
clients:
  - url: https://viz.bitcru.sh/loki/api/v1/push
    bearer_token_file: /etc/promtail/viz-key
```

## Limits {#limits}

A request that is too big is refused as a whole, with 413. One exception: histograms and summaries that do not fit beside the rest are [refused one by one](#otlp-batches). One bad item in a good request is refused alone: the rest is stored, and the answer says how many were refused and which limit they broke.

One request. Over any of these, all of it is refused:

{{block:request-limits}}

One series. Over any of these, the series is refused alone:

{{block:series-limits}}

How old or new data may be. What is outside is refused alone:

{{block:age-limits}}

One span:

{{block:span-limits}}

One log record:

{{block:log-limits}}

Attributes of OTLP traces and logs:

{{block:otel-limits}}

viz stores a request in batches of at most {{bytes:limits.ingest.maxBatchBytes}} (`maxBatchBytes`), and splits it by itself. Text that is not UTF-8 refuses nothing in OTLP and Loki data: the bad bytes become the character `�`. In Remote Write, a series with such a label is refused.

The tenant's own limits, its active series and its trace and log bytes a second, are [settings](/docs/control#limits). One instance of a service can use at most half of each: viz stores a tenant's data in two parts, each with half the limit, and keeps all that one instance sends of a signal in one part. So a single large sender can be refused before the tenant has reached its limit. The answer names the half.

## Answers and retries {#retries}

| Status | Meaning | What a sender should do |
|---|---|---|
| 204 or 200 | Stored. OTLP's `partial_success` counts what was refused | Nothing; fix what `partial_success` names ([metrics](#otlp-missing); for spans and log records, the limits above) |
| 400 | Part of the request was refused and the rest stored: the body says how many and why. Or the body could not be read: then nothing was stored | Do not send the same again |
| 401, 403 | No key, a key that is not valid, or one without `write` | Fix the key |
| 404 | There is no such path. For OTLP the address ends at the host; the others have the whole path | Fix the address |
| 413 | Over a size limit. Nothing was stored | Send smaller requests |
| 415 | A content type or encoding the path does not take (Remote Write 2.0, zstd) | Change the sender's format |
| 429 | Over the tenant's rate for traces or logs. Nothing was stored | Send all of it again after `Retry-After` |
| 503 | viz cannot take it now: the ingest buffer is full, a part of viz is unavailable, or viz is still making room for data of a kind your tenant has not sent before, which takes about two seconds, once | Send all of it again after `Retry-After` |

Sending a request again is always safe: what viz already has is not counted twice. After a 429 or 503, send all of it again. After a 400, fix what the answer names. If it says how many were refused, the rest is stored; if the body could not be read, nothing is, and the repaired request can be sent again.

The senders on this page send again by themselves after a 429 or 503. How long they go on, if you leave their settings alone:

| Sender | It tries | What waits is kept |
|---|---|---|
| Prometheus | until viz takes it | on its disk, for about 2 hours |
| Alloy, `prometheus.remote_write` | until viz takes it | on its disk, for up to 8 hours |
| Alloy, `loki.write`; Promtail | 10 times, over about 8 minutes | in memory |
| OpenTelemetry Collector; Alloy, `otelcol.exporter.otlphttp` | for 5 minutes | in memory, up to 1,000 requests |
| OpenTelemetry SDK | for 10 seconds, or not again when `Retry-After` is longer | in memory |

Data that waited too long is refused when it arrives: a sample may be {{duration:limits.ingest.acceptBackMs}} old, a span {{duration:limits.ingest.spanAcceptBackMs}} and a log record {{duration:limits.ingest.logAcceptBackMs}}.
