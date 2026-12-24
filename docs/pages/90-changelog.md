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

- **December 2026.** Histograms and summaries sent as OTLP metrics are stored, as the Prometheus series `_bucket`, `_sum` and `_count`, so the default metrics of an OpenTelemetry SDK show request latency. Exponential histograms and delta temporality are refused, and the answer says what to change ([Send data](/docs/ingest#otlp-metrics)).
- **December 2026.** Public documentation at `/docs`, every page also as Markdown; `/llms.txt`, `/index.md` for `/`, `/openapi.json` for every API, the RFC 9727 API catalog, an experimental MCP server card, and `Link` headers on every page.
- **December 2026.** Traces (OTLP, Tempo API) and logs (OTLP, Loki push and query API) in production. Retention changes take effect within minutes. Per-tenant byte rates for trace and log ingest.
- **November 2026.** The product moved to `viz.bitcru.sh`; `vis.bitcru.sh` keeps answering data paths and redirects everything else.
- **November 2026.** OAuth sign-in for MCP clients.

## Being added {#coming}

- A sign-in page, so approving an MCP client no longer needs an API call.
- Client ID Metadata Documents (CIMD) for MCP clients, beside dynamic registration.
- Native histograms, from OTLP's exponential histograms and from Prometheus, and exemplars.
