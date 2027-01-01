# Design review: the public demo as a recording

Head 3c951544. Judged against `design-system/project/review.md`: the committed images first, then the page running locally (mouse, keyboard, 400 x 800 with touch, both themes, a New York time zone, and a reader's clock set to February 2027). One round.

The text is the reviewer's. The line "Disposition" under each finding was added by whoever repaired it, and is not the reviewer's judgement.
Images named here under `compare/`, `states/` and `dashboards/` are those of 3c951544; the ones in this folder now show the repairs.

## Verdict: reject

Two blockers and three majors. The base is sound and each fix is small. The rubric asks for new images and a second look, which can be limited to the findings below.

## Blockers

### B1. A monitor page refused by the query limit gives a false reason, and never recovers

- **Row:** Feedback (an inaccurate indicator).
- **Where:** `review-1-images/monitor-limited-1440.png`; Monitors, "Checkouts failing", after more than 120 queries in a minute. The author's `states/` has no image of this state.
- **What is wrong:** the page says "The ruler runs the same query, which is why the monitor cannot be evaluated." The same page says that the monitor is firing and was last evaluated at 21:30. The limit concerns the visitor's address and has nothing to do with the ruler. The page does not say when to try again and offers no button. After 62 s it still showed the refusal.
- **Reach:** ten loads of the overview in a minute were enough. Several people behind one address reach the limit sooner.
- **Do instead:** as the dashboard does. "Too many queries from this address: the demo answers 120 a minute to each. Asked again in 56 s.", then ask again. Leave the ruler sentence out for this answer. Add the image.
- **Cause:** the sentence is on `main` too. The recording's limit makes it an ordinary state, and false.

**Disposition:** Fixed. A refusal for the limit is "Waiting to ask again", with the limit and the seconds left, on the monitor's page, in Explore, for a dashboard's variable and in its text form, and each asks again by itself. The ruler sentence stands only beside a query refused for what it says (400, 422), on every deployment. Images: `states/monitor-limited-*`.

### B2. On a phone, the links that lead on from the first screen are 19 px high and 20 px apart

- **Row:** Touch (the main path of a flow is never a link inside a sentence).
- **Where:** `review-1-images/note-links-400.png`; "About this demo" at 400 px with a coarse pointer. Measured hit height: 19 px for each of Monitors, Runbook, Service drilldown, Infrastructure and Explore. Every other visible control measured on the landing page, the two lists, Explore, Settings, the two refusal pages and one monitor had at least 44 px.
- **What is wrong:** this list is the demo's own navigation, the answer to "where do I go next", so the exemption for links in a sentence does not hold. Neighbouring targets are easy to miss. The top bar reaches Monitors and Explore, but not the runbook, the drilldown or the infrastructure page directly.
- **Do instead:** draw a list whose items begin with a link as the system's `vz-links`, which already has the 44 px rule for a coarse pointer, with the explanation beside or under each link.
- **Cause:** the way a note is drawn is `main`'s. Using a note as the main path is the demo's.

**Disposition:** Fixed, on every deployment. Such a list is drawn as `vz-links`, the words after each link: 44 px each on a phone, which the tour measures. Images: `compare/overview-400-*`.

## Majors

### M1. On a phone, the first screen does not say what is wrong

- **Row:** Hierarchy.
- **Where:** `review-1-images/first-screen-400.png`, `compare/overview-400-*.png`.
- **What is wrong:** 400 x 800 shows the notice, the title, the range controls and the heading "About this demo". The sentence about the incident starts at 884 px. A visitor learns that this is a recording of a demo shop, but not that a third of the checkouts fail. At 1440 x 900 the note and its chart are both on the first screen, and that works well.
- **Do instead:** let the notice carry it, for example: "A recording of a made-up shop during a payments outage, as of 31 Dec 21:31 UTC. Nothing here is live or can be changed." This also replaces "synthetic", a word of the trade, and explains on every page why there is no Acknowledge or Refresh.
- **Cause:** the recording (its notice) and the demo's content.

**Disposition:** Fixed. "A made-up shop in a payments outage, recorded 31 Dec 21:31 UTC. Not live, read-only.": two lines at 400 px. Images: `compare/first-screen-400-*`.

### M2. The demo's own links open a new tab each, without saying so

- **Row:** Consistency.
- **Where:** `/dashboards?id=shop_overview`, the runbook's notes, and "Open the runbook" on a monitor. All have `target="_blank"` and the full public address. Neither the text nor the accessible name mentions a new tab.
- **What is wrong:** following the tour leaves one tab per step, and Back does not return to the overview. The same destinations in the top bar open in place. On a phone this is where a visitor gets lost.
- **Do instead:** treat an address of the page's own origin as a link inside the app, and keep the new tab for other origins. In a local copy the links then also stay in the copy; today they leave for the public address.
- **Cause:** `main` opens every note link this way. The demo depends on it for its main path.

**Disposition:** Fixed, on every deployment. A page of the app opens in place, any other address in a new tab, which has no key. The demo's notes link by path, so a copy stays in the copy. A monitor's runbook is a whole address, as the ruler takes no other: in place on `demo.viz.bitcru.sh`, a new tab from a copy elsewhere.

### M3. One figure has different values on neighbouring pages

- **Row:** Consistency (nobody would act on the wrong one, so major).
- **Where:** `compare/overview-1440-light.png`, `dashboards/runbook-1440.png`, `dashboards/orders-1440.png`, `compare/monitors-1440-light.png`, `review-1-images/overview-24h-1440.png`.
- **What is wrong:**
  - "Orders a minute" is 62 on the overview and in the runbook, and 72 as the last value on "Orders and stock".
  - "Orders waiting to be charged" is 276, 257 and 250 on the overview, "Orders and stock" and the monitors list.
  - With "24 h" pressed on the overview, provider timeouts read 0.26 instead of 0.51 req/s, beside a note that says one checkout in three fails.
- **Why it happens:** the step is 5 min over 24 h, so the rate is averaged over 20 min and covers the time before the outage. The last point is also at 21:30, not 21:31. "Orders and stock" promises to say what incidents cost, and shows this one at about half its size.
- **Do instead:** on "Orders and stock", use a fixed 5 min window for "Orders a minute", or say in the panel's description that each point is an average over 20 min. Say in the waiting-orders panel that the count rises by about 25 a minute, or give the instant beside the value.
- **Cause:** the window rule is `main`'s. The choice of panels and their words are the demo's, and a frozen instant makes the difference permanent.

**Disposition:** Fixed. Orders a minute, checkouts failing and the card provider's answers are taken over 5 minutes on every page and range: one value at the same instant. The three panels of waiting orders say that about 25 more wait each minute, and that a page read a minute earlier shows fewer. Since the chart writes three digits (D118), orders a minute is asked for in whole orders, or it would read 62.4 on two pages and 61.7 on the one whose last point is a minute earlier.

## Minors caused by the recording

- **m1. Nobody has acknowledged it, and the page no longer says so** (Purpose). `compare/monitor-anomaly-1440-dark.png`: "Not acknowledged" and "Acknowledged: Nobody yet" are gone. That is a fact of the recorded incident, not an action, and one of the first questions on call. Keep the words and leave out only the buttons. On "Payments p99 above 2 s" the head says "while someone has it" without a name; the name is further down, under Alerts.
  **Disposition:** Fixed. "Not acknowledged" and "Nobody yet" are back, and the head names who has it. Images: `compare/monitor-anomaly-*`, `compare/monitor-firing-*`.
- **m2. A date typed without a year is read in the recording's year, and the year is not shown** (Words). `review-1-images/explore-2-jan-1440.png`: "2 Jan" is answered with "before the recording, which starts 30 Dec 20:31". A visitor in January means this year and reads a contradiction. Show the year when the date is not close to the recording, or when the reader's year is another one, as the notice already does.
  **Disposition:** Fixed. A date carries its year when the reader's year is another one, or when it is more than half a year from the instant. Images: `states/explore-2-jan-*`.
- **m3. An unknown address is the bare text "not found"** (Detail). `/login`, `/traces`, `/settings/keys`. The page after the end is styled; use the same page with one link to the demo.
  **Disposition:** Fixed. "Not in this recording", still 404, with a link to the demo's first page. Images: `states/no-such-page-*`.
- **m4. The end page leads nowhere** (Detail). `states/ended-*.png`: clear and correct, but a link to the product or its documentation would help somebody who arrives late.
  **Disposition:** Fixed. Links to viz and to its documentation. Images: `states/ended-*`.
- **m5. "This recording has five dashboards" and "This demo recorded five monitors"** (Words). `states/dashboard-refused-*.png`, `states/monitor-refused-*.png`: one form for both.
  **Disposition:** Fixed. "This recording has five monitors", as for dashboards.

## What `main` has anyway (not counted)

- Monitors at 400 px: the State column is so narrow that "Pending since ..." takes six lines.
- "every 30 s" beside "as recorded" is the step of the data, but can be read as a refresh.
- The same series changes colour between dashboards ("in use" is orange on the overview and blue on Infrastructure).
- On a monitor chart, "Firing" is written over the line that marks its start.
- The threshold of a detector is shown as `robust_z: 2 × the 0.99 quantile deviation from the trailing median`.

## What holds

- **Five seconds, desktop:** the notice, "The shop is made up" and "You arrive in the middle of an incident" stand beside the chart that shows it. The runbook reads well.
- **What cannot be done:** no dead button found. Acknowledge, Silence, Refresh, Sign out and 7 d are absent from the pages, and the palette on the monitors list, a monitor and the overview does not offer them. "Show later" and "Show earlier" are disabled at the ends. A dashboard or monitor that is not held is refused in useful words, with a way back.
- **Times:** with the reader's clock in February 2027, every age and "now" that was read stayed the recording's, and the notice gained its year. Another time zone is stated and carried through.
- **Refusals:** a To after the end, a range before the start, a range partly before it, a wrong query and an unknown metric are each explained. The dashboard's limit message says when it asks again, and it did.
- **Movement and speed (local, not a measurement against the budgets):** layout shift was at most 0.0006, also when reloaded while scrolled. The first panels were drawn in the first capture, about 50 ms after load. No sideways scroll on the pages opened at 400 px.
- **Checks:** `check.mjs` passes on the design system. On the changed `app` and `demo` files it reports four literals, all durations in the demo's back-end code (`demo/src/catalog.ts`, `demo/src/otlp.ts`), none in a style.

## Not looked at

- The public address, and anything on Cloudflare; its real speed and its limit across several visitors.
- The speed budgets with a throttled phone, and the committed measurements under `app/e2e/measurements/`.
- A real screen reader, 200% zoom, and other browsers than Chromium. Reduced motion was switched on for one run, but not judged.
- The keyboard beyond the first 34 stops of the overview and the palette. The ring on a legend row was not confirmed: a scripted check found none on the focused button, and it was not checked by eye.
- The end page while running (its images only), and the images in the other theme or width where one of a pair was read.
