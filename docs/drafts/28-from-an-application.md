---
path: /docs/from-an-application
title: From an application
description: Send an application's metrics, logs and traces with its OpenTelemetry SDK and four environment variables, and find them again in viz.
order: 28
group: Send data
---

An application that has an OpenTelemetry SDK needs no code for viz. Set these four variables where it starts, with a key that has the `write` scope:

```sh title=Shell
export OTEL_EXPORTER_OTLP_ENDPOINT=https://viz.bitcru.sh
export OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf
export OTEL_EXPORTER_OTLP_HEADERS="Authorization=Bearer%20$VIZ_KEY"
export OTEL_SERVICE_NAME=checkout
```

- **Endpoint:** the address alone. The SDK adds `/v1/metrics`, `/v1/logs` and `/v1/traces` itself.
- **Protocol:** viz takes OpenTelemetry over HTTP, not over gRPC. Some SDKs, Python's among them, use gRPC unless told otherwise. Their error then reads like a bad key: `PERMISSION_DENIED`, `status: 403`.
- **Headers:** `%20` stands for the space after `Bearer`, which this variable cannot hold as it is.
- **Service name:** what you find the application by in viz.

SDKs of other languages [read the same variables](https://opentelemetry.io/docs/languages/sdk-configuration/otlp-exporter/). Below are two that we ran.

## If it has no SDK yet {#start}

OpenTelemetry can watch a program from outside: its web server, its calls to other services, its database. Set the variables above, then start the program like this.

### Python {#python}

```sh title=Python
pip install opentelemetry-distro opentelemetry-exporter-otlp
opentelemetry-bootstrap -a install
opentelemetry-instrument python app.py
```

### Node.js {#node}

```sh title=Node.js
npm install @opentelemetry/api @opentelemetry/auto-instrumentations-node
node --require @opentelemetry/auto-instrumentations-node/register app.js
```

## See what arrived {#look}

An SDK sends metrics once a minute, and logs and traces within seconds. This lists the metrics that came. It needs a key with `read`:

```sh title=Which_metrics_has_checkout_sent? check=curl
curl -sS -G https://viz.bitcru.sh/api/v1/label/__name__/values \
  -H "Authorization: Bearer $VIZ_KEY" \
  --data-urlencode 'match[]={job="checkout"}'
```

```json title=Answer
{"status":"success","data":["http_server_active_requests","shop_orders_total"]}
```

To look at them, use these queries. The first works in [Explore](/explore) too, the others [in Grafana](/docs/query#grafana) and over HTTP:

| You want | Query |
|---|---|
| Orders a second | `sum(rate(shop_orders_total{job="checkout"}[5m]))` |
| The application's log lines | `{service_name="checkout"}` |
| Its requests that failed | `{ resource.service.name = "checkout" && status = error }` |
| How long its requests take: 95 of 100 are faster than this | `{ resource.service.name = "checkout" && kind = server } \| quantile_over_time(duration, .95)` |

## The names in viz {#names}

viz stores metrics the way Prometheus does, so names change a little on the way in:

| In your code | In viz |
|---|---|
| Counter `shop.orders` | `shop_orders_total` |
| Gauge `shop.cart.size`, unit `By` | `shop_cart_size_bytes` |
| Up-down counter `shop.queue.length`, unit `1` | `shop_queue_length_ratio` |
| Attribute `payment.kind` | Label `payment_kind` |
| Service name | Label `job` on metrics, `service_name` on logs, `resource.service.name` on traces |

[Send data](/docs/ingest#otlp) has the rules, and what a Collector needs.

## What does not arrive yet {#histograms}

Histograms are not stored yet. SDKs measure how long requests take as a histogram, so that metric is missing. Traces have the same times: the last query above reads them.
