---
path: /docs/notifications
title: Notifications
description: Be told in Slack or at an address of your own when a monitor fires and when it is over; who is told what, and how a program receives the messages.
order: 54
group: Dashboards and alerts
---

viz tells you when a monitor fires and when it is over, in Slack or with a message to an address of your own, a **webhook**. Until you set one of them, viz tells nobody: you see what fires only in the app.

## Slack {#slack}

Make an [incoming webhook](https://docs.slack.dev/messaging/sending-messages-using-incoming-webhooks) in Slack for the channel, and put its address in place of the one below. This needs a key with `monitors:write`; `admin` is not enough ([make a key](/docs/keys-and-scopes#create)).

```sh title=Every_alert_to_a_Slack_channel_(dry_run) check=curl
curl -sS -X PUT "https://viz.bitcru.sh/api/v1/monitors/notifier?dryRun=true" \
  -H "Authorization: Bearer $VIZ_KEY" \
  -H "Content-Type: application/json" \
  -d '{
  "route": {"receiver": "slack", "group_by": ["alertname"]},
  "receivers": [{
    "name": "slack",
    "slack_configs": [{
      "api_url": "https://hooks.slack.com/services/YOUR/SLACK/ADDRESS",
      "send_resolved": true
    }]
  }]
}'
```

With `?dryRun=true` viz checks the settings and saves nothing. Leave it out to save them: they then replace all the settings there were. Slack shows the monitor's name and its `message`. With `send_resolved` it hears also when the alert is over.

## An address of your own {#webhook}

A webhook is an address of a program of yours, or of a service, that viz sends a message to. Set it in [the notifications setting](/docs/control#notifications), with a key that has `admin`:

```sh title=Every_alert_to_one_address_(dry_run) check=curl
curl -sS -X PUT https://viz.bitcru.sh/api/v1/control/settings/notifications \
  -H "Authorization: Bearer $VIZ_ADMIN_KEY" \
  -H "Content-Type: application/json" \
  -d '{"value": {"webhookUrl": "https://hooks.example.com/viz", "webhookFormat": "json"}, "dryRun": true}'
```

Leave `dryRun` out to save it. Every alert of your monitors then goes there. [Receive notifications](#receive) has the message, and a program that takes it.

The address must be `https` and name a public host: not an IP address, not a name that exists only inside a network, and without a user name, a password or a fragment (`#`) in it. The same holds for every address that viz sends to.

## When you are told {#when}

There is one message for each monitor that fires. (To be exact: for each alert name, `alertname`, which is the monitor's name.)

- The first message comes 30 seconds after an alert fires (`group_wait`).
- Changes come at most every five minutes (`group_interval`).
- While the alert goes on firing, a repeat comes every four hours (`repeat_interval`).

[Settings of your own](#receivers) can change each of these, for all alerts or for one route, and can put alerts of several names into one message. Without that, an incident in which alerts of 50 names fire is 50 messages. If you set the webhook while an alert is firing, the first message takes up to about six minutes.

Alerts with the same name and the same labels are one alert, also when they come from two monitors: a warning and a critical threshold on one series, for example. It fires while one of them does, and the message shows the value and the annotations of the one that fired first and still does. Give each monitor a name of its own, or a label such as `severity`, to be told of each.

## Send alerts to several receivers {#receivers}

`PUT /api/v1/monitors/notifier` sets where alerts go, in Alertmanager's shape. It replaces all the settings there are, and needs a key with `monitors:write`; `admin` is not enough ([make a key](/docs/keys-and-scopes#create)).

A route goes by the labels of an alert, and the usual one is `severity`:

- An SLO monitor sets it itself: `page` when the error budget burns fast, `ticket` when it burns slowly.
- An anomaly monitor has `page`, `ticket` or `info`; you choose it in `anomaly.severity`.
- A threshold or an expression has it only if you give it one: `"labels": {"severity": "page"}`.

Here the alerts that page go to a second receiver, and every other alert of your monitors to the tenant's webhook, `viz:default`:

```sh title=Alerts_that_page_go_to_a_second_receiver_(dry_run) check=curl
curl -sS -X PUT "https://viz.bitcru.sh/api/v1/monitors/notifier?dryRun=true" \
  -H "Authorization: Bearer $VIZ_KEY" \
  -H "Content-Type: application/json" \
  -d '{
  "route": {
    "receiver": "viz:default",
    "group_by": ["alertname"],
    "routes": [{
      "receiver": "on-call",
      "matchers": ["severity=\"page\""]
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

A matcher compares one label: with a value (`severity="page"`, `severity!="page"`), or with a regular expression for the whole value (`service=~"api|web-.*"`, `service!~"test-.*"`), written as in Prometheus: without look-around and backreferences, and `.` takes a newline too. `(?i)`, `\pL`, `[[:alpha:]]` and a few other forms cannot be saved yet, and the answer says what to write instead, such as `[aA]` for a letter of both cases. A label value can be so long that viz asks no regular expression about it (about 50,000 bytes divided by the number of expressions on that label, or less where one of them is large or other labels are long too): a route is then not taken by it, and a silence does not mute by it. If nobody would be told for that reason, the first such route with an address is told. If an expression in settings from an earlier release cannot be used, viz does not guess: its route is taken when its other matchers hold, in one group for all alerts, and the routes after it are looked at too. `GET /api/v1/monitors/notifier` names it in `problems`.

- **A monitor can choose its receiver** in `notify`: one from the settings, or `viz:default`. To see who hears of a monitor, read its `notifies`. If that depends on a label that only its series have, `notifiesDependsOnSeries` is there too.
- **`GET` hides secrets.** For a webhook secret it shows only `has_secret`. For an address it shows the host, and a mark in place of the path: `https://hooks.example.com/…#7f3a9c21…`. The same address has the same mark everywhere. Leave both as they are and `PUT` the answer back: viz keeps the stored address and secret.
- **When the settings change,** every destination they name hears at once what fires, unless it has been told already. A destination is its address: it can move to another receiver without hearing everything again. Change `group_by` and routes while the receivers answer: one that is away during such a change may never hear that an alert it was told about is over.
- **Removing.** If you remove a receiver that monitors name, the answer warns you (`warnings`), and their alerts go where the routes send them. `DELETE /api/v1/monitors/notifier` removes the settings, and all alerts of your monitors go to the tenant's webhook again.

## Be warned when viz falls silent {#dead-mans-switch}

viz adds one alert of its own, `DeadMansSwitch`. It always fires, so that a service that expects a message every so often can warn you when none comes. It goes only to a receiver that a route names for it. Until January 2027 it went wherever your other alerts went: if a service watches for it and has gone quiet, it needs this route.

These are whole settings, for a tenant that has none yet. If yours has some, read them with `GET /api/v1/monitors/notifier`, add the route to `route.routes` and the receiver to `receivers`, and `PUT` the whole. Make `repeat_interval` shorter than the service waits:

```json title=Settings_with_a_route_for_DeadMansSwitch check=watchdog-route
{
  "route": {
    "receiver": "viz:default",
    "group_by": ["alertname"],
    "routes": [{
      "receiver": "heartbeat",
      "matchers": ["alertname=\"DeadMansSwitch\""],
      "group_interval": "1m",
      "repeat_interval": "5m"
    }]
  },
  "receivers": [{
    "name": "heartbeat",
    "webhook_configs": [{
      "url": "https://heartbeat.example.com/viz"
    }]
  }]
}
```

The route must match by `alertname`. A pattern for the name, such as `DeadMans.*`, will do; a route that takes an alert of any name does not get it, nor does one that matches by another label only.

## When a receiver does not answer {#delivery}

To see whether a message arrived, read the monitor: `lastNotifiedAt` is when somebody was last told, and `lastFailure` says which destination was not, why, and when viz tries again. Each of its firing alerts has both, too.

A destination has been told once it answered 2xx. Until then viz tries again, after seconds at first and every few minutes at last, for as long as there is something to say. So a receiver can get a message twice, for example when its answer was lost; every copy has the same key (see [Receive notifications](#receive)). A receiver that was away hears one message with the state now, not one for each change, and nothing about alerts that came and went meanwhile.

Redirects are not followed, so give the final address. A delivery that is answered with a redirect has failed. Because the message may have arrived, viz does not send it again at once but after `repeat_interval`, or when the settings change. The end of an alert is sent again within four hours, for a day.

Very long labels and annotations are shortened, and a message holds at most 500 alerts and 1 MB. The message says so: the annotation `viz_truncated` names what was shortened, and `truncatedAlerts` counts the alerts that are left out. The monitor's history has both. Two alerts whose labels differ only in what was cut off stay two alerts but read the same, and a silence made from one silences both.

## Receive notifications {#receive}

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
