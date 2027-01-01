---
path: /docs/monitors
title: Monitors
description: Have viz watch a query and tell you when something is wrong; try a monitor on past data first, and acknowledge or silence what fires.
order: 52
group: Dashboards and alerts
---

A monitor is a query and a condition. viz checks it every minute. While the condition holds, the monitor fires: the app shows it, and viz sends word to [whoever you chose](/docs/notifications). In the app you see what fires, acknowledge it and silence it. To make or change a monitor, use the API: the app cannot do that yet.

## Make one {#create}

This one watches the temperature from [Getting started](/docs/getting-started). It needs a key with `monitors:write`; `admin` is not enough. [Make a key](/docs/keys-and-scopes#create) that has it.

```sh title=Make_a_monitor check=curl
curl -sS https://viz.bitcru.sh/api/v1/monitors \
  -H "Authorization: Bearer $VIZ_KEY" \
  -H "Content-Type: application/json" \
  -d '{"name": "Room too warm",
    "query": "demo_temperature_celsius",
    "condition": {"op": ">", "threshold": 20, "unit": "celsius"},
    "message": "It is {{ $value }} degrees. Open a window."}'
```

viz answers with the monitor's `id`, which begins with `mon_`. Send the sample of 21.5 again, and within a minute the monitor fires: see it under [Monitors](/monitors) in the app. Five minutes after the last sample it is over by itself, because there is no temperature to judge any more.

A query that returns several series has an alert for each series that breaks the condition. So `sum by (job) (…)` watches every service with one monitor.

### When a service is slow {#slow}

This one fires when 5 of 100 requests to `checkout` have taken longer than half a second for five minutes. It reads a metric that [an OpenTelemetry SDK sends by itself](/docs/from-an-application#ask); in Python [one more variable](/docs/from-an-application#start) has to be set for that. The metric is in seconds, so the threshold is too. It needs `monitors:write`; `admin` is not enough:

```sh title=Say_when_checkout_is_slow check=curl
curl -sS https://viz.bitcru.sh/api/v1/monitors \
  -H "Authorization: Bearer $VIZ_KEY" \
  -H "Content-Type: application/json" \
  -d '{"name": "Checkout is slow",
    "query": "histogram_quantile(0.95, sum by (le) (rate(http_server_request_duration_seconds_bucket{job=\"checkout\"}[5m])))",
    "condition": {"op": ">", "threshold": 0.5, "unit": "seconds"},
    "for": "5m",
    "message": "5 of 100 requests take longer than {{ $value | humanizeDuration }}."}'
```

With `sum by (le, http_route)` in the query, each route has an alert of its own.

### What else it can have {#fields}

| Field | What it does | Left out |
|---|---|---|
| `for` | How long the condition must hold before the monitor fires, such as `5m`. Until then it is pending | It fires at once |
| `keepFiringFor` | How long it goes on firing when the condition no longer holds, so that a value close to the threshold does not send message after message | It is over at once |
| `interval` | How often viz checks it, `10s` at the least | `1m` |
| `message` | What the notification says. `{{ $value }}` is the value, and `{{ $labels.job }}` the label `job` | |
| `runbookUrl` | The page that says what to do. It is in the notification | |
| `labels` | Labels for its alerts, such as `{"severity": "page"}`. Receivers are chosen by them | |
| `notify` | Who is told: the name of a receiver | Whoever the routes choose |
| `noData` | What happens when the query returns nothing: `ok` ends the alert, `alerting` fires after `noDataFor`, `keep` leaves everything as it was | `ok` |

To see what a write would do, add `"dryRun": true` to its body, or `?dryRun=true` to its address, also of a `DELETE`. Any value but `true` and `false` is refused, and so is another spelling of the name.

## Try it on the past first {#backtest}

A backtest runs a monitor over data you already have and says when it would have fired. Nothing is saved and nobody is told. It needs a key with `monitors:read`; `admin` is not enough.

```sh title=When_would_it_have_fired_in_the_last_hour? check=curl
curl -sS https://viz.bitcru.sh/api/v1/monitors/backtest \
  -H "Authorization: Bearer $VIZ_KEY" \
  -H "Content-Type: application/json" \
  -d '{"monitor": {"name": "Room too warm", "query": "demo_temperature_celsius", "condition": {"op": ">", "threshold": 20}},
    "fromMs": '"$(( $(date +%s) - 3600 ))"'000, "toMs": '"$(date +%s)"'000, "step": "1m"}'
```

```json title=A_part_of_the_answer
{
  "intervals": [{
    "state": "firing",
    "labels": {"alertname": "Room too warm", "job": "getting-started"},
    "startMs": 1798801110000,
    "endMs": 1798801410000,
    "open": false
  }],
  "summary": {"firingCount": 1, "firingMs": 300000, "firingAtEnd": false}
}
```

It would have fired once, for five minutes. Times here are in milliseconds. `resolution.note` says how exact the answer is: with a `step` of one minute, a breach shorter than a minute can be missed.

`POST /api/v1/monitors/{id}/backtest` does the same for a monitor that is saved. An agent does it with the tool `backtest_monitor`.

## Four kinds {#kinds}

| Kind | You give | It fires |
|---|---|---|
| Threshold | `query` and `condition` | For each series whose value breaks the condition |
| Expression | `expr`, a PromQL comparison such as `node_filesystem_avail_bytes / node_filesystem_size_bytes < 0.1` | For each series it returns |
| Anomaly | `query` and `anomaly` | When a value is unusual for its series |
| SLO | `slo`: an objective and two queries | When failures use up the error budget too fast |

### Anomaly {#anomaly}

`"anomaly": {}` is enough: viz then compares each value with those of the last 25 hours, and looks at 18 series at most. `GET /api/v1/monitors/detectors` names the other ways of comparing, with what each is for and the evidence behind its defaults. An anomaly monitor is a `ticket`, not a `page`, unless you set `anomaly.severity`: unusual is not always wrong.

### SLO {#slo}

An SLO says how many requests may fail. With an `objective` of 0.999 that is one in a thousand over 30 days, which is the **error budget**. The monitor fires when failures use up the budget too fast. This one watches the requests that an OpenTelemetry SDK counts by itself; in Python [one more variable](/docs/from-an-application#start) has to be set for that. It needs `monitors:write`; `admin` is not enough:

```sh title=Watch_an_SLO_(dry_run) check=curl
curl -sS "https://viz.bitcru.sh/api/v1/monitors?dryRun=true" \
  -H "Authorization: Bearer $VIZ_KEY" \
  -H "Content-Type: application/json" \
  -d '{"name": "Checkout answers",
    "slo": {
      "objective": 0.999,
      "sli": {
        "bad": "sum(increase(http_server_request_duration_seconds_count{job=\"checkout\", http_response_status_code=~\"5..\"}[$window]))",
        "total": "sum(increase(http_server_request_duration_seconds_count{job=\"checkout\"}[$window]))"
      }
    }}'
```

`bad` counts the requests that failed, `total` all of them. Write `$window` as it stands: viz puts the right time in its place. Leave `?dryRun=true` out to save the monitor.

| `severity` | It fires when, at this rate, the budget of 30 days is gone |
|---|---|
| `page` | in two days, seen over the last hour; or in five days, seen over the last six |
| `ticket` | in ten days, seen over the last day; or in less than 30, seen over the last three |

Requests are counted exactly, however seldom samples arrive, as long as they are less than five minutes apart and arrive within two minutes. If you can count only the requests that succeeded, give `good` in place of `bad`: the monitor then fires one minute later. Avoid `{"errorRatio": …}` where samples come about once a minute or there is little traffic. A minute without requests has no ratio, and with more than one such minute in ten the monitor stays silent.

## What the states mean {#states}

| State | What it says |
|---|---|
| `ok` | The condition does not hold |
| `pending` | It holds, but not yet for as long as `for` says |
| `firing` | It holds. Whoever is to be told has been told, or soon is |
| `no_data` | There is nothing to judge, and you asked to hear of it, or it is an SLO |
| `error` | The query failed: `lastError` says why |
| `warming` | An anomaly or an SLO has too little history so far |
| `unknown` | viz has not checked it yet |

`lastEvaluationMs` is when viz last checked. viz writes that time down every few minutes only, so it can be up to six minutes old while the monitor is checked every minute.

## Rules you have for Prometheus {#rule-files}

viz takes a Prometheus rule file as it is, with alerting and recording rules. This needs a key with `monitors:write`; `admin` is not enough:

```sh title=Import_the_file_rules.yml_(dry_run) check=curl
curl -sS "https://viz.bitcru.sh/api/v1/monitors/rulefile?dryRun=true" \
  -H "Authorization: Bearer $VIZ_KEY" \
  -H "Content-Type: application/yaml" \
  --data-binary @rules.yml
```

Each group of the file is made, or replaces the group of that name; your other groups stay. A `GET` on the same address gives you all of them as one rule file. `/api/v1/rules` and `/api/v1/alerts` answer as Prometheus does, so Grafana lists your rules and alerts.

## On call {#on-call}

In the app each of these is a button beside the monitor. Over HTTP they need a key with `monitors:ack`:

| You want to | Send |
|---|---|
| Say that you have it | `POST /api/v1/monitors/{id}/acknowledge` |
| Hear nothing for two hours | `POST /api/v1/monitors/{id}/silence` with `{"duration": "2h", "comment": "Window open"}` |
| Undo that within a minute | `POST /api/v1/monitors/silences/undo` with the `undoToken` from the answer |
| End a silence early | `DELETE /api/v1/monitors/silences/{silenceId}` |

An acknowledgement records who has it, and stops the repeated messages until the alert is over. It hides nothing. Both act on the alerts that fire now: with nothing firing, they do nothing, and there is no way yet to silence a monitor in advance.

Every route is in the [Reference](/docs/reference#monitors), and every field in [/openapi.json](/openapi.json).
