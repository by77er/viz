# Design re-review: the public demo as a frozen recording

The reviewer is the same independent reviewer as in round 1, who did not write the change. As
asked, I formed the findings before reading `design-system/reviews/public-demo-frozen/README.md`,
D97 or the commit rationale.

**Inputs**
- The diff of `app/src` from `43964b4` to `1aff813` in the `demo-wt` worktree. I also read
  `demo/frozen/src/{worker,api}.ts` to see what the Worker answers.
- The 68 images in `design-system/reviews/public-demo-frozen/compare/`.
- The design system: `README.md`, `tokens.json`, `method.md` and `review.md` (the rubric).
- The live demo at `https://demo.viz.bitcru.sh`, opened with no key on 2026-12-09.

## Verdict: reject

There is one blocker and two majors. Under `review.md`, one blocker is enough to reject. All
three are small fixes, and everything else is much better than in round 1.

The blocker is the page a visitor gets after the recording expires: on a phone its text is
5.3 px. The two majors:
- a request outside the recording reads as a fault;
- a time range outside the recording reads as the visitor's mistake.

Fix those three and re-image; I expect the result to be an approve. Round 1's other blockers and
majors are resolved or no longer apply. The app's view of the recording is clear: one banner
gives the instant, ranges end at it, "Show later" stops at it, and nothing writes or signs in.

## What I ran

- **Token check**, run with the Cloudflare variables unset, on the 22 changed non-test files under
  `app/src`: `contrast and structure: 759/759 checks pass`, `literal values: 0 in 22 file(s)`.
  **Pass.**
- **Live tour with Playwright (Chromium), no key.**
  - At 1440 px light and at 400 px dark with a coarse pointer (touch, isMobile), in full:
    - `/`, which lands on Shop overview;
    - Explore with a query run, the 7 d preset, To after T, Show earlier then Show later, a
      metric that does not exist, and a range wholly before the recording;
    - the dashboard list, all three dashboards, and changing a dashboard variable;
    - an unknown dashboard id;
    - Monitors, all five monitors (three firing, two "not evaluated yet", the known ruler bug,
      not counted against this change) and an unknown monitor id;
    - Settings, Help and the command palette.
  - At 1440 px dark and 400 px light: the landing, Explore, the list, one dashboard, Monitors, a
    firing monitor, Settings and Help.
  - **The API directly:** a recorded trace (200), a trace outside the recording (404
    `not_recorded`), a recorded log query (200), a log query outside the recording (404), a
    write (405 `read_only`) and whoami (404 `not_recorded`).
  - About 400 API requests in all. None was refused for rate.
- **Simulated in the browser, with nothing sent:**
  - the Worker's own 429 body on a dashboard, because the live limit is 120 queries a minute per
    address and I did not exhaust it;
  - the 410 text/plain page a visitor gets after expiry, rendered at 400 px with a coarse
    pointer.
- **Layout shift:** a `PerformanceObserver` on every page load above.

My screenshots are in
`/tmp/claude-0/-home-user-viz/3c79101e-93fd-5a8e-90a7-fca4d8b40aab/scratchpad/review-pd2/shots/`.
The browsers are closed.

The app has no trace or log view, so traces and logs could only be checked at the API, not in
the interface.

## Round-1 findings: what became of each

| Round 1 | Now | Why |
|---|---|---|
| B1 the banner moved the page on Settings and Help (CLS 0.186 / 0.107) | **Resolved** | `AfterCheck` holds both pages until the session settles. Measured live, the worst page load is CLS **0.0056** (a monitor at 1440 px). Settings, Help and Explore are **0** at both widths, and the landing dashboard is 0.0027 at 400 px. |
| B2 a 429 at load gave a false sign-in screen | **No longer applies** | `/api/v1/public` and whoami are not rate-limited by the Worker. The recording's identity is built from the descriptor even though whoami answers 404, so no sign-in form can appear. |
| B3 states not imaged | **Resolved** | There are 17 views × 2 themes × 2 widths, taken with a fixed clock, so each pair shows the same data. They include the error, unknown-id, ended, reload and palette states. |
| M1 no way to sign in | **No longer applies** | There is no sign-in. The palette and Settings offer none, and Help says so. |
| M2 "Sign in with a key" showed no form | **No longer applies** | The button is gone. |
| M3 write buttons, and copy about "this key", on a firing monitor | **Resolved** | On a public session the action row, the "Acknowledged" column, "Not acknowledged", "Read just now" and the palette's acknowledge and silence commands are all gone. A POST is answered 405 `read_only`. |
| M4 a 429 shown in every panel, with conflicting advice | **Partly resolved; now minor (m3)** | The Worker's sentence now says what happened and what to do ("the demo answers 120 a minute to each. Try again in a minute."). The app still adds "The API was busy. Run the panel again in a moment." in each of the nine panels. |
| M5 the landing was an empty Explore | **Resolved** | `/` opens Shop overview mid-incident, with an "About this demo" panel. |
| m1 middle dots in the notice | **Resolved** | "A recording of the demo shop as of 9 Dec 20:28 UTC." |
| m2 format of the date until which it is shown | **Resolved** | "Recorded 9 Dec 20:28 UTC", "Shown until 16 Dec 00:00 UTC". |
| m3 two colons in the Key row | **Resolved** | "Access" section; "none (a recording, read-only)". |
| m4 Help described signing out | **Resolved** | Help has a "This demo" section; the sign-out and ack wording is gone. |
| m5 the expired state | **Changed, and now a blocker** | See B1 below. |
| m6 the nav tooltip claimed a sign-in | **Resolved** | "A recording of the tenant demo". |
| n1 the mark colour | **Resolved** | The banner has no mark. |

## The questions asked

- **Does a visitor understand it is a recording, and of when?**
  - **Yes.** The banner on every page says "A recording of the demo shop as of 9 Dec 20:28 UTC.",
    in the reader's time zone.
  - Each panel's meta says "· as recorded" where it used to give an age.
  - Settings gives the recorded and shown-until instants.
  - Help's "This demo" section explains the frozen "now".
  - Two places still read as live (m1).
- **Do the time controls make sense when stopped at T?**
  - **Mostly.** Ranges end at T. "Show later" is disabled at T. After "Show earlier", "Show later"
    snaps back to "now" and disables again.
  - A To after T, such as "21:30" or "10 Dec 09:00", is refused with "This recording ends at
    9 Dec 20:28. Set To at or before it, or "now"."
  - The gap is going *earlier* than the 24 hours the recording holds (M2).
- **Do "not in this recording" refusals read truthfully?**
  - **The API's words do; the page around them does not** (M1).
- **Is there any write or sign-in affordance left?**
  - **None** on any page, in the palette or in Settings at either width.
  - The writes the API accepted were all refused with 405 `read_only`.
- **Layout shift?**
  - **None** worth counting: CLS 0.0056 at most, against a budget of 0.05.
  - There is no sideways page scroll on any page at 1440 or 400 px.

## Findings

### Blocker

**B1. After expiry, the ended page's text is 5.3 px on a phone and uses none of the system.**
- **Rubric:** Narrow and zoom ("no text below `micro`" at 400 px). It also fails Type (only the
  defined styles).
- **Where:** `compare/frozen-ended-{400,1440}-{light,dark}.png`, and my simulation
  `shots/ended-sim-400-*.png`.
- **What happens:** after `EXPIRES_AT`, every path is a 410 `text/plain` response
  (`demo/frozen/src/worker.ts:83`). With no viewport meta, a phone lays it out 980 px wide and
  scales it by 0.408. The browser's 13 px monospace becomes **5.3 px on screen**, measured.
- **Why it matters:** it is the last thing anyone sees who follows a shared demo link after
  16 Dec. It is also the one state the author imaged at 400 px, where the text is plainly tiny.
- **Fix:** answer a document request with a minimal HTML page carrying status 410:
  - include `<meta name="viewport" content="width=device-width">`;
  - use the system's sans at `body` size, and the `ground` and `ink` tokens for both themes;
  - keep the same sentence, in the app's date style ("16 Dec, 00:00 UTC").

  API paths can keep the JSON `recording_ended` envelope. Re-image at 400 px.

### Majors

**M1. A request outside the recording reads as a fault.**
- **Rubric:** Words (what happened, then what to do; the person's terms, not the request's).
  Also Colour (a status colour only where state needs attention).
- **Where:**
  - `compare/frozen-unrecorded-monitor-*`, and `shots/monitor-unrecorded-*` at 1440 and 400 px,
    both themes;
  - the same `recording` branch on the dashboard, monitor-list and panel error states.
- **What the page shows:**
  - a **red critical mark** and the title "The monitor could not be read";
  - "Not in this recording: /api/v1/monitors/mon_0000000000000000 was not recorded.";
  - "The API answered not_recorded with HTTP 404.";
  - "This demo is a recording of one instant, and it holds no answer for this request. Nothing
    failed. It answers any metric query over the 24 hours …"
- **Why it is wrong:** the red mark and "could not be read" say failure, and two sentences later
  the page says "Nothing failed". The visitor gets an API path, an error type and an HTTP status,
  none of which they can act on.
- **Fix:** when `errorKind` is `recording`, render it as an empty state, not an error:
  - **no mark;**
  - the title "Not in this recording";
  - one sentence in the reader's terms: "This demo recorded five monitors; this link names
    another."
  - the next step: "See every monitor" (already there).

  Drop the API path and the "The API answered …" line for this kind, or move them behind the
  JSON or text form. Apply the same treatment to the dashboard list, monitor list and panel
  advice that share the branch.

**M2. A range outside the recorded 24 hours hides that it is partial, and blames the query.**
- **Rubric:** Words ("a result that hides that it is partial" is major). Also Feedback (useful).
- **Where:**
  - `shots/explore-7d-1440-light.png` and `-400-dark`: Explore at the 7 d preset;
  - `shots/explore-before-recording-*`: a range wholly before the recording;
  - "Show earlier" pressed a few times on any panel.
- **What happens:**
  - **7 d preset:** six of the seven days are blank, and nothing says the recording holds only
    8 Dec 20:28 to 9 Dec 20:28. The "Last" presets still offer 7 d.
  - **Range wholly before:** the page says "No series matched. Nothing matched up between
    9 Nov 20:15 and 19 Nov 20:15. Check the metric name and the label matchers, or widen the time
    range." But the metric exists; it is the range that lies outside the recording. The "Show the
    last 24 h" button is the right next step, but the sentence points the wrong way.
  - Help says "Explore runs any PromQL query over the 24 hours of metrics before it", and the
    controls do not reflect it.
- **Fix:**
  - On a recording, when the requested window starts before the recording's first sample, say so
    in the panel head or caption: "The recording holds 8 Dec 20:28 to 9 Dec 20:28; earlier is
    empty."
  - When the whole window is before it, replace the "Check the metric name …" advice with
    "This range is before the recording, which starts 8 Dec 20:28." and keep the "Show the last
    24 h" button.
  - Either drop the 7 d preset on a recording, or keep it with the partial-result line. Stop
    "Show earlier" at the recording's start the way "Show later" stops at its end.

### Minors

**m1. Two places still read as live.**
- **Rubric:** Consistency.
- **Where:** `shots/monitors-*`, and every time range field.
- **What is wrong:**
  - The Monitors head says "Evaluated 51 s ago" while panels say "as recorded".
  - The range line reads "9 Dec, 17:28 to 20:28 (now)".
- **Fix:** "Evaluated 51 s before the recording" (or drop the age on a recording), and
  "(the recording's end)" in place of "(now)" when frozen.

**m2. "No such dashboard" guesses a cause the recording rules out.**
- **Rubric:** Words.
- **Where:** `compare/frozen-unrecorded-dashboard-*` and `shots/dash-unrecorded-*`.
- **What is wrong:** it says "It may have been deleted, or the link may be another tenant's",
  under a red mark. In a recording neither cause applies.
- **Fix:** the same treatment as M1: "This recording has three dashboards; this link names
  another." No mark, and "See every dashboard".

**m3. The rate-limit refusal, carried over from round-1 M4.**
- **Rubric:** Feedback (useful) and Words.
- **Where:** `shots/dash-429-sim-1440-light.png` (simulated with the Worker's exact body).
- **What happens:**
  - Nine panels each say "This panel's query could not run".
  - Each gives the Worker's clear sentence, then "The API answered rate_limited with HTTP 429.
    The API was busy. Run the panel again in a moment."
  - "Busy" and "in a moment" contradict "Try again in a minute".
  - With `Retry-After: 60`, nothing retries by itself.
  - The limit (120 a minute per address, on engine paths, and autocomplete counts) can be reached
    by fast range changes on a ten-panel dashboard.
- **Why minor now:** downgraded from round 1, because the first sentence now says what happened
  and what to do.
- **Fix:**
  - For `rate_limited`, drop the "busy … in a moment" tail.
  - Say it once for the page, with the time from `Retry-After`.
  - Retry at that time.

**m4. Each page load requests whoami and logs a 404.**
- **Rubric:** System/Detail. A visitor does not see it.
- **Where:** every page load, in the browser console. This is separate from the known Cloudflare
  analytics errors.
- **What happens:** the app still asks `/api/v1/control/whoami` on a recording, and the Worker
  answers 404 `not_recorded`.
- **Fix:** skip whoami once `/api/v1/public` says `frozenAt` (ask the descriptor first). Or have
  the Worker answer whoami with the recording identity.

### Nits

- **n1 (Detail): the banner wraps badly at 400 px.** "UTC." sits alone on the second line
  (`compare/frozen-*-400-*`). Join the time and zone with a no-break space.
- **n2 (Words): the banner no longer says the data is synthetic.** It does not say read-only
  either. Read-only is now self-evident, and the landing's "About this demo" panel says synthetic,
  but no other page does. Consider "A recording of the synthetic demo shop …".
- **n3 (Purpose): Settings still lists Scopes** ("read, dashboards:read, monitors:read"). Without
  a key they answer no question a visitor has; drop the row for a recording.

## What passes

- **Tokens.** The check passes with 0 literals in 22 files, and there is no new component.
- **The banner.** It is the existing `vz-banner`, now without a mark: neutral, quiet, the same in
  both themes, a `role="note"` that is not announced, and outside the tab order.
- **No write or sign-in affordance** anywhere, including the palette (`compare/frozen-commands-*`).
- **Monitors.** A firing monitor reads well frozen: "Firing since 20:26 (1 min)", the threshold
  chart marked "Above 20:24" and "Firing", and history to T
  (`compare/frozen-monitor-firing-*`).
- **Layout.** No sideways overflow at 1440 or 400 px. Layout shift is effectively zero.
- **Help's "This demo" section.** Accurate and readable.
- **The 400 px nav.** Settings is still cut at the edge. This predates the change, by design
  (the nav strip scrolls sideways, with an edge marker), and it no longer hides anything a demo
  visitor needs.
