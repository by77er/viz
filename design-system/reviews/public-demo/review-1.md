# Design review: public read-only demo

Reviewer: independent; did not write the change and was given no author reasoning.
Inputs: diffs of `187ed3b`, `d9a0895` and `1e7eaa6` in the `demo-wt` worktree; the images in
`design-system/reviews/public-demo/compare/`; the incident screenshots in `scratchpad/demo-shots/`;
the design system (`design-system/project/README.md`, `tokens.json`, `method.md`, `review.md`); and
the live demo at `https://demo.viz.bitcru.sh`, opened with no key on 2026-12-09 around 19:40 to 19:50 UTC.

## Verdict: reject

There are three blockers and five majors. Under `review.md`, one blocker is enough to reject.
The notice itself is quiet and built from the system's own banner. It passes the token check.
No control on Explore, the dashboards, Settings or Help writes anything. The failures are around
the demo rather than in it:

- the banner pushes the page down when it arrives;
- when the demo is rate-limited at page load, the visitor sees a false sign-in screen;
- the way to sign in with a real key is hard to find, and the Settings button for it does not
  open a form;
- a firing monitor still shows the write buttons, with copy about a key the visitor does not have.

## What I ran

- **Token check**, run in the worktree with the Cloudflare variables unset:
  `node design-system/tools/check.mjs app/src/shell/AppShell.tsx app/src/shell/SettingsPage.tsx app/src/shell/SignIn.tsx app/src/shell/session.tsx app/src/api/public.ts`
  Result: `contrast and structure: 759/759 checks pass`, `literal values: 0 in 6 file(s)`. **Pass.**
- **Live tour with Playwright (Chromium), no key.**
  - At 1440 px fine pointer, light: Explore (empty, and with a query run), the dashboard list,
    each of the three dashboards, Monitors, Settings and Help.
  - At 400 px with a coarse pointer (touch, isMobile), dark: the same pages.
  - At 1440 dark and 400 light: Explore, the list, one dashboard, Monitors and Settings.
  - One monitor at 1440 light and 400 dark.
  - About 200 API requests in all. Every one was answered 200; nothing was refused.
- **Refusal and edge states, simulated in the browser** with Playwright `route.fulfill`. Nothing
  was sent to the API for these, so the shared budget was not spent. The bodies are the gateway's
  own 429 bodies and `Retry-After` values from `deploy/gateway/src/index.ts`:
  - whoami answered 429 at page load;
  - `query_range` and `query` answered 429, on Explore and on a dashboard;
  - `/api/v1/public` answered 404 and whoami 401 (the demo has expired);
  - a monitor document patched to "firing", because the live monitors show "not evaluated" (the
    known backend bug, not counted against this change).
- **Layout shift** was measured with a `PerformanceObserver` on the live app, on direct loads of
  Settings and Help.
- **400 px nav**: compared with `origin/main:app/src/shell/AppShell.tsx`.

My screenshots are in
`/tmp/claude-0/-home-user-viz/3c79101e-93fd-5a8e-90a7-fca4d8b40aab/scratchpad/review-pd/shots/`.
The findings below refer to them as `shots/<name>`. The browsers are closed and no server was started.

## Findings

### Blockers

**B1. The banner arrives late and pushes the page down on Settings and Help.**
- **Rubric:** Speed (the layout-shift budget of 0.05 at both layouts, which is judged at any load).
- **Where:** the live app, direct load of `/settings` and `/help`.
  - `/settings` at 400 px, coarse pointer: CLS **0.186**, the same in both runs.
  - `/settings` at 1440 px: CLS **0.107**.
  - `/help` at 400 px: CLS **0.073**.
  - `/help` at 1440 px: CLS **0.046**.
  - Explore at 400 px: 0, because it waits behind `RequireKey`.
- **Kind of number:** measured on Cloudflare, in the browser, on a lightly loaded machine (load
  about 0.5 on 4 cores).
- **Cause:** Settings and Help are not behind `RequireKey`, so they paint at once. The shifted
  element is `<main>`: its top was at 48 px at first paint and at 110–118 px once
  `.app-notices` appeared.
- **Fix:** do not paint these two pages' content until the session check (whoami together with
  `/api/v1/public`) has settled, as `RequireKey` already does. Or reserve the notice region in
  the shell until `/api/v1/public` answers. Then re-measure at both layouts.

**B2. A rate refusal at page load shows a false sign-in screen.**
- **Rubric:** Feedback (a blocker when inaccurate). It also fails the brief's own test: a refusal
  must say what to do.
- **Where:** `shots/whoami-429-1440-light.png` and `shots/whoami-429-400-dark.png`.
- **What happens:** whoami is on the public allowlist, so it is rate-limited per address and per
  budget. When it gets a 429, a demo visitor sees:
  - the title "The API did not answer";
  - "Whether this page needs an API key could not be asked. Paste a key and sign in, which asks
    again. (HTTP 429)";
  - a blue **Sign in** button as the primary action;
  - no demo notice.
- **Why it is wrong:**
  - The API did answer. Its body says "too many requests … retry in a minute" or "the public demo
    has answered all it may this minute", and that text is dropped.
  - The visitor has no key, so the main action cannot help them.
  - Once the lifetime budget (`total`) is spent, the gateway refuses everything until the demo
    expires. From then on, every visitor gets this screen.
- **Fix:**
  - When `/api/v1/public` returned a session and whoami returned 429 (or 503), keep the visitor
    in the demo shell. Show the banner, and a page state in the reader's words, for example:
    "The public demo is answering too many requests right now. It will ask again at 19:47." Take
    the time from `Retry-After`, retry on its own, and offer "Ask again".
  - For the spent-budget case, say that the demo has used its allowance and when it ends.
  - Keep the key form secondary: "Sign in with a key" as an untoned button.

**B3. The states this change creates are not imaged, and the new control's focus is not shown.**
- **Rubric:** States (a blocker if error or focus is missing). Also "What the author provides",
  items 2 and 3.
- **Where:** `compare/` has 12 images, covering three views: the landing (Explore), a dashboard
  and Settings. These are missing:
  - Monitors and a single monitor, including a firing one;
  - Help;
  - Explore with a result;
  - the error states: a 429 at load, a 429 on a query or panel, the demo expired, and
    `/api/v1/public` unreachable;
  - the state after "Sign in with a key";
  - the focus ring on "Sign in with a key";
  - the coarse pointer, 200% zoom and greyscale variants.
- **Also:** the dashboard before/after pair is not the same data. The before shows 18:53 and
  0.00%; the after shows 19:26, 1.14% and 3.1 s. So differences in the after image cannot be
  attributed to the change.
- **Fix:**
  - Image every view the banner appears on, plus each state listed above, in both themes, at
    1440 px and at 400 px with a coarse pointer.
  - Use the `shots.mjs` scenario with a fixed clock, so each pair shows the same data.
  - Attach the speed and layout-shift figures (see B1).

### Majors

**M1. A visitor is not shown how to sign in with a real key, and at 400 px the only route to it
is off screen.**
- **Rubric:** Words ("Say what happened and what to do"; the Banner component: "offer the fix as
  the button"). Also Touch ("the main path of a flow is never" hidden).
- **Where:** every page, both themes:
  - the incident screenshot `demo-shots/demo-explore-400-*.png`;
  - `shots/landing-viewport-400-light.png`;
  - `compare/landing-*-400.png` (the after side).
- **What happens:**
  - The banner states a fact but offers no next step.
  - The only route to signing in is Settings. At 400 px the nav strip scrolls, and the new tenant
    word "demo" pushes Settings past the edge: on the live page it spans 392–455 px in a 398 px
    strip, so only an "S" shows.
- **Does the cut-off predate this change?**
  - **Yes, as a mechanism.** The nav markup on `origin/main` is identical: a tenant span, then
    Settings. Main's own signed-in image (`compare/signed-in-dashboard-400-*`, before side) cuts
    Settings the same way. The strip scrolls by design (Nav README, v5 m8), with a `rule-control`
    edge, and the edge is present live.
  - **What this change adds:** a visitor with no key used to see Settings in full, because there
    was no tenant span (`compare/landing-*-400`, before side). In the demo it is now cut. In the
    demo, Settings is also the route to the main path, signing in with a real key.
- **Fix:** add one small untoned button, "Sign in with a key", to the banner, after the sentence,
  as the Banner component allows. It is then one tap away on every page and every width. The nav
  can stay as designed.

**M2. "Sign in with a key" in Settings signs the visitor out and shows no form.**
- **Rubric:** Words (a button says what will happen). Also Feedback (useful).
- **Where:** `shots/sign-in-from-demo-1440-dark.png` and `shots/sign-in-from-demo-400-light.png`.
- **What happens:**
  - Pressing it leaves the visitor on Settings. The banner, the tenant and the data are gone.
  - The page now reads "Not signed in. Explore asks for a key." and "Version: shown once signed in".
  - The form only appears after the visitor goes to Explore themselves.
  - The way back to the demo ("Reload the page …") is written only on that form.
- **Fix:**
  - Have the button open the form in place on Settings, or navigate to it with focus in the key
    field.
  - Give the form a "Back to the public demo" button that re-runs the check (`recheck`), so
    nobody has to reload.
  - Apply the same to the palette's "Sign in with a key" when it runs on Settings or Help.

**M3. A firing monitor shows the write buttons, and its copy is about a key the visitor does not
have.**
- **Rubric:** Words/Consistency. This is also the brief's question of whether any write
  affordance stays visible or misleads.
- **Where:** `shots/monitor-firing-patched-1440-light.png` and
  `shots/monitor-firing-patched-400-dark.png`. These were patched locally to "firing"; the
  incident screenshots show that demo monitors do fire.
- **What happens:**
  - Acknowledge and Silence… are drawn disabled.
  - The help line says "This key cannot acknowledge or silence: it lacks the `monitors:ack` scope
    (it has read, dashboards:read, monitors:read). Sign in with an on-call key to act."
  - This tab holds no key, and nothing in the change hides these controls. The same "the key this
    tab signed in with" wording sits in `NoPermission` on the dashboards and monitors lists and in
    the panel advice (`PanelView.tsx:603–605`). In the demo it would be false wherever it appears.
- **Fix:** when `publicSession` is set, choose one:
  - hide the action row, keeping Refresh; or
  - keep the buttons disabled, as a preview of what the product does, with a true sentence:
    "The public demo is read only. Acknowledging and silencing need a key with the `monitors:ack`
    scope." followed by the "Sign in with a key" button.

  Then sweep the key-wording sites above for the public case.

**M4. A rate refusal during browsing is repeated in every panel, gives conflicting advice, and
states no time.**
- **Rubric:** Feedback (useful) and Words. The README's "say so once, at the top of the page" is
  written for being offline, but it applies here because the cause is the same for the whole page.
- **Where:**
  - `shots/dashboard-429-1440-dark.png`: nine panels each show the full error block.
  - `shots/dashboard-429-busy-400-light.png`.
  - `shots/explore-429-1440-dark.png`.
- **What each block says:**
  - The gateway's raw lower-case text: "too many requests from this address to the public demo;
    retry in a minute".
  - Then: "The API answered rate_limited with HTTP 429. The API was busy. Run the query again in
    a moment."
- **Why it is wrong:**
  - "In a minute" and "in a moment" disagree.
  - "Busy" is not the cause.
  - The known `Retry-After` (60 s) is not turned into a time.
  - With `Retry-After: 60`, the 60 s waiting stop rules out the automatic retry, so nothing
    retries by itself.
  - The error-mapping machinery predates this change, but this change is what introduces the
    rate-limit and budget refusals.
- **Fix:**
  - When `rate_limited` arrives in public mode, say it once, in the demo banner's place or as a
    single page state: "The public demo is limiting requests. Panels will load again at 19:47."
    Take the time from `Retry-After`.
  - Retry by itself at that time.
  - Leave the panels showing their previous data, or a quiet one-line "Waiting for the demo's
    limit" state, instead of nine critical blocks.
  - Put the gateway's sentence in the reader's case and voice, or leave it out.

**M5. The demo opens on an empty Explore page, not on data.**
- **Rubric:** Purpose (the presence test for the landing view) and Hierarchy.
- **Where:** `compare/landing-*` (after side) and `shots/landing-viewport-400-*`. The first
  screen is "No query yet" with a placeholder query.
- **Why it matters:** the brief says a visitor "opens the app straight into the data", but at
  1440 px and at 400 px the first viewport holds no figure, chart or state. For a visitor judging
  the product, the most important thing on screen is an empty state.
- **Fix:** in public mode, land `/` on the Shop overview dashboard. Or open Explore with a
  meaningful query that has already run, such as the p99-by-service query from the incident
  screenshots. Image that landing.

### Minors

**m1. The notice text breaks the Words rules.**
- **Rubric:** Words: "a middle dot separates only the parts of a panel's meta and of a legend name".
- **Where:** every page, both themes.
- **What is wrong:**
  - "Public demo · read only · data is synthetic" is a banner sentence, built as a list of
    fragments joined by middle dots.
  - "read only" needs a hyphen when it is used as a modifier.
  - The text comes verbatim from the gateway's `NOTICE` constant.
- **Fix:** "This is a public demo: the data is synthetic and nothing can be changed." Change it in
  `deploy/gateway/src/public.ts` and in the contract's example.

**m2. Settings states the demo's end time in a format the rest of the app does not use.**
- **Rubric:** Words (ages and times) and Consistency.
- **Where:** `compare/signed-in-settings-*` (after side) and `shots/settings-*`. Settings shows
  `Until 2026-12-16 00:00 UTC`.
- **What is wrong:**
  - The rest of the app writes absolute times as "16 Dec, 00:00".
  - "Until" does not say what ends.
- **Fix:** "Demo ends 16 Dec, 00:00 UTC". The same sentence could also go in the banner.

**m3. The Key row on Settings reads awkwardly.**
- **Rubric:** Words.
- **Where:** Settings, both widths and themes.
- **What is wrong:** "Key: none: this is the public demo, read only" has two colons, and the
  section is still titled "This tab's key".
- **Fix:** title the section "Access". Set the row to "Key: none (public demo, read only)".

**m4. Help still describes signing out.**
- **Rubric:** Consistency.
- **Where:** `shots/help-*`.
- **What is wrong:** in the demo, Help still says the palette "has the sections, the theme and
  Sign out". It also says "Settings shows whose it is and signs out".
- **Fix:** give the public case its own words, or drop those clauses in it.

**m5. Expired-demo state.**
- **Rubric:** States (the first run).
- **Where:** `shots/demo-ended-1440-light.png`.
- **What happens:** after `expiresAt`, a visitor following a demo link gets the generic "No API
  key in this tab". Nothing tells them the demo has ended.
- **Fix:** none needed in this change, but record it as a follow-up. The app cannot tell this
  case apart once `/api/v1/public` returns 404, unless the gateway keeps a "public demo ended"
  answer for a grace period.

**m6. The nav tenant's tooltip claims a sign-in.**
- **Rubric:** Words.
- **Where:** the nav, every page.
- **What is wrong:** the tooltip reads "Signed in to the tenant demo", but in the demo the visitor
  is not signed in.
- **Fix:** in public mode, use "Public demo of the tenant demo".

### Nits

**n1. The mark colour.**
- **Rubric:** Colour.
- **Where:** the banner.
- **Note:** the `status-info` cyan mark is the Banner component's standard choice, so I do not
  count it as a failure. A demo notice is not a state that needs attention, though. If the
  banner gains a button (M1), consider whether the mark is still needed.

## What passes

- **Tokens.** The check passes with 0 literals, and the banner is the existing `vz-banner` with
  no new component or token.
- **The notice in both themes.** It is quiet: ink text on the banner's fill, with a small mark.
  It is a `role="note"`, not a live region, so it is not announced. It is not focusable and does
  not enter the tab order, which goes skip link, nav, then the page.
- **Write controls on Explore, the dashboards, Settings and Help.** None appear.
  - Settings drops the Keys section.
  - The palette swaps "Sign out" for "Sign in with a key".
  - The acknowledge and silence palette commands are not offered.
  - Monitors is the exception (M3).
- **Horizontal overflow.** None at 1440 px or at 400 px on any page I visited.
- **The new Settings button.** "Sign in with a key" is an untoned button, one per view, named as
  a verb.
