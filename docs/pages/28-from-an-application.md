---
path: /docs/from-an-application
title: Send from an application
description: Send an application's metrics, logs and traces with its OpenTelemetry SDK and four environment variables, and find them again in viz.
order: 28
group: Send data
---

An application with an OpenTelemetry SDK needs no new code, and no Collector, to send to viz. You need [a key](/docs/keys-and-scopes#create) with the scopes `write` and `read`, in the variable `VIZ_KEY`. The application itself needs only `write`; `read` is for looking at what arrived.

Set four variables where the application starts:

```sh title=Environment_of_the_application
export OTEL_SERVICE_NAME=checkout
export OTEL_EXPORTER_OTLP_ENDPOINT=https://viz.bitcru.sh
export OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf
export OTEL_EXPORTER_OTLP_HEADERS="Authorization=Bearer%20$VIZ_KEY"
```

- **Service name:** what you find the application by in viz.
- **Endpoint:** the address alone. The SDK adds `/v1/metrics`, `/v1/logs` and `/v1/traces` itself.
- **Protocol:** viz takes OpenTelemetry over HTTP, not over gRPC. Some SDKs, Python's among them, use gRPC unless this line is there, and their error then looks like that of a wrong key.
- **Headers:** `%20` stands for the space after `Bearer`, which this variable cannot hold as it is.

SDKs of most languages [read the same variables](https://opentelemetry.io/docs/languages/sdk-configuration/otlp-exporter/).

## If it has no SDK yet {#start}

OpenTelemetry can watch a program without a change to it: its web server, its calls to other services, its database. Set the variables above, then start the program like this.

```sh title=Python
pip install opentelemetry-distro opentelemetry-exporter-otlp
opentelemetry-bootstrap -a install
export OTEL_SEMCONV_STABILITY_OPT_IN=http
opentelemetry-instrument python app.py
```

```sh title=Node.js
npm install @opentelemetry/api @opentelemetry/auto-instrumentations-node
node --require @opentelemetry/auto-instrumentations-node/register app.js
```

Python sends the metrics of a web server under older names unless the third line is there; the examples on these pages use the new ones. We ran both programs against viz on 1 January 2027, with a small web server. Other languages: [OpenTelemetry's list](https://opentelemetry.io/docs/zero-code/).

## See what arrived {#look}

An SDK sends logs and traces within seconds, and metrics once a minute. After a minute this lists the application's metrics. It needs a key with `read`:

```sh title=Which_metrics_has_checkout_sent? check=curl
curl -sS -G https://viz.bitcru.sh/api/v1/label/__name__/values \
  -H "Authorization: Bearer $VIZ_KEY" \
  --data-urlencode 'match[]={job="checkout"}'
```

```json title=The_answer_for_a_Node.js_server,_shortened
{"status": "success", "data": [
  "http_server_request_duration_seconds_bucket",
  "http_server_request_duration_seconds_count",
  "http_server_request_duration_seconds_sum",
  "nodejs_eventloop_utilization_ratio",
  "v8js_memory_heap_used_bytes"
]}
```

Something is missing? Go to [If a metric does not appear](/docs/ingest#otlp-missing).

## What to ask first {#ask}

The metrics that an SDK sends by itself already show how fast a service answers, and how often it fails. Put these into Explore in the app:

```promql title=95_of_100_requests_are_faster_than_this,_by_route
histogram_quantile(0.95, sum by (le, http_route) (rate(http_server_request_duration_seconds_bucket{job="checkout"}[5m])))
```

```promql title=Errors_a_second_by_route
sum by (http_route) (rate(http_server_request_duration_seconds_count{job="checkout", http_response_status_code=~"5.."}[5m]))
```

**Python** sends this metric only with a fifth variable beside the four above: `OTEL_SEMCONV_STABILITY_OPT_IN=http`. Without it the metric has an older name, and both queries find nothing, also when requests fail.

Logs and traces are not in the app yet. Read them in Grafana or [over HTTP](/docs/query):

```logql title=The_log_lines_of_the_application
{service_name="checkout"}
```

```traceql title=Its_requests_that_failed
{ resource.service.name = "checkout" && status = error }
```

## The names in viz {#names}

viz stores metrics the way Prometheus does, so names change a little on the way in:

| In your code | In viz |
|---|---|
| Counter `shop.orders` | `shop_orders_total` |
| Gauge `shop.cart.size`, unit `By` | `shop_cart_size_bytes` |
| Up-down counter `shop.queue.length` | `shop_queue_length` |
| Gauge `shop.stock.used`, unit `1`, which is the unit of a share | `shop_stock_used_ratio` |
| Histogram `http.server.request.duration`, unit `s` | `http_server_request_duration_seconds_bucket`, `…_sum` and `…_count` |
| Attribute `payment.kind` | Label `payment_kind` |
| The service's name | Label `job` on metrics, `service_name` on logs, `resource.service.name` on traces |

[What metrics become](/docs/ingest#otlp-metrics) has the whole rule, and [what log records become](/docs/ingest#otlp-logs) the one for logs.

When several copies of a service run, set `service.instance.id` for each: without it they write the same series. The Node.js and Python SDKs above do it by themselves.
