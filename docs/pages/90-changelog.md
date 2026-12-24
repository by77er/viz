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

- **December 2026.** Data that viz cannot take for a moment is no longer lost on the way. A full ingest buffer is answered 503 and not 429, which Prometheus drops unless it is told to send again. An attribute nested too deeply, or text that is not UTF-8, no longer refuses the request it is in. A log record sent over OTLP keeps the name and version of its library and the name of its event. `/api/v1/push` takes Remote Write, as in Mimir and Cortex. [Send data](/docs/ingest) says under which names you find what you sent, and lists the limits of spans and log records.
- **December 2026.** Public documentation at `/docs`, every page also as Markdown; `/llms.txt`, `/index.md` for `/`, `/openapi.json` for every API, the RFC 9727 API catalog, an experimental MCP server card, and `Link` headers on every page.
- **December 2026.** Traces (OTLP, Tempo API) and logs (OTLP, Loki push and query API) in production. Retention changes take effect within minutes. Per-tenant byte rates for trace and log ingest.
- **November 2026.** The product moved to `viz.bitcru.sh`; `vis.bitcru.sh` keeps answering data paths and redirects everything else.
- **November 2026.** OAuth sign-in for MCP clients.

## Being added {#coming}

- A sign-in page, so approving an MCP client no longer needs an API call.
- Client ID Metadata Documents (CIMD) for MCP clients, beside dynamic registration.
- OTLP histograms, Prometheus native histograms and exemplars.
