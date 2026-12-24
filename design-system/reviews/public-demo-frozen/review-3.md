# Public demo (frozen recording), design review, round 3

Reviewer: independent; did not write the change. Judged against `design-system/project/review.md`,
from the 88 images in `design-system/reviews/public-demo-frozen/compare/`, the diff `1aff813..55cff3d`
(read-only), and the live site https://demo.viz.bitcru.sh on 9 Dec 2026. I did not read the "Review 2:
what changed" section, D97, or the commit rationale before forming these findings.

## Verdict: approve

No blockers, no majors. Every review-2 finding is resolved, both live and in the images. The four
new items below are one minor and three nits; record them as follow-ups. None blocks the merge.

## How it was checked

- **Live tour** (Playwright, headless Chromium, closed at the end). Widths and themes: 1440 light,
  400 dark (coarse pointer, touch), 1440 dark, 400 light.
  - Pages: the landing dashboard, Explore at 24 h, Show earlier pressed until it stops, a range
    partly before the recording, a dashboard wholly before it, an unknown monitor, an unknown
    dashboard, a firing monitor, Monitors, Settings, Help.
  - Traffic: 170 API requests; 166 returned 200 and 4 returned 404. All four 404s were my
    deliberate unknown ids. No whoami request was made, no 429 occurred, and no other console
    errors appeared besides those 404s (Cloudflare analytics errors were excluded, as agreed).
- **Layout shift**: CLS was at most 0.0186 (dash-before, 400 dark), under the 0.05 budget. The
  unknown-monitor text swaps from generic to counted with CLS 0.
- **Overflow**: no horizontal overflow at 1440 or 400 on any page visited.
- **Token check**: `node design-system/tools/check.mjs` on the 25 changed app and frozen-worker
  files passed. Contrast and structure: 759 of 759 checks pass. Literal values: 0.
- **Not seen live**: the 410 ended page cannot be served before 16 Dec, so I judged it from the
  `frozen-ended-*` images. I judged the rate-limited dashboard from `frozen-dash-limited-*`; I did
  not provoke a 429 on the public budget.

## Review-2 findings

| ID | Finding (review 2) | Status | Evidence |
|---|---|---|---|
| B1 | Ended page unreadable on a phone (5.3 px text, no viewport) | Resolved | `frozen-ended-*`: an HTML page with a viewport meta, the system sans, token ground and ink, both themes, readable at 400 |
| M1 | Refusals for unrecorded links read as faults | Resolved | Live: "Not in this recording / This demo recorded five monitors; this link names another." with "See every monitor", and no error mark. The dashboard version reads "This recording has three dashboards; this link names another." |
| M2 | Time controls lead outside the recording | Resolved | Presets are 15 min, 1 h, 6 h and 24 h (7 d removed). Show earlier is disabled at the start and stops at "8 Dec 20:28 to 9 Dec 02:28". A range partly before reads "...earlier is empty." A range wholly before reads "This range is before the recording, which starts 8 Dec 20:28." |
| m1 | Wording reads as live ("now", "ago") | Resolved | "Evaluated 51 s before the recording" and "(the recording's end)" |
| m2 | Unknown-dashboard copy | Resolved | As M1 |
| m3 | Rate limit repeated in every panel, no retry | Resolved | `frozen-dash-limited-*`: said once with a countdown, panels wait quietly and retry together |
| m4 | whoami 404 on every load | Resolved | Live: no whoami requests |
| n1 | "20:28 UTC" could break across lines | Resolved | A no-break space keeps it together |
| n2 | The notice does not say the data is synthetic | Resolved | "A recording of the synthetic demo shop as of 9 Dec 20:28 UTC." |
| n3 | Scopes row is meaningless on a recording | Resolved | Settings shows Tenant, Key "none (a recording, read-only)", Recorded, Shown until |

## New findings

### N3-1 (minor): the before-recording sentence is repeated in every panel

- **Rubric**: Words, "say it once, where it applies"; Composition.
- **Where**: dashboard with a range wholly before the recording; live
  `/dashboards?id=shop_overview&from=now-30d&to=now-20d` at 1440 light and 400 dark.
- **What happens**: the range line already says "This range is before the recording, which starts
  8 Dec 20:28." Each of the 9 query panels then repeats it after "Nothing matched this panel's
  query from 9 Nov 20:00 to 19 Nov 20:00." At 400 px that is nine copies down a long scroll. The
  meta line also says "10 panels, all answered", although every panel is empty for a reason the
  page already knows.
- **Fix**:
  1. When the whole range is before the recording, say it once, in the range line (as now) or in
     a single page-level empty state with a "Show the last 24 h" action, as Explore does.
  2. Let the panels show only "No series matched" without the sentence.
  3. Change the meta line to say the range is empty, for example "10 panels; the range is before
     the recording."

### N3-2 (nit): the ended page repeats its title and drops "synthetic"

- **Rubric**: Words, concision and consistency.
- **Where**: `frozen-ended-*`, both widths and themes.
- **What happens**: the title "This demo has ended" is followed by "This demo was a recording of
  the demo shop...". The live banner says "synthetic demo shop".
- **Fix**: for example, "A recording of the synthetic demo shop, shown until 16 Dec 2026, 00:00
  UTC. Nothing is served here any more." Use the same noun as the banner.

### N3-3 (nit): the ended page keeps the narrow gutter on wide screens

- **Rubric**: Space, the page gutter.
- **Where**: `frozen-ended-1440-*`.
- **What happens**: the side padding stays at space-4 at 1440 px, where the app's gutter is
  space-6 on wide screens. The page is a single measure-wide column, so the effect is small.
- **Fix**: use the same gutter step as the shell (space-4 below the breakpoint, space-6 above),
  with token values only.

### N3-4 (nit): the rate-limit line is easy to miss

- **Rubric**: Hierarchy; states.
- **Where**: `frozen-dash-limited-*`, mostly at 400.
- **What happens**: the single rate-limit sentence sits inside the small meta sub-line, while the
  panels point the reader to "the line above them".
- **Fix**: show it as the system's Banner (neutral, not a status colour) under the page header,
  or at least start the meta line with it. Keep the panels' wording as is.

## Still known, not judged

- Two of the five monitors show "not evaluated yet" (the known ruler bug).
- Cloudflare Web Analytics console errors.
