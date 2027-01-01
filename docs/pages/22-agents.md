---
path: /docs/agents
title: How viz describes itself to agents
description: The files and headers an agent or crawler can use to find viz's MCP server, its APIs and these docs without reading the app.
order: 58
group: Connect an agent (MCP)
---

The app at `https://viz.bitcru.sh/` is a single-page application, which an agent that does not run scripts cannot read. Everything it needs is also available as plain files and headers.

## Markdown {#markdown}

Every documentation page is also Markdown at its own address plus `.md`: [/docs/mcp.md](/docs/mcp.md) is this site's MCP page. A request for a page, or for `/`, whose `Accept` header prefers `text/markdown` to `text/html` gets the Markdown at the same address, with `Vary: Accept`. `/` answers with [/index.md](/index.md): what viz is, the MCP URL, and where every API is.

```sh title=Shell check=curl
curl -s https://viz.bitcru.sh/ -H "Accept: text/markdown"
```

## Files {#files}

| Path | Type | What it is |
|---|---|---|
| [/llms.txt](/llms.txt) | `text/markdown` | The index of these docs as Markdown links, MCP first ([llmstxt.org](https://llmstxt.org/)) |
| [/index.md](/index.md) | `text/markdown` | `/` for an agent |
| [/openapi.json](/openapi.json) | `application/json` | OpenAPI 3.1 for every HTTP API, including the control plane's own document (also at `/api/v1/control/openapi.json`) and the monitors' |
| [/docs/mcp/tools.json](/docs/mcp/tools.json) | `application/json` | The MCP server's `tools/list`, resources and prompts, with each tool's scopes |
| [/schema/dashboard/v1.json](/schema/dashboard/v1.json) | `application/schema+json` | The JSON Schema of a dashboard. A part of it, such as a panel, has an address of its own: `get_schema` names it in `$id` |
| [/.well-known/api-catalog](/.well-known/api-catalog) | `application/linkset+json` | RFC 9727: each API with its description and its documentation |
| [/mcp/server-card](/mcp/server-card) | `application/mcp-server-card+json` | The MCP server card (SEP-2127). Experimental: its format may still change, and few clients read it yet |
| `/.well-known/oauth-protected-resource/mcp` | `application/json` | RFC 9728 metadata of the MCP endpoint |
| `/.well-known/oauth-authorization-server` | `application/json` | RFC 8414 metadata of the authorization server |
| [/robots.txt](/robots.txt) | `text/plain` | Crawling rules, and the content signals |
| [/sitemap.xml](/sitemap.xml) | `application/xml` | Every documentation page |

The machine-readable files are served with `Access-Control-Allow-Origin: *`, so a page in a browser can read them too. A path that is not one of viz's answers 404 with a JSON list of the entry points.

## Signing in {#sign-in}

An MCP client that connects with OAuth opens `/oauth/authorize` in the person's browser, and a person approves there ([Approving a connection](/docs/mcp#approve)). A client that fetches that address itself, and does not name `text/html` in its `Accept` header, gets the same facts as plain text: who is asking, where the answer goes, what for, and how a person approves from a terminal. An agent cannot approve, not even with an API key of its own: it takes a person's key with the `admin` scope. Give the person the address to open, and never ask for their key.

## Headers {#headers}

Every page of the app and of these docs carries a `Link` header:

```http title=Link_header
Link: </llms.txt>; rel="describedby"; type="text/markdown", </docs/mcp>; rel="service-doc"; type="text/html", </openapi.json>; rel="service-desc"; type="application/json", </.well-known/api-catalog>; rel="api-catalog"
```

The documentation pages, and `/`, add `rel="alternate"; type="text/markdown"` with their Markdown, and the Markdown names its page with `rel="canonical"`. The HTML of every page carries the same links as `<link>` elements; the app's page also says, without script, where the docs and the MCP server are.

## Crawling {#crawling}

[/robots.txt](/robots.txt) lets crawlers read the docs and the files above and keeps them out of the API and the app's own pages. MCP clients do not read it. Its `Content-Signal` line says that the content may be used for search and to answer questions, and not for training.
