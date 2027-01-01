# Public demo as a recording (D97): review material

The change: the public demo is no longer the live stage in public read mode (D93, rejected in
`../public-demo/review-1.md`, not adopted) but a recording of one instant, T = 9 Dec 20:28 UTC
(D97, `demo/frozen/`). The app learns it from the descriptor's `frozenAt` and then:

- **Says what it is.** The notice reads "A recording of the synthetic demo shop as of 9 Dec 20:28
  UTC." (the reader's zone, the time and zone joined by a no-break space; a `vz-banner` with no mark).
- **Stands its clock at T.** Every range that ends "now" ends at 20:28. Show later stops there and
  is disabled when the range ends there. A To after T is refused, with the time the recording ends.
  Nothing refreshes: there is no Refresh on a dashboard, and an age reads "as recorded" in place of
  "updated just now".
- **Has no sign-in.** There is no sign-in, sign-out, Keys section, acknowledge or silence row, and
  no "Acknowledged" column (review M1, M2 and M3 no longer arise).
- **Lands on Shop overview** (review M5).
- **Says "Not in this recording"** for a request it holds no answer for, as an empty state with no
  mark, one sentence and a way back ("See every monitor"), with no "Ask again".
- **Keeps ranges inside the recording.** The descriptor's `heldFrom` (T − 24 h) is where the metrics
  begin: no preset is longer than the recording, Show earlier stops there, and a range that reaches
  before it says so.
- **Fixes one thing that is not about the demo.** On a monitor page, a detector's threshold sentence
  (robust_z's) is set as text that wraps, not as a `vz-qty` quantity that does not. It made the page
  182 px wider than the screen at 400 px.
- **Ends.** From 16 Dec 00:00 UTC every address answers 410: "This demo has ended" and "A
  recording of the synthetic demo shop, shown until 16 Dec 2026, 00:00 UTC. Nothing is served here
  any more." (review 3 N3-2). The API answers it as its JSON envelope; every other path as a small
  HTML page (below, B1).

The app commit is on branch `claude/cloudflare-observability-platform-ibaqya-demo` (see the pull
request or the report for the hashes). The live URL is in the report.

## Images

`compare/` now holds the images for review 2 (below, "Review 2: what changed"); the images review 2
judged are in commit 7a80ec9 and described in this section.

`compare/` (round 1): one image per view, state, theme and width, labelled **Before** (left) and **After**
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

**Expert review 2:** reject (`review-2.md`): one blocker and two majors. What changed is below.

## Review 2: what changed

### Images

`compare/`: 88 images, one per view, state, theme and width, labelled **Before (review 2)** (left)
and **After** (right). Taken with `tools/shots.mjs` on 2026-12-09, both sides against the frozen
Worker under `wrangler dev --local` with the page's clock fixed at 20:28:30 UTC, at 1440 px and at
400 px with a coarse pointer, in both themes. Reduced to a 256-colour palette as before (42 MB to
15 MB).

- **Before** is the build review 2 judged (1aff813). For the 68 images of round 1 it is that round's
  After. For the new states it was rebuilt from 1aff813 in a separate work tree and captured the
  same way.
- **After** is this change's build. It is the one deployed (23:04 UTC on 9 Dec), so the live URL
  shows it, except the ended page, which shows from 16 Dec.
- The Settings images show `http://127.0.0.1:…/api/v1`, the local Worker's address.

New states, added for this review:

| State | Path | Finding |
|---|---|---|
| explore-24h | Explore, the last 24 h | M2 (the whole recording, no note) |
| explore-7d | Explore, the last 7 d (after: the URL still asks for 7 d) | M2 |
| explore-before | Explore, 9 Nov to 19 Nov, wholly before the recording | M2 |
| dash-before | Shop overview, 9 Nov to 19 Nov | M2 |
| dash-limited | Shop overview after 125 queries from the page in a minute, then 6 h | m3 |
| ended | every path after the expiry (a second instance with `EXPIRES_AT` 1 Dec, so the date reads 1 Dec) | B1 |

The list refusals ("not this view of it") are not imaged: the app's list pages cannot ask for a
view the recording lacks (it holds every dashboard and monitor on one page), so only a hand-made URL
reaches them. Their words are tested (`app/src/shell/recording.test.ts`).

### Each finding

| Finding | What was done | Images |
|---|---|---|
| **B1** the ended page is 5.3 px plain text | Every non-API path after the expiry answers 410 with a small HTML page: a viewport meta, "This demo has ended" in the system's heading style, the sentence in the body style (15/24 px), Schibsted Grotesk served from the Worker itself after the end (`/ended/sans.woff2`; 404 before it), and the ground and ink colours of both themes by `prefers-color-scheme`. The CSS is generated from `tokens.json` at build time (`demo/frozen/src/ended.ts`), not typed. Its CSP allows only its own inline style and font. The API keeps its JSON 410, and every 410 carries `X-Viz-Error: recording_ended`. | `ended-*` |
| **M1** a recording's refusal reads as a fault | `RecordingRefusal`: an empty state with no mark, the title "Not in this recording", one sentence in the reader's terms and a way back. A monitor: "This demo recorded five monitors; this link names another." with "See every monitor" (the count from the recorded list). A dashboard: "This recording has three dashboards; this link names another." with "See every dashboard". The lists and a panel have their own sentence. The path, the error type and the HTTP status are no longer shown. | `unrecorded-monitor-*`, `unrecorded-dashboard-*` |
| **M2** a range outside the recorded 24 h | The descriptor gains `heldFrom` (`contracts/public.ts`). On a recording the 7 d preset is not offered (palette too), Show earlier stops at the start and is disabled there, and the range's help line says "The recording holds 8 Dec 20:28 to 9 Dec 20:28; earlier is empty." when the range reaches before it. A range wholly before it reads "This range is before the recording, which starts 8 Dec 20:28.", in Explore's empty state in place of "Check the metric name…" (with "Show the last 24 h") and in a panel's. Help says where the metrics begin. | `explore-7d-*`, `explore-before-*`, `dash-before-*`, `explore-24h-*` |
| **m1** "Evaluated 51 s ago" and "(now)" | "Evaluated 51 s before the recording", which does not tick; "at the recording's instant" when it is T. A range's reading says "(the recording's end)" in place of "(now)". | `monitors-*`, every range field |
| **m2** "No such dashboard" guesses a cause | As M1. | `unrecorded-dashboard-*` |
| **m3** the rate limit in every panel | Said once, in the dashboard's facts line: the Worker's sentence, then "The 9 panels it refused are asked again in 57 s.", counting down to the `Retry-After` time. At that time each refused panel is asked again, once. Each refused panel says only "Waiting to ask again", with no mark. The Worker's sentence no longer says "Try again in a minute". In Explore a 429 says "Run the query again in 60 s." in place of "The API was busy". | `dash-limited-*` |
| **m4** whoami asked, and a console 404 | The descriptor is asked first, and whoami is not asked on a recording. On a live deployment this puts one round trip of a small answer before whoami. | — (no request; tested in `recording.test.ts`) |
| **n1** "UTC." alone on a line at 400 px | The time and zone are joined by a no-break space. | every `*-400-*` |
| **n2** the banner does not say synthetic | "A recording of the synthetic demo shop as of 9 Dec 20:28 UTC." | every image |
| **n3** Settings lists Scopes | Not shown on a recording. | `settings-*` |

### Measurements (after)

Measured here with `tools/shots.mjs` against the local Worker.

- **Layout shift on reload of `/`:** 0.0024 at 1440 px and 0 at 400 px, in both themes.
- **Coarse pointer, 400 px:** no sideways overflow and no hit area under 44 px on any view. The two
  palette rows below its fold are still reported as "covered", as before.
- **The rate-limited dashboard at 400 px (light):** 23 hit areas, none under 44 px. Before: 33,
  five of them under 44 px (each refused panel had its own "Run this panel again").
- **The ended page:** text at 15 px (body) and the heading's size; it fits 400 px with no sideways
  scroll.
- **Tokens and contrast:** `node design-system/tools/check.mjs` on the changed app and Worker
  files (the generated ended page's source included): 0 literal values in 22 files, and 759 of 759
  contrast and structure checks pass.

Tests and mutants for these changes: `app/README.md` ("A recording: the public demo") and
`demo/README.md` ("Mutants"): app 32 of 32 mutants killed (one after a test was strengthened),
frozen Worker 26 of 26.

**Expert review 3:** approve, no blocker or major (`review-3.md`). Its four follow-ups are below.

## Review 3: follow-ups

Done on the same branch; no further review was asked for. The 12 images of the states they change
in `compare/` are now labelled **Before (review 3)** (the build review 3 judged) and **After**,
taken as before (fixed clock, both themes, 1440 and 400 px coarse). The other 76 are unchanged.

| Finding | What was done | Images |
|---|---|---|
| **N3-1** the before-recording sentence in every panel | Said once: the range's line keeps "This range is before the recording, which starts 8 Dec 20:28.", the facts line says "10 panels; the range is before the recording." in place of "all answered", and each panel says only "Nothing matched this panel's query from …" | `dash-before-*` |
| **N3-2** the ended page repeats "This demo" and drops "synthetic" | "A recording of the synthetic demo shop, shown until 16 Dec 2026, 00:00 UTC. Nothing is served here any more." under "This demo has ended" (the API's 410 says the same) | `ended-*` |
| **N3-3** the ended page's narrow gutter at wide widths | The shell's gutter, from the tokens: space-6, and space-4 below breakpoint-narrow | `ended-1440-*` |
| **N3-4** the rate-limit line is easy to miss | A neutral `vz-banner` (no mark) under the facts line, with the same words; the panels' wording is unchanged | `dash-limited-*` |

Checked: `check.mjs` 0 literal values in the 6 changed files and 759 of 759 checks; app 316 tests
and the frozen Worker's 20 pass; e2e dashboards 129 of 129; mutants app 35 of 35 and frozen Worker
29 of 29 (six new). At 400 px: no overflow and no hit area under 44 px on `dash-before` (32 hit
areas) or `dash-limited` (23). Deployed 00:13 UTC on 10 Dec (version c2ffa410); verify 24 of 24 on
both addresses; live, the dashboard 30 to 20 days back says the sentence once, and its facts line
reads "10 panels; the range is before the recording."
