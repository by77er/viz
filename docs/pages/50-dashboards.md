---
path: /docs/dashboards
title: Dashboards
description: Make a dashboard with one command, change it, propose a change for a person to accept, and go back to an earlier version.
order: 50
group: Dashboards and alerts
---

A dashboard is one JSON document: queries, panels that draw them, and a layout. You send it to viz with `curl` or a program of yours, or you ask [an agent](/docs/mcp) for one. The app shows dashboards; it cannot make or change them yet.

## Make one {#create}

This one shows the temperature from [Getting started](/docs/getting-started). It needs a key with `dashboards:apply` or `admin`. The key from Getting started has neither: [make another key](/docs/keys-and-scopes#create).

```sh title=Make_a_dashboard check=curl
curl -sS https://viz.bitcru.sh/api/v1/control/dashboards \
  -H "Authorization: Bearer $VIZ_KEY" \
  -H "Content-Type: application/json" \
  -d '{"spec": {
    "apiVersion": "viz.dashboard/v1",
    "metadata": {"id": "demo_room", "title": "Room",
      "intent": "For whoever may open a window: is the room too warm, and since when?"},
    "time": {"from": "now-1h", "to": "now", "refresh": "30s"},
    "queries": {
      "temperature": {"lang": "promql", "expr": "demo_temperature_celsius"}
    },
    "panels": {
      "now": {"kind": "stat", "title": "Right now", "unit": "celsius",
        "description": "Above 25 is too warm.",
        "queries": ["temperature"], "thresholds": [{"above": 25, "level": "warn"}]},
      "history": {"kind": "timeseries", "title": "Temperature over time", "unit": "celsius",
        "description": "A gap means that nothing was sent.",
        "queries": ["temperature"]}
    },
    "layout": {"kind": "rows", "rows": [{"items": [{"panel": "now", "span": 6}, "history"]}]}
  }}'
```

viz answers with the dashboard's `number`, 1, and its `revision`. [Open it in the app](/dashboards?id=demo_room).

### What is in it {#format}

| Part | What it says |
|---|---|
| `metadata` | `id` is the dashboard's address. `intent` is the question it answers, for people and for agents |
| `time` | The range it opens with, and how often it reads again |
| `queries` | Queries by name, so that several panels can share one |
| `panels` | What to draw, by name. `kind` is `timeseries`, `stat`, `table`, `heatmap` or `text`. A threshold colors what is above or below it |
| `layout` | Rows of panels. `span` is a width in twelfths of the row |

There is more: variables that the reader can set, titles for rows, groups of panels to use again. [The JSON Schema](/schema/dashboard/v1.json) has every field.

If something is wrong with a dashboard, viz stores nothing and says where each mistake is and how to correct it. A PromQL query that viz cannot read does not stop it: the dashboard is stored, and the answer has a warning in `lint`, `query-invalid` or `query-unsupported`. `queriesNotChecked` counts the queries that were not tried, because your key has no `read`, because the query service did not answer, or because there were more than 30. LogQL and TraceQL are never tried.

### Find it again {#dashboards}

This lists your dashboards. It needs a key with `dashboards:read` or `admin`:

```sh title=List_dashboards check=curl
curl -sS https://viz.bitcru.sh/api/v1/control/dashboards -H "Authorization: Bearer $VIZ_KEY"
```

## Change it {#change}

A change is a list of [JSON Patch](https://www.rfc-editor.org/rfc/rfc6902) operations, and `baseRevision` is the `revision` of the last answer. This one lowers the threshold to 24. It needs a key with `dashboards:apply` or `admin`:

```sh title=Lower_the_threshold check=curl
curl -sS -X PATCH https://viz.bitcru.sh/api/v1/control/dashboards/demo_room \
  -H "Authorization: Bearer $VIZ_KEY" \
  -H "Content-Type: application/json" \
  -d '{"baseRevision": "b5b2917cf7445a4743d91cbde461260a",
    "message": "24 is warm already.",
    "ops": [{"op": "replace", "path": "/panels/now/thresholds/0/above", "value": 24}]}'
```

The answer says what changed, in words, and names the new revision. If somebody else changed the dashboard first, viz answers 409 `stale-revision`, changes nothing, and says what is different now.

To see what a write would do, add `"dryRun": true` to its body, or `?dryRun=true` to its address. viz then checks everything, changes nothing, and answers with what would have happened. Any value but `true` and `false` is refused, so a mistyped dry run changes nothing either.

## Propose a change {#proposals}

What the same request does depends on the key. With `dashboards:apply` or `admin` it changes the dashboard. With `dashboards:write` alone, or from an agent, it makes a **proposal** and answers 202: nothing changes until a person accepts it. With any of these keys, `"propose": true` asks for a proposal:

```sh title=Propose_to_show_six_hours check=curl
curl -sS -X PATCH https://viz.bitcru.sh/api/v1/control/dashboards/demo_room \
  -H "Authorization: Bearer $VIZ_KEY" \
  -H "Content-Type: application/json" \
  -d '{"baseRevision": "12e8fa74726f0b43ba11275fd0cbd923",
    "message": "Show six hours.",
    "ops": [{"op": "replace", "path": "/time/from", "value": "now-6h"}],
    "propose": true}'
```

The answer has the proposal's `id`, which begins with `p_`. Whoever reviews it uses these:

| Request | What it does |
|---|---|
| `GET /api/v1/control/proposals?status=open` | Lists what waits |
| `GET /api/v1/control/proposals/{proposal}` | Shows the change against the dashboard as it is now |
| `POST /api/v1/control/proposals/{proposal}/apply` | Accepts it. `{"changes": ["name"]}` accepts some of its changes and not the others |
| `POST /api/v1/control/proposals/{proposal}/decline` | Turns it down, with a `reason` |

The dashboard's history names both: who proposed, and who accepted. An agent proposes with the tool `propose_dashboard_change`, and cannot accept what it proposed. To let agents change dashboards themselves, turn on [`agentsMayApply`](/docs/control#general).

## Go back {#history}

Every change makes a new numbered revision, and none is ever rewritten.

- **See them:** `GET /api/v1/control/dashboards/demo_room/revisions`
- **Go back to the first:** `POST /api/v1/control/dashboards/demo_room/revisions/1/revert`, with the current `baseRevision`. This makes a new revision, a copy of the first.
- **Delete the dashboard:** `DELETE /api/v1/control/dashboards/demo_room`. For 30 days its `id` stays taken, and `POST /api/v1/control/dashboards/demo_room/restore` brings it back.

viz keeps 500 revisions of a dashboard. Past that, old ones go, spread evenly over its history, but never the current one, nor what the dashboard was at the end of each of the last seven days and five weeks (UTC). [Settings](/docs/control#amounts) has the other numbers: how many dashboards and open proposals there may be, and how large.

Every route is in the [Reference](/docs/reference#control), and every field in [/openapi.json](/openapi.json).
