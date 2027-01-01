---
path: /docs/reference
title: Reference
description: Every route viz answers, by API, with the scope a key needs for it; and the OpenAPI document that describes each in full.
order: 80
group: HTTP APIs
---

[/openapi.json](/openapi.json) describes every HTTP API below in OpenAPI 3.1, with request and response schemas. The lists here are generated from the services' own route tables.

## Ingest {#ingest}

{{block:ingest-routes}}

## Query {#query}

{{block:query-paths}}

Their parameters, and the paths under `/api/v1/label/` and `/api/v1/status/`, are on [Query](/docs/query).

## Control plane {#control}

{{block:control-routes}}

## Monitors and alerts {#monitors}

{{block:ruler-routes}}

## Agent API {#agent}

{{block:agent-routes}}

A call of a tool or a prompt needs what that tool or prompt needs on MCP ([the tool catalog](/docs/mcp/tools)): these routes call the same code.

## MCP and OAuth {#mcp}

{{block:auth-routes}}

A client uses these to get a token ([how sign-in works](/docs/mcp#sign-in)). `/mcp` takes that token or an API key, and each tool checks its own scopes.

## The site {#site}

| Path | What it is |
|---|---|
| `/docs`, `/docs/…` | These pages; each also as Markdown at its address plus `.md` |
| `/index.md`, `/llms.txt`, `/robots.txt`, `/sitemap.xml` | [For agents and crawlers](/docs/agents) |
| `/openapi.json`, `/.well-known/api-catalog`, `/mcp/server-card`, `/docs/mcp/tools.json` | Machine-readable descriptions |
| `/healthz` | Whether each backend answers and has what it needs, and its release; no key. Not whether data is stored |
