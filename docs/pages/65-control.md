---
path: /docs/control
title: Settings and audit
description: The tenant's settings (general, retention, limits, pool, notifications), how retention changes take effect, and the audit log.
order: 65
group: HTTP APIs
---

Settings and the audit log need a key with `admin`. The control plane's own OpenAPI document is at [/api/v1/control/openapi.json](/openapi.json) (and is part of /openapi.json).

## Settings {#settings}

`GET /api/v1/control/settings` lists every section; `GET` and `PUT /api/v1/control/settings/{section}` read and replace one. A `PUT` takes `{"value": {…}}`, which replaces the stored value (a field left out returns to its default), optionally `"version"` (the write is refused unless it is the current one) and `"dryRun": true`. `{"value": {}}` sets every field of `general`, `retention`, `limits` or `notifications` back to its default. The sections are {{v:settings.sections}}.

To change one field, read the section, change `value` in the answer, and send the whole answer back. Next to `value`, which is what was set, it has `effective`: what applies, defaults included. `notApplied` names the fields of `value` that viz stores and does not apply yet. `ignored`, in the answer to a `PUT`, names a field that viz sets itself and that you sent with another value.

### General {#general}

`agentsMayApply` (default false): whether an agent's key may change dashboards and apply proposals, rather than propose them for a person. `proposalTtlDays`: how long an open proposal lives.

### Retention {#retention}

{{block:retention}}

Each value is a number of days. viz makes no rollups, so there is no setting for them: `metric_samples_days` is how long metrics are kept. Shortening a retention deletes data that cannot be brought back, so it must be said twice: send `"confirmShorter": true` as well. Data past a new retention is gone from every answer within minutes, and its files are deleted about a day later.

This only tries the change, and its answer begins with `"dryRun": true`. Leave `dryRun` out to make it.

```sh title=Keep_logs_for_14_days_(dry_run) check=curl
curl -sS -X PUT https://viz.bitcru.sh/api/v1/control/settings/retention \
  -H "Authorization: Bearer $VIZ_ADMIN_KEY" \
  -H "Content-Type: application/json" \
  -d '{"value": {"metric_samples_days": 30, "log_days": 14, "trace_days": 30}, "confirmShorter": true, "dryRun": true}'
```

### Limits {#limits}

{{block:tenant-limits}}

The two ingest rates are refused with 429 past them, and are not limited when left out. The four trace and log query limits can only lower the deployment's own. A tenant without a limits record has {{n:settings.defaultActiveSeries}} active series. The operator may set ceilings that no tenant's value can pass. One instance of a service can use at most half of the active series and of each ingest rate ([why](/docs/ingest#limits)).

### Notifications {#notifications}

`webhookUrl` (`https`, to a public host: [the rule for webhooks](/docs/dashboards-and-monitors#notifications)), `webhookFormat` (`alertmanager` or `json`), `sendResolved` and `webhookSecret` (write-only: never returned, `webhookSecretSetAt` shows when it was set). With a secret every message is signed, and [the receiver checks it](/docs/dashboards-and-monitors#receive). The monitors' notifier sends to the webhook. `email` is stored but nothing is sent to it yet.

## How much there may be {#amounts}

These are the numbers for one tenant. Whoever runs the deployment can set others.

{{block:tenant-caps}}

## Audit log {#audit}

`GET /api/v1/control/audit` lists every change, newest first: what changed, who made it (a key's name and kind, so a change by an agent says so), and when. `GET /api/v1/control/audit/{entry}` is one entry.
