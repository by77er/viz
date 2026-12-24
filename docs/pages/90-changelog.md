---
path: /docs/changelog
title: Changes and versions
description: How viz's APIs are versioned, what changed recently, and what is being added.
order: 90
group: Optional
---

## Versioning {#versioning}

The HTTP APIs are under `/api/v1/` and keep their meaning within `v1`: fields and routes are added, never changed or removed without a new version. The Prometheus-, Tempo- and Loki-compatible APIs follow those projects' own APIs. The MCP server's tool list can grow; a tool's arguments only gain optional ones, and the wording of its answers can change at any time. The `X-Viz-…` cost headers are diagnostics and may change.

## Recent changes {#recent}

- **December 2026.** Agents read traces and logs: `query`, `validate_query` and `search_telemetry` take TraceQL and LogQL, and the new tool `get_trace` reads one trace. `/api/v1/plan` says what a TraceQL or LogQL query would read. The tool `annotate`, which could only refuse, is gone.
- **December 2026.** An MCP tool answers with text alone. A program that reads `structuredContent` asks for it with `"_meta": {"sh.bitcru.viz/structured": true}`, or calls the JSON mirror, whose answers are unchanged.
- **December 2026.** `validate_query` gives the query engine's own verdict on a PromQL expression, and warns of every aggregation that takes the buckets from `histogram_quantile`.
- **December 2026.** Client ID Metadata Documents for MCP clients, beside dynamic registration.
- **December 2026.** Public documentation at `/docs`, every page also as Markdown; `/llms.txt`, `/index.md` for `/`, `/openapi.json` for every API, the RFC 9727 API catalog, an experimental MCP server card, and `Link` headers on every page.
- **December 2026.** Traces (OTLP, Tempo API) and logs (OTLP, Loki push and query API) in production. Retention changes take effect within minutes. Per-tenant byte rates for trace and log ingest.
- **November 2026.** The product moved to `viz.bitcru.sh`; `vis.bitcru.sh` keeps answering data paths and redirects everything else.
- **November 2026.** OAuth sign-in for MCP clients.

## Being added {#coming}

- A sign-in page, so approving an MCP client no longer needs an API call.
- OTLP histograms, Prometheus native histograms and exemplars.
