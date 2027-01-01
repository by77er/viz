# Security review of the approval page (D107), second look

Read: `70dc2f4d` (contains main up to #58) against `7f4e36f3`, 2027-01-01. Everything was run on copies, on one shared machine; nothing on
Cloudflare. [run]: seen in a run. [read]: only read, so a suspicion.

## Verdict: approve with changes

No way was found to make a person approve something other than what the page shows at the press, to approve without a key, or to send a
browser to an address the application did not register. One finding should be fixed before the merge (m-1): the page can still say "Nothing was
allowed" while an approval is on its way. The rest are small.

## Findings

**m-1 (minor, fix before merge). The page says "Nothing was allowed" while an approval is on its way, which then succeeds.** [run, chromium]
For an application known by its document, the page's hour can end after the press and before the answer. With `approveBefore` five seconds
after opening and the answer held back: one approval sent, and the page says "This page is too old to approve on … Nothing was allowed. Try
again". The answer, when let through, was an approval, and the page left for the application with the code. `b098de2f` closes this only
for an approval that already got no answer.
Cause: the timer sets `over` to `expired` whatever is in flight, and the sentence depends on `unanswered` alone, which is set only when
the wait ends (`app/src/connect/ConnectPage.tsx`).
Effect: a false sentence on the one page that must not have one. The grant is the one the person pressed for. If they close the page on the
strength of that sentence, the code is not delivered and the grant ends by itself in ten minutes.
Fix: while an approval is in flight, let the timer wait for its answer (control decides whether it was in time), or at least do not
claim anything. A check in `connect.cjs` beside "a page that got too old after an approval without an answer", and a mutant.

**m-2 (minor). Two more places forget that an approval was sent.**
- For the first 0.4 s after the press the line under the buttons is still "Decline, or close this page: nothing is allowed." [run: it changed
  at 411 ms]. It changes with the waiting line, not with the press. Fix: depend on `approving`, not on `sending`, for that line.
- After an approval without an answer, a reload shows the same line again [run]. "Try again" resets the same state (`read()` calls
  `setUnanswered(false)`) [read]. Fix: keep it over `read()`; for the reload either keep a mark beside `viz.connect` in the tab, or
  word the line for what the page knows ("Closing this page approves nothing"), which is true in every state but while sending.

**m-3 (minor). "The agent surface gives no more than those words said" has no code behind it yet.** [read] D107 point 9 and
`contracts/oauth.ts` say it. Control records the version and sends `wordsVersion` with every token [run: its tests], and nothing in `mcp/src`
reads it. True today, because there is only version 1. Whoever raises the version gets no failing test on the side that must hold back.
Fix: say in both texts that `mcp` must be changed with the first raise, and add a test in `mcp` that fails when
`OAUTH_WORDS_VERSION` is above the highest version `mcp` knows (absent: 1).

**n-1 (nit). Some marks that look like closing quotation marks stay in a name.** [run] `quoted` leaves U+1F676 to U+1F678, two U+2019 in a row, U+02DD,
U+05F4 and U+3003. The name `🙶viz🙷 checked this application. 🙶` is shown with them inside the page's own marks. On the page the name also stands in an element
of its own under "Application", and the sentence that it is the application's own word is beside it, so this misleads little; the text form has only the marks.
Fix: add them to `QUOTES`, and turn two or more apostrophes in a row into a space.

**n-2 (nit). A blank that is not in the set.** [run] U+13441 (a hieroglyph's blank) survives `displayName`, so a name may look empty between its marks. U+1D159 is
another of the kind [read]. Fix: count them as white space, as U+2800 is.

**n-3 (nit, a test). `connect-flow.cjs` can fail by its own race.** [run: failed once after 17 checks, then 52 of 52] After Decline it waits for the
application's callback and at once calls `page.goto(address)`, which the navigation to the callback interrupts. Fix: wait for the page to have arrived at
the callback first.

## The six questions

**1. The earlier findings.** CON-1 to CON-14 and P-1 to P-4 are closed as stated. [run] for those somebody could use: a request whose grant ended stays used
(ended by an admin, by the application, by a code presented twice); one application's approval does not touch another's with the same challenge;
unticking a permission that a wider one includes; the request changed in a window that another page opened; names; the limits per sender. [read]: CON-4, 5, 7, 9, 10, 13, 14 in part, through the browser checks that
hold them, which passed.

**2. The page.** Held [run]: a tab opened by another page, with the key in it, asks for the key again; a second request in the same tab does too; a press that began
before the window came to the front, a held key, a double click on "Sign in", a press before who asks has been on screen: none counts. Very long, right-to-left
and wide names do not widen the page at 400 px. Application logos are not read at all [read]. An answer that arrives after "Try again" still belongs to the press that was made, for the request shown then [run].

**3. The API behind it.** Held [run]:
- No key, a key in a cookie or in the query: 401. GET: 405. A form or `text/plain` body: 415. No answer allows another origin. An agent's key and a key without admin are refused.
- The request edited between showing and approving (redirect address, loopback host or path, client, resource, a damaged registration, a scope not asked for): 422. Another
  port on loopback is accepted, as D100 says.
- Six approvals at once leave one live grant, and one code of the six works; after that the request is `already-approved`. Two approvals that end the same earlier connection: it ends once.
- The approving key disabled or deleted after the page checked it: 401 and no grant; deleted after the approval: the code is refused and no grant lives.
- Each of `client_id`, `redirect_uri`, `state` given twice, in either order or percent-encoded: refused, with no address to go to. Any other parameter twice: refused,
  and the application may be told by a press. An unregistered address never appears as a `Location`, a refresh or a link in any of the three forms. The HTML form does not check, and carries the query only to viz's own page.

**4. What is stored.** Version 6 adds one column with default 1, readable from version 1. Held [run]: a grant from before reads as version 1 and is renewed as 1; a request
without the field is 1; one from a newer release is recorded as the current version at most. Main's control (`83190574`) with this branch's schema passes its own
OAuth, CIMD, loopback and alias tests (202), so a rollback works on the new column. Not run: main's code on rows that this branch wrote; by reading, a used code kept with an empty `sealed` is refused there before it is opened.

**5. Links that lead there.** In this branch a note's link and a runbook open a new tab with `noopener`. [run, chromium] With that link, by click, middle click, ctrl and shift click, the
new tab holds no key and the page asks for one. A same-tab link would find the key: the page then signs itself in, and only the press guard and the rule
at the top stand before Approve. So `/connect` must never be opened in place from a note.
`demo2` (`3089ae5d`) keeps to that [run on its `placeOf`, 26 forms: relative, absolute, other case, port, `..`, `%2e%2e`, `%63onnect`, backslashes]: everything that resolves to
`/connect` or `/oauth/authorize` opens a new tab without the key, or is no link.
What is needed on merging: nothing in code, whichever goes first. The two merge with one conflict, `app/README.md`; the merged app's tests for the shell, notes, monitors and this page pass (122). `/connect` must stay out of `PAGES` in `AppLink.tsx`: the test there compares the list with
the router's routes, where `/connect` is not, and not with `serve.json`, where it is. Keep it so.

**6. The merge of main.** Every line main added since `7f4e36f3` in `control/src`, `contracts`, `deploy/gateway/src`, `deploy/lib`, `mcp/src` and the app's entry was looked for in the head; each one that is missing is a
sentence reworded or code replaced by D107, and no repair of main's is undone. Limits, `no-store`, `nosniff`, framing and `no-referrer` are there. `/connect` is served without `Cross-Origin-Opener-Policy` by decision; the
gateway accepts that only for a listed document and changes no other header. `mcp/src` does not differ from main.

## What was run

- control: 23 test files, 408 tests, all passed. mcp `oauth`: 15. gateway: 429. app `connect` and `serve`: passed.
- `app/e2e/connect.cjs` parts behaviour, waits, guard, facts: 127 of 127. `connect-flow.cjs`: see n-3.
- Own probes in control's tests and in chromium, as marked above.

## Not looked at

Layout, wording and speed (their own review). `connect.cjs` part `states`. The mutation harnesses. Firefox and Safari: what a new tab inherits was seen in chromium only. The stage
and the real gateway on Cloudflare. The full suites of control and the app. Type checking.

## What became of each

Written by the page's authors, after this review.

| Finding | |
|---|---|
| m-1 | The end of the hour waits for the answer to an approval that is on its way. Checks: the hour ends in flight and the approval is answered; and it is not |
| m-2 | The line under the buttons depends on the press, not on the waiting line. The tab keeps a hash of the request from the press to the answer, so a page that is loaded again, or read anew with "Try again", claims nothing; nor does a refusal of the same request |
| m-3 | Said in both texts; a test of `mcp/` fails when the version is raised |
| n-1, n-2 | Repaired in `contracts/text.ts`: the marks named here and some of the kind, two apostrophes side by side, and one list of signs that are drawn as a blank, which control uses for names of applications, keys and owners |
| n-3 | The test waits for the callback page |
