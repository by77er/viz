---
path: /docs/dashboards
title: Dashboards
description: Make a dashboard with one command, change it, propose a change for a person to accept, and go back to an earlier version.
order: 50
group: Dashboards and alerts
---

A dashboard is one JSON document: queries, panels that draw them, and a layout. You send it to viz with `curl` or a program of yours, or you ask [an agent](/docs/mcp) for one. The app shows dashboards; it cannot make or change them yet.

## Make one {#create}

This one shows the temperature from [Your first metric](/docs/getting-started). The key needs the scope `dashboards:apply`.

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
| `metadata` | `id` is the dashboard's address. `intent` is the question it answers, for people and agents |
| `time` | The range it opens with, and how often it reads again |
| `queries` | Queries by name, so that several panels can share one |
| `panels` | What to draw, by name. `kind` is `timeseries`, `stat` or `table`. A threshold colours what is above or below it |
| `layout` | Rows of panels. `span` is a width in twelfths of the row |

There is more: variables, sections, notes. [The JSON Schema](/schema/dashboard/v1.json) has every field. When something is wrong with a dashboard, viz stores nothing and says where the mistake is, what it is and what to write instead.

### Find it again {#dashboards}

This lists your dashboards. It needs `dashboards:read`:

```sh title=List_dashboards check=curl
curl -sS https://viz.bitcru.sh/api/v1/control/dashboards -H "Authorization: Bearer $VIZ_KEY"
```

## Change it {#change}

A change is a list of [JSON Patch](https://www.rfc-editor.org/rfc/rfc6902) operations and the `revision` they start from. This one lowers the threshold to 24. It needs `dashboards:apply`:

```sh title=Change_a_threshold check=curl
curl -sS -X PATCH https://viz.bitcru.sh/api/v1/control/dashboards/demo_room \
  -H "Authorization: Bearer $VIZ_KEY" \
  -H "Content-Type: application/json" \
  -d '{"baseRevision": "b5b2917cf7445a4743d91cbde461260a",
    "message": "24 is warm already.",
    "ops": [{"op": "replace", "path": "/panels/now/thresholds/0/above", "value": 24}]}'
```

The answer says what changed, in words, and names the new revision. If somebody else changed the dashboard first, viz answers 409 `stale-revision`, changes nothing, and says what is different now.

Add `"dryRun": true` to any write to see what it would do. Nothing is changed then.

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

The dashboard's history names both people: who proposed and who accepted. To let agents change dashboards themselves, turn on [`agentsMayApply`](/docs/control#general).

## Go back {#history}

Every change makes a new numbered revision, and none is ever rewritten. `GET /api/v1/control/dashboards/demo_room/revisions` lists them. `POST /api/v1/control/dashboards/demo_room/revisions/1/revert`, with the current `baseRevision`, makes a new revision that is a copy of the first.

`DELETE /api/v1/control/dashboards/demo_room` deletes the dashboard. For 30 days you can bring it back with `POST /api/v1/control/dashboards/demo_room/restore`, and its `id` stays taken.
