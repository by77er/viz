# The OAuth consent page and its error pages (security review A7, design reviews rounds 1 and 2)

The authorization page that `GET /oauth/authorize` shows a person (`control/src/oauth-http.ts`)
is `text/plain`, and so are its error pages. They have no markup or styles, and no design-system
token can apply to them. They are reviewed here as words, line order and wrapping, under the rules
in `project/README.md`, Words, "Plain-text pages" (added by this change, C10).

- **Round 1** (`9afab99`): the A7 wording. The page no longer calls the document's host
  verified, and adds a `NOTE:` line when the code goes to another host.
- **Design review of round 1:** `review.md`, by a reviewer who did not write the change.
  Verdict: **reject** (4 majors, no blocker); every fix is wording. The reviewer's own renders
  stayed in their scratch area and are not here.
- **Round 2:** this folder. The dispositions are below. The security review's second round
  (copied in `design/REVIEW.md`, "Security review of MCP clients added by URL, round 2") added
  one line to the page, under the published-on URL when viz shows a copy it read earlier because
  it cannot read the address again (B2): "This is the copy viz read at HH:MM UTC. viz could not
  read the address again just now."
- **Design review of round 2:** appended to `review.md`, by the same reviewer. Verdict: **approve
  with changes** (2 majors, R2-1 and R2-2, both small; no third review needed for them).
- **Round 3** (this folder now): R2-1 to R2-5 made, the stale state imaged (`compare-stale/`), and
  every other "after" image taken again, since the sign-in sentence is split on every consent
  page and the URL-rule page's last sentence changed. The dispositions are at the end.

## Images

All images: both themes; 1500 px (scale 1) and 400 px (scale 2). The data and state are the same
on both sides. The base64 request handle is replaced by `<handle>`.

- **`compare/`**: before `091c543` (the branch before A7), after round 3. Eight scenarios:

  | Scenario | What it shows |
  |---|---|
  | `claude-code-loopback` | Claude Code's published document, with a loopback redirect on port 53123 |
  | `chatgpt-same-host` | ChatGPT's document, redirecting to its own host |
  | `impostor-github-io` | The A7 attack: `https://alice-tools.github.io/claude/client.json` names itself "Claude Code" and redirects to a loopback address |
  | `https-other-host` | `https://acme-tools.io/mcp/client.json` redirecting to `login.acme-cloud.io` |
  | `registered-loopback` | A client registered dynamically, with no document, and a loopback redirect |
  | `error-document-unavailable` | The 503 page: the document could not be read just now |
  | `error-not-usable` | The 400 page: the address does not serve a usable client metadata document (here a 404) |
  | `error-url-rule` | The 400 page for a client id URL the rules refuse (`https://printer/client.json`) |

- **`compare-main/`**: before `origin/main` (`13bd537`, which accepts no client id URL), after
  round 3. Two scenarios:
  - `registered-loopback`, the one consent page `main` can show;
  - `claude-code-loopback`, where `main` shows its "not registered" page.

  `main` shows that same page for every other scenario except `registered-loopback`; its texts
  are in `text/main/`.

- **`compare-stale/`**: before round 2 (`343f1f5`), after round 3, one scenario,
  `stale-claude-code-loopback`: Claude Code's document read at 22:50:12 UTC with `max-age=3600`,
  shown at 02:30:40 UTC the next day while the address answers 503. That is 3 h 40 min later,
  within the hour it is fresh plus the 3 hours it may be served stale, and across midnight UTC,
  as the reviewer rendered it. `091c543` has no such state. The scratch test stages it with
  Vitest's fake `Date` and the same `authorize` helper.

| Scenario | Status on `main` | Status at `091c543` | Status after |
|---|---|---|---|
| the four document consent pages | 400 | 200 | 200 |
| `registered-loopback` | 200 | 200 | 200 |
| `error-document-unavailable` | 400 | 503 | 503 |
| `error-not-usable`, `error-url-rule` | 400 | 400 | 400 |

`measurements-400-coarse.txt`: every "after" page, measured by `shots.mjs` at 400 px with a
coarse pointer in both themes:
- sideways overflow: 0 px;
- smallest text: 13 px;
- hit areas: 0 (there are no controls: approval is a `curl` command; C8).

How they were made:
1. A scratch test, not committed, calls `authorize` from `control/test/oauth.ts` with a stubbed
   `fetch` and prints each page. It ran on a `git archive` of `origin/main`, on one of `091c543`,
   on one of `343f1f5` (round 2) and on the revision. Its output is `text/main/`, `text/base/`,
   `text/r2/` (the stale state only) and `text/after/`. Its round-2 output was byte-identical to
   the round-2 texts committed before, so the texts and the code agree. The 1500 px states of
   the consent pages are now 720 px tall (660 before), to hold the longer pages.
2. `node design-system/tools/shots.mjs scenario scenarios/<side>-<scenario>.json <dir>`, run from
   the repository root. Chromium renders a `.txt` file as plain text, as it renders the page.
3. `node design-system/tools/shots.mjs compare <before> <after> <out> "<label>" "After (round 2)"`.

## Reading order and presence test (C6)

The first three things the eye should reach:
1. The decision rule: "Approve only a connection you started yourself, in the application you
   mean to connect."
2. Who is asking: the unverified name, then "Published on: <host>", the one fact viz checked.
3. Where the approval code goes ("Returns to") and what is asked for.

| Element | The question it answers | Answered elsewhere? | Without it |
|---|---|---|---|
| Title line | What is this page? | No | The person does not know a grant is being asked for |
| The decision rule, two sentences | Should I approve at all? | No (the answer's first warning repeats it for the approver) | A forwarded link is approved by someone who did not start it |
| `Application:` and its note | What does the application call itself, and is that checked? | No | The person cannot match the request to what they started; the name would read as checked |
| `Published on:` host, URL, two sentences | Where does the description come from, and what is that worth? | No | The impostor case reads like the real one (C1) |
| The stale-copy sentences (only when shown) | Is this description current, how old is it, and does that matter? | No (the answer's warnings say the same, R2-1) | An old copy reads as current (B2) |
| `Returns to:` host and URI | Where does the approval code go? | No | The person cannot see a redirect to an unexpected place |
| The two loopback sentences | Who can receive a code sent to localhost? | No (the NOTE line that repeated them is gone, C2) | A local program's reach is not said |
| The different-host sentence (https only) | Does the code go somewhere other than the publisher? | No | The draft's recommended call-out is missing |
| `Asks for:` | What would the application be able to do? | No | The person grants blind |
| `Resource:` | Which server are the tokens for? | No | A wrong audience is not noticed |
| `If approved:` | How long, and can I undo it? | No | Lifetime and revocation are unknown |
| The `curl` block and its two notes | How do I approve, preview, or grant fewer scopes? | No | There is no way to approve (no sign-in page yet, C8) |
| The footer, three sentences | How long do I have, what do I do with "redirect", how do I refuse? | No | Expired requests and stray links confuse |
| `request:` | The handle to copy | It is also inside the `curl` command, for copying alone | Scripts that read the page lose the handle |

## Dispositions of the design review

| Finding | Disposition |
|---|---|
| C1 (major) the verified host is buried in a URL | **Fixed** as proposed: a `Published on: <host>` row, with the URL on the line under it, as `Returns to:` does |
| C2 (major) the NOTE repeats the WARNING for loopback | **Fixed** as proposed. For a loopback redirect both labels are gone, replaced by the reviewer's two sentences: "That is a program on the computer that opens the "redirect" link (below), not <host>." and "Any program listening on that port can receive the approval code." A registered client gets the first without ", not <host>". The different-host sentence stays for https redirects only, without a label |
| C3 (major) the dry-run answer carries less than the page | **Fixed.** `contracts/oauth.ts` gained `OAuthApproveAnswer` with `publishedOn: { host, uri } \| null` in its own commit (`9b9b140`); then control. The answer's `warnings` start with the decision rule and carry the same sentences as the page: the description's URL and what it is worth, the loopback or different-host sentence, otherwise where the code goes. Test: "the dry run says what the page says" in `control/test/cimd.test.ts` |
| C4 (major) capitals | **Fixed** by C2: no `NOTE:` and no `WARNING:` on the page |
| C5 (minor) words | **Fixed.** "That shows only where it is published. Anyone who can put files on <host> could have written it." "The name the application gives itself. viz has not checked it." "approval code" throughout; the link named once, as the answer's "redirect" link. Source lines break only between sentences, which the page test checks; the "There is no sign-in page yet …" paragraph was also joined into one line |
| C6 (minor) the decision rule buried | **Fixed:** under the title, as its own two-sentence paragraph. The reading order and presence-test table are above |
| C7 (minor; major for the page) the label column is lost at 400 px | **Recorded, not fixed here**, as the reviewer advised. It is a known risk in `control/README.md` and in the Words rule: a page a person must decide on from a phone is HTML, built from the system. The one regression round 1 added (a sentence hard-wrapped in the middle) is gone. Not tested on a real phone. **Answered 2026-12-24** by the page `/connect` (D107, `../mcp-approval-page/`); the text form still loses its columns |
| C8 (minor) no touch path | **Recorded:** it is the "no sign-in page yet" gap. When a sign-in page replaces `curl`, its approve and deny buttons get `control-touch` hit areas. **Answered 2026-12-24** by the same page |
| C9 (minor) error pages not imaged | **Fixed:** the 503, "not a usable client metadata document" and URL-rule pages are imaged, before and after, along with the impostor and https-different-host scenarios. "Before" images come from both `091c543` and `origin/main`. Not imaged: "cannot accept applications identified by a URL", which needs a deployment without `OAUTH_CLIENT_KEY` and which the test Worker always has |
| C10 (nit) no rule for plain-text pages | **Fixed:** `project/README.md`, Words, "Plain-text pages". `check.mjs` still has nothing to check in a `text/plain` page; it was run on `control/src/oauth-http.ts` with the design system's dependencies installed |

## Checks

`node design-system/tools/check.mjs control/src/oauth-http.ts` (round 3):
- contrast and structure: 776 of 776 checks pass;
- literal values: 0.

## Not done

- **No review of round 3.** The round-2 verdict says the two majors need no third review once
  made as agreed; they were made as the reviewer proposed.
- **Not tested on a real phone browser** (C7).

## Dispositions of the design review, round 2

| Finding | Disposition |
|---|---|
| R2-1 (major) the answer omits the stale-copy sentence | **Fixed** as proposed. `contracts/oauth.ts` first, in its own commit (`a0e0494`): `ClientDocument.stale` (signed: `fetched < iat` cannot tell a fresh cached copy from a stale one) and `OAuthApproveAnswer.publishedOn.readAt`. The answer's `warnings` then carry the page's stale sentences, right after the published-on sentence, with the age measured when the answer is made. Test: "the dry run says what the page says" now stages the stale state and checks the page's sentences, the answer's warning and `readAt` against the signed snapshot |
| R2-2 (major) the stale state not imaged | **Fixed:** `compare-stale/`, both themes, 1500 and 400 px, before round 2 and after round 3; measured at 400 px with a coarse pointer (0 px overflow, 13 px smallest text) |
| R2-3 (minor) a clock time with no age | **Fixed** with the reviewer's words: "viz could not read the address again just now. This is the copy it read 3 h 40 min earlier, at 22:50 UTC." then "The description may have changed since." The same words in the answer (`staleCopySentences` in `control/src/cimd.ts`, used by both). Ages under a minute say "less than a minute"; whole hours drop "0 min" |
| R2-4 (nit) a 140-character line | **Fixed:** "There is no sign-in page yet." on its own line; the page test checks that no line other than addresses, the `curl` command and `request:` runs past 125 characters |
| R2-5 (nit) the URL-rule page invites a retry that fails | **Fixed** for that page only: "Nothing was stored. Connecting again will fail the same way until the application's publisher fixes its address." The other error pages keep "Go back to the application and connect again", which can succeed |
| R2-6 (nit) a hyphenated host breaks at 400 px | **Not changed**, as the reviewer says: part of C7, which the HTML sign-in page will fix. **Answered 2026-12-24** by the same page, where a host breaks only after a dot |

