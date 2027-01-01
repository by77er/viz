---
path: /docs/errors-and-limits
title: Errors, limits and retries
description: The shape of every error, each error code with its HTTP status, which failures to retry and how, and where each limit is documented.
order: 70
group: Operate
---

## The shape of an error {#shape}

Each API answers errors in the form its clients expect:

| API | Error body |
|---|---|
| Control plane, agent JSON API | `application/problem+json`: `{"type": "https://viz.bitcru.sh/problems/<code>", "title", "status", "code", "detail", "fix"}`. `fix` says what to change, and the address in `type` leads to the code's row below. A tool's refusal over the agent JSON API also has `error` and `text`, as MCP gives them |
| Monitors API | `{"error": {"code", "message"}}`. A monitor or a rule group that is not valid also has `problems`, each with what to change. `/api/v1/rules` and `/api/v1/alerts` answer as the Prometheus API does |
| Prometheus and Loki query APIs | `{"status": "error", "errorType", "error"}` (Loki's errors are plain text) |
| Tempo API | Plain text |
| Remote Write, Loki push | Plain text naming what was refused and how much was written |
| OTLP | A `google.rpc.Status` in the request's encoding; refused items are counted in `partial_success` of a 200 |
| MCP | A JSON-RPC error for a bad request; a tool's own refusal is a result with `isError: true` and `{code, message, fix}` |
| Gateway | 404 for a path that is not viz's, with a JSON list of the entry points. 403 with `errorType` `https_required` for an API request over plain `http://` |

## Retries {#retries}

| Status | Retry? |
|---|---|
| `400`, `404`, `405`, `409`, `410`, `413`, `415`, `422` | No: change the request. A 409 says what changed underneath (a stale revision, a name taken) |
| `401`, `403` | No: change the credential or its scopes |
| `428` | No: send the precondition it names (a base revision) |
| `429` | Yes, after `Retry-After`. Nothing was stored or changed |
| `500` | Once, then report the time of the call |
| `502`, `503`, `504` | Yes, with backoff, honouring `Retry-After` when present |

viz never acknowledges a write it then drops: a write that is not stored is answered with an error, and a retried write that was stored is not counted twice.

## Control plane codes {#control-codes}

The address that an error gives as its `type` leads to its code's row, here or under [MCP and agent API codes](#mcp-codes). Which scope a request needs is in the table of [Keys and scopes](/docs/keys-and-scopes#scopes).

{{block:errors-control}}

## Monitors API codes {#monitors-codes}

{{block:errors-monitors}}

## MCP and agent API codes {#mcp-codes}

The message of an error is `message` on MCP and `detail` in the agent JSON API.

{{block:errors-mcp}}

When the control plane refuses what a tool asked of it, the tool passes on its code, such as `stale-revision`: see [Control plane codes](#control-codes). The tools are listed in the [tool catalog](/docs/mcp/tools).

## Query codes {#query-codes}

{{block:errors-query}}

## Limits {#limits}

| Limits on | Where |
|---|---|
| One ingest request (size, series, labels, age of samples) | [Send data](/docs/ingest#limits) |
| The tenant (active series, ingest rates, query limits, retention) | [Settings](/docs/control#limits) |
| One MCP tool call | [MCP](/docs/mcp#limits) |
| OAuth (clients, grants, approvals, request rates) | [MCP sign-in](/docs/mcp#oauth-limits) |
| Dashboards, revisions, proposals and keys (how many, and how large) | [Settings](/docs/control#amounts) |
