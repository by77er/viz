---
path: /docs/getting-started
title: Getting started
description: Get a key, send a first metric, query it, and connect an agent, in four steps.
order: 10
group: Start
---

## 1. Get an API key {#get-a-key}

Every request carries an API key of the form `viz_<keyId>_<secret>`: `keyId` is 16 and the secret 40 letters and digits. A key is shown once, when it is made; viz keeps only a hash of the secret.

In the app, open Settings, then API keys, and create a key. Making keys needs a key with the `admin` scope. For this guide, give the new key the `write` and `read` scopes. [Keys and scopes](/docs/keys-and-scopes) explains each scope and how to make keys over the API.

Keep the key in an environment variable rather than on a command line other people can see:

```sh title=Shell
read -rs VIZ_KEY   # paste the key, then press Enter
export VIZ_KEY
```

## 2. Send a metric {#send-a-metric}

This sends one gauge sample over OTLP/HTTP as JSON. The time must be within the last hour.

```sh title=Shell check=curl
curl -sS https://viz.bitcru.sh/v1/metrics \
  -H "Authorization: Bearer $VIZ_KEY" \
  -H "Content-Type: application/json" \
  -d '{"resourceMetrics":[{"resource":{"attributes":[{"key":"service.name","value":{"stringValue":"getting-started"}}]},"scopeMetrics":[{"metrics":[{"name":"demo_temperature","unit":"Cel","gauge":{"dataPoints":[{"asDouble":21.5,"timeUnixNano":"'"$(date +%s)"'000000000"}]}}]}]}]}'
```

viz answers `{}`: the sample is stored. Any other answer says what is wrong and what to change. A Prometheus server or an OpenTelemetry Collector sends the same way: [Send data](/docs/ingest) has their configuration.

## 3. Query it {#query-it}

viz answers the Prometheus HTTP API, so any Prometheus client, and Grafana's Prometheus data source, can read from it.

```sh title=Shell check=curl
curl -sS https://viz.bitcru.sh/api/v1/query \
  -H "Authorization: Bearer $VIZ_KEY" \
  --data-urlencode 'query=demo_temperature_celsius'
```

OTLP names become Prometheus names: the unit `Cel` adds the suffix `_celsius`, and the resource attribute `service.name` becomes the label `job`. [Query](/docs/query) has the full API and what is not supported.

## 4. Connect an agent {#connect-an-agent}

Add the MCP server to your client. With OAuth (the default in most clients), the client opens a page that tells you how to approve the connection; you approve it with an admin key, as [Sign-in](/docs/mcp#sign-in) explains. With an API key instead, give the agent a key of its own, made with kind `agent` and only the scopes it needs.

```sh title=Claude_Code
claude mcp add --transport http viz https://viz.bitcru.sh/mcp
```

Then ask it something about your data: "What does viz have about checkout latency?" The agent finds metrics with `search_telemetry`, checks its query with `validate_query`, and runs it with `query`.
