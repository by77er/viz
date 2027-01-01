# Design review: notifications, in the public documentation (D112)

Page: `/docs/dashboards-and-monitors`, from "Notifications" to "Routes". I did not write it. I read it running, before and after, at 1440, 400 and 320 px in both themes, against the design system and its rubric. Where an example's truth decides what a reader gets, I read the notifier's and the monitors' code. Images are the `dashboards-and-monitors-<theme>-<width>.png` of this change.

## Verdict: approve with changes

No blockers, two majors, five minors, two nits. Both majors are repaired with words and heading levels, and **no second look is needed** if the author agrees to them.

The new order is right: what happens with only a webhook, then several receivers, then the silent case, then the program that receives. It is a large step from the five paragraphs before.

## Majors

### N1. The example for serious alerts misses the serious alerts that viz makes itself

- **Rubric:** Consistency (a person would act on the wrong one). **Place:** "Send alerts to several receivers", the example; `…-light-1440.png`.
- The example sends `severity="critical"` to the second receiver. The page never says where `severity` comes from, and its own monitor example has none. A reader who copies the route and that monitor gets every alert at the webhook.
- It is worse for the other kinds. An SLO monitor sets `severity` itself, to `page` or `ticket`, and refuses a label of one's own (`ruler/src/slo.ts`). An anomaly monitor knows `page`, `ticket` and `info` (`ruler/src/anomaly.ts`). Neither is ever `critical`. So the page of a fast-burning SLO goes past the on-call receiver, and nothing says so.
- **Repair:** use the word viz uses, in the example, its title and its test: `"matchers": ["severity=\"page\""]`, title "Alerts that page go to a second receiver (dry run)". Before the example:

  > A route goes by the labels of an alert. An SLO monitor sets the label `severity` itself: `page` when the error budget burns fast, `ticket` when it burns slowly. An anomaly monitor has `page`, `ticket` or `info`. A threshold or an expression has the label only if you give it one: `"labels": {"severity": "page"}`.

  And after it: "To see who would hear of a monitor, read its `notifies`."

### N2. None of these sections is in the table of contents

- **Rubric:** Hierarchy. **Place:** the contents at the left at 1440 px, the "Contents" disclosure at 400 px.
- The contents show "Dashboards" and "Monitors" and nothing under them. "Notifications" is a third-level heading under "Monitors", about 1,150 px below it at 1440 px and 1,700 px at 400, and the new sections run on for another 5,250 and 6,550 px. The README of this change says that each section has a place in the contents. It does not.
- Someone who wants to be told when something is wrong sees no word for that anywhere in the contents.
- **Repair:** make "Notifications" a second-level heading, after the routes of monitors, with the five sections under it at the third level. The anchors stay as they are, so no link breaks. Under it, one line of links, since the contents show only the second level: "[Several receivers](#receivers) · [When viz falls silent](#dead-mans-switch) · [When a receiver does not answer](#delivery) · [Receive notifications](#receive)". Correct the README's sentence.

## Minors

### N3. The route for `DeadMansSwitch` is a fragment, and does not say where it goes

- **Rubric:** Words. **Place:** "Be warned when viz falls silent"; `…-light-400.png`.
- The block is one route, without the settings round it. `heartbeat` is a receiver that exists nowhere on the page. Since `PUT` "replaces all the settings there are", someone who sends only this block is refused, and someone who sends only this route in a new document loses the others.
- The reader whose service gets the alert no more finds no word here that something changed. Only the changelog says it.
- **Repair:** after the first sentence: "Until January 2027 it went wherever your other alerts went. If a service watches for it and has gone quiet, it needs this route." Before the block: "Read your settings with `GET`, add this to `route.routes` and the receiver `heartbeat` to `receivers`, and `PUT` the whole." Show the receiver in the block too.

### N4. "How often" has numbers but no names

- **Rubric:** Words. **Place:** the first paragraph of "Notifications".
- 30 seconds, five minutes and four hours are given, and "settings of your own can group them otherwise", but not that the times can be changed too, nor by which fields. `repeat_interval` appears first under `DeadMansSwitch`, and `group_wait` nowhere.
- **Repair:** replace the sentence with a list, and say under it "Settings of your own can change each, for all alerts or for one route.":

  > - The first message comes 30 seconds after an alert fires (`group_wait`).
  > - Changes come at most every five minutes (`group_interval`).
  > - While it goes on firing, a repeat comes every four hours (`repeat_interval`).

### N5. The first paragraph starts with a condition and ends with a rare case

- **Rubric:** Hierarchy, in part. **Place:** "Notifications", first paragraph; eleven lines at 400 px.
- It does not say first what to do. "With nothing set but the tenant's webhook" assumes that the reader has set one. "Is told of it within about a minute if the alert began in the last hour, and within about six otherwise" has to be read twice.
- **Repair:** begin: "To be told when something is wrong, set a webhook: an address viz sends a message to. It is `webhookUrl` in [the notifications setting](/docs/control#notifications). Every alert then goes there, in one message for each alert name (`alertname`)." End: "If you set it while an alert is firing, the first message takes up to about six minutes."

### N6. The paragraphs about resending say one thing twice and hide another

- **Rubric:** Words. **Place:** "When a receiver does not answer"; `…-dark-400.png`.
- That every copy has the same `Idempotency-Key` stands here and again under "Receive notifications", where it is needed. The redirect paragraph packs three times into one sentence: "only after `repeat_interval` (the end of an alert after four hours at the latest, for a day), or when the settings change".
- What a person wants here, how to see that a message did not arrive, is the last sentence of the first paragraph.
- **Repair:** open with "To see whether a message arrived, read the monitor: `lastNotifiedAt` is when somebody was last told, and `lastFailure` says which destination was not, why, and when viz tries again." Drop the copies paragraph and write "(see [Receive notifications](#receive))". For redirects: "Redirects are not followed, so give the final address. A delivery answered with a redirect counts as failed. Because the message may have arrived, viz does not send it again at once but after `repeat_interval`, or when the settings change. The end of an alert is sent again within four hours, for a day."

### N7. Two bullets under the example need the code to be understood

- **Rubric:** Words. **Place:** "A monitor can choose." and "What `GET` shows."
- "While it fires, the receivers of its alerts; before that, those that its own labels lead to, with `notifiesDependsOnSeries` if a route goes by a label that only the series have" has to be read three times. "For an address where it points and a mark" does not parse at first.
- **Repair:** "**A monitor can choose its receiver** in `notify`: one from the settings, or `viz:default`. To see who hears of a monitor, read its `notifies`. If that depends on a label that only its series have, `notifiesDependsOnSeries` is there too." And: "**`GET` hides secrets.** For a webhook secret it shows only `has_secret`. For an address it shows the host and a mark in place of the path: `https://hooks.example.com/…#7f3a9c21…`. Leave both as they are and `PUT` the answer back: viz keeps the stored address and secret."

## Nits

- **N8.** The title "Critical alerts to a second receiver dry run" runs together; put "(dry run)" in brackets or leave it to the sentence below.
- **N9.** "Everything else to the webhook" and "everything goes to the tenant's webhook again" are not true of `DeadMansSwitch`. "Every other alert of your monitors" and "all alerts of your monitors" are.

## What held

- **A phone:** no sideways page scroll at 400 or 320 px. Code stays in strips that scroll, with the edge showing and a Copy button for each. In the settings example nearly everything that matters is visible without scrolling.
- **Receiving:** the message first, then the two headers, then a whole program in two languages. What is signed is described in the order in which the programs build it, and the two agree with each other and with the text. The closing sentence on ten seconds and on TLS is what a person would otherwise find out the hard way.
- **The dry run** is explained directly under the example, and the warning that `PUT` replaces everything stands before it.
- **Both themes** read alike; no class, colour or component is new. Links from the settings page and the changelog land on the right headings.

## Not looked at

- Nothing was sent, no settings were written and neither program was run. Times and limits were not checked against the code; the severities were.
- A screen reader, forced colours, and browsers other than Chromium. The rest of the page, except where these sections touch it.

## What became of it

All nine are taken, most of them in the words proposed here. The pictures in `compare/` are of the page after that.

| Finding | What was done |
|---|---|
| N1 (major) | The example routes `severity="page"`. Above it stands where the label comes from, for each kind of monitor. A test holds the list against the two monitors' code |
| N2 (major) | "Notifications" is a second-level heading after the routes of monitors, with a line of links to its four sections |
| N3 | The example is whole settings, with the receiver; above it, how to add the route to settings of one's own, and what changed in January 2027 |
| N4, N5 | The section begins with what to set, then the three times with their names. A test holds them against the notifier's defaults |
| N6 | The section begins with how to see whether a message arrived. The paragraph about copies is a half sentence with a link |
| N7 | Both bullets in the words proposed |
| N8 | "(dry run)" in brackets, also in the three other titles that have it |
| N9 | "Every other alert of your monitors", "all alerts of your monitors" |
