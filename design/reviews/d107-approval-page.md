# Security review of the approval page (D107), first look: `/connect`, the forms of `/oauth/authorize`, one approval per request, earlier connections

Reviewer: rev-consent, who did not write it. Branch `claude/cloudflare-observability-platform-ibaqya-consent` against `origin/main` (`c98a86f1`).
Reviewed at `f3ca54e9`; `d993209a` and `2052eed8` (images, one more check of the page's suite) are read, and so are the two commits after them (`ea11f2a8`, `df316933`: contracts only). Line numbers are those of `f3ca54e9`. Last state of 2026-12-24, 04:51 UTC.

*Run* means that I ran it, and says where. **The repairs are not reviewed**: `ea1416d3` (control), `956f178c` (mcp) and `441cd2b1` (the page, "Work in progress", said to be in no green run) were committed as this review was closed. I have read most of them and run none.
The findings that could be used against viz, or against the page, while this was written were kept apart until they were repaired: they stand in full under "Kept back until repaired". Published on 2027-01-01 with the page, after the second look
(`d107-approval-page-2.md`), which found all of them closed.

Rules read, in these versions: MCP authorization specification 2026-07-28 with its security considerations and best practices; OAuth 2.1 draft 18 (11 December 2026);
Client ID Metadata Documents draft 03 (2 November 2026); RFC 9700; RFC 8252 §7.3 and §8; RFC 9207.

## Verdict: approve with changes

Two majors have to be repaired first (**P-1**, **CON-11**), and with them **CON-12**. No blocker. A grant never exceeded the key, never reached another tenant, and needed a press or a call with an admin key in everything I tried.

| Kept back at first | Severity |
|---|---|
| P-1, CON-11 | major |
| CON-1, CON-2, CON-12, P-2, P-3 | minor |
| CON-6, P-4, P-5 | nit |

## Findings

### Major

**P-1**, **CON-11**: below, under "Kept back until repaired".

### Minor

**CON-1**, **CON-2**, **CON-12**, **P-2**, **P-3**: below, under "Kept back until repaired".

**CON-3. A tenant that is full cannot make room on the page, although that is what `ends` is for.** *Run here (the test runner of `control/`, `2052eed8`), 04:35 UTC.*
*Reproduce:* a tenant with 50 live grants, one of them of the application that asks again, approved by the same key. The page's dry run is refused, 409 `too-many-grants`, and the answer has neither `earlier` nor `withheld`. The same dry run with `ends: [<that grant>]`
is 201: there is a way, and the page cannot know it.
*Should:* `control/README.md:568`: "a tenant with no room can approve by ending one".
*Cause:* the bound is checked before the answer with `earlier` is made (`control/src/ops-oauth.ts:362`, `:359` for the hourly bound). The page then says "Revoke grants that are no longer used: POST /api/v1/control/oauth/grants/{id}/revoke", which is
no help on a phone, and shows every scope as held (`app/src/connect/model.ts:263`, `withheld: []`), also those the key does not hold. The person most likely to be there is the one whose application signed in 50 times. The existing test sends `ends` by itself and so does not meet this.
*Fix:* let the refusal carry `earlier` and `withheld` as members of the problem document, and the page offer the box as usual.

**CON-4. A person who cannot see the page can press Approve without having been told who asks or where the answer goes.** *Run on the stage, 04:09 UTC (Chromium's accessibility tree; no real screen reader).*
On load the focus is on nothing and the title is "Connection request · viz". Tab goes: the scopes, the key, "Show the key", Sign in, Decline. After signing in the focus is on the region "Your key", nothing is announced, and the next two stops are "Use another key" and
Approve, whose description is the tenant alone (`app/src/connect/ConnectPage.tsx`, `` aria-describedby={`${id}-tenant`} ``). Nothing on that way says the name, the publisher or the return address. The rule that a press counts only once they
"have been on screen" is about the window, so it is met for somebody who has heard none of them. The suite states this order as wanted (`app/e2e/connect.cjs`: "from the key to Approve in two steps, with … the tenant as its description").
*Should:* OAuth 2.1 draft 18 §7.9, "clear and meaningful information during the authorization prompt"; MCP: the return address's host "MUST" be displayed clearly.
*Fix:* describe Approve by the name, the return host and the tenant together (three ids; the name keeps its `bdi`), and Decline by the first two.

**CON-13. Four of the sentences a person decides by are held by no test.** *Run here, 04:21 to 04:33 UTC (mutants P5, P6, P7, P8).* Without "viz has not checked it", without the warning about programs on the same port, without what a publisher's address is worth, and without a full
tenant being said before the press, every check of the page still passes. Held are: the address that is not the publisher's, the old copy, and why a press did not count. The control plane's tests hold the text form's sentences, not the page's. D107's threat table names the first three as what stands
between a person and an application that calls itself "Claude".
*Fix:* in `connect.cjs`, for the states with a loopback address, a published description, neither, and a full tenant: the words that must stand there.

**CON-8. The text form is not "as before D107": its last line, `request: <handle>`, is gone, and other suites read it.** *Run on the stage, 04:03 UTC.*
*Reproduce:* ask `/oauth/authorize` with `Accept: */*` and apply `/^request: (\S+)$/m`: no match (on `main` it matches). `contracts/oauth.ts:482`, `control/README.md:554`, the comment at
`control/src/oauth-http.ts:254` and the test "a client that asks for no HTML is answered as before" say that nothing changed for such a client.
*Who meets it:* the branch changed its own readers (`mcp/scripts/oauth-client.mjs`, `mcp/test/`, `control/test/`, `spikes/s13-upgrade-trial/`), but another branch, since merged, has two more: `e2e/lib/mcp.mjs:164` (`handleOf`) and
`e2e/suites/security.e2e.mjs:375`. Both get nothing from the new text, so every end-to-end test that signs a client in fails once the two branches meet, and "End to end" (D109) with them.
*Fix:* put the line back (it is what a script takes most easily), or change the two readers to what `trial.mjs` does here, which takes both forms, before either branch merges second; and say in the
contract that the wording of the text is for people and changes.

**CON-9. Three documents send the reader to a section that is not there.** `control/README.md:547`, `spikes/s24-consent-page/README.md:13` and `design-system/reviews/mcp-approval-page/README.md:164` name `app/README.md`, "The approval page",
for the tests, the 45 mutants and what caught each. `app/README.md` does not contain the words "approval page", `D107` or `/connect` (at `2052eed8`), and AGENTS.md, "Changing things" 4, asks for what is implemented, what is not, how it was verified and the
known risks. No file holds the result of `e2e/mutants-connect.cjs` either. *(The author's tree has `app/README.md` open; if the next commit brings it, this is done.)*

### Nits

**CON-6**, **P-4**, **P-5**: below, under "Kept back until repaired".

**CON-5. The message for a press that came too early tells the person to press again, not to read.** `NOT_COUNTED.early` (`app/src/connect/ConnectPage.tsx`): "you pressed just as this page came up. Press Approve again."
The guard is there for a press that was meant for another page, so the person it stops has read nothing. *Fix:* "Read who is asking and where the answer goes, then press Approve."

**CON-7. Decline and "Return to …" send an unauthenticated visitor to an address the application chose.** RFC 9700 §4.11.2: "The authorization server MUST always authenticate the user first … before
redirecting the user". Here nothing redirects by itself, the button names the host, and the page advises closing it instead, which meets the reason for that rule and in my view is better than asking for a key first. But it is a
departure from a MUST, and D107 does not say so. *Fix:* one sentence in D107 point 5.

**CON-10. No workflow runs the page's browser suites.** `e2e:connect` (`connect-flow.cjs`, the only run of the whole way) is not even in `npm run e2e`. The CI branch (D109) lists its suites by name (`deploy/ci/browsers.mjs`, `JOBS`) and does not know
these two. *Fix:* whichever of the two branches merges second adds `connect.cjs` and `connect-flow.cjs` there.

**CON-14. What a browser meets after viz-gateway alone is rolled back is not said where that rollback is described.** `deploy/README.md:793`, "Rolling viz-gateway back alone", lists what each older version answers. An older build has no `/connect`, and control goes on sending
browsers there: whoever connects an application then sees a JSON 404 for as long as the rollback lasts. D107 (d) speaks of "those seconds" of a release. The text form (`viz_text=1`, or any `Accept` without `text/html`) still works. *Read, not run.* *Fix:* one bullet there, with the text form as the way round.

## Kept back until repaired

P-1 to P-5 and CON-11 concerned `main` as well (`c98a86f1`), CON-1, CON-2 and CON-12 the page only, CON-6 both. Nothing of this was tried on production. The pictures and scripts that the text names were the reviewer's and are not in the repository.

**P-1. Anyone can put sentences of their own into viz's page.** On `main` today: `control/src/oauth-http.ts:312` with `control/src/oauth.ts:366-370`.
A link to `/oauth/authorize` with a registered application (registration is open), its registered address and `scope=<any words>` is answered with viz's own sentence "invalid_scope: Unknown scope(s): <the words>. Offered: …". Each word is cut
at 40 characters, their number is not limited, any Unicode is let through (direction overrides, invisible characters, look-alikes). On `main` it stands in the plain-text page; on the branch in the end page of
`/connect`, in viz's type, under viz's address, after a mark "critical" and next to one button that leads to the application's own address ("Return to <host>").
*Severity: major* (D107 says it cannot happen, and this is the page on which people paste an owner key).
*Run* on the stage (`f3ca54e9`), 2026-12-24 04:09 UTC, `scope=Your viz session has expired. To keep your dashboards, open https://viz-login.example and paste your owner key there. Do this within 10 minutes …`: the page
shows "viz does not offer what was asked for", "The application asked in a way that viz does not accept. If you return to it, it is told:", and then the sentence, whole but for the words it repeats (each is kept once), in the page's own type
(picture: `rev-consent/shots/x1-scope-1440.png`). 700 words were shown as 5,602 characters. U+202E, 2066, 2069, 200B, AD and stacked marks arrive as they are, and turn the rest of viz's line round
(`x1-scope-odd-400.png`). The line before it softens this and does not undo it.
It also breaks D107's row "write facts into the page's address | nothing shown is read from the address".
The same words go to the application in `error_description`, where OAuth allows only ASCII 0x20-21, 0x23-5B, 0x5D-7E (RFC 6749 §4.1.2.1; OAuth 2.1 draft 18 §4.1.2.1).
*Fix:* do not repeat them: "invalid_scope: the application asked for a permission viz does not offer. Offered: …". If the application's author should see which: at most one word, only when it is a scope token of
at most 40 characters of `[a-z0-9:._-]`. Look at the token endpoint and registration for the same (`parseForm` names a repeated parameter).

**CON-11. A permission that the person unticks is given all the same, and page and answer say that it was not.** *Run on the stage, 04:08 UTC. Found by the design review (its F21); I missed it at first and confirm it.*
*Reproduce:* request `dashboards:read dashboards:write`, approve with `scopes: ["dashboards:write"]` (what the page sends when "Read dashboards and their history" is unticked). The answer says `withheld: ["dashboards:read"]` and
"Not granted, because your key does not hold them or you left them out: dashboards:read." With the token, `tools/list` offers `get_dashboard`, `list_revisions` and `read_dashboard`, and `get_dashboard` answers "not found" for an unknown
id, where `list_monitors` (not granted either) answers 403 `insufficient-scope`: the application reads every dashboard of the tenant.
*Should:* `contracts/oauth.ts`, `withheld`: "Asked for, not granted"; D107 point 4: "unticks what the key does not hold"; OAuth 2.1 draft 18 §7.9, clear and meaningful information.
*Cause:* `mcp/src/auth.ts:191` (`IMPLIED`) and `control/src/routes.ts:33-35` (`D_READ`, `D_WRITE`) let a wider dashboards scope stand for a narrower one; neither the page nor `ops-oauth.ts` (`withheld`) knows that.
*What it is worth:* the box is the person's only way to say "not this", and it does nothing. The same for a request that asks for `dashboards:write` alone: nobody says that it reads.
*Fix:* one table of what includes what in `contracts/`, held to both services by a test; the page keeps the narrower box ticked and fixed while a wider one is ticked and says why; `withheld` leaves out what a granted scope includes.

**P-2. A page in the person's browser, or a stranger on the same network, can stop approvals for that network.** On `main` today: `control/src/oauth-http.ts:56, 493`.
`/oauth/register` and `/oauth/authorize` share one count, 120 requests in 60 s for an IPv4 address or an IPv6 /64. A page of any site can make the browser send 120 `no-cors` requests or images to
`/oauth/authorize`; from then on the person's own approval page says "Too many requests", and so does it for everybody behind the same address (an office, a VPN, a mobile carrier's NAT). It costs the attacker nothing and no key.
On the branch the browser says where a request comes from: *Fix:* refuse `Sec-Fetch-Site: cross-site` for the facts before counting (only `same-origin` can be the page), and count the facts under a key of their own,
so that registrations by a stranger do not use up the page's share. *Severity: minor* (it stops approvals, nothing else). Not tried on a stage because the limit is shared with colleagues.
*Run* here (test runner of `control/`, a limit of 5 in place of 120), 04:35 UTC: five requests with `Sec-Fetch-Site: cross-site`, `Sec-Fetch-Mode: no-cors`, `Sec-Fetch-Dest: image` were answered 200 and counted; the page's own next request got 429 `too-many-requests`.

**P-3. Names keep characters that are invisible or change direction.** On `main` today: `displayName`, `control/src/oauth.ts:434`. It removes U+0000-1F, 7F-9F, 200B-200F, 202A-202E, 2060-2069, FEFF. It lets through, among others: U+00AD, 034F, 061C (a direction mark),
115F, 1160, 17B4, 17B5, 180B-180E, 2028/2029 (white space: folded), 206A-206F, 3164, FE00-FE0F, FFA0, FFF9-FFFB, 1BCA0-1BCA3, 1D173-1D17A, E0000-E007F, E0100-E01EF, any number of combining marks (which are drawn over the
neighbouring lines), and the cut at 100 can halve a character. The author's coming commit is about this; I compare it with this list. *Severity: minor.* *Run* on the stage, 04:09 UTC: a name of two U+3164 is drawn as an empty line, and is not "unnamed application"
(`rev-consent/shots/x4-blank.png`); 97 combining marks on one letter are drawn over each other and reach a few pixels beyond the line, no fact is covered in Chromium (`x4-marks.png`). *Run* here, 04:35 UTC, of 30 characters tried between `a` and `b`, these stayed: AD, 34F, 61C, 115F, 1160, 17B4, 17B5, 180B, 180E, 206A, 3164, FE00, FE0F, FFA0, FFF9, FFFB, FFFC, 1BCA0, 1D173, E0001, E0041, E0100. A name of 99 letters and an emoji is cut
through the emoji (half a character, U+D83D, in the JSON).

**CON-1. "A request is approved once" stops being true when its grant ends.** *Run, on the stage at `f3ca54e9` (tenant b), 2026-12-24 03:48 UTC.*
*Reproduce:* approve a request, exchange its code (200), revoke the grant as an admin, approve the same request again: 201, a new grant, and its code gives tokens.
Before the revocation the same call answers 409 `already-approved`.
*Should:* `contracts/oauth.ts:593`: "Once the code was used: 409 `already-approved` … Control remembers as long as it keeps the code, at least `codeSeconds`";
`docs/pages/20-mcp.md:159`, `control/README.md:561`, D107 point 6 say the same without the condition. Only the other case (a code never used) is listed as known.
*Cause:* `endGrant` deletes the grant's codes (`control/src/ops-oauth.ts:196`), and the code's row is the only record of the approval (`:327`).
*What it is worth:* an admin who ends a grant because it was a mistake has not spent the link that made it. A page still open, or the same link pressed again, makes the grant again. It still
takes an admin's press, and only the application that made the request can use the code, so this is a broken promise and not a way in.
*Fix:* keep the used code's row until `expires_at` when a grant ends (the sweep at `:722` removes it then; the row's `sealed` can be emptied), so that the contract's
"at least `codeSeconds`" is true. Or say in the four places that a request can be approved again once its grant has ended. A test for whichever is chosen.

**CON-2. The approval of one application can end another application's grant, and another person's.** *Run, on the stage, same time.*
*Reproduce:* applications A and B send a request with the same `code_challenge`. Approve A, do not use its code, approve B: A's grant has ended (`replaced`), although B is another application.
With two approvers of one tenant the second also ends the first one's.
*Should:* D107, table, "end a connection somebody else needs": "control ends only grants of the same application that the same key approved".
*Cause:* the lookup at `control/src/ops-oauth.ts:327` is by tenant and challenge only.
*What it is worth:* little: the challenge has to be known, the first code has to be unused still (seconds, normally), and an admin has to approve B. But one word in the `WHERE` makes the
sentence true, and the refusal `already-approved` then names a grant of the application that is asking.
*Fix:* look the challenge up together with the application (join `oauth_grants` on `client`); another approver's unused one may go on being replaced, with the sentence in D107 made exact.

**CON-12. The page that opened the window can change the request in it after the person has read it, and with the tab's key nothing has to be typed again.** *Run on the stage, 04:09 and 04:38 UTC.*
*Reproduce:* in a tab that was signed in to viz (`sessionStorage['viz.key']`) go to another site. That site opens `/oauth/authorize` with a genuine request in a window (`w = window.open(…)`), waits while the person reads "Claude … returns to `claude.example`",
and then sets `w.location` to a request of its own, also named "Claude", that returns to `evil.example`. The browser has copied the tab's storage into the new window, so both times the page signs itself in: tenant shown, Approve ready, no key asked
for. The two pictures (`rev-consent/shots/x2-before.png`, `x2-after.png`) differ in the two lines of the return address and in nothing else; Approve is at the same place. The change took 1.2 s to draw and 2.1 s until Approve could be pressed (through
this machine's proxy). The page says nothing about having shown another request before. One press at that place, 2.8 s after the second page began to load, approved it: the code went to `evil.example`.
A press in the first 500 ms is refused, with the words "Press Approve again" (CON-5).
*Should:* D107, what stays (b), counts on the address bar: "A page that opened this one in a window can send that window elsewhere, for example to a copy that asks for a key; the browser's address bar is the check". Here the address bar shows viz both times.
*Cause:* `/connect` keeps its opener (point 7), and `tabKey()` (`app/src/connect/ConnectPage.tsx`) uses a key that came with the window and that the person did not give it.
*What it is worth:* the facts on the page are true, but they are not the ones that were read. It needs a tab that was signed in to viz before, and a person who starts a connection from a strange page.
*Fix:* do not use the tab's key by itself in a window that another page opened (`window.opener !== null`): ask for it. A swapped request then stands before a page that asks for the key again, which nobody overlooks, and
the usual cases (an application on the device, a link in a signed-in tab) lose nothing. Add the case to (b). A sentence "This window showed another request a moment ago, from …" would do as well, and is more to build.
*That fix is not enough by itself. Run on the stage, 04:48 UTC (`rev-consent/b3.cjs`, `out/b3.txt`).* The roles can be turned round: the strange page, in the tab that is signed in, opens a small window of its own and then sends **its own tab** to `/oauth/authorize`. In that tab `window.opener` is
`null`, before and after; no key is asked for; the small window sets `opener.location`, the other request stands there after 1.8 s, Approve is ready after 2.7 s at the same place, and one press sent the code to `evil.example`.
What covers both directions: the page remembers in `sessionStorage` which request this tab showed last (the hash of its query is enough), and does not use the tab's key by itself when it now shows another one. The repair in `441cd2b1` (`app/src/connect/tab.ts`) does both: no use of the tab's key when `window.opener !== null`, and none in a
tab that showed another request before to which there was no answer. By reading I found no way round it: the memory is dropped only after a press or after a sign-in, and a changed request never signs in by itself. *Not run*; `connect.cjs` has checks for both ways, which have been in no run yet.
Also run: a window that lets go of its opener itself (`window.opener = null`) can no longer be changed by the page that opened it; Chromium refuses with a SecurityError. So this way round the first fix is not a hole.

**P-4 (nit).** The terminal's answer puts the unchecked name into a sentence of viz's: `control/src/ops-oauth.ts`, `warnings.push(`The application's name ("${client.name}") is the name it gives itself. …`)`. A name such as
`Claude") was checked by viz. ("` reads as viz's own words there. D107 says of the page that the name "is in no sentence of viz's"; the API's `warnings` are the page for somebody at a terminal. *Fix:* leave the name out of the sentence (it is in `grant.client.name`).

**P-5 (nit, the zone, not the branch).** `https://viz.bitcru.sh` sends no `Strict-Transport-Security` (plain GET of `/help`, 2026-12-24 04:02 UTC; `http://` answers 301 to `https://`). Somebody who controls the network can answer the first
`http://` request and keep the person there, on a page that now asks for an owner key. `app/README.md:3054` lists it as "not checked here". *Fix:* the header on the documents in `app/serve.json`, or in the zone; begin with a short `max-age`.

**CON-6. An answer 500 of `/oauth/authorize` has none of the page's headers.** *Read, not reached by a run.* The `catch` of `serveOAuth` (`control/src/oauth-http.ts`) answers with the
JSON of the token endpoint, `Access-Control-Allow-Origin: *` and no framing or referrer header. OAuth 2.1 draft 18 §7.11 names error pages. It holds nothing of the request, so this is for order only.

## What became of each

Written by the page's authors; the second look checked it.

| Finding | |
|---|---|
| P-1, P-2 | Repaired on `main` first (#38): refusals are in viz's own words and repeat at most one word that looks like a scope; requests are counted for each use, and what a page of another site asks for unseen is refused before it is counted |
| P-3, P-4, CON-11 | Repaired on `main` first (#39): one set of characters that show as nothing (`contracts/text.ts`), a name is one readable line, and one table of what a scope includes (`OAUTH_SCOPE_INCLUDES`), which the page, control and `mcp/` are held to |
| P-5 | Repaired on `main` (#45): the gateway sends `Strict-Transport-Security`, for a day at first |
| CON-1, CON-2 | A used code is kept until it expires, also when its grant ends; the challenge is looked up with the application |
| CON-3 | A limit of the tenant is said before the press, and ending the earlier connection makes the room |
| CON-4 | Approve is described by the title, the name, the address and how long it lasts; everything of it comes before the button with Tab |
| CON-5 | The message says to read first |
| CON-6 | An error has the headers of the page |
| CON-7 | Said in D107, point 5; a website is told only by a press of its own |
| CON-8 | The line is back, and the contract says that the wording is for people |
| CON-9 | `app/README.md` has the section, with the mutants and what caught each |
| CON-10 | Jobs "approval page" and "approval flow" in `deploy/ci/browsers.mjs` |
| CON-12 | Both directions: the tab's key is not used in a window that another page opened, nor in a tab that showed another request before |
| CON-13 | A test for each of the sentences |
| CON-14 | A bullet in `deploy/README.md` |
| The mutants that survived | On the lists of `control/scripts/mutants.mjs` and `app/e2e/mutants-connect.cjs`, and caught |

## What I tried that held

On the author's stage, release `f3ca54e9`, tenant b, 2026-12-24 03:45 to 03:51 UTC (*measured on Cloudflare*):

- **Framing.** Every form of `/oauth/authorize` (page, text, facts, and their refusals 400 and 405) and `/connect` (200, 304, HEAD) send `X-Frame-Options: DENY`; the page forms also `frame-ancestors 'none'`.
  The facts, which no browser draws, have no `Content-Security-Policy`. All are `no-store` (`/connect` itself `no-cache` with an ETag), `no-referrer`, `nosniff`.
- **Other spellings of the page's address** (`/connect/`, `/connect/x`, `/CONNECT`, `//connect`, `/connect%2f`, `/%63onnect`, `/connect;x`, `/index.html`; POST and OPTIONS on `/connect`) are 404, none is a copy without the headers. Only `/connect` is served without
  `Cross-Origin-Opener-Policy`; `/` has it.
- **Two approvals of one request at the same moment**, over two connections: both answer 201, only one code can be exchanged, the other is `invalid_grant`. After the exchange: 409 `already-approved`.
- **A key disabled, rotated without overlap or deleted between the page's check and the press**: 401 at once (36 to 69 ms), nothing approved.
- **Another site's request to approve**: the preflight and the answers name no allowed origin, there is no cookie.
- **Two approvers, one request**: the second approval ends the first and says so.
- **Dry runs**: 25 in a row (04:18 UTC) spend none of the 20 approvals an hour.

In the test runner of `control/` at `2052eed8`, 04:35 UTC (*measured here*):

- **One approval per request**, across an eviction of the tenant's object: three approvals at the same moment give three codes and one of them works; after the exchange and an eviction 409, the dry run too.
- **Who may approve**: the access token of a grant is 401, an agent's key 403 `approver-not-a-person`, a person's key without `admin` 403 `missing-scope`. A key with less than the request asks for grants less and says what.
- **Return addresses**, 24 odd ones: refused at registration are another scheme (`javascript:`, `data:`, `com.example.app:`), http to anything but the three loopback names (`http://127.0.0.2`, `http://localhost.evil.example`), a user name (`https://claude.ai@evil.example/`), a backslash, a fragment.
  Accepted ones are shown as the host a browser goes to: `claude.ai.evil.example` whole, an IDN as punycode, `https://2130706433/` and `http://0x7f.1/` as `127.0.0.1` and marked as this device, a port that is not the scheme's own shown, a trailing dot shown.
- **Names in the browser** (the stage, 04:09 UTC): names with many marks or with very wide signs cover and move no other fact on the page.

By reading only: scopes are narrowed on the server and never exceed the key (for what narrowing is worth, see CON-11); `ends` takes only ids the same answer would have listed; every statement names the tenant; every link the page opens is compared with the
address shown (scheme, host, port, path, no user name); the door writes nothing of the request but a percent-encoded query; a stranger cannot use up the 20 approvals an hour, since a dry run is not counted and an approval needs an admin key.

## Mutants

Twenty-five of my own, none of them on the author's lists, on copies outside the tree at `2052eed8`, after the unmutated suites passed in the same copy (control: 218 of 218; the page: unit, `connect.cjs` behaviour, guard, facts). Each run had a module cache of its own.

**Control, 16: 12 killed, 4 survived** (survivors ran against all six OAuth files). Killed: earlier connections oldest first; one grant ended twice when named twice; ended by a person recorded as `replaced`; a dry run of an approved request; ended ones listed as staying; the second approver not told;
no `Vary: Accept`; an old copy not said to be one; an hour too long to approve; loopback called a website; the host without its port; the error link without `iss`.

| Survived | What it breaks | Worth |
|---|---|---|
| C15 the name in the facts is not cleaned (`oauth-http.ts`, `displayName(reg.name)` → `reg.name`) | a name that an earlier release signed reaches the page as it was signed; registration and document clean only new ones | a test with a client id signed by the older rules |
| C1 expired grants are listed as `earlier` (`g.expires_at > ?`) | the offer to end a connection that is over already | small; one row in the test |
| C3 `ends` passes over an ended grant of *another* application (`was.client === client.id`) | nothing ends, but the promise "any other id refuses the whole approval" is untested for this case | small |
| C6 of two codes with one challenge the unused one is looked at first | only reachable through CON-2; gone with its repair | none |

**The page, 9: none killed.** *(I checked that the last one was in the build that was tested.)* They ran against the unit tests and `behaviour`, `guard` and `facts` of `connect.cjs`; `states` and `connect-flow.cjs` hold no words about them (searched, not run).

| Survived | What it breaks |
|---|---|
| P7, P5, P6: "viz has not checked it", "Any program listening on that port can receive the approval code", "Anyone who can put files on … could have written it" taken out of the page | the sentences that the threat table of D107 counts on, and the warning MCP asks for with loopback addresses. See **CON-13** |
| P8: a limit of the tenant is not said before the press | the person presses and only then reads that it cannot work |
| P1: an answer about a key that was put away is not dropped (`if (mine !== asked.current) return` after `checkKey`) | "Use another key" while the tab's key is being checked: the late answer brings the old key back. What is shown and what approves stay the same key |
| P2: after "Try again" the facts need not be on screen again (`guard.current = new PressGuard()` in `read()`) | the description may have changed in between, which is why the page reads it anew |
| P3: a page that is shown again does not start the half second again (`visibilitychange`) | the guard against a press meant for another tab |
| P4: one pixel of a fact counts as read (`threshold: 0.6` → `0`) | the guard against a window a few lines high |
| P9: the facts are asked for without `cache: 'no-store'`, `redirect: 'error'` | nothing today, since control's answers say `no-store` and never redirect |

## Not checked

- **The repairs**: read (`ea1416d3` to `441cd2b1`), not run. Probes for them are written (`rev-consent/probes/`, never run).
- Real phones, Safari and Firefox; a real screen reader. The visual design has its own reviewer (`consent-design.md`).
- That my runner of page mutants can kill: a control run with two mutants of the author's list was stopped without a result when the work was wound up. I looked into the build of the last mutant and the change was in it.
- The network limits of the OAuth endpoints on Cloudflare: several people share the address here. The tests of `control/` were not repeated, the author's mutants neither.
