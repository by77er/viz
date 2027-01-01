---
path: /docs/mcp/tools
title: MCP tool catalog
description: Every tool the MCP server offers, as its tools/list gives it: title, description, scopes, annotations, arguments, input schema and an example.
order: 57
toc: 3
group: Connect an agent (MCP)
---

This page is generated from the server's own `tools/list` answer, for a credential that holds every scope the MCP surface honours. The same list, with each tool's scopes, is JSON at [/docs/mcp/tools.json](/docs/mcp/tools.json), for programs and tests to compare against. With an API key a client sees only the tools that the key may call; signed in with OAuth it sees all of them, also those you did not allow ([Scopes](/docs/mcp#scopes)). Over HTTP the same tools are `POST /api/v1/agent/tools/{name}` with the arguments as the body ([the JSON mirror](/docs/mcp#rest-mirror)).

{{block:tool-index}}

## What every tool returns {#results}

A tool's answer has two forms of the same result. The text (in `content`) is written for a model: compact, never longer than `max_tokens` × 4 characters, with what came from telemetry or from people fenced in ```` ```viz-data ```` blocks. The structured result (in `structuredContent`) is for programs: `tool`, `ok`, `truncated`, `cursor` (to continue a truncated result), `tokens`, `usage` (queries, series, points, upstream calls and milliseconds this call spent), `error` when it refused (`code`, `message`, `fix`, `status`), and the tool's own fields, with every string from telemetry or from people under `data`.

The examples below are checked against each tool's input schema by the documentation's tests; they are not run against a tenant.

## Tools {#tools}

{{block:tool-catalog}}
