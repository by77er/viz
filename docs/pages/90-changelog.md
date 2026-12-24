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

- **December 2026.** A page to approve an MCP client on: `/oauth/authorize`, opened in a browser, shows who is asking and where the answer goes, and takes the approval, on a phone as well. Any other client still gets plain text, and the API call still works. A request can be approved once: approving it again after its code was used is refused with `already-approved`. An application that connects again can have its earlier connection ended with the approval. [Approving a connection](/docs/mcp#approve)
- **December 2026.** Client ID Metadata Documents for MCP clients, beside dynamic registration: a client may name the `https` address where it publishes its description instead of registering itself.
- **December 2026.** Public documentation at `/docs`, every page also as Markdown; `/llms.txt`, `/index.md` for `/`, `/openapi.json` for every API, the RFC 9727 API catalog, an experimental MCP server card, and `Link` headers on every page.
- **December 2026.** Traces (OTLP, Tempo API) and logs (OTLP, Loki push and query API) in production. Retention changes take effect within minutes. Per-tenant byte rates for trace and log ingest.
- **November 2026.** The product moved to `viz.bitcru.sh`; `vis.bitcru.sh` keeps answering data paths and redirects everything else.
- **November 2026.** OAuth sign-in for MCP clients.

## Being added {#coming}

- OTLP histograms, Prometheus native histograms and exemplars.
