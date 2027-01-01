# The public demo on main: images for its design review

What changed for a person: the app, when the page it was served in says that it is a recording (D97,
`contracts/public.ts`). A page without that `meta` element is main's page, but for four things that change there on
purpose, after the reviews: a monitor says "The ruler runs the same query, which is why the monitor cannot be evaluated"
only beside a query refused for what it says; a note's list whose items all begin with a link is the system's list of links; and a link to a
page of the app, in a note or as a monitor's runbook, opens in place, while everything else opens a new tab, which has no key; and Help no longer says that a text note is not drawn. The last section says how that was checked.

This is the recording mode that `../public-demo-frozen/` was approved for (its `review-3.md`), brought to the
app as it is now, with three additions: Explore's start page offers five queries; the monitor page of a
detector says why no threshold line is drawn, and writes its threshold as text, so that it wraps; and the demo's
dashboards and notes were reworked (`demo/src/catalog.ts`), so that the landing page says what is happening and
leads on.

**The first review rejected it** (`review-1.md`, images in `review-1-images/`): two blockers, three majors, five minors. **The
second look** (`review-2.md`, `review-2-images/`) found all ten repaired and rejected it for two findings in the new waiting state,
with three minors. All five are repaired too; the line "Disposition" under each finding says how. **The third look approved it**
(`review-3.md`, `review-3-images/`, at 4b22b141: no blocker, no major, three new minors, one of them repaired since). The images here
are the ones it judged, with main's chart as it is since D118 on both sides; only `compare/help-*` were taken again, for the
sentence that was repaired.

## How the images were taken

On 1 January 2027, between 03:38 and 03:53 UTC, all on one machine (4 cores, Chromium of Playwright 1.63), with
`design-system/tools/shots.mjs`, from the recording that the demo serves (its instant is 31 December 2026, 21:31 UTC).
`tools/all-images.sh` takes them all.

- *After*, *states* and *dashboards*: the frozen Worker of `demo/frozen/` on `wrangler dev`.
- *Before*: main's app (c8cff613) over the same Worker's answers, signed in with a key that may read and
  acknowledge, its clock at the recording's instant. So both sides ask for the same data. The notes' links are given to it as whole
  addresses, as main draws no other as a link.
- `states/limited`: a copy of the Worker that answers four metric queries a minute to one address (the demo: 120).
  Light and dark were taken one after the other within a minute, so fewer panels are answered in the dark half.
  `states/monitor-limited`: the same copy, once its dashboard has used up the minute's four. `states/ended`: a copy whose `EXPIRES_AT` is one minute after the instant.

Every image is there in both themes, at 1440 and at 400 px (`first-screen` at 400 only); at 400 px with a coarse pointer. They are reduced to 256
colours without dithering: text reads the same, but judge a colour on the live page.

| Folder | What | How to read it |
|---|---|---|
| `compare/` | Ten views before and after | Left: main's app. Right: the recording. |
| `states/` | Thirteen states only a recording has | Light beside dark, one image for each width. |
| `dashboards/` | The four dashboards that are not in `compare/` | As `states/`. |

## What to look at

| Image | Address |
|---|---|
| `compare/overview-*` | Shop overview, which a recording opens at `/` |
| `compare/first-screen-400-*` | the same as a phone of 400 x 800 shows it first |
| `compare/dashboards-*`, `compare/monitors-*` | the two lists |
| `compare/monitor-firing-*` | a monitor that fires and was acknowledged |
| `compare/monitor-anomaly-*` | the detector, which has no threshold line |
| `compare/explore-*`, `compare/explore-24h-*` | a query over the last hour, and over the longest range there is |
| `compare/help-*`, `compare/settings-*` | Help begins with "This demo"; Settings has no key |
| `states/explore-empty-*` | Explore before a query |
| `states/explore-7d-*` | a link that asks for more than the recording has |
| `states/explore-before-*` | a range before the recording |
| `states/explore-2-jan-*` | a day of another year than a reader in January means: said with its year |
| `states/explore-wrong-*` | a query that is wrong |
| `states/monitor-refused-*`, `states/dashboard-refused-*` | a link to something the recording does not hold |
| `states/dashboard-text-*` | a dashboard as text |
| `states/commands-*` | the command palette |
| `states/limited-*` | too many queries from one address: said once, and asked again by itself |
| `states/monitor-limited-*` | the same on a monitor's page |
| `states/no-such-page-*` | an address the demo has no page at |
| `states/ended-*` | the page after 2027-03-31 |

## Checks

- `node design-system/tools/check.mjs`: no literal values, contrast and structure hold (895 of 895 checks).
- The tour in a browser (`demo/frozen/e2e/tour.mjs`: every page, link, state and size, in both themes): 1125 of 1125 checks.
- A page without the `meta` element is main's page, and as fast: `app/README.md`, "Verification (recording)".
