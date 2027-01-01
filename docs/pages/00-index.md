---
path: /docs
title: viz documentation
description: What viz is, how to send it data, query it, and connect an agent to it over MCP.
order: 0
group: Start
---

viz keeps your metrics, logs and traces, and tells you when something is wrong. You send data with what you already run: an OpenTelemetry SDK or Collector, Prometheus or Grafana Alloy. You read all of it in Grafana or over HTTP. viz's own app, and an AI agent that you connect, work with the metrics: in dashboards, monitors and queries. New here? [Send your first metric](/docs/getting-started).

Everything a person does in the app, a program can do over HTTP. Over the Model Context Protocol (MCP) an agent queries metrics, reads dashboards and monitors, and proposes changes to dashboards or, where the tenant allows it, makes them.

## Connect an agent {#connect-an-agent}

The MCP server is at `https://viz.bitcru.sh/mcp`: Streamable HTTP, stateless, no sessions. An MCP client that supports OAuth finds everything it needs from that address alone. A client that does not can send an API key as `Authorization: Bearer <key>`.

```sh title=Claude_Code
claude mcp add --transport http viz https://viz.bitcru.sh/mcp
```

[Connect an agent over MCP](/docs/mcp) has the setup for each client, how sign-in works, the scopes, and the safety model. [The tool catalog](/docs/mcp/tools) lists every tool with its input schema.

## Where things are {#where-things-are}

| You want to | Read | Endpoint |
|---|---|---|
| Send metrics, traces or logs | [Send data](/docs/ingest) | `POST /api/v1/write`, `/api/v1/push`, `/v1/metrics`, `/v1/traces`, `/v1/logs`, `/loki/api/v1/push` |
| Query with PromQL, TraceQL or LogQL | [Query](/docs/query) | `/api/v1/query`, `/api/v1/query_range`, Tempo and Loki paths |
| Manage dashboards and monitors | [Dashboards and monitors](/docs/dashboards-and-monitors) | `/api/v1/control/dashboards`, `/api/v1/monitors` |
| Manage API keys and their scopes | [Keys and scopes](/docs/keys-and-scopes) | `/api/v1/control/keys` |
| Change settings, read the audit log | [Settings and audit](/docs/control) | `/api/v1/control/…` |
| Use the agent tools without MCP | [The JSON mirror](/docs/mcp#rest-mirror) | `/api/v1/agent` |
| Handle an error | [Errors, limits and retries](/docs/errors-and-limits) | |
| See every route | [Reference](/docs/reference) | `/openapi.json` |

## For agents reading this {#for-agents}

Every page here is also Markdown at the same address plus `.md` (this one is [/docs.md](/docs.md)), and any page asked for with `Accept: text/markdown` answers in Markdown. [/llms.txt](/llms.txt) is the index of the Markdown pages. [How viz describes itself to agents](/docs/agents) lists every machine-readable file.

## The tenant {#the-tenant}

Everything you store lives in your **tenant**: a space of your organization's own, with its data, keys, dashboards and settings. A key belongs to one tenant, and the key alone decides whose data a request reads or writes. You never name the tenant. If a tool sends a tenant header, such as Loki's `X-Scope-OrgID`, viz ignores it.
