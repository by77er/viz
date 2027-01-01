---
path: /docs/concepts
title: Concepts
description: What the words on these pages mean, what each part of the app is for, how fresh data is and how long it is kept, and what viz does not do.
order: 12
group: Start
---

## Whose data it is {#whose}

- A **tenant** is your organization's own space in viz: its data, dashboards, monitors, keys and settings. No other tenant can see into it.
- A **key** opens one tenant. Programs send it with every request, and you sign in to the app with one.
- The **scopes** of a key say what it may do there. `write` sends data, `read` queries it, and [seven more](/docs/keys-and-scopes#scopes) cover dashboards, monitors and administration.

## What you send {#data}

- A **metric** is a number that is measured again and again, such as a temperature or a count of requests. **Labels** tell its measurements apart: `job="checkout"`, `code="500"`. Each different set of labels is one **series**, and one measurement in it is a **sample**.
- A **log line** is a text with a time. Lines that have the same labels form a **stream**.
- A **trace** follows one request through your services. Each step of it is a **span**, with a start, an end and attributes.

## What you make {#make}

- A **dashboard** is a page of **panels**. Each panel has a query and a way to draw it. Every change is kept as a **revision**, so you can go back. A change that waits for a person to accept it is a **proposal**: that is how agents change dashboards.
- A **monitor** is a query and a condition that viz checks every minute, or as often as you say. While the condition holds, the monitor has an **alert** for each series that breaks it. The alert is **pending** if you asked viz to wait a while, then **firing**, and in the end **resolved**.
- A **rule group** is a set of monitors that are checked together, in order. A Prometheus rule file is made of them.
- A **receiver** is where viz sends word of an alert: a Slack channel, or an address of your own.
- A **connection** is what an AI agent has once a person let it in: a key of its own, with only the scopes that this person allowed.

## In the app {#app}

| Section | What you do there | What it cannot do yet |
|---|---|---|
| Explore | Run a PromQL query and see it as a chart, a table or text. Share its address | Show logs and traces. Read them in Grafana or over HTTP |
| Dashboards | Look at dashboards | Make or change one. Use the API or an agent |
| Monitors | See what fires and why, acknowledge it, silence it | Make or change one. Use the API |
| Settings | Make, rotate, disable and delete keys | Retention, limits and notifications. Use the API |

The pages for that are [Query](/docs/query), [Dashboards](/docs/dashboards), [Monitors](/docs/monitors) and [Settings](/docs/control).

## How fresh, and for how long {#time}

- What you send can be queried a second or two later.
- viz takes samples up to {{duration:limits.ingest.acceptBackMs}} old, and logs and spans up to {{duration:limits.ingest.logAcceptBackMs}} old. It refuses older ones and says so.
- A query for one moment finds a metric's last sample for five minutes, as in Prometheus. After that its answer is empty. The sample is still there: ask for a range of time.
- Everything is kept for 30 days, unless [your settings](/docs/control#retention) say otherwise.

## What viz does not do {#not}

- It does not fetch data. Your programs send it, by themselves or through a Collector, Prometheus or Alloy.
- It sends alerts to Slack and to addresses of your own, not by email or telephone.
- It has no search over everything at once. You ask metrics with PromQL, logs with LogQL and traces with TraceQL.
