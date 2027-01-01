---
path: /docs/troubleshooting
title: Troubleshooting
description: What an error message of viz means, whether data is lost, and what to do.
order: 68
group: When something is wrong
---

Search this page (Ctrl+F, on a Mac ⌘F) for the words that you see. The messages stand here as viz writes them, without the numbers and names that are yours.

## Every request {#requests}

### `invalid API key`, `missing API key` {#invalid-key}

Status 401. The key has a typing error, or it was deleted, disabled, or has ended. Settings and agents say it in more words: `The API key is missing, malformed, unknown, disabled or expired`. A change to a key takes up to a minute to arrive everywhere, so try a new key again after that.

This shows which key you are using, and what it may do. It works with any key:

```sh title=Which_key_is_this? check=curl
curl -sS https://viz.bitcru.sh/api/v1/control/whoami -H "Authorization: Bearer $VIZ_KEY"
```

### `API key lacks the write scope` {#missing-scope}

Status 403. The key is good, but it may not do this. The message names the scope that is missing; settings and dashboards say `This needs one of the scopes: …`. The scopes of a key cannot be changed: [make a new one](/docs/keys-and-scopes#create) with the scope it names. `admin` alone is not enough to send, to query, or to change monitors.

### `not found`, with a list of `entrypoints` {#wrong-address}

Status 404. viz has nothing at this address. Two usual reasons:

- A program that sends OpenTelemetry has the whole path. Give it `https://viz.bitcru.sh` alone: it adds `/v1/metrics` by itself.
- There is a slash at the end, or the sender adds a path that the address already has.

### `viz is served over https only` {#https}

Status 403. The address began with `http://`. If the request had a key in it, the key crossed the network unencrypted: replace it.

## Data that you send {#sending}

### `older than the accept window`, `too far in the future` {#accept-window}

Status 400, which Prometheus logs as `server returned HTTP status 400`. For OpenTelemetry 200, with a count of what was refused. viz takes a sample that is up to {{duration:limits.ingest.acceptBackMs}} old, and a log record or a span up to {{duration:limits.ingest.logAcceptBackMs}}. Older ones are refused, usually after an outage in which the sender kept them longer than that. The refused samples are lost, and the rest of the request is stored. You need not do anything.

If it happens all the time, or the message says `too far in the future`, the sender's clock is wrong.

### `active series limit reached` {#active-series}

Status 400, which Prometheus logs as `server returned HTTP status 400`. For OpenTelemetry 200, with a count of what was refused. Your tenant has as many series as it may. Those that exist go on; new ones are refused. Mostly one label has too many values, such as a user's id or a whole address. This counts the series of each metric and the values of each label, and needs a key with `read`:

```sh title=Where_do_the_series_come_from? check=curl
curl -sS https://viz.bitcru.sh/api/v1/status/tsdb -H "Authorization: Bearer $VIZ_KEY"
```

Leave that label out where you send from. Or [raise the limit](/docs/control#limits).

### `stream without labels`, `log line over 256 KiB` {#log-lines}

Status 400, after a push in Loki's format. These lines are refused, and sending them again does not help. The message counts them, and says how many others were stored. Give each stream at least one label, such as `service_name`.

### `delta temporality`, `exponential histogram` {#delta}

Status 200, with a count of what was refused: this is in the answer to an OpenTelemetry request, and not every sender shows it. viz stores cumulative metrics and histograms with explicit buckets. The message says which setting of the SDK or the Collector to change. [If a metric does not appear](/docs/ingest#otlp-missing) has both.

### `exceeds the limit of … bytes`, `in one request` {#too-large}

Status 413. The request is too big, and nothing of it is stored. Have the sender make smaller batches: [the limits](/docs/ingest#limits), [a Collector's setting](/docs/ingest#otlp-batches).

### `Remote Write 2.0 is not supported`, `unsupported content encoding` {#encoding}

Status 415. Leave Prometheus on Remote Write 1.0, which is its default. An OpenTelemetry sender may compress with gzip or not at all: with a Collector, take out `compression: zstd`.

### `PERMISSION_DENIED`, from a program with an SDK {#grpc}

The key may be good. The program sends OpenTelemetry over gRPC, which viz does not take. Set this where it starts:

```sh title=Send_over_HTTP
export OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf
```

### `trace ingest rate limit reached`, `log ingest rate limit reached` {#rate}

Status 429. Your tenant sends more bytes of traces or of logs in a second than [its settings](/docs/control#limits) allow. Nothing of the request is stored. Senders try again by themselves, so a short peak is no loss. If it lasts, send less or raise the limit.

### `retry the whole request` {#try-again}

Status 503. viz cannot take data at this moment. Every sender in [Send data](/docs/ingest#retries) tries again by itself, and nothing is counted twice. `a new stream is being registered` comes once, when your tenant sends something for the first time.

### No error, and a metric is not there {#metric-missing}

It may have another name: a dot becomes an underscore, and the unit is added at the end. This lists the names of your metrics, and needs a key with `read`:

```sh title=Which_metrics_are_there? check=curl
curl -sS https://viz.bitcru.sh/api/v1/label/__name__/values -H "Authorization: Bearer $VIZ_KEY"
```

An OpenTelemetry request is answered with 200 even if a part of it was refused. The answer says so, and not every sender shows it: [If a metric does not appear](/docs/ingest#otlp-missing).

### No error, and logs or traces are not there {#logs-missing}

- **The app does not show them yet.** Read them in Grafana or [over HTTP](/docs/query).
- **The time.** A query without `start` looks at the last hour only.
- **The name.** A service is `service_name` in logs and `resource.service.name` in traces. Logs whose sender gave no name are in `{service_name="unknown_service"}`.
- **They were refused.** An OpenTelemetry request is answered with 200 even then: look in the sender's log. A log record or a span that is over {{duration:limits.ingest.logAcceptBackMs}} old is refused.

## Queries {#queries}

### The answer is empty {#empty}

- **It asks for one moment of a metric.** Then it finds only what arrived in the five minutes before. Ask for a range of time, as Explore in the app does.
- **It asks for logs or traces, and has no `start`.** Then it looks at the last hour only.
- **The name or a label is another one.** A service is `job` in metrics, `service_name` in logs and `resource.service.name` in traces.
- **It was not stored:** see [Data that you send](#sending).

### `query exceeded limit max_…`, `query timed out` {#query-limit}

Status 422, or 503 when the time ran out. The query would read too much, and viz does not answer with a part of it. Ask for a shorter time, fewer series, or a longer step. `timed out` can pass by itself: try it once more.

### `exceeded maximum resolution of 11000 points per timeseries` {#resolution}

Status 400. The range divided by the step is over 11,000. Take a longer step or a shorter range.

### `maximum of series … reached for a single query` {#log-series}

Status 422, for a chart of log lines. It makes a series of nearly every line. Put `sum by (…)` directly around the count: [Charts of log lines](/docs/query#log-charts).

### `pipeline error: 'JSONParserErr'` {#parser-error}

Status 422. At least one of the lines is not JSON, and viz does not leave it out silently. Add `| __error__=""` after the parser to leave such lines out. The same goes for `LogfmtParserErr` and the others.

### `parse error` {#parse-error}

Status 400. The query has a typing error. `1:16` is line 1, character 16.

### A function of PromQL is refused {#unsupported}

Status 422, with the function's name. viz does not have it: [what is not supported](/docs/query#unsupported).

## Agents {#agents}

### `Tool … not found` {#tool}

The agent's API key lacks a scope that the tool needs. [The tool catalog](/docs/mcp/tools) has the scopes of each tool. Make a new key with them.

### `insufficient_scope` {#insufficient-scope}

Status 403. The connection was approved without this. Connect again from the agent, and leave the scope ticked on viz's page.

### `This application may read metrics only` {#approval-needed}

The agent asked for traces or logs. Somebody approved it when viz's page still said "read your metrics". Connect it again from the agent and approve it: the page now names all three. [More on this](/docs/mcp#connected-before).

### The browser shows an error after Approve {#approve-error}

The approval worked. The agent runs on another computer, and the browser cannot reach it: [what to do](/docs/mcp#approve-remote).

### `Requests from this browser origin are not accepted` {#origin}

Status 403, `origin-not-allowed`. The agent runs inside a web page of another site. Use one that runs on a server or as a program of its own.

## Alerts {#alerts}

### `DeadMansSwitch` is firing {#dead-mans-switch}

It always does, and that is right. viz makes this alert itself, so that another service can warn you when it stops: [Be warned when viz falls silent](/docs/notifications#dead-mans-switch).

### A monitor fired, and nobody was told {#not-told}

Without a receiver viz tells nobody: [set one](/docs/notifications). If you have one, ask for the monitor with `GET /api/v1/monitors/{id}`. `notifies` names who is told. `lastFailure` says what went wrong at the last try, and when viz tries again: [When a receiver does not answer](/docs/notifications#delivery).

### A monitor says `error`, `no_data` or `unknown` {#monitor-state}

It could not judge its query: [what each state means](/docs/monitors#states).

## viz itself {#viz}

### `500`, or no answer at all {#viz-error}

This is not your fault. Try once more. If it goes on, see which part of viz has trouble. It takes no key:

```sh title=Is_viz_well? check=curl
curl -sS https://viz.bitcru.sh/healthz
```

Then tell whoever runs this viz the time and the address of your request.

[Error codes and limits](/docs/errors-and-limits) has every code, and says which requests to send again.
