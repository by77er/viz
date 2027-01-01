---
path: /docs/errors-and-limits
title: Error codes and limits
description: Which failures to send again, what each error code means and what to do about it, what an error looks like, and where each limit stands.
order: 70
group: When something is wrong
---

Did a message bring you here? The usual ones are in [Troubleshooting](/docs/troubleshooting), in their own words. This page has every code.

## Send it again? {#retries}

| Status | The same request again? |
|---|---|
| `429` | Yes, when the time in `Retry-After` is over |
| `502`, `503`, `504` | Yes. Wait as long as `Retry-After` says. Without it, wait a few seconds, and longer each time |
| `500` | Once. If it fails again, the fault is viz's and not yours: tell whoever runs this viz, with the time and the address |
| `401`, `403` | No. Use another key, or one with the scope that the answer names |
| `409`, `428` | No. Read it again first: somebody changed it, the name is taken, or you did not say which revision you read |
| `400`, `404`, `405`, `410`, `413`, `415`, `422` | No. Change what the answer names |

A change that was refused changed nothing. What you send as metrics, logs and traces you can always send again: viz does not count twice what it has already.

## Dashboards, keys, settings and sign-in {#control-codes}

{{block:errors-control}}

## Monitors {#monitors-codes}

{{block:errors-monitors}}

## Agents {#mcp-codes}

{{block:errors-mcp}}

A tool can also pass on a code of the [first table](#control-codes), such as `stale-revision`. [The tools](/docs/mcp/tools) are on a page of their own.

## Queries {#query-codes}

{{block:errors-query}}

The text beside it says what is wrong. [Troubleshooting](/docs/troubleshooting#queries) has the usual ones in their own words.

## What an error looks like {#shape}

| Address | The error |
|---|---|
| `/api/v1/control/…`, `/api/v1/agent/…` | JSON (`application/problem+json`) with `code`, `detail`, which says what is wrong, and `fix`, which says what to change. `type` is an address that leads to the row of the code on this page |
| `/api/v1/monitors/…` | JSON: `{"error": {"code", "message"}}`. For a monitor that is not valid, `problems` lists each thing to change |
| `/api/v1/query` and the rest of the Prometheus API | JSON: `{"status": "error", "errorType", "error"}` |
| `/loki/…`, `/api/search…`, `/api/traces/…`, `/api/v1/write` | Plain text |
| `/v1/metrics`, `/v1/logs`, `/v1/traces` | `{"code", "message"}`, as JSON or as protobuf, like the request. If viz took a part, the status is 200, and `partialSuccess` counts what it did not take |
| `/mcp` | A JSON-RPC error. When a tool refuses, a result with `isError: true` and `code`, `message` and `fix` in its text |
| Any other | 404 as JSON, with a list of viz's addresses. 403 `https_required` for `http://` |

## Where the limits are {#limits}

| A limit on | Is in |
|---|---|
| One request that sends data | [Send data](/docs/ingest#limits) |
| Your tenant: its series, its logs and traces a second, how long it keeps them | [Settings](/docs/control#limits) |
| The number and size of dashboards, proposals and keys | [Settings](/docs/control#amounts) |
| One call of an agent's tool | [MCP](/docs/mcp#limits) |
| Applications that sign in | [MCP](/docs/mcp#oauth-limits) |
