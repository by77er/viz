# Monitors: rules, alerts and who is told

Review of 2026-12-24, `main` at c98a86f, on the review stage. The promises checked are those of the monitors half of
[Dashboards and monitors](../../../docs/pages/50-dashboards-and-monitors.md), the notifications setting in
[Control](../../../docs/pages/65-control.md), the ruler's paths in `/openapi.json`, `ruler/README.md` and
`anomaly/README.md`.

## Verdict

What viz evaluates is right: alerts went through pending, firing and resolved at the same evaluations as in Prometheus
3.8.0 on the same samples, recording rules were exact, and on a quiet tenant a webhook heard of an alert 0.2 s after the
evaluation that found it. Being told is the weak half: a message that a receiver refuses for a minute and a half is
given up for four hours (MON-F1), one slow receiver or one busy group makes everybody else's alerts late (MON-F5,
MON-F10), and with nothing set but a webhook an alert can take five minutes (MON-F3). And an SLO monitor over data that
arrives once a minute, which is what OpenTelemetry SDKs and Prometheus send unless told otherwise, says `ok` during a
total outage (MON-F2).

## Matrix

Ids are the tests: MON-01 to 61 are in `monitors.e2e.mjs`, MON-70 to 73 in `monitors-soak.e2e.mjs`. "By hand" means that
there is no test, and says what was run.

### Defining monitors

| Id | What a user can do | Result | Evidence |
|---|---|---|---|
| MON-01 | Create, read, list, replace and delete each kind: threshold, expression, anomaly, SLO | works | test |
| MON-02 | Try any write with a dry run | works | test |
| MON-03 | Be safe when a dry run is misspelled | broken | MON-F9, `todo` |
| MON-04 | Be told where a monitor is wrong, what is wrong and what to write | works, with a caveat | test; by hand about 45 wrong monitors, all refused with a path and a fix. Two pieces of advice cannot be followed: MON-F17, MON-F18 |
| MON-05 | Save a whole rule group, learn when it is evaluated, replace and delete it | works | test; by hand `limit`, `query_offset` and group labels, as in Prometheus |
| MON-06 | Import a Prometheus rule file, export it, import it again | works, with a caveat | test; by hand the rules of kube-prometheus 0.16.0: 223 in 36 groups, 6.3 s. A file with `with` or `query` in an annotation is refused whole, and says so |
| MON-07 | Load the export into Prometheus | broken | MON-F14, `todo`. With `?extensions=false` it loads, with no difference |
| MON-08 | Give a key only reading, only changing, or only acknowledging and silencing | works | test |
| MON-09 | Rely on another tenant not seeing or changing a monitor | works | test |
| MON-10 | Use each detector at its defaults | broken for `seasonal` | MON-F7, `todo` |
| MON-11 | See a new monitor in the list at once, and its first result within one interval | works | test; by hand 20 made and 20 deleted at the same time |
| MON-12 | Be told that a body is not an object | broken | MON-F15, `todo` |
| | Pause a monitor | not implemented | and not promised. A silence covers only alerts that fire already |

### The life of an alert

| Id | What a user can do | Result | Evidence |
|---|---|---|---|
| MON-20, 21 | Rely on `for` and `keepFiringFor`, to the evaluation | works | test; by hand five rules for eight minutes beside Prometheus 3.8.0: the same states at every evaluation |
| MON-22, 71 | Have an alert end with its series | works | test: at the next evaluation after a stale marker, five minutes after the last sample without one |
| MON-23 | See that a rule fails and why, and keep its alerts meanwhile | works | test |
| MON-24 | Choose what missing data means: `ok`, `alerting` or `keep` | works | test |
| MON-25 | Change the words of a firing monitor | works | test |
| MON-26 | Change the threshold, `for` or interval of a firing monitor | broken | MON-F4, `todo` |
| MON-27 | Try a monitor against the past, and get what it did live | works, with a caveat | test; by hand the same for four of five rules. One failing step fails the whole backtest (502), where live it is one failed evaluation |
| MON-28 | Read `/api/v1/rules` and `/api/v1/alerts` as Prometheus' | works | test; by hand Grafana 13.4.1 shows both through its Prometheus data source. `ALERTS` is not written, and not promised |
| | See when a monitor was last evaluated | works, with a caveat | by hand: the time shown can be five minutes behind: MON-F22. OPS-09 in `ops.e2e.mjs` holds it to that |
| MON-30 | Record a series and alert on it in the same evaluation | works | test; by hand 20 evaluations, equal to Prometheus' to the bit |
| MON-31 | Have a recorded series end with its source | broken | MON-F8, `todo` |
| MON-32 | Be alerted to something unusual without naming a threshold | works, with a caveat | test: warmed from the past, quiet on noise, fires at the first evaluation after the fault. It stops while the fault goes on: MON-F11 |
| MON-35 | Give an anomaly monitor a `for` | broken | MON-F11, `todo` |
| MON-33 | Be alerted when an error budget burns too fast | works | test: at the evaluation the arithmetic gives, with 10 s data |
| MON-34 | The same with data that arrives once a minute | broken | MON-F2, `todo` |

### Notifications

| Id | What a user can do | Result | Evidence |
|---|---|---|---|
| MON-40 | Hear that an alert fires and that it has resolved: as viz JSON, as Alertmanager's webhook, as a Slack message | works | test |
| MON-41 | Check that a webhook comes from viz | works, with a caveat | test. How to check it is on no page: MON-F13 |
| MON-42 to 44 | Group, wait, repeat, route, `continue`, inhibit | works | test; by hand beside Alertmanager 0.29.0 with the same config and samples: the same messages. Its repeats come every 60 s where viz keeps to the 40 s that were set |
| MON-45 | Miss nothing when a receiver answers 500 twice | works | test: the same body and Idempotency-Key until it is taken |
| MON-46 | Miss nothing when a receiver is down for longer, or answers 4xx for a while | broken | MON-F1, `todo` |
| MON-47 | Not be held up by another receiver that is slow | broken | MON-F5, `todo` |
| MON-48 | Delete a firing monitor and have its receiver told | works | test |
| MON-49 | Be told what a notifier config got wrong, and which receivers viz has | works | test; by hand 45 wrong configs. Webhook and Slack are sent; 15 other types of Alertmanager are refused by name, so none is stored and never sent. Only `email` in the settings is, as documented |
| MON-54 | Be told of a misspelled field in the notifier config | broken for four of six places | MON-F20, `todo` |
| MON-50 | Save a config that was read, without losing the signing secret or seeing it | works | test |
| MON-51 | Change one route and leave the others alone | broken | MON-F6, `todo` |
| MON-52 | Have two monitors with one name | broken | MON-F12, repaired since |
| MON-53 | See on a monitor who is told | works, with a caveat | not when the route is chosen by a label of the series: MON-F16, repaired since |
| MON-70 | Set a webhook and nothing else | works, with a caveat | up to five minutes late: MON-F3, `todo` |
| MON-60 | Acknowledge an alert, take it back; see who did | works | test. "Who" is a key's id, not its name |
| MON-61 | Silence what fires now for a while, and undo it | works | test |
| | Silence something ahead of time, for planned work | not implemented | by hand: on a monitor that does not fire the answer is 200 with `silences: []` |

### Many monitors

| Id | What a user can do | Result | Evidence |
|---|---|---|---|
| MON-72 | Have 200 monitors evaluated every minute | works | test: a round takes 8 to 27 s of the 60; "Speed" below |
| MON-73 | Have the others unaffected by them | broken | MON-F10, `todo` |
| | Have 200 monitors evaluated every ten seconds | broken | by hand: every 20 to 30 s, and nothing says so: MON-F10 |
| | Have 1,000, the most in one group, at one minute | works, with a caveat | by hand: a round takes 46 of the 60 s, and saving the group took 112 s: MON-F21 |
| | Have more than 16 anomaly monitors at their defaults | works, with a caveat | by hand: the 17th is refused: MON-F18 |

## Speed

Measured on Cloudflare on 2026-12-24 with the webhook receiver of `trial2.mjs sink-up`, one tenant, one key. An alert's
way has three parts: up to one interval until the next evaluation, the evaluation, and the message.

| What | How many | p50 | p99 | most |
|---|---|---|---|---|
| From the sample that crosses the threshold to the webhook, interval 10 s | 60 alerts | 5.1 s | 10.1 s | 10.1 s |
| From the evaluation to the webhook, same run (01:14 to 01:21 UTC) | 60 | 0.19 s | 0.41 s | 0.41 s |
| The same on the tenant left alone (02:24 to 02:39 UTC), an alert every ten seconds | 91 | 0.18 s | 0.35 s | 0.35 s |

At 02:19:59, also with nothing else running, one alert of the same kind came 10.3 s after its evaluation. I did not find
out why.

| Rules in one group | Interval | One evaluation of the group | A rule | From the evaluation to the webhook | An alert every ten seconds from a group beside it |
|---|---|---|---|---|---|
| 200 (from 02:04) | 1m | 8.1 to 8.6 s, six rounds | 40 ms | 8.2 to 8.8 s, for the first rule and the last | up to 8.5 s late |
| 200 (from 03:34) | 1m | six rounds of 9 to 10 s, six of 22 to 27 s | 43 or 120 ms | not measured | not measured. At 03:32 two evaluations in a row did not take place (MON-73) |
| 200 | 10s | 22 to 23 s | 110 ms | 24 to 32 s | 26 to 33 s late; 5 of 10 evaluations took place |
| 500 | 1m | 33 to 34 s | 66 ms | not measured | 14 of 18 evaluations took place |
| 1,000 | 1m | 46 s | 45 ms | not measured | none missed: with the 1,001st rule the tenant got more shards, and the group beside it was on another |

The same 200 rules take three times as long in one round as in another, on the same release, mostly several such rounds
in a row. I did not find out why; others were working on the stage, and one of them in the same tenant.

Nobody who only looks has to wait for any of this: with 200 rules under evaluation the list of monitors took 0.17 to
0.27 s and `/api/v1/rules` 0.2 to 0.4 s, and of a read every second for 26 minutes, four of them with 200 rules every
ten seconds, none took over 1.5 s. Saving does take long: MON-F21.

Monitors made one at a time took 0.2 s each. A group takes 1,000 rules and refuses the next with what to do; the code
allows a tenant 64 shards, each of 1,000 rules and 64 groups. No page gives any of these numbers.

## Findings

Reproduce each with its test: `node e2e/run.mjs … --only monitors --name MON-46`. Causes were read from the code at
c98a86f.

### MON-F1, blocker: a notification that a receiver refuses for a minute and a half is lost

- **Does:** a message answered with 4xx is given up at once, one answered with 5xx, or not at all, after eight tries in
  about 95 s. The alert goes on firing and nothing more is sent until `repeat_interval`, four hours unless it is set
  (MON-46). A receiver was down for ten minutes, and an alert began 20 s into them: viz never told it; Alertmanager
  0.29.0, with the same config on the same samples, did 0.5 s after it was back. One that answered 404 for its first
  90 s heard from Alertmanager 8 s later, and from viz never.
- **Also:** the monitor shows the failed message as `lastNotifiedAt` and `nextRepeatAt` four hours on. Only its history
  says `failed`. No request lists messages that were given up. And when such an alert resolves, the receiver is told of
  the end of something it never heard about.
- **Should:** an alert that fires while its receiver restarts is told when the receiver is back. Nothing in the
  documentation says otherwise, or mentions the limit.
- **Cause:** the group's log is written when a message is made, not when it is taken (`ruler/src/notifier.ts`, `flush`),
  so a message that is given up (`:661`, `:677`) counts as sent.
- **Fix:** a message that is given up takes its entry out of the log, so that the next `group_interval` makes a new one.
  Medium. Then show it on the monitor.
- **Repaired in #50** (D112): a notification waits until its receiver has accepted it, for as long as it is true, and the
  monitor says who was not told and why (`lastFailure`). On a stage on 2026-12-31 a receiver that had answered 404 for 45 s
  and one that had answered 500 for 150 s were each told within a minute of being back.

### MON-F2, blocker: an SLO monitor over data that arrives once a minute says `ok` during a total outage

- **Does:** with every request failing for half an hour and one sample a minute, a default SLO monitor has no series and
  never fires (MON-34, a backtest). Live it said `state: ok`, `health: ok`, `slo.status: ok`, and saving it gave no
  warning. The same data every 15 or 30 s fires.
- **Should:** page. One sample a minute is the default of the OpenTelemetry SDKs' exporters and of Prometheus' scrapes.
- **Cause:** `$window` is the group's interval, one minute by default, and `increase(x[1m])` needs two samples in it.
  `ruler/README.md` says that the interval should be about twice the scrape interval; the documentation and the API do
  not.
- **Also:** a window counts only when 90% of its buckets have data. Of the five one-minute buckets behind the fast alert
  that is all five, so one missing minute stops it for five.
- **Fix:** let `$window` reach back over one more interval and take the difference, or choose the interval from the
  data's own spacing when a monitor is saved, and refuse one that is too short. An SLO monitor that gets no series must
  say so, not `ok`. Medium.
- **Repaired** (D117a): a bucket is the difference of the counter's value at its two ends, so it has its events whatever the
  scrape interval, and neighbouring buckets add up to the true count. One missing minute no longer stops the fast alert, and an SLO
  without events says `no_data`. MON-34 passes, and MON-34b, new, shows both live.

### MON-F3, major: with only a webhook set, an alert takes up to five minutes

- **Does:** five alerts of a tenant that had set the webhook in the settings and nothing else came 130, 40, 250, 70 and
  200 s after their threshold was crossed, and resolutions up to 190 s late. An alert that lasted a minute was first
  heard of as resolved. In three runs that saw to it that the group's next mark was far away it took 275, 280 and 281 s
  (MON-70).
- **Should:** come after `group_wait`, 30 s, as the first alert of a group does.
- **Cause:** viz adds an alert of its own, `DeadMansSwitch`, that always fires (`ruler/src/rules.ts:449`). It goes to
  the same webhook, and the default route groups nothing, so there is one group, always open, and every alert is a
  change to it that waits for the next `group_interval`.
- **Also:** nobody is told about `DeadMansSwitch`: a new user's first message is an alert that they did not make, and it
  comes again every four hours. And whoever sets the webhook while an alert fires waits for it, 194 s in one run: the
  notifier asks for the setting only when it is handed an alert, and with nothing new that is the watchdog, every five
  to six minutes.
- **Fix:** give the watchdog a route of its own, off unless a receiver is named for it, and group the default route by
  `alertname`. Small. Describe it. Have control tell the notifier when the setting changes.
- **Repaired** (D112, "With nothing set but a webhook"): as proposed, except that the notifier asks for the setting, each
  minute for an hour after an alert began.

### MON-F4, major: editing a firing monitor tells everybody that it has resolved

- **Does:** a monitor fires at 50 over a threshold of 10. Raise the threshold to 20, make `for` longer or change the
  interval: "resolved" is sent, the alert is pending for `for` again, and then "firing" is sent (MON-26). With
  `for: 1h`, "resolved" is all that anybody hears for an hour, of a fault that is still there.
- **Should:** go on firing. Prometheus 3.8.0 does after each of the three edits, with the same `activeAt`.
- **Cause:** a rule keeps its alerts only while its name, expression and labels are the same (`ruler/src/rules.ts:198`,
  `ruler/src/ruler.ts:1508`), and `for` is applied anew to an alert that fires.
- **Fix:** match by the monitor's id, and leave an alert firing while the new expression still returns its labels.
  Medium.

### MON-F5, major: one slow receiver holds up everybody else's messages

- **Does:** eight messages to a receiver that took 9 s to answer made another receiver's messages 63, 53, 33 and 23 s
  late; three to one that takes 8 s made another's 10 to 22 s late in five runs (MON-47).
- **Should:** be independent, as in Alertmanager.
- **Cause:** the notifier sends up to 25 messages in a loop, one after the other, each with ten seconds to answer
  (`ruler/src/notifier.ts:636`).
- **Also:** `t` in the signature is when the loop began, so a message can come with a time more than a minute old. A
  receiver that refuses old signatures, as they should, refuses it.
- **Fix:** send to different receivers at the same time (a Durable Object has six connections), and sign when a message
  is sent. Small to medium.
- **Less of it since #50** (D112): five addresses are sent to at the same time, and a message is signed when it goes out. A new
  alert is still decided only when the requests that are out have ended, so it can wait for as long as one receiver may
  take, ten seconds unless it is set. On a stage on 2026-12-31, beside three messages to a receiver that takes 8 s, another's was
  14.8 s late.
- **Repaired** (D112, point 7): the alarm goes on deciding and sending while requests are out; only what goes to the same
  address waits.

### MON-F6, major: adding a route sends every firing alert behind it again

- **Does:** put a route that matches nothing in front of the others: every alert that fires on a route after it is sent
  again, under a new Idempotency-Key, and once more when the route is taken away (MON-51). Changing the last route or
  the root's times sends nothing.
- **Should:** send nothing, as Alertmanager 0.29.0 does with the same change.
- **Cause:** a route's key ends in its place in the list (`ruler/src/amconfig.ts:194`), and a group with an unknown key
  is new.
- **Fix:** number only routes that are otherwise the same. Small.
- **Repaired** (D112, point 8): the groups of a route go along when its place changes, with what they have told.

### MON-F7, major: a seasonal monitor with default parameters locks its group

- **Does:** save a monitor with `"anomaly": {"detector": "seasonal"}`. From then on every change to any other monitor of
  the group, by default every anomaly monitor at that interval, is refused:
  `anomaly.params.acceptAfter: acceptAfter must be greater than 0` (MON-10). The way out is to delete the seasonal one.
- **Cause:** the detector's own default is 0 (`anomaly/src/detectors/seasonal.ts:90`), it is stored, and the group is
  checked again as a whole, where 0 is not allowed (`ruler/src/anomaly.ts:320`).
- **Fix:** allow 0 for `acceptAfter`, where it means "choose". Small.

### MON-F8, major: a recorded series goes on for five minutes after its source ended

- **Does:** when the source of a recorded series ends, the series keeps its last value in every query for five minutes,
  and alerts on it go on firing (MON-31). A count of what is running, for example, is too high for that long.
- **Should:** end at the next evaluation, as in Prometheus 3.8.0 on the same samples. In viz a series that is written
  with a stale marker does end at once (MON-22).
- **Cause:** the ruler writes no stale marker for a series that its rule no longer returns.
- **Fix:** remember the series of the last evaluation and write the marker. Medium.

### MON-F9, major: a dry run is carried out when it is spelled or placed otherwise

- **Does:** `"dryRun": "true"` and `"dryRun": 1` in the body, and `?dryRun=TRUE`, `=yes` or nothing after it, are
  ignored: the monitor is saved, or deleted. A `DELETE` ignores its body altogether, so `{"dryRun": true}`, spelled as
  it should be, deletes the monitor (MON-03).
- **Should:** "Every write takes `dryRun` (a query parameter or a body field)"
  (`docs/pages/50-dashboards-and-monitors.md`). The control plane does read the body of a `DELETE`, so whoever uses both
  APIs will send it there.
- **Cause:** `ruler/src/http.ts:153` ignores every other value; `:394`, `:462` and `:506` (a monitor, a silence, a
  group) ask for the query only. The control plane has the first half: CTL-F1.
- **Fix:** read the body of a `DELETE` too, and refuse any other value with 422, in both the same way. Small.
- **Repaired in #50** (D112): one place reads it for every write of the monitors, from the query and from the body, a `DELETE`'s
  too, and any other spelling is refused with 422.

### MON-F10, major: one busy group makes every other alert of the tenant late, and nothing says so

- **Does:** a monitor in a group of its own was told of 0.2 s after its evaluation. With 200 other monitors at one
  minute it was up to 8.5 s, when its evaluation fell into theirs, and in another run two of its evaluations did not
  take place, so that its alert began 20 s late (MON-73); with 200 at ten seconds, 26 to 33 s, and only half of its
  evaluations took place ("Speed"). While the 200 were deleted one at a time it was up to 17 s.
- **Should:** be independent, and missed evaluations be shown. Every monitor said `health: ok`; only `lastEvaluationMs`,
  40 s old at an interval of 10 s, gave it away, and that is often old without a reason (MON-F22). Prometheus counts
  them in `prometheus_rule_group_iterations_missed_total`.
- **Cause:** a tenant has one shard until it has more than 1,000 rules or 64 groups. The shard evaluates all groups that
  are due together, and hands over their alerts after the last one (`ruler/src/ruler.ts:728`). It counts what it skips
  (`skippedTicks`) and shows it nowhere.
- **Fix:** hand over after each group, start a group without waiting for the others, and put missed evaluations into the
  monitor's `health`. Medium. Evaluating more than one rule of a group at a time would help all of it.

### MON-F11, major: the default anomaly detector takes a fault that stays for normal, and says "resolved"

- **Does:** a value went from 100 ± 1 to 130 and stayed there. The alert fired at the first evaluation and resolved a
  minute later, with an hour of history at ten seconds. At the default interval of a minute it lasts 2 minutes with an
  hour of history, 5 with six hours, 16 with all the detector keeps, even for ten times the usual value (the library run
  by itself, not on the stage); then the default `keepFiringFor` adds ten. So with `for: 2m` a monitor with less than
  about three hours of history never fires (MON-35 shows it with 55 minutes at an interval of ten seconds), and with
  `for: 30m` none ever does. Saving either gives no warning.
- **Should:** say how long it goes on. `GET /monitors/detectors`, which "says what each is for, with the evidence behind
  its defaults", does not. "Resolved" for a fault that is still there misleads whoever is on call.
- **Cause:** the scale is the 99th percentile of the deviations in the window, faults included, so a fault becomes the
  scale once it fills 1% of it (`anomaly/src/detectors/robustz.ts:165`). `ewma` stopped after eight points, on the stage
  too.
- **Fix:** leave points that were called anomalous out of the window for a time that can be set, as `seasonal` does;
  refuse or warn about a `for` that cannot be reached; say it in the detector's description. Medium.

### MON-F12, major: two monitors with the same name and labels share one alert

- **Does:** "Errors" over 10 and "Errors" over 100 watch one series. Both fire: one message. The value falls to 50:
  "resolved" is sent, though the first still fires, and nothing after it in the five minutes that were watched (MON-52).
  The first monitor shows its alert as never handed over. Saving the second gives no warning.
- **Should:** keep them apart, or say so when the second is saved. It takes no more than two people who each make a
  "High error rate" over a `sum(…)`, which has no labels.
- **Cause:** the notifier knows an alert by its name and labels only (`ruler/src/notifier.ts:276`). Alertmanager does as
  well, but Prometheus sends it each firing alert again and again, so the message is soon put right; viz hands over
  changes only.
- **Fix:** put the monitor's id into the alert's identity. Medium. Until then warn on save. Small.
- **Repaired** (D112, "Several rules, one alert"): in another way. They stay one alert, which is over when it is over for
  both.

### MON-F13, major: a receiver cannot learn how to check a signature

- **Does:** `X-Viz-Signature`, `Idempotency-Key` and the retries are on no page and not in `/openapi.json`.
  `/docs/control` offers a `webhookSecret` and does not say what it does. The body of `PUT /monitors/notifier` is
  `type: object`, "Alertmanager's route / receivers / inhibit_rules, plus delivery"; its fields, defaults and what
  differs from Alertmanager are nowhere. MON-41 follows `ruler/README.md`, which a user does not have.
- **Should:** "Both APIs are described in full, with every schema" (`docs/pages/50-dashboards-and-monitors.md`).
- **Fix:** a section "Receive notifications" with a program that checks a signature, run by the documentation's tests; a
  schema for the config. Medium.
- **Repaired**: both, and the message with its headers is in `/openapi.json` too (`webhooks`).

### MON-F22, major: a healthy monitor looks as if it had not been evaluated for minutes

- **Does:** one monitor at the default interval of a minute, which nobody read in between, was looked at 50 s after each
  evaluation. The list said that it was last evaluated 111, 171, 231, 291 and 351 s ago; only the sixth look was right,
  51 s. Every evaluation had taken place: a recording rule of `time()` in its group wrote them down. `/api/v1/rules`
  says the same as the list, and the app makes its "Evaluated … ago" from it (read in the code). The review of
  operations measured 163 s in the same way.
- **Allowed, so this is about a decision and not a mistake in the code:** after a restart the time "may be up to this
  much older than the last evaluation", five minutes (`contracts/rules.ts:722`, D95). D95 takes that for a lag that the
  next tick clears. Here it was the usual case: the next tick cleared it, and less than 50 s later it was back.
- **Why it matters:** no alert is affected, but whoever looks whether alerting is alive, by eye or with a script, is
  told that it is not. Neither the documentation nor `/openapi.json` says that the time can be old.
- **Cause:** the time is kept in memory and stored every five minutes or when something changes
  (`ruler/src/ruler.ts:1272`, `:544`). What was measured fits an object that is dropped from memory between two
  evaluations. Two looks in a later run were right, for a reason I do not know; others used the tenant around that time.
- **Fix:** take D95 up again. An idea that is not among its alternatives, and not tried: work the time out from the
  alarm when the object is loaded, since a tick sets the next one when it is done; that writes no row more. Or say in
  the API and in the app that the time can be five minutes old. Either is small.

### MON-F14, minor: Prometheus refuses the rule file that viz exports

- **Does:** every alerting rule of `GET /monitors/rulefile` has `monitor:`, which Prometheus and promtool do not know,
  and refuse (MON-07). `?extensions=false` leaves it out and says in comments what else was left out.
- **Should:** the page says "exported as a Prometheus rule file". **Fix:** mention the parameter there, or make it the
  default. Small.

### MON-F15, minor: a body of `null` is answered with 500

- **Does:** `PUT /monitors/notifier`, `PUT /monitors/groups/{name}`, `POST /monitors/backtest` and
  `POST /monitors/silences/undo` say "internal error" (MON-12). `POST /monitors` is right: 422 with what to send.
  **Fix:** the same check for all. Small.
- **Repaired in #50**: every write and both backtests answer 422 with what to send.

### MON-F16, minor: a monitor names the wrong receiver when a route goes by a label of the series

- **Does:** a route on `team`, a label that the query returns, sends the alert to the team's receiver; the monitor says
  `notifies: viz:default`, also while it fires (MON-53), and the app shows what the API says.
- **Cause:** it is worked out from the monitor's own labels. **Fix:** use those of the alerts that fire, and otherwise
  say that it depends on the series. Small.
- **Repaired**: as proposed (`notifiesDependsOnSeries`). The app shows who hears of it, and not yet that it depends.

### MON-F17, minor: `noData: alerting` with an expression advises a field that the API refuses

- **Does:** saving `{"expr": "up == 0", "noData": "alerting"}` warns: "Give the bare query (without the comparison) as
  no_data_expr". `noDataExpr` and `no_data_expr` are both unknown to the monitors API; only a rule group has it.
- **Fix:** advise `query` and `condition`, or take the field. Small.

### MON-F18, minor: a tenant can have sixteen anomaly monitors at their defaults, and the way out that is offered is closed

- **Does:** each reserves about 1 MB of the shard's 16 MiB, enough for 18 series, whatever its query returns. The 17th
  is refused: "Lower max_series … or put the rule in a group on another shard". A tenant with fewer than 1,000 rules and
  64 groups has one shard, and cannot choose another. `maxSeries: 1` works. The limit is on no page.
- **Fix:** reserve what the query returns when it is saved, or say 16 on the page and in the message. Small.

### MON-F19, minor: with an inhibition rule, a resolved alert is reported again

- **Does:** while a config has an `inhibit_rules` entry, an alert that has resolved is listed as resolved in the next
  messages of its group as well, for as long as the longest `group_interval`. Alertmanager 0.29.0 lists it once: seen by
  hand, both with the same config and samples.
- **Cause:** it is kept for the inhibition and not marked as told (`ruler/src/notifier.ts`, `forgetAt`). **Fix:** small.
- **Repaired in #50** (D112): an end is told once to a destination that has accepted it, however long the alert is kept
  (`ruler/test/delivery.test.ts`, "although the alert is kept for the inhibition rules").

### MON-F20, minor: a misspelled field of a receiver, an inhibition rule or `delivery` is ignored

- **Does:** `send_resolve: false` or `secrt` in a webhook, `chanel` in a Slack receiver, `equals` in an inhibition rule,
  `max_attempt` in `delivery`: 200, without a warning (MON-54). The end of an alert is sent though it was switched off,
  messages are not signed, and an inhibition rule without its `equal` holds back alerts it was not meant for. In a
  route, a receiver's own fields and at the top such a field is refused by name.
- **Also:** fields that Alertmanager has and viz does not act on, such as `title` and `text` of a Slack receiver, are
  ignored the same way.
- **Should:** refuse both by name. **Cause:** `ruler/src/amconfig.ts:271-283` looks only at the fields it knows.
  **Fix:** small.
- **Repaired in #50** (D112): both are refused by name, with the fields that viz takes.

### MON-F21, minor: saving a large rule group is one request of up to two minutes

- **Does:** `PUT /monitors/groups/{name}` answered after 5 to 24 s for 200 rules, 57 s for 500 and 112 s for 1,000, and
  a dry run of 1,000 after 59 s. A client that waits for a minute, as many do, got nothing for 1,000, and nothing was
  saved. Cloudflare's analytics have them as the longest requests to the ruler that night (22.9 to 112.3 s, 02:06 to
  03:07 UTC), with 7 to 15 ms of CPU: the rest is waiting.
- **Cause:** the request waits for the query service. Every expression is sent to `/api/v1/plan`, four at a time
  (`ruler/src/ruler.ts:1393`), once to check the group and once more to save it (`ruler/src/http.ts:249`, `:252`), at 50
  to 240 ms each.
- **Not measured:** whether reading the monitors is held up while a large group is being saved. While one is evaluated
  it is not ("Speed").
- **Fix:** do not ask again what the check has just been told, which halves it, and ask for many expressions at once.
  Small to medium.

### Smaller things

- Nothing in a message leads to the monitor: `generatorURL` is empty, and `externalURL` unless the config has
  `external_url`.
- `notify: "viz:default"` is refused as long as the tenant has no config of its own, though the monitor says that it
  notifies it.
- A receiver that a monitor names in `notify` can be removed without a word. The alert then goes by the routes, and the
  monitor cannot be edited before its `notify` is changed.
- Once there is a config there is no way back to none: `DELETE /monitors/notifier` is 405.
- The notifications setting cannot be saved as it was read: `webhookSecretSetAt` is refused.
- Saving one monitor also returns the warnings of the others in its group.
- A dry run of a group that would need another shard leaves that shard's key, `service:viz-ruler/4`, in the tenant's
  list of keys.
- `"duration": "forever"`, `"60"` and `"-1m"` for a silence are answered "duration is required".
- `expr` without a comparison is saved without a word, and fires for every series. (An expression that the engine cannot
  run is, too: the code review has that.)
- `GET /monitors/detectors` speaks to viz's developers: "design D33", "The next release stores the window as Float64
  ring blocks".

## Where the documentation, the OpenAPI document and the behaviour disagree

| Documentation | OpenAPI document | Behaviour |
|---|---|---|
| "Every write takes `dryRun`" | boolean | another spelling is carried out: MON-F9 |
| "exported as a Prometheus rule file" | `extensions` is described | Prometheus refuses it without `extensions=false`: MON-F14 |
| "described in full, with every schema" | not the notifier's config, not a message, not its headers | MON-F13 |
| "answers when it would have been pending and firing" | the same | not when one step of the range fails |
| `webhookSecret` "write-only" | the same | it signs every message, which neither says |
| | "alert state follows rules whose name, expression and labels are unchanged" | so it does, and a longer `for` ends it as well: MON-F4 |
| | | `DeadMansSwitch`, the watchdog that is added to every tenant, was on no page: MON-F3 |

## Not tested

- **One slow query in a rule.** No expression over the little data here took longer than 0.6 s. The same path is busy
  with many quick rules in MON-F10; the time limits of a rule and a group are tested in `ruler/test/`.
- **Groups that move between shards** when a tenant gets more than 1,000 rules or 64 groups. That it gets more shards
  was seen ("Speed").
- **A real Slack.** The message was checked at the webhook receiver.
- **`email` in the settings**: stored and not sent, as the page says.
- **Seasonal and SLO monitors over days.** A sample can be written at most an hour late, so there was never more than an
  hour of history. What the detectors do with weeks is in `anomaly/README.md`, on public data.
- **Investigations** (`startInvestigation`): the field is stored and read back. What it starts was not looked at.
- **The pages of the web app**: the app review.

Some results are with the lead and will be added here when what they are about has been fixed.

## What I ran

- On 2026-12-24, 00:33 to 04:48 UTC, from the review machine: Node 22.24.0 and the harness in `e2e/`. Beside viz, with
  the same rules and samples: Prometheus 3.8.0, Alertmanager 0.29.0 and Grafana 13.4.1, each a separate program fetched
  for the purpose.
- `monitors.e2e.mjs`, four runs in a row from 02:47 to 03:19 UTC: 30 passed, none failed, 14 known defects (13 in the
  first two, before MON-54 was added), about six minutes each.
- `monitors-soak.e2e.mjs`, twice in a row from 05:13 to 05:34 UTC: 2 passed, none failed, 2 known defects (MON-70, MON-73),
  about eleven minutes each. Before that it had passed once: in the run after, MON-70 passed with its defect still
  there, because of a fault of its own, now corrected, and so did a test about MON-F22 that depended on luck, now taken
  out. In three earlier runs MON-72 failed because it believed the time that MON-F22 is about; it now goes by what the
  group itself wrote, and has passed since.
- The webhook receiver, `viz-review-sink`, is `deploy/trial/sink/`, changed for this review: it keeps what it received
  in a Durable Object for each tag, so that a test can read it at once, and can be slow or refuse for a while. It
  expires on 2026-12-26 at 06:00 UTC; `trial2.mjs sink-down --stage review` removes it earlier.
- Load: at most 70 samples a second; 200 monitors every ten seconds for three minutes, 500 and then 1,000 every minute
  for three. Cost, modelled: under $0.50. The receiver is recorded in `spikes/s23-platform-review/webhook-receiver.md`.
