---
path: /docs/control
title: Settings and audit
description: Set how long data is kept, the limits of your tenant, what agents may do and where alerts go. See who changed what.
order: 65
group: Administer
---

Settings belong to the tenant. Reading or changing them needs a key with `admin`. The app cannot change them yet: use the API.

## Change a setting {#settings}

The settings come in sections: {{codes:settings.sections}}. Each is read and replaced as a whole:

1. Read the section with `GET /api/v1/control/settings/{section}`.
2. Change `value` in the answer.
3. Send the whole answer back with `PUT` to the same address.

Keep the fields that you do not change: a field left out returns to its default. If somebody else changed the section after you read it, viz answers 409 `stale-version` and changes nothing. Then begin again.

This keeps logs for 14 days. Put your own numbers for metrics and traces: they are replaced too. It only tries the change:

```sh title=Keep_logs_for_14_days_(dry_run) check=curl
curl -sS -X PUT https://viz.bitcru.sh/api/v1/control/settings/retention \
  -H "Authorization: Bearer $VIZ_ADMIN_KEY" \
  -H "Content-Type: application/json" \
  -d '{"value": {"metric_samples_days": 30, "log_days": 14, "trace_days": 30}, "dryRun": true}'
```

viz refuses it, and lists what would be deleted, because that cannot be brought back. If the list is what you want, add `"confirmShorter": true`, and take `dryRun` out.

When a change is taken, `value` in the answer is what was set, and `effective` is what holds, defaults included. The section `pool` is viz's own: you can read it.

### Retention {#retention}

{{block:retention}}

viz removes whole days (UTC), so data can stay up to a day longer than the number says.

With a shorter time, older data is gone from every answer, usually within minutes. Its files are deleted about a day later. It cannot be brought back, so viz refuses a shorter time until you [confirm it](#settings).

### Limits {#limits}

{{block:tenant-limits}}

- Whoever runs this viz may have set a ceiling that no value can pass.
- One server of yours can use at most half of the active series and of each rate: [why](/docs/ingest#limits).
- viz also stores {{codes:settings.limitsNotApplied}}. It does not use them yet, and `notApplied` in the answer says so.

### General {#general}

| Field | What it does | If left out |
|---|---|---|
| `agentsMayApply` | `true` lets agents change dashboards and accept proposals. Otherwise a person accepts what they propose | `false` |
| `proposalTtlDays` | For how many days a proposal waits, {{n:control.openapi.components.schemas.GeneralSettings.properties.proposalTtlDays.minimum}} to {{n:control.openapi.components.schemas.GeneralSettings.properties.proposalTtlDays.maximum}} | 30 |

### Notifications {#notifications}

| Field | What it does | If left out |
|---|---|---|
| `webhookUrl` | The address that every alert goes to. It must be public, and begin with `https` | Nobody is told |
| `webhookFormat` | The form of the message: `alertmanager` or `json` | `alertmanager` |
| `sendResolved` | Whether it hears also when an alert is over | `true` |
| `webhookSecret` | Signs each message, so that the receiver knows it is from viz. viz never shows it again; `webhookSecretSetAt` says when it was set | No signature |
| `email` | viz stores it, and does not send email yet | |

[Receive notifications](/docs/notifications#receive) has both forms of the message, and how to check the signature. To tell Slack, or several receivers, use [the monitors' own settings](/docs/notifications#receivers) and not these.

## How much there may be {#amounts}

These numbers are for one tenant. Whoever runs this viz can set others.

{{block:tenant-caps}}

## Who changed what {#audit}

`GET /api/v1/control/audit` lists every change to keys, dashboards, proposals and settings, newest first: when, by whom, and what it was before and after. A change by an agent says so. Nothing is ever taken out of this list.

Changes to monitors are not in this list. Each monitor has a list of its own: `history` in the answer to `GET /api/v1/monitors/{id}` says who made it, who changed it, and when it fired.
