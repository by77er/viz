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
  otlphttp/viz:
    endpoint: https://viz.bitcru.sh
    headers:
      Authorization: "Bearer ${env:VIZ_KEY}"

service:
  pipelines:
    metrics:
      receivers: [otlp]
      exporters: [otlphttp/viz]
    traces:
      receivers: [otlp]
      exporters: [otlphttp/viz]
    logs:
      receivers: [otlp]
      exporters: [otlphttp/viz]
```

```alloy title=Grafana_Alloy
otelcol.exporter.otlphttp "viz" {
  client {
    endpoint = "https://viz.bitcru.sh"
    headers  = { "Authorization" = "Bearer " + sys.env("VIZ_KEY") }
  }
}
```

Metrics are mapped to Prometheus series: a gauge is a gauge, a cumulative monotonic sum is a counter (its name gains `_total`), and the unit becomes a suffix (`s` gives `_seconds`). The resource's `service.name` becomes `job` and `service.instance.id` becomes `instance`; every other resource and point attribute becomes a label. Histograms, exponential histograms, summaries and delta sums are not stored yet: they are counted in the answer's `partial_success`, as is anything else refused, and senders do not retry those.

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
