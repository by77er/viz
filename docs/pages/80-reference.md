---
path: /docs/reference
title: Reference
description: Every route viz answers, by API, with the scope it needs; and the OpenAPI document that describes each in full.
order: 80
group: HTTP APIs
---

[/openapi.json](/openapi.json) describes every HTTP API below in OpenAPI 3.1, with request and response schemas. The lists here are generated from the services' own route tables.

## Ingest {#ingest}

{{block:ingest-paths}}

## Query {#query}

{{block:query-paths}}

Their parameters, and the paths under `/api/v1/label/` and `/api/v1/status/`, are on [Query](/docs/query).

## Control plane {#control}

{{block:control-routes}}

## Monitors and alerts {#monitors}

{{block:ruler-routes}}

## Agent API {#agent}

{{block:agent-routes}}

## MCP and OAuth {#mcp}

| Method | Path | What it is |
|---|---|---|
| POST | `/mcp` | The MCP endpoint ([MCP](/docs/mcp)) |
| GET | `/.well-known/oauth-protected-resource/mcp` | RFC 9728 metadata of the MCP endpoint |
| GET | `/.well-known/oauth-protected-resource` | The same document, for a client that looks at the root |
| GET | `/.well-known/oauth-authorization-server` | RFC 8414 metadata of the authorization server |
| POST | `/oauth/register` | Dynamic client registration (RFC 7591) |
| GET | `/oauth/authorize` | The authorization page |
| POST | `/oauth/token` | Codes and refresh tokens for tokens |
| POST | `/oauth/revoke` | Token revocation (RFC 7009) |

## The site {#site}

| Path | What it is |
|---|---|
| `/docs`, `/docs/…` | These pages; each also as Markdown at its address plus `.md` |
| `/index.md`, `/llms.txt`, `/robots.txt`, `/sitemap.xml` | [For agents and crawlers](/docs/agents) |
| `/openapi.json`, `/.well-known/api-catalog`, `/mcp/server-card`, `/docs/mcp/tools.json` | Machine-readable descriptions |
| `/healthz` | Each backend's health; no key |
