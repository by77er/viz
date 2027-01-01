---
path: /docs/dashboards-and-monitors
title: Dashboards and monitors
description: Create, change, propose and review dashboards; create monitors, try them against the past, and acknowledge and silence their alerts.
order: 50
group: HTTP APIs
---

Both APIs are described in full, with every schema, in [/openapi.json](/openapi.json). This page explains how they fit together.

## Dashboards {#dashboards}

A dashboard is a `viz.dashboard/v1` JSON document: metadata, variables, panels (a map by panel id), layout. Its schema is the MCP tool `get_schema`, or the resource `viz://schema/dashboard/v1`. Every change makes a new numbered revision. A dashboard keeps 500 of them: past that, old ones are removed, evenly over its history, and never the current one or what it was at the end of each of the last seven days and of the last five weeks (UTC). The same happens when a tenant's dashboards pass 64 MiB together. A deleted dashboard can be restored for 30 days (`restorableUntil`), or for a shorter time in a tenant with more than 2,000 or 64 MiB of deleted ones: those that had existed for the shortest time go first.

```sh title=List_dashboards check=curl
curl -sS https://viz.bitcru.sh/api/v1/control/dashboards -H "Authorization: Bearer $VIZ_KEY"
```

### Change, or propose a change {#change}

`PATCH /api/v1/control/dashboards/{dashboard}` takes RFC 6902 operations against `baseRevision` (or an `If-Match` header with the revision; a dashboard's `ETag` is its revision). If the dashboard has moved on since, the answer is 409 `stale-revision` with the current revision and what changed underneath, and nothing is written.

Who may change a dashboard directly: a key with `dashboards:apply` or `admin`. A key with only `dashboards:write`, or an agent's key while the tenant's `agentsMayApply` is off (the default), proposes instead: the same request becomes a proposal, and nothing changes until a person applies it.

```sh title=Rename_a_panel_dry_run check=curl
curl -sS -X PATCH https://viz.bitcru.sh/api/v1/control/dashboards/service_red \
  -H "Authorization: Bearer $VIZ_KEY" \
  -H "Content-Type: application/json" \
  -d '{"baseRevision": "0123456789abcdef0123456789abcdef", "ops": [{"op": "replace", "path": "/panels/p_latency/title", "value": "Latency p99"}], "dryRun": true}'
```

Every write takes `"dryRun": true`, or `?dryRun=true`: it runs every check and reports exactly what would happen, and changes nothing. The answer begins with `"dryRun": true`, and what it would have made has no id and no secret there. Only `true` and `false` are taken; any other value or spelling is refused with 422, and nothing changes.

A write that brings a new or changed PromQL query asks the query service whether it can be read, with the variables at their defaults and the key of the request. A query that cannot be read is a warning in `lint` (`query-invalid` or `query-unsupported`), and the dashboard is stored all the same. `queriesNotChecked` counts the queries nobody could check: a key without the scope `read`, a query service that does not answer, or more than 30 at once. LogQL and TraceQL are not checked, nor is a query that the defaults of its variables do not fill in, for which `lint` has a warning of its own.

### Proposals {#proposals}

A proposal holds named changes, each a group of operations with a reason, so a reviewer can accept some and not others. `GET /api/v1/control/proposals/{proposal}` reviews it against the dashboard as it is now. `POST …/apply` applies it whole, or the changes named in `"changes"`, as a new revision attributed to whoever applied it, with the proposer recorded; `POST …/decline` declines it with a reason. A proposer can have 100 open proposals (a tenant 1,000), and a closed one can be read for 30 days, or until 1,000 others or 16 MiB have been closed after it. An agent cannot apply its own proposal unless the tenant allows agents to apply. Agents propose with the MCP tool `propose_dashboard_change`, after checking the change with `preview_dashboard_change`.

### Routes {#dashboard-routes}

{{block:control-routes}}

## Monitors {#monitors}

A monitor is one alerting rule with how it is shown and who is told. It is one of four kinds:

- a threshold: `query` and `condition` (`op`, `threshold`), firing while the condition holds for `for`;
- an expression: `expr`, a PromQL comparison whose result series are the breaches;
- an anomaly: `query` and `anomaly`, scored by a detector (`GET /api/v1/monitors/detectors` says what each is for, with the evidence behind its defaults);
- an SLO: `slo.objective`, the share of requests that must succeed, and two queries in `slo.sli` that count the failed ones and all of them, such as `{"bad": "sum(increase(http_server_requests_total{status=~\"5..\"}[$window]))", "total": "sum(increase(http_server_requests_total[$window]))"}`. viz puts the window in place of `$window` and fires when failures use up the error budget too fast. Requests are counted exactly, however seldom samples arrive, as long as they are less than five minutes apart and arrive within two minutes; an SLO without data says `no_data`, not `ok`. `{"good": …, "total": …}` counts as exactly and fires one evaluation later, because the good requests can arrive after the total. Avoid `{"errorRatio": …}` where samples come about once a minute or traffic is low: a minute without requests has no ratio, and with more than one such minute in ten the alert stays silent.

Rule groups can also be written whole, or imported and exported as a Prometheus rule file (`/api/v1/monitors/rulefile`, YAML). `/api/v1/rules` and `/api/v1/alerts` answer in Prometheus' own shapes, so Grafana's alerting views read them. Every write takes `dryRun` (a query parameter or a body field, also of a `DELETE`): `true` reports what would happen and changes nothing. Anything but `true` or `false` is refused, and so is another spelling of the name.

```sh title=Create_a_threshold_monitor_dry_run check=curl
curl -sS "https://viz.bitcru.sh/api/v1/monitors?dryRun=true" \
  -H "Authorization: Bearer $VIZ_KEY" \
  -H "Content-Type: application/json" \
  -d '{"name": "checkout 5xx rate", "query": "sum(rate(http_server_requests_total{service=\"checkout\", status=~\"5..\"}[5m]))", "condition": {"op": ">", "threshold": 0.5, "unit": "req/s"}}'
```

### Try it against the past {#backtest}

`POST /api/v1/monitors/backtest` runs a monitor that does not exist yet over a past range, through the same evaluation a live monitor uses, and answers when it would have been pending and firing. Nothing is saved or sent. `POST /api/v1/monitors/{id}/backtest` does the same for a saved monitor. An agent does this with `backtest_monitor`.

### On call {#on-call}

`POST /api/v1/monitors/{id}/acknowledge` records who acknowledged the monitor's firing alerts and stops repeat notifications until they resolve; nothing is hidden. `POST /api/v1/monitors/{id}/silence` silences them for a duration, and `POST /api/v1/monitors/silences/undo` takes a silence back while its undo window is open. Both need `monitors:ack`.

### Notifications {#notifications}

With nothing set but the tenant's webhook, in [the notifications setting](/docs/control#notifications), every alert goes there, in one message for each `alertname`: the first after 30 seconds, changes at most every five minutes, a repeat every four hours. An incident in which alerts of 50 names fire is 50 messages; [settings of your own](#receivers) can group them otherwise. A webhook that you set while an alert fires is told of it within about a minute if the alert began in the last hour, and within about six otherwise.

A webhook's address must be `https` and name a public host: not an IP address, not a name that exists only inside a network, and without a user name, a password or a fragment (`#`) in it.

Alerts with the same name and the same labels are one alert, also when they come from two monitors: a warning and a critical threshold on one series, for example. It fires while one of them does, and the message shows the value and the annotations of the one that fired first and still does. Give each monitor a name of its own, or a label such as `severity`, to be told of each.

### Send alerts to several receivers {#receivers}

`PUT /api/v1/monitors/notifier` sets where alerts go, in Alertmanager's shape. It replaces all the settings there are. `viz:default` is the tenant's webhook. Here the critical alerts go to a second receiver, and everything else to the webhook:

```sh title=Critical_alerts_to_a_second_receiver_dry_run check=curl
curl -sS -X PUT "https://viz.bitcru.sh/api/v1/monitors/notifier?dryRun=true" \
  -H "Authorization: Bearer $VIZ_KEY" \
  -H "Content-Type: application/json" \
  -d '{
  "route": {
    "receiver": "viz:default",
    "group_by": ["alertname"],
    "routes": [{
      "receiver": "on-call",
      "matchers": ["severity=\"critical\""]
    }]
  },
  "receivers": [{
    "name": "on-call",
    "webhook_configs": [{
      "url": "https://on-call.example.com/viz",
      "format": "json"
    }]
  }]
}'
```

With `?dryRun=true` the settings are checked and nothing is saved; without it they apply at once. `group_by` says which alerts share a message: without it, all that take the same route do. A receiver has at most 16 destinations, and a field viz does not use is refused.

- **A monitor can choose.** It names its receiver itself in `notify`: one of the settings, or `viz:default`. `notifies` in a monitor says who hears of it: while it fires, the receivers of its alerts; before that, those that its own labels lead to, with `notifiesDependsOnSeries` if a route goes by a label that only the series have.
- **What `GET` shows.** A webhook secret is write-only, and the path of an address is often a credential too, so `GET` shows neither: `has_secret`, and for an address where it points and a mark, `https://hooks.example.com/…#7f3a9c21…`. The mark is the same wherever the same address stands. Sent back in that form, an address keeps its stored value and secret, so what `GET` answers can be changed and `PUT` again.
- **When the settings change,** every destination they name hears at once what fires, unless it has been told already. A destination is its address: it can move to another receiver without hearing everything again. Change `group_by` and routes while the receivers answer: one that is away during such a change may never hear that an alert it was told about is over.
- **Removing.** If you remove a receiver that monitors name, the answer warns you (`warnings`), and their alerts go where the routes send them. `DELETE /api/v1/monitors/notifier` removes the settings, and everything goes to the tenant's webhook again.

### Be warned when viz falls silent {#dead-mans-switch}

viz adds one alert of its own, `DeadMansSwitch`. It always fires, and it goes only to a receiver that you name for it, so that a service that expects a message every so often can warn you when none comes. Name it in a route, with a `repeat_interval` shorter than that service waits:

```json title=A_route_for_DeadMansSwitch check=watchdog-route
{
  "receiver": "heartbeat",
  "matchers": ["alertname=\"DeadMansSwitch\""],
  "group_interval": "1m",
  "repeat_interval": "5m"
}
```

The route must match by `alertname`. A pattern for the name, such as `DeadMans.*`, will do; a route that takes an alert of any name does not get it, nor does one that matches by another label only.

### When a receiver does not answer {#delivery}

A destination has been told once it answered 2xx. Until then viz tries again, after seconds at first and every few minutes at last, for as long as there is something to say. A receiver that was away hears one message with the state now, not one for each change, and nothing about alerts that came and went meanwhile. Each firing alert of a monitor, and the monitor itself, carries `lastNotifiedAt`, when somebody was last told, and `lastFailure`: which destination has not been told, why, and when it is tried next.

Redirects are not followed: a delivery that is answered with one has failed, the monitor's history says so, and because the message may have arrived it is sent there again only after `repeat_interval` (the end of an alert after four hours at the latest, for a day), or when the settings change.

A message is sent again when its answer is lost, comes too late or is an error, also if the receiver has acted on it. Every copy has the same `Idempotency-Key` header: a receiver compares that, so that it acts once.

Very long labels and annotations are shortened, and a message holds at most 500 alerts and 1 MB. The message says so: the annotation `viz_truncated` names what was shortened, and `truncatedAlerts` counts the alerts that are left out. The monitor's history has both. Two alerts whose labels differ only in what was cut off stay two alerts but read the same, and a silence made from one silences both.

### Receive notifications {#receive}

viz sends a `POST` with a JSON body. With the format `json` it looks like this; `alertmanager` is version 4 of Alertmanager's webhook. Every field of both, and of the configuration, is in [/openapi.json](/openapi.json).

```json title=What_viz_sends check=notification
{
  "version": "viz.notification/v1",
  "idempotencyKey": "5b1f0c2e9a7d4f38c6e0b9a1d2f34857",
  "status": "firing",
  "receiver": "viz:default",
  "groupKey": "{}:{alertname=\"High error rate\"}",
  "groupLabels": {"alertname": "High error rate"},
  "externalURL": "",
  "truncatedAlerts": 0,
  "alerts": [{
    "status": "firing",
    "name": "High error rate",
    "labels": {"alertname": "High error rate", "service": "checkout"},
    "annotations": {"summary": "5% of requests fail"},
    "startsAt": "2026-12-24T09:30:00.000Z",
    "endsAt": null,
    "value": 0.05,
    "fingerprint": "1f3870be274f6c49"
  }]
}
```

Give the webhook a secret (`webhookSecret` in the settings, `secret` in a receiver; 16 characters or more, random) and check every message, because anybody who learns the address can send to it. Two headers matter:

- `Idempotency-Key` is the same on every copy of one message. viz sends a message again until it is answered with 2xx, so act on each key once.
- `X-Viz-Signature` is there when a secret is set: `t=<Unix seconds>,v1=<hex>`. `t` is when this copy was sent. The hex is the HMAC-SHA256, with your secret, of `t`, a dot, the `Idempotency-Key`, a dot, and the body, byte for byte as it arrived. Refuse a message whose signature is missing or wrong, or whose `t` is more than five minutes away from your clock.

A receiver in Node, with nothing installed:

```js check=receiver title=receiver.mjs
import { createHmac, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'

const secret = process.env.WEBHOOK_SECRET
if (!secret) throw new Error('set WEBHOOK_SECRET')

function fromViz(headers, body) {
  const signature = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(headers['x-viz-signature'] ?? '')
  if (!signature) return false
  const [, t, hex] = signature
  if (Math.abs(Date.now() / 1000 - Number(t)) > 300) return false
  const mac = createHmac('sha256', secret).update(`${t}.${headers['idempotency-key']}.`).update(body).digest()
  return timingSafeEqual(mac, Buffer.from(hex, 'hex'))
}

// Keep these where they outlast a restart, for a day.
const done = new Set()

const server = createServer(async (request, response) => {
  const parts = []
  for await (const part of request) parts.push(part)
  const body = Buffer.concat(parts)
  if (!fromViz(request.headers, body)) return response.writeHead(401).end()
  const key = request.headers['idempotency-key']
  if (!done.has(key)) {
    for (const alert of JSON.parse(body).alerts) console.log(alert.status, alert.labels.alertname)
    done.add(key)
  }
  response.writeHead(204).end()
})
server.listen(process.env.PORT ?? 8080, () => console.log('listening'))
```

The same in Python:

```python check=receiver title=receiver.py
import hashlib, hmac, json, os, re, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

secret = os.environ["WEBHOOK_SECRET"].encode()

def from_viz(headers, body):
    signature = re.fullmatch(r"t=([0-9]+),v1=([0-9a-f]{64})", headers.get("X-Viz-Signature", ""))
    if not signature or abs(time.time() - int(signature[1])) > 300:
        return False
    signed = f"{signature[1]}.{headers.get('Idempotency-Key')}.".encode() + body
    return hmac.compare_digest(hmac.new(secret, signed, hashlib.sha256).hexdigest(), signature[2])

# Keep these where they outlast a restart, for a day.
done = set()

class Receiver(BaseHTTPRequestHandler):
    def do_POST(self):
        body = self.rfile.read(int(self.headers.get("Content-Length", 0)))
        if not from_viz(self.headers, body):
            return self.answer(401)
        key = self.headers["Idempotency-Key"]
        if key not in done:
            for alert in json.loads(body)["alerts"]:
                print(alert["status"], alert["labels"]["alertname"], flush=True)
            done.add(key)
        self.answer(204)

    def answer(self, status):
        self.send_response(status)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def log_message(self, *_):
        pass

server = ThreadingHTTPServer(("", int(os.environ.get("PORT", 8080))), Receiver)
print("listening", flush=True)
server.serve_forever()
```

Answer as soon as you have the message: viz waits ten seconds for an answer, and what goes to the same address waits with it. Both programs listen for plain HTTP, and a webhook must be `https`, so put them behind whatever ends TLS for you.

### Routes {#monitor-routes}

{{block:ruler-routes}}
