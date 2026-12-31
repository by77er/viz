---
path: /docs/changelog
title: Changes and versions
description: How viz's APIs are versioned, what changed recently, and what is being added.
order: 90
group: Optional
---

## Versioning {#versioning}

The HTTP APIs are under `/api/v1/` and keep their meaning within `v1`: fields and routes are added, never changed or removed without a new version. The Prometheus-, Tempo- and Loki-compatible APIs follow those projects' own APIs. The MCP server's tool list can grow; a tool's arguments only gain optional ones. The `X-Viz-…` cost headers are diagnostics and may change.

## Recent changes {#recent}

- **December 2026.** Control API: `"kv": "pending"` comes after about three seconds when a change has not reached the other services yet, and viz goes on trying by itself, first after a second. A key's `expiresAt` and the end of a rotation's overlap hold to the second at every service. Old revisions are removed past 500 of a dashboard or 64 MiB of a tenant's dashboards, and the change is not refused any more. Deleted dashboards no longer count towards the limit of 2,000. Open proposals are limited for each proposer (100, 4 MiB) and tenant (1,000, 16 MiB), and closed ones are kept for 30 days, the last 1,000 or 16 MiB at most.
- **December 2026.** Sending data: a full ingest buffer is answered 503 with `Retry-After` (it was 429), and an unexpected error 503 (it was 500), because Prometheus throws away what is answered with 429, and OpenTelemetry's exporters what is answered with 500. 429 is left for the tenant's own rate for traces or logs.
- **December 2026.** Control API: while `agentsMayApply` is off, an agent's key applies no proposal, whoever wrote it. The names of keys and of dashboards' owners hold only characters that are shown (older names keep working). A request body nests at most 100 arrays and objects, and the `copy` operations of a patch add at most 1 MiB.
- **December 2026.** `GET /api/metrics/query` (TraceQL metrics at one time) answers one `value` for each series, as Tempo does and Grafana reads it, no longer a list of `samples`. TraceQL accepts `!= nil` for every intrinsic and for `resource.service.name`, and `nestedSetParent < 0` for root spans. `rootName` and `rootServiceName` of a trace whose root span has not arrived are empty strings, no longer nil.
- **December 2026.** Histograms and summaries sent as OTLP metrics are stored, as the Prometheus series `_bucket`, `_sum` and `_count`, so the default metrics of an OpenTelemetry SDK show request latency. Exponential histograms and delta temporality are refused, and the answer says what to change ([Send data](/docs/ingest#otlp-metrics)).
- **December 2026.** Two more limits for one ingest request: the labels read for the points of an OTLP metrics request, and what all of a request is stored as. A request over one of them is answered 413 with what to change; an ordinary one is far below both ([Reference](/docs/reference)).
- **December 2026.** Public documentation at `/docs`, every page also as Markdown; `/llms.txt`, `/index.md` for `/`, `/openapi.json` for every API, the RFC 9727 API catalog, an experimental MCP server card, and `Link` headers on every page.
- **December 2026.** Traces (OTLP, Tempo API) and logs (OTLP, Loki push and query API) in production. Retention changes take effect within minutes. Per-tenant byte rates for trace and log ingest.
- **November 2026.** The product moved to `viz.bitcru.sh`; `vis.bitcru.sh` keeps answering data paths and redirects everything else.
- **November 2026.** OAuth sign-in for MCP clients.

## Being added {#coming}

- A sign-in page, so approving an MCP client no longer needs an API call.
- Client ID Metadata Documents (CIMD) for MCP clients, beside dynamic registration.
- Native histograms, from OTLP's exponential histograms and from Prometheus, and exemplars.
