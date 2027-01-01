# Design review: the app when something is wrong (`app-told-truly`, 80ba5e79)

**Verdict: reject.** Each finding says below how it was repaired; the second look is still to come.

 One blocker and four majors. The direction is right and most states are much better than before; the blocker and the majors are
small, local repairs. Re-image `monitor-no-network`, `monitor-deleted`, `dashboard-no-network`, `panel-not-updated`, and add the two missing states of M2.

Pictures: `compare/…` are the author's (`design-system/reviews/app-told-truly/compare/`); `pics/…` are mine (not kept here), taken on a copy
of 80ba5e79 with the mock, on 1 January 2027. "Before" is a build of 92ef60f9 that I made and ran the same way. Nothing here is a measurement of speed.

## Blocker

### B1. A monitor that cannot be read goes on counting how long it has been firing
- **Where.** `pics/monitor-off-1h.png`: one hour without a network, the head says "Firing since 09:47 (1 h 37 min)" and, two lines on, "Not updated for 1 h".
  `pics/monitor-deleted-20min.png`: a monitor deleted 20 min ago says "Firing since 09:47 (57 min)" and "repeats at 13:47". Already visible in
  `compare/monitor-deleted-*` (39 min, from a reading of 10:24, which was 37 min) and `compare/key-refused-*`.
- **Rubric.** Stale data: after a request failed, does every label on the old data, its age included, still describe the data drawn? (blocker)
- **Why it matters.** It is the largest line on the page under the name. viz knows only that the monitor was firing at the last reading, 37 min in. It may have ended
  since, and a deleted one fires no more. A growing number reads as live.
- **Instead.** While the monitor is behind, the duration ends at the last reading, and the words say so: "Was firing at 10:24, since 09:47 (37 min)". For a deleted
  monitor also drop "repeats at 13:47". In the list, "Fires at 10:30 if it holds" has the same fault once 10:30 has passed unread (seen in the list's text after 1 h).
- The duration also grew before this change. It counts here because saying what is so, and how old it is, is what the change is for.
- **Repaired**: what a monitor did ends at the last reading, in the head, the text form and the band over its firing: "Was firing at 10:24, since 09:47 (37 min)", however long ago that was; the other states have such words too. A deleted monitor has no "repeats at" and no next try. "Fires at … if it holds", a silence's end and a repeat go when their time has come unread, in the list, its text and the head.

## Majors

### M1. A deleted monitor's page says two different things about how old it is
- **Where.** `compare/monitor-deleted-light-1440.png`, `-400`, and `pics/monitor-deleted-20min.png`. The banner: "What you see is from 10:24." The chart under it: "updated just now",
  an axis that ends at 10:44, and it goes on being read every 30 s. The same with a key that may no longer read monitors but may read metrics (`pics/s-scope-320.png`).
- **Rubric.** Consistency: do figures shown together agree with each other? (major; nobody acts on the wrong one, since the actions are gone)
- **Instead.** Either stop reading the chart when the monitor is gone, so that the banner is true of the whole page, or limit the sentence to what it is true of:
  "The monitor's state is from 10:24. The chart is still updated." The chart's shaded "Firing since" band must then end at the last reading too.
- **Repaired**: the chart is not read again once the monitor is gone or may not be read; its line, axis and band end at the page's last reading, and no other range is offered.

### M2. Without a network, one press takes away what the banner says stays
- **Where.** Steps: open the page, cut the network, then
  (a) Explore, press Run query: the chart disappears (`pics/explore-run-after.png`). Before this change it stayed (`pics/explore-run-before.png`, 11 s after the press; still there after 54 s);
  (b) a dashboard, press "1 h": all twelve panels lose their figures, and "viz did not answer. Check your connection, then try again. Cannot reach the API: Failed to fetch" stands twelve times
  (`pics/range-offline-dash.png`); (c) a monitor, press "1 h": the chart goes (`pics/range-offline-mon.png`).
  Above each of them: "What you see stays on screen".
- **Rubric.** States, and the system's rules: "Offline: say so once; keep everything already loaded usable", and after a failed request the head says "Showing the previous query".
  (major; (a) is a step back)
- **Instead.** While the connection is lost, keep the earlier result with its range and age, and say "Showing 07:24 to 10:24, the previous range", which the panels can already say while they wait.
  The banner gives the reason once. Going back in the browser does bring the dashboard's figures back with their age, so they are still held.
- No picture of the change shows this state. Add (a) and (b) to `told-shots.cjs`.
- **Repaired**: Explore, a dashboard, a monitor and the two lists keep the earlier answer with its own range, query and age; the reason stands in the banner; what was asked for is read by itself when the connection is back. `compare/dashboard-other-range-*` and `compare/explore-other-query-*` are new.

### M3. The banner for no network does not say what is wrong or what to do
- **Where.** `compare/list-no-network-*`, `monitor-no-network-*`, `dashboard-no-network-*`. "viz is not answering. What you see stays on screen; this page tries again every 10 s."
- **Rubric.** Feedback: meaningful, accurate and useful (major). Words: what happened, then what to do.
- **Why.** The pictures show a device without a network, and the words blame viz. Somebody on call would think that the monitoring is down and start on that. The app's own other
  screens have the missing half ("Check your connection"), and on a page opened while offline both stand under each other (`pics/nav-offline.png`), where "What you see stays" refers to nothing.
- **Instead.** When the browser says it is offline: "This device has no network. …". Otherwise: "viz does not answer. Check your connection. …". Then "What you see is from before; this page tries
  again every 10 s."
- **Repaired**: "This device has no network. …" when the browser says so, else "viz does not answer. Check your connection. …". The half about what you see is left out on a page that has nothing from before, and such a page no longer repeats the reason.

### M4. A panel that could not be updated does not say why
- **Where.** `compare/panel-not-updated-*-400.png`: the panel says "Not updated for 43 s" and no more. The reason is in a small grey sentence under the dashboard's title, which is off the screen.
  At 1440 the sentence has neither a mark nor the names of the panels (`compare/panel-not-updated-light-1440.png`), and the panel's earlier "Run this panel again" is gone.
- **Rubric.** Feedback: useful (major). The system: "after three failures the panel head says 'Not updating' with the reason".
- **Why.** For "viz is busy" one line is enough at 1440. For a reason that belongs to a panel (the query reads too much, or has an error) the line reads "5 of 12 panels are not updated: the query has an error",
  and the reader must look for the five and cannot learn which error.
- **Instead.** The reason in the panel, in the meta or under it ("Not updated for 43 s: viz is busy"), except while the banner already gives it. Keep the summary, with the warning mark.
  For reasons that time does not repair, the server's words and a way to try again in the panel.
- **Repaired**: the panel says why ("Not updated for 42 s: viz is busy"), unless the banner does. A reason that time does not repair adds viz's own words and "Try again" in the panel; a monitor's chart does the same. The line under the title has the warning mark.

## Minors

- **m1. The banner can flash, and moves the page twice.** An outage of 150 ms shows the red banner for 160 ms, and one of 600 ms for 615 ms. Each time the page moves down and up again by 70 px at 1440
  and 90 px at 400 (layout shift 0.041 and 0.085 each way, at the top of a dashboard; a scrolled page keeps its place). A phone that changes network does this. A screen reader is interrupted by an alert and never told
  that it is over. Wait about a second before the banner shows, keep it for at least two, and announce the end politely. (Feedback; Screen reader)
  **Repaired**: the banner comes a second after the connection is lost and stays two at least; "viz answers again." is announced politely. An outage of 150 or 600 ms shows nothing and moves nothing.
- **m2. "Could not notify …: HTTP 405; the next try is at 13:47."** (`compare/delivery-failed-*`) Clear about what happened, and the right place. It does not say what follows: nobody has been told, for four hours.
  Add it: "Nobody has been told. Tell them yourself, or correct the receiver." "HTTP 405" alone means nothing to most readers: "the receiver refused it (HTTP 405)".
  The list of monitors has no sign of it at all: the row says "Notifies checkout-oncall" as if all were well, and the list is where one looks first. (Words, Feedback)
  **Repaired**: "Could not notify …: the receiver refused it (HTTP 405); the next try is at 13:47. Nobody has been told. Tell them yourself, or correct the receiver." The list says it on the row (`compare/delivery-failed-list-*`) where the API gives it there.
- **m3. "Not updated for …" sits 2 px below its line,** and its full stop floats above the baseline (`pics/baseline.png`; every picture with it in a page head, and "every 30 s" beside it in the chart's head).
  In the sentence it also follows "13:47." with hardly a space. (Detail)
  **Repaired**: the mark is part of the line, the words and the full stop stand on its baseline, and there is room before it. The chart's head is the same.
- **m4. "The times on this page are by viz's clock instead."** (`compare/wrong-clock-*`) Hard to read, and no next step. "This device's clock is 5 min ahead. This page uses viz's time. Set the device's clock to correct it."
  "ahead" is in mono with the number; only "5 min" is a quantity. (Words, Type)
  **Repaired**: the proposed words; only "5 min" is a quantity.
- **m5. Help has British spelling in a sentence that the change rewrote**: "have a colour", "the grey band" (`compare/help-*`). "color", "gray". "Text form says the panel in sentences" is hard to read: "Text form describes the panel in sentences." (Words)
  **Repaired**: both, and the same word under a dashboard's legend.
- **m6. The same banner has two places.** "Your key no longer works" is above the title on monitors and lists, and under the title and its buttons on a dashboard (`pics/key-refused-list-400.png`, `pics/key-refused-dashboard-400.png`).
  Refresh is taken away on the monitor and stays on the dashboard. On a phone this banner is 16 px under the one above it, the one for no network 24 px. (Consistency, Detail)
  **Repaired**: above the title everywhere, without Refresh or other ranges, and as far under the banner above it as the one for no network (24 px, on a phone 16).
- **m7. "Read as 16 Dec 07:25 to 10:25 (now)" moves on while nothing is read** (`compare/dashboard-no-network-*`, `monitor-no-network-*`; after an hour "08:24 to 11:24 (now)" over a chart that ends at 10:24).
  It explains the fields, and each panel and axis has its own true range, so it is no more than a minor. Hold it at the last reading. (Stale data)
  **Repaired**: it holds at the last reading and is not called now, in Explore too.
- **m8. "Cannot reach the API: Failed to fetch"** stands under every failure for lack of a network (`pics/ack-offline-1440.png`, `pics/nav-offline.png`). These are the browser's words, not the server's, and add nothing. Leave them out. (Words)
  **Repaired**: left out everywhere, also on the sign-in form.

## Nits
- **n1.** "This time range is empty" (`compare/empty-range-*`) does not match the fields' "To is not after From". "This time range ends before it starts" needs no second reading.
  **Repaired**: as proposed, on Explore and on a dashboard.

## Older than the change, found on the way (not counted in the verdict)
- **p1.** A receiver's name of 43 characters without a hyphen or a space makes a monitor's page scroll sideways: 455 px wide at 320, 456 at 400 (`pics/long-name-failed-320.png`, where the new sentence is cut too). The same widths before the change.
  The rubric's level for this row is blocker, so it needs its own repair: such names must break anywhere, in the head, the history and the labels.
  **Repaired**: such names break anywhere; checked at 320 and 400 px with a monitor, a receiver and a label value of 60 characters each, in the list and on the monitor's page.
- **p2.** In forced colors the solid marks (critical, warning) are not drawn, and the hollow ones are (`pics/forced.png`). The words carry every state, so nothing is lost but the emphasis. It belongs to the system's mark.
  **Not repaired here**: it belongs to the design system's mark and is repaired there.
- **p3.** Opening a dashboard or pressing Refresh puts "0 of 12 panels loaded" to "11 of 12" through a live region, twelve changes within half a second. Automatic reading does not. Announce the start and the end.
  **Repaired**: the live region says "Loading the panels." and what came of it. The count is still drawn.

## What held
- All 48 pictures, both themes and widths. No color outside actions, marks and series; at most one blue button; dark holds on its own.
- Figures keep their value, range and age when the automatic reading or Refresh fails, and two refused panels beside ten good ones are easy to find at 1440.
- Two states at once: refused panels and no network leave one reason in each place and come back in order. A recording keeps its own words, gets no false age, and its banner and the one for no network stack without harm.
- Recovery: in my runs without a moved clock the banner went about 0.1 s after the network returned, and the pages read again. In one run with a moved clock it was still there after 1.5 s; six repeats of those steps, four with a moved clock, did not show it again.
- Acknowledge without a network: "it is not known whether the monitor is acknowledged", then, once read, "Not acknowledged … Notifications go on." Exact and useful. The notice still moves the buttons (342 px at 1440), less than before (759 px).
- Keyboard: after the actions vanish, focus goes to "Monitors" with a visible ring, and Sign in or "See every monitor" is three presses of Tab on.
- Finger: every control in the banners and the head has 44 px of height at 320 and 400.
- 320 and 720 px, and 720 x 450 at two device pixels (a 1440 window at 200%): no sideways scroll with ordinary names.
- Screen reader: one alert per banner, no announcement each second. Both range fields are marked invalid and carry the sentence that explains it. axe finds nothing on a monitor and a dashboard without a network and on the empty range, both themes at 400.
- Sign-in after a refused key says why and comes back to the same address. Empty range, the keys table, and Help in points are each a clear improvement.

## Not checked
- Speed, and whether the token check passes: I ran neither `speed.mjs` nor `check.mjs`.
- A real screen reader, a real phone, Firefox and Safari. What is said comes from watching the live regions in Chromium.
- Reduced motion by measurement: one monitor page was opened with it and lost nothing that I saw.
- The real services: everything ran on the mock. Whether viz's `Date` header gives the clock banner in production was not seen.
- Before the change, only Explore, a failed Acknowledge and long names were run; for the other states I used the author's "before" pictures.
- Two different refusals on one dashboard, and a wrong clock together with no network.
