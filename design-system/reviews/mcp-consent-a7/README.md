# The OAuth consent page and its error pages (security review A7, design review round 1)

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

## Images

All images: both themes; 1500 px (scale 1) and 400 px (scale 2). The data and state are the same
on both sides. The base64 request handle is replaced by `<handle>`.

- **`compare/`**: before `091c543` (the branch before A7), after round 2. Eight scenarios:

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
  round 2. Two scenarios:
  - `registered-loopback`, the one consent page `main` can show;
  - `claude-code-loopback`, where `main` shows its "not registered" page.

  `main` shows that same page for every other scenario except `registered-loopback`; its texts
  are in `text/main/`.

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
   and on the revision. Its output is `text/main/`, `text/base/` and `text/after/`.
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
| The stale-copy sentence (only when shown) | Is this description current? | No | An old copy reads as current (B2) |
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
| C7 (minor; major for the page) the label column is lost at 400 px | **Recorded, not fixed here**, as the reviewer advised. It is a known risk in `control/README.md` and in the Words rule: a page a person must decide on from a phone is HTML, built from the system. The one regression round 1 added (a sentence hard-wrapped in the middle) is gone. Not tested on a real phone |
| C8 (minor) no touch path | **Recorded:** it is the "no sign-in page yet" gap. When a sign-in page replaces `curl`, its approve and deny buttons get `control-touch` hit areas |
| C9 (minor) error pages not imaged | **Fixed:** the 503, "not a usable client metadata document" and URL-rule pages are imaged, before and after, along with the impostor and https-different-host scenarios. "Before" images come from both `091c543` and `origin/main`. Not imaged: "cannot accept applications identified by a URL", which needs a deployment without `OAUTH_CLIENT_KEY` and which the test Worker always has |
| C10 (nit) no rule for plain-text pages | **Fixed:** `project/README.md`, Words, "Plain-text pages". `check.mjs` still has nothing to check in a `text/plain` page; it was run on `control/src/oauth-http.ts` with the design system's dependencies installed |

## Checks

`node design-system/tools/check.mjs control/src/oauth-http.ts`:
- contrast and structure: 773 of 773 checks pass;
- literal values: 0.

## Not done

- **No second design review yet.** The reviewer asked to see the re-imaged change; that review
  should read this folder.
- **Not tested on a real phone browser** (C7).
- **The stale-copy line (security round 2, B2) is not imaged**: it needs a document fetch that
  fails after a held copy goes stale, which the capture scenarios do not stage. Its text is pinned
  by `control/test/cimd.test.ts`, "a stale copy is shown as one (round 2, B2)".
