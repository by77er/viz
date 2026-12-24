---
path: /docs/getting-started
title: Your first metric
description: Get a key, send one number, read it back and see it on a chart, in four steps.
order: 10
group: Start
---

You need a browser, and a terminal with `curl`. After each command stands the answer you should get.

## 1. Get a key {#get-a-key}

A key says whose data a request is about, and what it may do. It is one line of text that begins with `viz_`.

- **Someone in your organisation already uses viz.** Ask them for a key of your own with every scope but `admin`.
- **You run this tenant.** You were given its owner key. Sign in to [the app](/) with it, open Settings, and under Keys press "New key…". Give it a name, tick everything but `admin`, press "Create key", and copy the key. It is shown only once.

Such a key can do all that these pages show, so it is good for trying viz out. A program that sends data later gets a key of its own, with `write` alone: [Keys and scopes](/docs/keys-and-scopes) has the list.

Put the key into a variable of your shell. Paste this line, press Enter, then paste the key and press Enter again. The key does not show while you paste it:

```sh title=Shell
printf 'Paste the key, then press Enter: '; read -rs VIZ_KEY; export VIZ_KEY; echo
```

## 2. Send a number {#send-a-metric}

This sends one temperature, 21.5 degrees, stamped with the time of now:

```sh title=Send_a_metric check=curl
curl -sS https://viz.bitcru.sh/v1/metrics \
  -H "Authorization: Bearer $VIZ_KEY" \
  -H "Content-Type: application/json" \
  -d '{"resourceMetrics": [{
    "resource": {"attributes": [
      {"key": "service.name", "value": {"stringValue": "getting-started"}}]},
    "scopeMetrics": [{"metrics": [{
      "name": "demo_temperature", "unit": "Cel",
      "gauge": {"dataPoints": [
        {"asDouble": 21.5, "timeUnixNano": "'"$(date +%s)"'000000000"}]}}]}]}]}'
```

viz answers `{}`: the number is stored. Any other answer says what is wrong and what to change. `invalid API key` within a minute of making the key means that the key has not reached every part of viz yet: send it again.

## 3. Read it back {#query-it}

```sh title=Read_it_back check=curl
curl -sS https://viz.bitcru.sh/api/v1/query \
  -H "Authorization: Bearer $VIZ_KEY" \
  --data-urlencode 'query=demo_temperature_celsius'
```

You should see the number, and the time you asked:

```json title=Answer
{"status":"success","data":{"resultType":"vector","result":[
  {"metric":{"__name__":"demo_temperature_celsius","job":"getting-started"},
   "value":[1798086661.907,"21.5"]}]}}
```

viz keeps names the way Prometheus does: the unit `Cel` became `_celsius` at the end of the name, and `service.name` became the label `job`. If `result` is empty, the number is more than five minutes old: send it again.

## 4. See it {#see-it}

Open [Explore](/explore) in the app and sign in with your key. Enter `demo_temperature_celsius` as the query and run it. Change 21.5 in step 2 to another number, send it, and run the query again: the line moves.

## What next {#next}

- [Put it on a dashboard](/docs/dashboards#create), with one command.
- [Have a monitor watch it](/docs/monitors#create), and [tell you](/docs/notifications) when it is too warm.
- [Send what your own application measures](/docs/from-an-application), or [what your Prometheus or Collector has](/docs/ingest).
- [Read it in Grafana](/docs/query#grafana).

### Ask an agent about it {#connect-an-agent}

Give your AI agent the address `https://viz.bitcru.sh/mcp`, as [Connect an agent](/docs/mcp#clients) shows for each client. Then ask it: "How warm was it in the last hour?"
