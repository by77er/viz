---
path: /docs
title: What viz is
description: viz keeps your metrics, logs and traces, shows them in dashboards, and tells you when something is wrong.
order: 0
group: Start
---

You send data with what you already run: an OpenTelemetry SDK or Collector, Prometheus, Grafana Alloy or Promtail. You read it in the app, in Grafana, over HTTP, or by asking an AI agent.

## Where to begin {#start}

### With your first metric {#first-metric}

New here? [Send your first metric](/docs/getting-started). You need a terminal and a browser. You send one number, see it on a chart, and then put it on a dashboard and have a monitor watch it.

### With what you already run {#already-run}

An application with an OpenTelemetry SDK needs [four environment variables](/docs/from-an-application) and no new code. Prometheus, a Collector, Alloy and Promtail need [a few lines of configuration](/docs/ingest).

### With an AI agent {#connect-an-agent}

Give your agent this address: `https://viz.bitcru.sh/mcp`. It finds the rest by itself, and opens a page that says how to let it in. In Claude Code:

```sh title=Claude_Code
claude mcp add --transport http viz https://viz.bitcru.sh/mcp
```

[Connect an agent](/docs/mcp) covers other clients, and what an agent may and may not do.

## How it fits together {#map}

| You run | viz | You use |
|---|---|---|
| OpenTelemetry SDKs and Collectors, Prometheus, Grafana Alloy, Promtail | keeps your metrics, logs and traces for 30 days, unless you set another time | the app, Grafana, any Prometheus, Loki or Tempo client, an AI agent |
| monitors: a query and a condition | checks them every minute, unless you set another interval | Slack or your own webhook, which hears when one fires and when it is over |

## Where things are {#where-things-are}

| You want to | Read |
|---|---|
| Know what the words mean: tenant, series, stream, revision | [Concepts](/docs/concepts) |
| Send metrics, logs or traces | [From an application](/docs/from-an-application), [Send data](/docs/ingest) |
| Read them, also in Grafana | [Query](/docs/query) |
| Make a dashboard | [Dashboards](/docs/dashboards) |
| Be told when something is wrong | [Monitors](/docs/monitors), [Notifications](/docs/notifications) |
| Let an AI agent work with your data | [Connect an agent](/docs/mcp), [its tools](/docs/mcp/tools) |
| Give somebody a key, or take one back | [Keys and scopes](/docs/keys-and-scopes) |
| Set how long data is kept, or see who changed what | [Settings and audit](/docs/control) |
| Find out what an error means | [Troubleshooting](/docs/troubleshooting) |
| Look up a route | [Reference](/docs/reference), [/openapi.json](/openapi.json) |

## The tenant {#the-tenant}

Everything you store lives in your **tenant**: a space of your organisation's own, with its data, keys, dashboards and settings. A key belongs to one tenant, and the key alone decides whose data a request reads or writes. You never name the tenant. If a tool sends a tenant header, such as Loki's `X-Scope-OrgID`, viz ignores it.

## For agents reading this {#for-agents}

[/llms.txt](/llms.txt) is the index of these pages, and has what you need to make a first call. Every page is also Markdown at its address plus `.md` (this one is [/docs.md](/docs.md)). [How viz describes itself](/docs/agents) lists every file made for programs.
