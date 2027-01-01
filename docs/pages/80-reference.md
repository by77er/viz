---
path: /docs/reference
title: Reference
description: Every route viz answers, by API, with the scope a key needs for it; and the OpenAPI document that describes each in full.
order: 80
group: HTTP APIs
---

[/openapi.json](/openapi.json) describes every route below in OpenAPI 3.1: its parameters, what it takes, and what it answers, errors included. A client can be generated from it. The tables here are made from that document.

Where a route has several scopes, any one of them is enough. `any` means that every key will do.

## Ingest {#ingest}

{{block:routes-ingest}}

A viz can be set up without traces or without logs. Every path for them then answers 404, those under Query too.

## Query {#query}

[Query](/docs/query) has the parameters of these paths.

### Metrics {#metrics}

{{block:routes-metrics}}

### Logs {#logs}

{{block:routes-logs}}

### Traces {#traces}

{{block:routes-traces}}

## Control plane {#control}

{{block:routes-control}}

## Monitors and alerts {#monitors}

{{block:routes-monitors}}

## Agent API {#agent}

{{block:routes-agent}}

A call of a tool or a prompt needs what that tool or prompt needs on MCP ([the tool catalog](/docs/mcp/tools)): these routes call the same code.

## MCP and its sign-in {#mcp}

{{block:routes-mcp}}

A client uses the others to get a token for `/mcp` ([how sign-in works](/docs/mcp#sign-in)). `/mcp` takes that token or an API key, and each tool checks its own scopes. `/.well-known/oauth-protected-resource`, without `/mcp` at its end, answers 404 and names the address that ends with it.

## The site {#site}

| Path | What it is |
|---|---|
| `/docs`, `/docs/…` | These pages; each also as Markdown at its address plus `.md` |
| `/index.md`, `/llms.txt`, `/robots.txt`, `/sitemap.xml` | [For agents and crawlers](/docs/agents) |
| `/openapi.json`, `/.well-known/api-catalog`, `/mcp/server-card`, `/docs/mcp/tools.json` | Machine-readable descriptions |
| `/healthz` | Whether each backend answers and has what it needs, and its release; no key. Not whether data is stored |
