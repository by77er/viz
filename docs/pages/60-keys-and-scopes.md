---
path: /docs/keys-and-scopes
title: Keys and scopes
description: API keys, their kinds and scopes, how to make, rotate, disable and delete them, and what each scope allows.
order: 60
group: Auth and scopes
---

An API key is `viz_<keyId>_<secret>`: a 16-character id and a 40-character secret of letters and digits. It is sent as `Authorization: Bearer <key>`; ingest, query, the monitors' API, the control plane and `/api/v1/agent` also take it as the password of Basic auth. The key alone decides the tenant. viz stores only a hash of the secret, so a key is shown once, when it is made or rotated.

## Scopes {#scopes}

Each service checks its own scopes, as the table has them; a key holds any of them. Only the dashboards scopes include one another: `dashboards:write` also reads, and `dashboards:apply` also writes and reads.

| Scope | Allows |
|---|---|
| `write` | Sending metrics, traces and logs |
| `read` | Querying them (Prometheus, Tempo and Loki APIs), and the MCP tools that query |
| `dashboards:read` | Reading dashboards, revisions and proposals |
| `dashboards:write` | Proposing changes to dashboards and new dashboards, and trying either with a dry run. Reverting, deleting and restoring a dashboard, setting its owner and applying a proposal need `dashboards:apply`, for a dry run too |
| `dashboards:apply` | Changing dashboards directly, and applying proposals |
| `monitors:read` | Reading monitors, rules, alerts, silences, the notifier; backtests |
| `monitors:write` | Creating, changing and deleting monitors and rule groups; the notifier |
| `monitors:ack` | Acknowledging and silencing alerts |
| `admin` | Keys, settings, the audit log and OAuth grants; in the control plane it also counts for the dashboards scopes. It does not include `write`, `read` or the monitors' scopes, and the MCP surface does not honour it |

`GET /api/v1/control/whoami` answers for any key: its tenant, kind, name and scopes, and `mayApply`, whether its direct dashboard writes take effect.

## Kinds {#kinds}

A key is made as kind `key` (a person or a program) or `agent`. Changes made with an agent's key are shown as made by an agent, and an agent cannot apply proposals, its own or anyone's, unless the tenant's setting `agentsMayApply` is on. Give each agent a key of its own with only the scopes it needs; OAuth grants for MCP clients are agent keys too.

## Make a key {#create}

```sh title=Make_an_agent_key check=curl
curl -sS https://viz.bitcru.sh/api/v1/control/keys \
  -H "Authorization: Bearer $VIZ_ADMIN_KEY" \
  -H "Content-Type: application/json" \
  -d '{"name": "claude-readonly", "kind": "agent", "scopes": ["read", "dashboards:read", "monitors:read"]}'
```

The answer holds the key once. `expiresAt` (RFC 3339, at least 5 minutes away) makes a key that stops working by itself. A name has up to 80 characters of any script; line breaks and characters that are not shown, or that change the direction of the text, are refused (422).

## Rotate, disable, delete {#lifecycle}

- `POST /api/v1/control/keys/{key}/rotate` gives the key a new id and secret. `overlapSeconds` (60 to 604,800) keeps the old secret working that long, so a sender can switch without a gap.
- `POST /api/v1/control/keys/{key}/disable` and `/enable` stop and restart a key without losing it.
- `DELETE /api/v1/control/keys/{key}` needs `confirmName` equal to the key's name, in the body or the query.
- A change to a key reaches every service within 60 s. When the answer to it says `"kv": "pending"`, it takes longer: the change is made, and nothing needs to be sent again, but until it has arrived a new key can be accepted by one request and refused with 401 by the next. Its `note` says so too.

A tenant always keeps one enabled admin key with no expiry: the last one cannot be disabled, deleted, or rotated with an overlap under an hour (409 `last-admin-key`).

## OAuth grants {#grants}

An MCP client that signs in with OAuth gets a grant: a key of kind `agent`, with the scopes a person approved, that expires with the grant. A person approves it on [a page the client opens](/docs/mcp#approve), with a key that holds `admin`; `GET /api/v1/control/oauth/grants` lists grants and `POST /api/v1/control/oauth/grants/{grant}/revoke` ends one.
