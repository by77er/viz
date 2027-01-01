---
path: /docs/keys-and-scopes
title: Keys and scopes
description: Make a key, choose what it may do, replace or stop it, and see which applications you let in.
order: 60
group: Administer
---

Programs send a key with every request, and you sign in to the app with one. A key opens one tenant. Its scopes say what it may do there.

It goes into the header `Authorization: Bearer <key>`. A tool that knows only user names and passwords can send it as the password, with any user name.

## Make a key {#create}

The examples on these pages take the key from the variable `VIZ_KEY`, and one that has `admin` from `VIZ_ADMIN_KEY`. [This line](/docs/getting-started#get-a-key) puts a key into such a variable without showing it.

In the app, open Settings, then Keys. Or use HTTP, with a key that has `admin`. This makes one for an AI agent that reads and changes nothing:

```sh title=Make_an_agent_key check=curl
curl -sS https://viz.bitcru.sh/api/v1/control/keys \
  -H "Authorization: Bearer $VIZ_ADMIN_KEY" \
  -H "Content-Type: application/json" \
  -d '{"name": "claude-readonly", "kind": "agent", "scopes": ["read", "dashboards:read", "monitors:read"]}'
```

The new key is in `secret`. Copy it now: viz keeps only a hash of it, and cannot show it again.

- **Name:** up to 80 characters, for whoever reads the list of keys later.
- **Kind:** `agent` for an AI agent, and `key` for a person or any other program.
- **End:** with `"expiresAt": "2027-02-01T00:00:00Z"` the key stops by itself at that time, which must be at least five minutes away.

## Scopes {#scopes}

| Scope | What a key with it may do |
|---|---|
| `write` | Send metrics, logs and traces |
| `read` | Query them |
| `dashboards:read` | Read dashboards, their earlier versions, and proposals |
| `dashboards:write` | Also propose a change or a new dashboard, and try either with a dry run |
| `dashboards:apply` | Also change, delete and restore dashboards, and accept proposals |
| `monitors:read` | Read monitors, alerts, silences and who is told, and run backtests |
| `monitors:write` | Make, change and delete monitors, and set who is told |
| `monitors:ack` | Acknowledge and silence alerts |
| `admin` | Make and stop keys, change settings, read the audit log, let applications in, and everything that `dashboards:apply` may do |

- **`admin` is not everything.** It does not send data, query it, or reach monitors. Give the key those scopes as well. To an agent's tools it gives nothing.
- **The monitors' scopes stand alone.** A program that makes monitors and reads them needs both `monitors:write` and `monitors:read`. Of the dashboards' three, each has those above it.
- **A dry run needs the scope of the change that it tries.**

`GET /api/v1/control/whoami` tells any key its name, its kind, its scopes and its tenant.

## Replace, stop or delete a key {#lifecycle}

`GET /api/v1/control/keys` lists them. `{key}` below is the `id` in that list. It begins with `k_`, and is not the key that you send.

| You want to | Send |
|---|---|
| Replace its secret | `POST /api/v1/control/keys/{key}/rotate` |
| Stop it for a while | `POST /api/v1/control/keys/{key}/disable`, and later `/enable` |
| Delete it | `DELETE /api/v1/control/keys/{key}` with `{"confirmName": "its name"}` |

Replacing changes all of the string that you send. The name, the scopes and the `id` stay. The old secret stops at once, unless you send `{"overlapSeconds": 3600}`: then it is good for another hour, and your programs can change over without a gap. A week is the most.

A change reaches every service within a minute. Until then a new key can be accepted by one request and refused by the next. If the answer has `"kv": "pending"`, it takes longer; do not send the change again.

You cannot lock yourself out: the last enabled key that has `admin` and no end cannot be disabled or deleted (409 `last-admin-key`).

## Keys for agents {#kinds}

Give each agent a key of its own, with `"kind": "agent"` and only the scopes that it needs. Its changes are then shown as an agent's. Its changes to dashboards become proposals that a person accepts, unless you turn on [`agentsMayApply`](/docs/control#general).

## Applications that signed in {#grants}

An application that signs in over MCP gets an agent's key of its own, with the scopes that a person allowed on [the page it opened](/docs/mcp#approve). We call that a connection.

- `GET /api/v1/control/oauth/grants` lists them: which application, which scopes, and who let it in.
- `POST /api/v1/control/oauth/grants/{grant}/revoke` ends one at once.

A connection ends after {{n:oauth.lifetimes.grantDays}} days at the latest. It rests while the key that allowed it is disabled, and ends when that key is deleted.
