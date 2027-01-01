---
path: /docs/changelog
title: Changes and versions
description: How viz's APIs are versioned, what changed recently, and what is being added.
order: 90
group: Optional
---

## Versioning {#versioning}

The HTTP APIs are under `/api/v1/` and keep their meaning within `v1`: fields and routes are added, never changed or removed without a new version. The Prometheus-, Tempo- and Loki-compatible APIs follow those projects' own APIs. The MCP server's tool list can grow; a tool's arguments only gain optional ones. The `X-Viz-…` cost headers are diagnostics and may change.

## Recent changes {#recent}

- **December 2026.** Notifications: with only the webhook set, an alert arrives after half a minute, no longer at the next five-minute mark, and there is one message for each alert name. viz's own alert that always fires, `DeadMansSwitch`, goes only to a receiver that a route names for it; **if a service watches for it, add that route**. A slow receiver holds up nobody else. Adding or moving a route sends nothing again, and `groupKey` no longer contains a route's place in the list.
- **December 2026.** Monitors: of two with the same name and labels, the first to recover no longer ends the alert of the other. `notifies` names who hears of the alerts that fire, and `notifiesDependsOnSeries` says when it cannot be known before. `DELETE /api/v1/monitors/notifier` removes the notifier's settings, a receiver that monitors still name is removed with a warning, and `notify` takes `viz:default` without any settings. [How to receive notifications](/docs/dashboards-and-monitors#receive) and check their signature is documented, and `/openapi.json` describes the settings and the messages.
- **December 2026.** Control API: what a request asks for is done or refused, never ignored. `dryRun` takes `true` and `false` only, and an answer to a dry run begins with `"dryRun": true` and has no id for a key or a proposal that was not made; a dashboard has the revision that the change would give it. A query parameter that does not exist, a value it cannot have, or one sent twice (other than `var.<name>`) is refused with 400. Times are RFC 3339 with a zone. A settings section can be sent back as it was read, `effective` has every default, `notApplied` names what is stored and not applied, and `{}` sets a section back to its defaults. Retention of rollups is refused, since there are none. The error of a closed proposal has `proposalStatus`, and its `status` is 409. `HEAD` works, `OPTIONS` says which methods there are, and searching dashboards ignores case in every script. The audit log filtered by a dashboard has the changes that came as proposals, and every error of the agent JSON API is problem details. A PromQL query that cannot be read is a warning in the answer when a dashboard is written or proposed. The [OpenAPI document](/openapi.json) has the schema of a dashboard and of every settings section, and every status and field of the answers.
- **December 2026.** SLO monitors count every request, whatever the interval at which samples arrive, if it is under five minutes. With a sample a minute, the default of OpenTelemetry and Prometheus, they saw none and said `ok`. An SLO without data says `no_data`, and one missing minute no longer stops its fast alert.
- **December 2026.** Notifications are tried until the receiver accepts them, for as long as there is something to say, and a monitor says who has not been told and why (`lastFailure`). Webhook addresses must be `https` and public, redirects are not followed, and reads show an address without its path. The notifier's settings refuse fields that viz does not use. `dryRun` takes `true` and `false` only, on every write of monitors and rules. Very long labels are shortened in notifications, and the message says so.
- **December 2026.** Control API: `"kv": "pending"` comes after about three seconds when a change has not reached the other services yet, and viz goes on trying by itself, first after a second. A key's `expiresAt` and the end of a rotation's overlap hold to the second at every service. Old revisions are removed past 500 of a dashboard or 64 MiB of a tenant's dashboards, and the change is not refused any more. Deleted dashboards no longer count towards the limit of 2,000. Open proposals are limited for each proposer (100, 4 MiB) and tenant (1,000, 16 MiB), and closed ones are kept for 30 days, the last 1,000 or 16 MiB at most.
- **December 2026.** Sending data: a full ingest buffer is answered 503 with `Retry-After` (it was 429), and an unexpected error 503 (it was 500), because Prometheus throws away what is answered with 429, and OpenTelemetry's exporters what is answered with 500. 429 is left for the tenant's own rate for traces or logs.
- **December 2026.** PromQL: a query that does not parse is answered with the line and column of the error; a range query of exactly 11,000 steps is answered. `/api/v1/plan` counts the query's own series, says whether `max_series`, `max_step_points` or `max_samples` will refuse it, and refuses what the engine does not implement. The refusal of a query over too many series says what selects fewer.
- **December 2026.** Control API: while `agentsMayApply` is off, an agent's key applies no proposal, whoever wrote it. The names of keys and of dashboards' owners hold only characters that are shown (older names keep working). A request body nests at most 100 arrays and objects, and the `copy` operations of a patch add at most 1 MiB.
- **December 2026.** `GET /api/metrics/query` (TraceQL metrics at one time) answers one `value` for each series, as Tempo does and Grafana reads it, no longer a list of `samples`. TraceQL accepts `!= nil` for every intrinsic and for `resource.service.name`, and `nestedSetParent < 0` for root spans. `rootName` and `rootServiceName` of a trace whose root span has not arrived are empty strings, no longer nil.
- **December 2026.** Public documentation at `/docs`, every page also as Markdown; `/llms.txt`, `/index.md` for `/`, `/openapi.json` for every API, the RFC 9727 API catalog, an experimental MCP server card, and `Link` headers on every page.
- **December 2026.** Traces (OTLP, Tempo API) and logs (OTLP, Loki push and query API) in production. Retention changes take effect within minutes. Per-tenant byte rates for trace and log ingest.
- **November 2026.** The product moved to `viz.bitcru.sh`; `vis.bitcru.sh` keeps answering data paths and redirects everything else.
- **November 2026.** OAuth sign-in for MCP clients.

## Being added {#coming}

- A sign-in page, so approving an MCP client no longer needs an API call.
- Client ID Metadata Documents (CIMD) for MCP clients, beside dynamic registration.
- OTLP histograms, Prometheus native histograms and exemplars.
