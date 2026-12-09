# Public demo as a recording (D97): review material

The change: the public demo is no longer the live stage in public read mode (D93, rejected in
`../public-demo/review-1.md`, not adopted) but a recording of one instant, T = 9 Dec 20:28 UTC
(D97, `demo/frozen/`). The app learns it from the descriptor's `frozenAt` and then:

- **Says what it is.** The notice reads "A recording of the demo shop as of 9 Dec 20:28 UTC." (the
  reader's zone; a `vz-banner` with no mark, review n1).
- **Stands its clock at T.** Every range that ends "now" ends at 20:28. Show later stops there and
  is disabled when the range ends there. A To after T is refused, with the time the recording ends.
  Nothing refreshes: there is no Refresh on a dashboard, and an age reads "as recorded" in place of
  "updated just now".
- **Has no sign-in.** There is no sign-in, sign-out, Keys section, acknowledge or silence row, and
  no "Acknowledged" column (review M1, M2 and M3 no longer arise).
- **Lands on Shop overview** (review M5).
- **Says "Not in this recording"** for a request it holds no answer for, with no "Ask again".
- **Fixes one thing that is not about the demo.** On a monitor page, a detector's threshold sentence
  (robust_z's) is set as text that wraps, not as a `vz-qty` quantity that does not. It made the page
  182 px wider than the screen at 400 px.
- **Ends.** From 16 Dec 00:00 UTC every address answers 410: "This demo was a recording of the
  demo shop, and it ended on 16 Dec 2026, 00:00 UTC. Nothing is served here any more."

The app commit is on branch `claude/cloudflare-observability-platform-ibaqya-demo` (see the pull
request or the report for the hashes). The live URL is in the report.

## Images

`compare/`: one image per view, state, theme and width, labelled **Before** (left) and **After**
(right). Taken with `tools/shots.mjs` on 2026-12-09, both sides with the page's clock fixed at
20:28:30 UTC, so every range ends at T on both sides. 68 images: 64 pairs and 4 `ended` images
that have no before. The composed images are reduced to a 256-colour palette without dithering
(`convert -dither None -colors 256 PNG8:`), from 40 MB to 14 MB. Text and colours read the same, but
use the live URL to judge a colour exactly. In the four Before images of `settings`, the API
address (the deleted stage's workers.dev address) is painted over with "[address removed …]".
The After images of `settings` show `http://localhost:18960/api/v1` because they were taken from
`wrangler dev`. On the live URL it reads `https://demo.viz.bitcru.sh/api/v1`.

- **Before:** the reviewed state, the live `demo` stage in public read mode (D93) with the 43964b4
  build. Captured from 20:54 to about 21:30 UTC, paced under its per-client limit. Its metrics over
  any range ending at T are the same data as the recording, because the snapshot is held to the
  stage's answers byte for byte. Its monitors are as the stage had them at capture time, not at T,
  and its unrecorded states are the live API's 404.
- **After:** the frozen Worker (`wrangler dev --local`, the build that is deployed).

| View or state | Path |
|---|---|
| landing | `/` (after: Shop overview; before: Explore, empty) |
| dashboards | `/dashboards` |
| dash-drilldown, dash-infra | the other two dashboards |
| dash-text | Shop overview in its text form |
| explore | Explore with `sum by (service) (rate(http_requests_total[5m]))` |
| explore-error | Explore with an unclosed parenthesis |
| monitors | the monitors list |
| monitor-firing | Payments p99, firing |
| monitor-unknown | the storefront anomaly, "not evaluated yet" (as the ruler had it at T) |
| unrecorded-monitor, unrecorded-dashboard | a monitor and a dashboard the recording does not hold |
| help, settings | Help, Settings |
| commands | the command palette open on a dashboard |
| reload | `/` reloaded where it stands, viewport only (the layout-shift state) |
| ended (after only) | every path after the expiry (a second instance with a past `EXPIRES_AT`) |

Each is at 1440 px and at 400 px with a coarse pointer, in both themes.

## Measurements (after)

Measured here with `tools/shots.mjs` against the local Worker, unless marked as measured on
Cloudflare.

- **Layout shift on reload:**
  - `/`: at most 0.012 (1440, light), 0.0024 (1440, dark), 0 at 400 px;
  - `/help`, `/settings`, `/explore`: 0 at both widths and in both themes;
  - `/monitors`: 0.0001.
  
  Review B1 was about `/help` and `/settings`: both are now 0.
- **Coarse pointer, 400 px:** no hit area under 44 px and no sideways overflow on any view. One
  exception predates this change: two palette rows below the palette's own scroll fold are
  reported as "covered". The top bar's Settings is partly scrolled out of the nav strip, as before
  (review M1's note).
- **Speed, measured on Cloudflare** (workers.dev, from this machine, Chromium, 7 runs, a fresh
  context each):

  | | Median | Range |
  |---|---|---|
  | landing, first panel answered | 1,066 ms | 1,000 to 1,663 ms |
  | landing, all 10 panels answered | 1,156 ms | |
  | the same, warm reload | 894 ms | |
  | Explore, 4-series chart drawn | 555 ms | |

  Locally (same script): 741, 982, 772 and 447 ms. No before figure is comparable: the live stage
  answered through Durable Objects and R2.
- **Tokens and contrast:** `node design-system/tools/check.mjs` on the changed files: 0 literal
  values in 23 files, and 759 of 759 contrast and structure checks pass.

## Findings of review 1 and where they stand

| Finding | Now |
|---|---|
| B1 the banner arrives late on Settings and Help | Settings and Help wait for the session check (`AfterCheck`); the reload shift is 0 (above) |
| B2 a rate refusal at load shows a false sign-in | gone: no sign-in, and whoami is not rate-limited (it is "not recorded") |
| B3 the states are not imaged | every view and state above, both themes, 1440 and 400 coarse, fixed clock |
| M1, M2 signing in from the demo | gone: a recording has no sign-in (owner's decision) |
| M3 write buttons and key wording on a monitor | no action row, no Acknowledged column or "Not acknowledged", no key or ack words in Help, and history says "demo seed" instead of a key id |
| M4 a rate refusal repeated in every panel | gone: no shared per-minute budget; the per-address engine limit is 120 a minute |
| M5 opens on an empty Explore | lands on Shop overview (the descriptor's `landing`) |
| m1 the notice's wording | "A recording of the demo shop as of 9 Dec 20:28 UTC." (owner's wording) |
| m2 the end-time format | Settings: "Recorded 9 Dec 20:28 UTC", "Shown until 16 Dec 00:00 UTC" (the app's moment style) |
| m3 the Key row | section "Access", "Key: none (a recording, read-only)" |
| m4 Help describes signing out | Help has "This demo" in place of the keys section, and no Sign out or ack words |
| m5 the expired state | 410 on every path with a sentence that says it ended and when (image `ended`) |
| m6 the nav tooltip | "A recording of the tenant demo" |
| n1 the mark | removed |

## Seen and not changed

- The zone injects Cloudflare Web Analytics on `demo.viz.bitcru.sh`. The app's CSP blocks it, which
  shows as one console error per page there, and none on workers.dev. It is a zone setting outside
  `viz-`.
- On the storefront anomaly, "Not evaluated yet" stands beside "Alerts: None: the query is within
  its threshold". That is the ruler's answer at T (demo README, Known risks), shown as recorded.

**Expert review:** not done yet; the reviewer re-reviews from these images and the live URL.
