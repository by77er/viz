---
path: /docs/getting-started
title: Getting started
description: Get a key, send a first metric, query it, and connect an agent, in four steps.
order: 10
group: Start
---

## 1. Get an API key {#get-a-key}

Every request carries an API key, `viz_<keyId>_<secret>`. For this guide you need one with the scopes `write` and `read`.

- **Somebody in your organization already uses viz:** ask them for it.
- **You were given the first key of a new tenant,** which is a space of your organization's own: that key has the scope `admin`. Sign in to [the app](/) with it, open Settings, then Keys, and make a new key with `write` and `read`. It is shown once.
- **Neither:** you cannot sign up by yourself. Whoever runs this viz makes a tenant for you and gives you its first key. To look around without a key, open [the demo](https://demo.viz.bitcru.sh), a recording of a small shop.

[Keys and scopes](/docs/keys-and-scopes) explains each scope and how to make keys over the API.

Put the key into an environment variable. This line asks for it, shows nothing while you paste, and leaves it out of the shell's history:

```sh title=In_bash_or_zsh
printf 'Paste the key, then press Enter: '; read -rs VIZ_KEY; export VIZ_KEY; echo
```

The commands below give the key to `curl` as an argument. On a machine that others use too, they can see it in the list of processes while a command runs.

## 2. Send a metric {#send-a-metric}

This sends one gauge sample over OTLP/HTTP as JSON. The time must be within the last hour.

```sh title=Shell check=curl
curl -sS https://viz.bitcru.sh/v1/metrics \
  -H "Authorization: Bearer $VIZ_KEY" \
  -H "Content-Type: application/json" \
  -d '{"resourceMetrics":[{"resource":{"attributes":[{"key":"service.name","value":{"stringValue":"getting-started"}}]},"scopeMetrics":[{"metrics":[{"name":"demo_temperature","unit":"Cel","gauge":{"dataPoints":[{"asDouble":21.5,"timeUnixNano":"'"$(date +%s)"'000000000"}]}}]}]}]}'
```

viz answers `{}`: the sample is stored. Any other answer says what is wrong. A Prometheus server or an OpenTelemetry Collector sends the same way: [Send data](/docs/ingest) has their configuration.

## 3. Query it {#query-it}

viz answers the Prometheus HTTP API, so any Prometheus client, and Grafana's Prometheus data source, can read from it.

```sh title=Shell check=curl
curl -sS https://viz.bitcru.sh/api/v1/query \
  -H "Authorization: Bearer $VIZ_KEY" \
  --data-urlencode 'query=demo_temperature_celsius'
```

The answer has `"value":[1798076099,"21.5"]` in it, with the time of your query. If `result` is empty, the sample is more than five minutes old: send it again. To see it drawn, open [Explore](/explore) in the app and enter `demo_temperature_celsius`.

OTLP names become Prometheus names: the unit `Cel` adds the suffix `_celsius`, and the resource attribute `service.name` becomes the label `job`. [Query](/docs/query) has the full API and what is not supported.

## 4. Connect an agent {#connect-an-agent}

Add the MCP server to your client. With OAuth (the default in most clients), the client opens a page where you approve the connection with an admin key; [Approving a connection](/docs/mcp#approve) says what to check on it. With an API key instead, give the agent a key of its own, made with kind `agent` and only the scopes it needs.

```sh title=Claude_Code
claude mcp add --transport http viz https://viz.bitcru.sh/mcp
```

Then ask it something about your data: "What does viz have about checkout latency?" The agent finds metrics, traces and logs with `search_telemetry`, checks its query with `validate_query`, and runs it with `query`.

## What next {#next}

The first two need a key that may do more than this one. [Make one](/docs/keys-and-scopes#create) with the scopes `write`, `read`, `dashboards:apply`, `monitors:read` and `monitors:write`, and put it into `VIZ_KEY` as above: it is enough for all three.

- [Put the temperature on a dashboard](/docs/dashboards#create), with one command.
- [Have a monitor watch it](/docs/monitors#create), and [tell you](/docs/notifications) when it is too warm.
- Send what [your own application](/docs/from-an-application) measures, or what [your Prometheus or Collector](/docs/ingest) has.
