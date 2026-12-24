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

The answer is 204, with the number of samples stored in `X-Prometheus-Remote-Write-Samples-Written`. If some samples were refused (too old, a bad label, a new series past the tenant's active-series limit), it is 400: the others are stored, and the body says how many were refused and why. Prometheus writes that to its log and goes on. Native histograms, exemplars and metadata are not stored.

## OpenTelemetry (OTLP/HTTP) {#otlp}

`/v1/metrics`, `/v1/traces` and `/v1/logs` take OTLP/HTTP as protobuf (`application/x-protobuf`) or JSON (`application/json`), optionally with `Content-Encoding: gzip`. OTLP over gRPC is not served.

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
    sending_queue:
      batch:
        min_size: 500
        max_size: 500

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

This Collector takes data from programs on its own machine, on port 4317 for gRPC and 4318 for HTTP. To take it from other machines, give each of the two an `endpoint`, such as `0.0.0.0:4318`. `batch` puts what arrives together into requests of up to 500 spans, log records or data points: fewer requests, and none too big for viz.

The file is for version 0.144 and newer. Before that the exporter is called `otlphttp`, and before 0.138 leave out `sending_queue` as well.

```alloy title=Grafana_Alloy
otelcol.exporter.otlphttp "viz" {
  client {
    endpoint = "https://viz.bitcru.sh"
    headers  = { "Authorization" = "Bearer " + sys.env("VIZ_KEY") }
  }
}
```

Metrics are mapped to Prometheus series: a gauge is a gauge, a cumulative monotonic sum is a counter (its name gains `_total`), and the unit becomes a suffix (`s` gives `_seconds`). The resource's `service.name` becomes `job` and `service.instance.id` becomes `instance`; every other resource and point attribute becomes a label. Histograms, exponential histograms, summaries and delta sums are not stored yet: they are counted in the answer's `partial_success`, as is anything else refused, and senders do not retry those.

### What you send, and what you query {#names}

Traces keep the names you gave them. Metrics and logs follow Prometheus and Loki: a dot, and any other character that these two do not allow in a name, becomes an underscore.

{{block:otlp-names}}

In logs, what stands in braces is a label of the stream, and what follows a `|` is structured metadata: `{service_name="checkout"} | severity_text="ERROR"`. Only these attributes of the resource are labels: {{codes:names.streamLabels}}. The library that wrote a record is in `scope_name` and `scope_version`, and the name of an event in `event_name`.

A metric's unit becomes a part of its name, and the name of a counter ends in `_total`:

{{block:metric-names}}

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

```sh title=One_line_as_JSON check=curl
curl -sS https://viz.bitcru.sh/loki/api/v1/push \
  -H "Authorization: Bearer $VIZ_KEY" \
  -H "Content-Type: application/json" \
  -d '{"streams":[{"stream":{"service_name":"checkout","level":"error"},"values":[["'"$(date +%s)"'000000000","payment provider timed out after 2500 ms"]]}]}'
```

The answer is 204. If some lines cannot be stored, it is 400: viz stores the others and says how many it refused, and why. Sending the same lines again will not help.

Promtail still works with viz, but Grafana ended its support on 2 March 2026 and points to Alloy:

```yaml title=Promtail
clients:
  - url: https://viz.bitcru.sh/loki/api/v1/push
    bearer_token_file: /etc/promtail/viz-key
```

## Limits {#limits}

A request that is too big is refused as a whole, with 413. One bad item in a good request is dropped alone: the rest is stored, and the answer says how many were dropped and which limit they broke.

One request, and how old or new its data may be:

{{block:ingest-limits}}

One span:

{{block:span-limits}}

One log record:

{{block:log-limits}}

Attributes of OTLP traces and logs:

{{block:otel-limits}}

Bytes that are not UTF-8 refuse nothing in OTLP and Loki data: each becomes the character `�`. In Remote Write, a series with such a label is refused.

The tenant's own limits, its active series and its trace and log bytes a second, are [settings](/docs/control#limits). viz divides each of them evenly over the tenant's {{n:limits.shards}} shards. All that one instance of a service sends of a signal goes to the same shard, so on its own it can use one shard's part of a limit. The answer names that part.

## Answers and retries {#retries}

| Status | Meaning | What to do |
|---|---|---|
| 204 or 200 | Stored. An OTLP answer counts in `partial_success` what was refused, and says why | Nothing, or fix what `partial_success` names |
| 400 | Part of the request was refused and the rest stored, and the body says how many and why. Or the body could not be read at all | Do not send the same again |
| 401, 403 | No key, a key that is not valid, or one without `write` | Fix the key |
| 404 | There is no such path. For OTLP the address ends at the host; the others have the whole path | Fix the address |
| 413 | Over a size limit. Nothing was stored | Send smaller requests |
| 415 | A content type or encoding the path does not take (Remote Write 2.0, zstd) | Change the sender's format |
| 429 | Over the tenant's rate for traces or logs. Nothing was stored | Send all of it again after `Retry-After` |
| 503 | viz cannot take it now: the ingest buffer is full, or a part of viz is unavailable | Send all of it again after `Retry-After` |

Sending a request again is always safe: what viz already has is not counted twice. After a 429 or 503, send all of it again. After a 400, fix what the answer names first; the rest is already stored.

The senders on this page send again by themselves after a 429 or 503. How long they go on, if you leave their settings alone:

| Sender | It tries | What waits is kept |
|---|---|---|
| Prometheus | until viz takes it | on its disk, for about 2 hours |
| Alloy, `prometheus.remote_write` | until viz takes it | on its disk, for up to 8 hours |
| Alloy, `loki.write`; Promtail | 10 times, over about 8 minutes | in memory |
| OpenTelemetry Collector; Alloy, `otelcol.exporter.otlphttp` | for 5 minutes | in memory, up to 1,000 requests |
| OpenTelemetry SDK | for 10 seconds, or not again when `Retry-After` is longer | in memory |

Data that waited too long is refused when it arrives: a sample may be {{duration:limits.ingest.acceptBackMs}} old, a span {{duration:limits.ingest.spanAcceptBackMs}} and a log record {{duration:limits.ingest.logAcceptBackMs}}.
