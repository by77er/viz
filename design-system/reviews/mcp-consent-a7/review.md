# Design review: OAuth consent page wording (security review A7)

Reviewer: independent; did not write the change; given no author reasoning.
Branch `claude/cloudflare-observability-platform-ibaqya-mcpauth` (worktree `/home/user/viz-mcpauth`, read only), head `4e8abf2`,
diffed against `origin/main`. Page: `control/src/oauth-http.ts`, `authorize()`, lines 324–353 (`text/plain`).
Rubric: `design-system/project/review.md`; rules: `README.md` (Principles, Type, Words), `method.md`; `AGENTS.md` "Design changes".

## Verdict: reject (re-image and review again)

The change is an improvement in substance. It removes a false claim ("that address is verified"), and it adds a line the
OAuth client-metadata draft recommends. No finding is a blocker. But the rubric gives four findings the level major
(C1, C2, C3, C4), and three or more majors is a reject. All four fixes are changes to text, about 20 lines in total.
The wording I would use is below, rendered in both themes at 1500 and 400 px. If the fixes land as proposed, or as
something equivalent, I expect to approve the re-imaged change.

The 400 px problem that predates this change (the label column is lost) should **not** block this change. See C7.

## What I looked at

- The author's eight compare images in `design-system/reviews/mcp-consent-a7/compare/`: both scenarios, both themes,
  1500 and 400 px. I read each one. I also read the page texts in `text/before|after/` and the scenarios.
- The diff of `control/src/oauth-http.ts` and the approval answer in `control/src/ops-oauth.ts` (lines 348–356),
  which the page sends the approver to ("With "dryRun": true it shows exactly what would be granted").
- My own renders, in the scratch area. `gen/gen.mjs` rebuilds the page text from the template. Its output for both of
  the author's scenarios is **byte-identical** to the author's `text/after/*.txt` (checked with `diff`). I used it to
  add two scenarios the author's images do not cover:
  - `impostor-github-io`: the A7 attack itself. A document at `https://alice-tools.github.io/claude/client.json`
    names itself "Claude Code" and uses a loopback redirect.
  - `https-other-host`: the NOTE line for a non-loopback redirect to another host.

  I rendered both, plus my proposed wording for all four scenarios, with `design-system/tools/shots.mjs scenario`
  under the machine lock: light and dark, 1500 px, 400 px, and 400 px with a coarse pointer and `measure`. I composed
  the results with `shots.mjs compare`. Output:
  `/tmp/claude-0/-home-user-viz/3c79101e-93fd-5a8e-90a7-fca4d8b40aab/scratchpad/consent-review/compare/`
  (left: branch head; right: proposed).

## Answers to the questions asked

**Truth, plain words, order.** The new text is true in substance, and the removed "that address is verified" was
misleading. Three problems remain:

- the one verified fact, the host, is not set out where the eye lands (C1);
- "shows only who published it" still claims more than viz knows (C5);
- the normal Claude Code page now stacks two capitalised alarms that say nearly the same thing (C2).

The decision rule ("Approve only a connection you started yourself") is the most useful sentence on the page. It
sits seventh in the indented block under "Returns to", where it reads as a remark about the redirect (C6).

**Prominence versus alarm.** For loopback the NOTE adds nothing the WARNING does not already say, and every Claude Code
connection gets it. That is noise on the normal path. It teaches people to skip the block, which defeats the one case
where the line matters: an https redirect to a different host. See C2.

**Hierarchy, type, spacing, themes, contrast.** The page is `text/plain`: one monospace face at 13 px, and Chromium's
own light and dark plain-text styles. No token can apply, so `check.mjs` passing proves nothing either way. Contrast
holds in both themes: black on white, and light grey on near-black, judged by eye and far above 4.5:1. Hierarchy can
only come from line order, labels, blank lines and indentation. C1, C2 and C6 are about those.

**44 px hit areas.** There are no approve or deny controls. Approval is a `curl` command run by an admin, and refusal is
"close this page". `shots.mjs measure` with a coarse pointer at 400 px reports 0 hit areas, 0 under 44 px, 0 links in
sentences, and 0 px sideways overflow, in both themes and in every scenario. So the Touch row passes vacuously. Nobody
can approve from a phone at all. That predates the change and is the "no sign-in page yet" gap (C8).

**400 px.** See C7. Its severity is major for the page, but it predates this change and the change does not make it
worse in kind, so it should not block. This change does add one avoidable defect at 400 px: a line break hard-coded
in the middle of a sentence. That defect is fixed as part of C5.

## Findings

### C1. Major. Hierarchy (and Consistency within one screen)

- **Images:** author `compare/consent-claude-code-loopback-1500-light.png` and `-400-light.png`; reviewer
  `compare/impostor-github-io-1500-light.png` and `-400-light.png`.
- **Problem:** the only thing about the application that viz checked is the host that serves its description. On the
  page that host appears only inside a full URL (`Published at: https://alice-tools.github.io/claude/client.json`).
  Even there it shows up only after the unverified name, which is the first value the eye reaches ("Claude Code").
  The "Returns to" row already uses the right pattern: host first, then the full URI under it. "Published at" does
  not follow it.
- **Why it matters:** in the A7 attack, the page shows "Claude Code" in the value column. The tell, `alice-tools.github.io`
  instead of `claude.ai`, sits in the middle of a URL. At 400 px the URL also breaks across lines
  (`https://claude.ai/oauth/claude-` / `code-client-metadata`).
- **Fix:** label the row with the host, and give the URL its own line under it, as "Returns to" does:
  `Published on: claude.ai` followed by `https://claude.ai/oauth/claude-code-client-metadata`. Use "on" rather than
  "by" (C5).

### C2. Major. Purpose (a single element whose answer another element already gives)

- **Images:** author `compare/consent-claude-code-loopback-1500-light.png` and `-dark.png`, and `-400-light.png` and
  `-400-dark.png`, all after.
- **Problem:** for a loopback redirect, the new line
  `NOTE: the code goes to localhost, not to claude.ai, which published the description.` sits directly above
  `WARNING: a program on the computer that opens the approval link. Any program listening there can receive the code.`
  Both say that the code goes to a local program. The NOTE adds only "not claude.ai", which is true of every loopback
  client and always will be. The normal Claude Code page now carries:
  - two capitalised labels;
  - seven indented caveat lines under "Returns to" (four before);
  - at 400 px, ten wrapped lines between the redirect URI and "Asks for".

  The WARNING also predates this change and is a sentence fragment, with no verb. The change builds on it.
- **Fix:**
  - For a loopback redirect, drop the NOTE. Replace both lines with one plain statement in two sentences:
    `That is a program on the computer that opens the "redirect" link (below), not claude.ai.`
    `Any program listening on that port can receive the approval code.`
    The approval answer in `ops-oauth.ts` already uses nearly these words ("The code goes to a program on the computer
    that opens the link"). Use the same words on both.
  - Keep the different-host line for https redirects only, without a label:
    `The approval code goes to login.acme-cloud.example, not to acme-tools.example, which published the description.`
  - Update the test strings in `control/test/cimd.test.ts:532,535` and `oauth.test.ts:101`, and mutant C36, to match.

### C3. Major. Text form (the structured form carries less than the visual form)

- **Images:** author `compare/*-after*`: the page's line `With "dryRun": true it shows exactly what would be granted`.
  The approval answer is JSON and has no image.
- **Problem:** the page tells the approver that the dry run is the consent preview, and the approver may not be the
  person who saw this page. The page says "a person with an admin key ... sends". The answer's `warnings`
  (`control/src/ops-oauth.ts:349–353`) carry the unverified name, the redirect host and the loopback warning. They do
  **not** carry where the description was published, or the different-host sentence. So the person who actually
  approves, reading only the curl answer, never sees the one verified fact, or the case A7 says to call out. The page
  and its structured form disagree on what a person is told before granting access.
- **Fix:** add `publishedOn: { host, uri }` to the answer when the client is identified by a document. Push the same
  two sentences as the page:
  - `The description was read at <uri>. That shows only where it is published: anyone who can put files on <host> could have written it.`
  - the different-host sentence from C2 when the hosts differ.

  The snapshot (`registration`, `d.cid`) already holds the URL. This is a contract-visible change to the approve
  response (`contracts/`, then `control/`, per AGENTS.md).

### C4. Major (by the rubric's level for the Type row). Type: "No capitals"

- **Images:** author `compare/consent-claude-code-loopback-*-after` (the `NOTE:` line); reviewer
  `compare/https-other-host-1500-light.png`.
- **Problem:** the change adds a capitalised `NOTE:` label. `README.md` says: "Do not set text in capitals anywhere".
  The existing `WARNING:` broke the same rule before this change. In `text/plain`, capitals are the only emphasis there
  is. But a label in capitals on every normal connection is exactly the alarm the brief asks about.
- **Fix:** the C2 fix removes both labels. No separate work is needed. I list this separately because the rubric gives
  each failure one row. If the author keeps a label for the https different-host case, write it in sentence case at
  the start of the sentence ("The approval code goes to …"), with no prefix word.

### C5. Minor. Words: true and plain (Principle 5, "every answer is true")

- **Images:** author `compare/consent-chatgpt-same-host-1500-light.png` and `-400-light.png`, after; reviewer
  `compare/impostor-github-io-400-light.png`.
- **Problems:**
  1. "That shows only who published it" claims more than viz knows. It shows only *where* the description is published.
     On a shared host, `raw.githubusercontent.com` or a `*.pages.dev` project for example, the host names a platform,
     not a publisher. The next clause then says anyone at that host could have written it. Read together, the two
     halves sound contradictory ("shows who published it" / "anyone could have written it").
  2. "the code" is never defined, and the page's own words for links multiply: "the approval link", "the application's
     link", "a link to this page", the answer's "redirect". Use "approval code" throughout, and name the link once, as
     the answer's "redirect" link.
  3. The parenthetical is hard-wrapped in the middle of a sentence. At 400 px this leaves "it:" alone on a line, and
     the continuation, "anyone who can publish files at claude.ai …", starts at the indent, where it looks like a new
     item. The same is true of the older WARNING ("listening" / "there can receive the code").
  4. "the application's own description of itself; viz has not verified it" appears next to "viz read the application's
     description there". The word "description" means two things a line apart. Say "The name the application gives
     itself. viz has not checked it."
- **Fix:** use the wording below. Break source lines only **between** sentences, never inside one. Then the 400 px wrap
  falls at word boundaries, and the 1500 px layout keeps its column. In the proposed texts the longest lines run to
  125 characters: the two footer lines, and the different-host sentence with two long hosts. The branch head's longest
  is 112, and 122 in the different-host case. All of these fit on one line at 1500 px; I checked
  `compare/*-1500-*`. My first attempt, one sentence per line, wrapped to the left margin at 1500 px with a long host,
  so splitting at sentence boundaries is the right rule. The footer lines can be split at their full stops if 125 is
  thought too long.

### C6. Minor. Hierarchy: the decision rule is buried (predates; made worse)

- **Images:** author `compare/consent-claude-code-loopback-1500-light.png` and `-400-light.png`.
- **Problem:** "Approve only a connection you started yourself, in the application you mean to connect" is the one
  instruction that defeats a forwarded link. It is the last indented line under "Returns to", where it reads as a remark
  about the redirect. This change moves it further down: seventh line of the block on the Claude Code page.
- **Fix:** put it right under the title as its own two-sentence paragraph (see the wording below). The reading order is
  then: what to check, then who is asking (name, verified host), then where the approval code goes, then what is asked.
  The author gave no reading order or presence-test table, which `review.md` asks for. Please add both on re-imaging.

### C7. Minor for this change (major for the page, predates, does not block). Detail / Narrow

- **Images:** author `compare/consent-*-400-light.png` and `-400-dark.png`, before and after alike; reviewer
  `compare/*-400-coarse-*.png`.
- **Problem:** at 400 px Chromium wraps plain text to the left margin. The label column disappears, indented values
  start mid-line, and the curl URL breaks inside a word (`…/oauth/appro` / `ve'`). By the rubric's own tests, the
  Narrow and zoom row passes: 0 px sideways overflow; smallest text 13 px, above `micro` (11 px); no columns hidden
  behind a scroll; measured in every scenario. So it is a Detail failure, which the rubric rates minor. My own judgment
  is that it is a major usability problem *for the page*: the page asks for a security decision, and phone browsers are
  where ChatGPT connections are often started. But it is not caused by this change, the change does not make it worse
  in kind, and the fix is a different design: an HTML page built from the design system's key-value list, which the
  plain-text page cannot do. It should not block A7.
- **Fix now:** break lines only between sentences (C5.3). That removes the one regression this change adds (the
  orphaned "it:").
- **Follow-up:** record it as a known risk in `control/README.md`, and track an HTML consent page, which would also
  answer C8. Also untested, by me and by the author: Chrome on a real phone, where a `text/plain` document has no
  viewport meta and may be laid out at desktop width and scaled down rather than wrapped at 400 px.

### C8. Minor (predates; information). Touch / main path

- **Images:** author `compare/*-400-*` and reviewer `compare/*-400-coarse-*`: measure reports 0 hit areas.
- **Problem:** there are no approve or deny controls, so the 44 px question does not arise. But the approval path cannot
  be followed on a touch device at all: it needs `curl` and an admin key. Refusal is "close this page", which is
  honest. This is the "no sign-in page yet" gap, not this change.
- **Fix:** none for A7. When a sign-in page replaces the curl step, its approve and deny buttons get `control-touch`
  hit areas, and "Approve" is the one blue button.

### C9. Minor. States: pages added on the branch are not imaged

- **Images:** none exist. That is the finding.
- **Problem:** compared with `origin/main`, the branch adds new person-facing pages and lines, and none of them is imaged:
  - the 503 page "the application's description could not be read just now. … connect again in a minute";
  - the 400 pages "… identified by <url>, but that address does not serve a usable client metadata document" and
    "… cannot accept applications identified by a URL";
  - the URL-rule messages from `clientIdUrlProblem`;
  - the "Approve within 60 minutes" line.

  The A7 images use `091c543` as "before", so they show only the A7 delta, not the branch's delta against `main`.
  Read as text, the wording of these pages is good: what happened, that nothing was stored, what to do. The rubric's
  States row makes a missing error state a blocker for a change that touches it. A7 does not touch these pages, so for
  this review I rate it minor.
- **Fix:** before the branch merges, image the error pages (both themes, 1500 and 400 px) under the same review
  folder, or record why plain-text error pages are exempt.

### C10. Nit. System

- **Problem:** the design system has no rule for `text/plain` pages, so `check.mjs` "773 of 773, 0 literals" is vacuous
  for this file. I could not rerun it: in the worktree, `tools/lib/lint.mjs` fails with `MODULE_NOT_FOUND`, because
  `node_modules` is not installed. I did not install it, since the worktree is read only for this review.
- **Fix:** add a short "Plain-text pages" note to `README.md`, Words:
  - labels in sentence case, followed by a colon;
  - line breaks only between sentences;
  - a host before its URL;
  - no capitalised prefixes;
  - the decision rule first.

  Or decide that person-facing pages are always HTML.

## Wording I would use

The page, client identified by a URL. `<host>` is the client id's hostname. Values are aligned at column 15, as now.

```
viz: an application asks to act on your tenant

Approve only a connection you started yourself, in the application you mean to connect.
Anyone can make a link to this page and send it to you.

Application:  Claude Code
              The name the application gives itself. viz has not checked it.
Published on: claude.ai
              https://claude.ai/oauth/claude-code-client-metadata
              viz read the application's description there. That shows only where it is published.
              Anyone who can put files on claude.ai could have written it.
Returns to:   localhost:53123
              http://localhost:53123/callback
              That is a program on the computer that opens the "redirect" link (below), not claude.ai.
              Any program listening on that port can receive the approval code.
Asks for:
              read             query and search your telemetry (metrics)
              ...
```

- **https redirect to a different host**, in place of the two loopback lines:
  `The approval code goes to login.acme-cloud.example, not to acme-tools.example, which published the description.`
- **Same host (ChatGPT):** no line under the redirect URI.
- **A registered client** (no document): no "Published on" row, and the loopback line without ", not <host>".
- **Footer**, with colons used as sentence joins replaced by full stops (`README.md` Words):
  ```
  Approve within 60 minutes. After that, start the connection again in the application, so that viz reads its description anew.
  The answer's "redirect" is a link for this browser. Open it within 10 minutes to hand the application its approval code.
  To refuse, close this page. Nothing has been stored.
  ```
- **Approval answer** (C3), when the client is identified by a document: `publishedOn: { host, uri }`, and
  `warnings` gains
  `The description was read at <uri>. That shows only where it is published: anyone who can put files on <host> could have written it.`
  and, when the hosts differ and the redirect is not loopback, the same different-host sentence as the page.

The rendered proposal is in
`/tmp/claude-0/-home-user-viz/3c79101e-93fd-5a8e-90a7-fca4d8b40aab/scratchpad/consent-review/compare/`:

- `claude-code-loopback-*.png`
- `chatgpt-same-host-*.png`
- `impostor-github-io-*.png`
- `https-other-host-*.png`

Each set has light and dark at 1500 px, 400 px, and 400 px with a coarse pointer. The texts are in `text/`.

## What I did not do

- I did not run the control test suites or change any test. The brief is the design.
- I did not rerun `check.mjs` (C10).
- I did not test on a real phone browser (C7).
- I judged contrast by eye, not by sampling pixels. Both are Chromium's own plain-text styles and well above the floor.
- I did not measure speed. Nothing on this page is interactive, and the change adds lines of static text.
- No server was started. Playwright ran only inside `shots.mjs`, which exited.

# Round 2

I reviewed head `343f1f5` against `4e8abf2`: `control/src/oauth-http.ts`, `contracts/oauth.ts` (`OAuthApproveAnswer`,
`ClientDocument.fetched`, `staleMaxSeconds`), `control/src/ops-oauth.ts` (the approval answer), `control/src/cimd.ts`
(the stale copy), the new design-system rule, the known risks in `control/README.md`, and every image in
`design-system/reviews/mcp-consent-a7/`. That is `compare/` (8 scenarios), `compare-main/` (2) and the measurements file.
I read at least one width and theme of every scenario, and both themes of the loopback, impostor, https-other-host
and error pages. I read the author's README dispositions but did not take them as fact.

**How I verified the images match the code.** I transcribed the new page template into
`round2/gen2.mjs`. Its output is **byte-identical** to the author's `text/after/` for all five consent scenarios
(`claude-code-loopback`, `chatgpt-same-host`, `impostor-github-io`, `https-other-host`, `registered-loopback`), so the
author's texts and images are what the code prints. The images match those texts.

**The stale state, which the author did not image.** I rendered it from the same transcription: a copy read at
22:50 UTC, shown 3 h 40 min later, across midnight UTC. That age is possible: a copy can be fresh for up to
`cacheMaxSeconds` (1 h) and stale for up to `staleMaxSeconds` (3 h). I rendered it in both themes at 1500 px, 400 px,
and 400 px with a coarse pointer:
`/tmp/claude-0/-home-user-viz/3c79101e-93fd-5a8e-90a7-fca4d8b40aab/scratchpad/consent-review/round2/shots/stale-*/`.
The coarse-pointer measurement found 0 px sideways overflow, 13 px smallest text, and 0 hit areas.

**Not done.** I did not run `check.mjs` or the control tests. The worktree has no `node_modules`, and I did not install
anything into a read-only tree. I checked by reading that the tests the author cites exist:
- `cimd.test.ts:599`, "the dry run says what the page says";
- `cimd.test.ts:617`, "a stale copy is shown as one".

## Verdict: approve with changes

There are no blockers. Two majors remain, and both are small:
- R2-1: the approval answer omits the stale-copy sentence.
- R2-2: the stale state is not imaged.

The change may merge once the author agrees to and makes those two fixes. No third review is needed for them.

Every round 1 finding is fixed as proposed, or recorded where I asked for it to be recorded. The impostor page now
reads correctly at a glance: `Published on: alice-tools.github.io` sits directly under "Claude Code". The normal
Claude Code page carries two plain sentences where it used to carry two capitalised alarms.

## Round 1 findings, checked

| Finding | Status at `343f1f5` | Evidence |
|---|---|---|
| C1 (major) host buried in the URL | **Fixed.** `Published on: <host>`, URL on the line under it, as `Returns to:` does. At 400 px the host line stays whole even where the URL breaks | `compare/impostor-github-io-1500-dark.png`, `compare/https-other-host-400-light.png` |
| C2 (major) NOTE repeats WARNING for loopback | **Fixed.** One two-sentence statement for loopback (", not <host>" only when there is a document). The different-host sentence appears for https only | `compare/claude-code-loopback-*`, `compare/registered-loopback-1500-light.png`, `compare/https-other-host-*` |
| C3 (major) dry run carries less than the page | **Fixed for the normal states.** `OAuthApproveAnswer.publishedOn` is in `contracts/` (own commit `9b9b140`), and `warnings` carry the page's sentences in the page's order. **Not** for the stale state: see R2-1 | `ops-oauth.ts:351-366`, `cimd.test.ts:599` |
| C4 (major) capitals | **Fixed.** No `NOTE:` and no `WARNING:` remain on any page | all `compare/*` after |
| C5 (minor) words | **Fixed.** "That shows only where it is published", "The name the application gives itself", "approval code" throughout, lines broken only between sentences | `compare/chatgpt-same-host-400-light.png` |
| C6 (minor) decision rule buried | **Fixed.** It is under the title. A reading order and a presence-test table are in the folder README, and they agree with the images | `compare/*` after |
| C7 (minor here; major for the page) 400 px label column | **Recorded** as a known risk: `control/README.md` lines 2565–2573, plus the new Words rule. It names the fix (an HTML sign-in page) and says it was not tried on a real phone | — |
| C8 (minor) no touch path | **Recorded** in the same known-risk entry ("there is no touch path to approve") | — |
| C9 (minor) error pages not imaged | **Fixed.** Three error pages are imaged before and after, and `compare-main/` shows the branch against `main`. The one exception, "cannot accept applications identified by a URL", is stated with a reason. I accept it: it can only appear on a deployment without `OAUTH_CLIENT_KEY`, and its text is one sentence | `compare/error-*`, `compare-main/*` |
| C10 (nit) no plain-text rule | **Fixed.** `project/README.md`, Words, "Plain-text pages". The `check.mjs` pass is the author's claim; I did not re-run it | — |

## Remaining findings

### R2-1. Major. Text form (the answer carries less than the page in the stale state)

- **Images:** `round2/shots/stale-claude-code-loopback/*` shows the line on the page. The answer is JSON and has no image.
- **Problem:** in the stale state the page says "This is the copy viz read at HH:MM UTC. viz could not read the
  address again just now." The approval answer's `warnings` (`ops-oauth.ts:351-366`) say nothing of it. That is so
  even though:
  - the snapshot the answer is built from signs `fetched` (`ClientDocument.fetched`);
  - the contract's own comment says `warnings` holds "the page's included".

  The approver, who may not have seen the page, would approve a copy up to about 4 hours old without being told. That
  is the gap C3 was about.
- **Fix:**
  1. Sign `stale: true` in the snapshot, or the copy's freshness deadline. `fetched < iat` alone does not separate a
     fresh cached copy from a stale one.
  2. When the copy is stale, push the page's stale sentence (with the change in R2-3) into `warnings`.
  3. Optionally add `publishedOn.readAt` (ISO time).
  4. Extend the "dry run says what the page says" test with the stale case.

### R2-2. Major. States (a degraded state that is designed but not imaged)

- **Images:** none from the author; mine are in `round2/shots/stale-*`.
- **Problem:** the folder README says the stale line "needs a document fetch that fails after a held copy goes
  stale, which the capture scenarios do not stage". But `cimd.test.ts:617-628` stages exactly that: `max-age=1`, a
  1.2 s wait, then a 503. The author's scratch test, which already calls `authorize` with a stubbed `fetch`, can do the
  same.
- **Rendered by me:** the line reads correctly. It sits under the "Published on" block, at the indent, on one line at
  1500 px. At 400 px it wraps to three lines, like its neighbours, with no sideways overflow.
- **Fix:** add a `stale-claude-code-loopback` scenario to `compare/`: both themes, 1500 and 400 px, against `091c543`
  (which has no such line) or shown after-only.

### R2-3. Minor. Words (the stale line: a clock time with no age, and no consequence)

- **Images:** `round2/shots/stale-claude-code-loopback/*-1500-dark.png` and `stale-https-other-host/*-400-light.png`.
- **Problems:**
  - "22:50 UTC" asks the reader to know the current UTC time to tell how old the copy is. A copy can be about 4 h old,
    so the time may be from the previous UTC day, with no date shown. Under a day, `README.md` Words states ages as
    durations ("3 h 40 min"). The page is generated per request (`no-store`), so an age measured against the page's
    own time stays true while the page sits open.
  - The line does not say why the age matters.
- **Proposed text** (two sentences per line, broken only between sentences, at most 120 characters with the indent):
  ```
                viz could not read the address again just now. This is the copy it read 3 h 40 min earlier, at 22:50 UTC.
                The description may have changed since.
  ```
  Use the same sentences in the answer (R2-1).

### R2-4. Nit. System (the page breaks its own new rule)

- **Images:** `compare/claude-code-loopback-1500-light.png` (the joined "There is no sign-in page yet …" line).
- **Problem:** the new Words rule says "A line may run to about 125 characters". The joined line is 140. It fits at
  1500 px, so nothing is visibly wrong.
- **Fix:** break it at its sentence boundary, after "There is no sign-in page yet.", or state the rule's number as
  what fits at 1500 px.

### R2-5. Nit. Words (error pages; predates, unchanged by this change)

- **Images:** `compare/error-url-rule-*`, `compare/error-not-usable-*`.
- **Problem:** both pages end "Go back to the application and connect again". For a client id that breaks a URL
  rule, connecting again fails the same way.
- **Fix** for the permanent case: "Nothing was stored. Connecting again will fail the same way until the application's
  publisher fixes its address." Not blocking.

### R2-6. Nit. Narrow (part of C7)

- **Images:** `compare/https-other-host-400-light.png`.
- **Problem:** at 400 px a hyphenated host breaks at its hyphen inside sentences ("acme-" / "tools.io"). The
  "Published on" and "Returns to" host lines stay whole, so the fact a person checks is intact.
- **Fix:** none here; this is covered by the HTML page that C7 records.
