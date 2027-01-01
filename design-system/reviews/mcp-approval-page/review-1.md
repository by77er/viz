# Design review: the approval page for MCP clients (`/connect`), and the server's page for browsers without the app

Reviewer: `rev-consent-design`. I did not make the change. Reviewed: its state of 24 December 2026, before the repairs that followed. Judged by the rubric on
the branch (design system v9); what the newer, unmerged rubric would ask is near the end. This is the final version.

Seen: the author's 160 images (`design-system/reviews/mcp-approval-page/`: 44 in `compare/`, 116 in `states/`); then their README and the source; then the running page, built from
the same source; and the whole way over the local stack, with an MCP client that asked, was approved, got its token and used it.

**Images.** Every image named here is in the directory `review-1/`, beside this file; its name starts with the finding it belongs to.
F01, F02 in grey, F05 at 1440, F07, F08, F09, F12, F17 and F19 are made from the author's images (cut, set side by side or turned grey), the others are mine. Every key and tenant in them is made up.

**Ids** are those used with the author since the first version, so they are not in order. F21 is only named: its text is in the project lead's private notes.

## Verdict: reject

Two blockers (F21, F26) and six majors (F1 to F5, F29). It is closer than that sounds: the page is honest, calm, complete in its states and technically
careful, and nothing I ask for needs another structure, a new component or a new token. What stands in its way most is a first screen that does not answer its own question:
who asks for *which* viz, and who gets in (F1 to F4).

**Do first:** F21 and F29 (small in code); then F2 and F3 together (the bar, the title and the first sentence: they change every image); then F1, F4, F5 and F26. The rest is
wording and small repairs. Two of the fixes need `contracts/` first: one set of scope words for this page and Settings (F23), and whether the
tenant lets applications change dashboards, in the dry run's answer (F4). The result, drawn with the system's own classes: `drawing-1440.png`, `drawing-400.png`.

## First impression (from the images, before I read any explanation)

A calm, plain, correct page, and far better than the page of text with a command that it replaces. But it reads like a data sheet to check, not like a
question to answer. My eye went: title, "Allow it to", "Your key", the blue button. After five seconds I could say *for what*. I could not say *who*
(a 14 px line that looks like every other value), *which viz* (at the bottom), or what yes and no do.

## The six questions, in short

1. **Who, for what, which viz, yes and no, after five seconds?** I tried it for an honest application (`F01-signed-in-1440.png`), for one that asks for more than it needs (`F04-five-permissions-1440.png`) and for
   an unknown one on this device (`F03-no-description-1440.png`). *For what*: yes, at once, in all three. *Who*: only after reading. *Which viz*: no; the tenant stands at y 806 of 1018. *What yes and no do*: no; "receives the
   approval code" means nothing outside OAuth.
2. **Is no as easy as yes?** Nearly. Refusing needs no key, its button is as tall and one Tab further, and nothing has the focus on load: good. Four things lean
   towards yes: every box is ticked beforehand, the most far-reaching too (F4); the one sentence about refusing sends the person who should refuse *away* from the
   button for it (F10); Decline opens the application's own site (F10); and Approve stays blue where viz already knows it cannot work (F5).
3. **Is the claim told apart from what viz knows?** In words, yes. In looks, no (F1).
4. **Are the errors useful?** Most are: a wrong key, an agent's key, no network, an answer that was lost and a page too old say what happened and what to do. Not
   useful: the limit (F5), the wrong address and its like (written for the application's author, F9), and a person who has no admin's key at all (F24).
5. **Length.** 196 words when signed in; the drawing of the same request takes 126 and says one thing more: who gets access. List below (F14).
6. **Same product?** Fields, boxes, buttons, key rows, both themes: yes. Not the same: no bar with "viz" and the tenant, which every other page has (F2), and
   the same permissions carry other names than in Settings (F23).

## Blockers

**F21.** Named only; see "Ids" above.

**F26. Without script, the only way on is a few words inside a sentence.** Touch ("the main path of a flow is never one"), Type ("only the defined styles").
`F26-without-script-400.png`, left and middle: a browser's bare serif page whose single act is the underlined start of "Read the request as plain text: who asks, for what, …", one line of text high (188 × 17 px).
The text it leads to has no viewport, so a phone lays it out 980 px wide and shrinks it, to letters of about 5 px (right; emulated), though the system says that a page to decide on from a phone is HTML.
Few people will see either and the repair is small, but by the letter it is a blocker, and those who see it are the ones with the fewest other ways.
*Instead:* allow one `<style>` by its hash, as the page already does for its one script; give it the ground, the ink, a sans face and the gutter in both themes; and
make the way on a line of its own, drawn as a button, 44 px tall: **Read the request as plain text**, with the rest of the sentence under it. Give a browser that text as HTML with a viewport, the same words in a `<pre>` that wraps.
Use the app page's title, so that the same request does not have three names ("An application asks to act on your viz tenant", "Request to connect to viz", "Connection request").

## Majors

**F1. What the application says about itself looks like what viz knows.** Hierarchy.
The name stands in `ink` at the size of every fact, and the sentence that nobody has checked it comes after it, smaller, in the weakest ink (`F01-signed-in-1440.png`): the looks say the opposite of the words.
*Instead:* the name in quotation marks (any inside it taken out), on a line of its own as now: **“Claude Code”**, cut at about 40 characters with "Show the whole name" as a small button; and under it, in `ink` and not
`ink-muted`: **That is what it calls itself. viz has not checked it.** Then it reads as someone's words, and viz's answer is as loud as the claim. The rule at the left edge that marks an agent's words would be stronger, but the
system reserves it for agents: change the system first if you want it. The text form needs the same marks.

**F2. The title does not say which viz is asked for, and the tenant comes last.** Hierarchy, against the author's own order (the rule; who asks; where the answer goes and what it could do).
In a greyscale, blurred copy (`F02-grey-1440.png`) the eye goes title, four ticks and "Allow it to", "Your key", Approve. The rule and the name
are among the weakest things on the page. "Request to connect to viz" would be true of every request. The tenant, which the author's own first sentence names ("what it could do in
which tenant"), stands at y 806 of 1018 (874 of 1096 at 400 px). As the page opens, both buttons are under the edge of a 1440 × 900 and a 400 × 800 screen; after signing in on a phone the browser
stands lower, and at the moment of deciding neither the name nor the rule is on the screen (`F02-phone-after-signing-in.png`).
*Instead:* the app's bar, without its links: "viz" at the left, the tenant at the right once it is known. Title: **An application asks to use your viz**; once the key is
known: **An application asks to use acme-prod**, and the focus goes to it, so that a screen reader says it too. Not the application's name in the title: it is unchecked text, and would get the largest type on the page.

**F3. The page does not say who gets access, and does not say what is missing.** Feedback ("meaningful").
"Whoever runs that site receives the approval code" is true, and tells nobody outside OAuth that this *is* the access. And when an application has published no description, the row "Published on" is left out without a word (`F03-no-description-1440.png`).
*Instead,* the first sentence, in `ink`, for every request:
**Approve only if you started this yourself, just now: anyone can send you a link to this page.** and then
**Approving gives access to a program on this device.** or **Approving gives access to whoever runs `connect.example.net`: go on only if you know it.**
And with no description, under the name: "That is what it calls itself. viz does not know who made it: any program can register under any name." No diamond for every website, though:
an alarm on the ordinary way teaches people to skip it. Keep the diamond for hosts that differ.

**F4. The one permission that changes things by itself looks like the other four, and is ticked beforehand.** Hierarchy; States (not imaged).
`dashboards:apply` is offered and drawn in no image. I drew it (`F04-five-permissions-1440.png`): "Change dashboards without asking, if this tenant allows it" stands between "Suggest…" and "Read monitors…", in the same ink, ticked.
"If this tenant allows it" leaves the person to find out; viz knows.
*Instead:* last in the list, **not ticked**: **Change dashboards by itself, without asking**, and under it "Your colleagues see each change at once; each can be undone."
After sign-in one sentence more: "`acme-prod` does not let applications do this now." or "`acme-prod` allows this." (the dry run has to return the setting: a contract change). No red and no diamond: place, words and the empty box are enough.

**F5. A limit is told to a person as an API call.** Feedback ("useful"). `F05-limit-1440.png`: "This tenant already has 50 live OAuth grants. Revoke grants that are no longer used: POST /api/v1/control/oauth/grants/{id}/revoke."
A dead end: they have a browser, no id, and no list of connections anywhere in the app. Above it Approve is still blue, though viz has known since sign-in that it cannot work. At 320 px the path
also runs over the edge of its box (`F05-limit-320.png`).
*Instead:* **Nothing can be approved now: acme-prod has 50 connected applications, the most it can have. Each ends by itself after 90 days; an admin can end one sooner (how).** with "how" linking to
`/docs/mcp#tokens`, Approve disabled, and a small "Check again" in the notice. A list of connected applications in Settings, with "End", is the real answer: record it as a follow-up.
For the same reason "An admin can end it sooner" is better as "You can end it sooner", linked: whoever approves is an admin.

**F29. A second press on "Sign in" undoes the sign-in, or ticks "End your earlier connection".** States (busy: the control at work "ignores a second press", README, "Waiting, by duration").
Once the key is accepted the page changes under the pointer. What then lies there is "Use another key": the key is thrown away and the empty field is back, without a word, as if signing in had failed. Or, with an earlier connection, the box
"End your earlier connection with this application": it is ticked, without a word (`F29-second-press-1440.png`, `F29-second-press-400.png`), and Approve then ends every earlier connection of that application (`ConnectPage.tsx`, `approve`), on the person's other computer too.
This happened in 24 of 24 tries with a pointer, at 1440 and at 400 px, with answers after 40 to 250 ms and the second press 150 to 600 ms after the first. Many people double-click everything. `model.ts` names this very case, "a double click on "Sign in"",
and guards Approve against it for 500 ms (`SETTLE_MS`); but it is not Approve that lies there.
*Instead:* the same guard for every control that was not on the page when the press before it began: "Use another key", the box, Approve. And say so when a press did not count, as Approve already does.
The tests hold only Approve (`e2e/connect.cjs`, `guard`): add one that presses "Sign in" twice, with and without an earlier connection.

## Minor

**F6. The hover images show no hover.** States (evidence). `states/hover-*` are byte for byte `states/signed-in-*`, in all four variants. The state exists and is right (`F06-hover.png`: Approve, Decline, neither), so I count the row as met. Cause: `shoot()`
resizes the window after placing the pointer, and Approve moves away from under it. Place the pointer again after resizing.
**F7. While it approves, the page hides what is being approved.** Detail. `F07-approving-1440.png`: every tick fades to 1.09:1 against its box (1.07:1 in dark), so the boxes read as empty at the moment they count, and the whole form
greys for what is mostly a fraction of a second. *Instead:* Approve busy, other presses ignored, ticks as they were. (A disabled ticked box is as faint everywhere: the system should give it a tick that can be seen.)
**F8. The red square marks things that did not fail.** Detail. `F08-endings-400.png`: approved already, too old, being updated, too many requests. *Instead:* `ok` for "already approved"; `warn` where one press or a minute solves it; `critical` only for what
the person must not go on with (wrong address, unknown application, not offered, the address changed).
**F9. Errors written for the application's author come first.** Words. `F09-wrong-address-400.png` ("redirect_uri is missing or is not one the application registered (exactly, or a registered loopback address on another port)"), and the others of its kind. Texts below;
the reason for the author last, small, in `data`, for whoever it is forwarded to.
**F10. "If you did not start this, close the page instead"** sends the person who most needs to refuse away from the button for it. Words. The reason is good: Decline opens the application's site. *Instead* make the button safe: for a website, Decline
stays here, says **Declined. Nothing was allowed.** and offers "Tell `connect.example.net`" as a second, small button; for a program on this device it goes on as now. Then one line serves everybody: **Decline, or close this page: nothing is allowed.**
**F11. The result pages do not say what was agreed.** Words. "Approved" stands under a title that still says "Request" (`F08-endings-400.png`), names neither tenant nor duration, and "this link" is drawn as a button. *Instead,* as the page's title:
**The application can now use acme-prod**, then "For up to 90 days. You can end it sooner. If your browser does not go back by itself: [Return to localhost:53123]".
**F12. Two next steps, or one without its time.** Words. `F12-description-away-400.png` says "go back to the application and connect again" over a button "Try again"; "Too many requests" (`F08-endings-400.png`) says "after 60 seconds" over a button that works
at once and fails again; "Wait, then approve again" (20 approvals an hour) does not say how long, though the answer carries it (`retryAfterS` is read in `model.ts` and used nowhere). *Instead:* one step, the button's, with its time.
**F13. Words nobody outside OAuth knows.** Words. "Returns to", "Published on", "approval code", "listening on that port". *Instead:* "Access goes to", "Described at", and leave the other two out of the main page.
**F14. Length.** Words. See "What can be taken away".
**F15. The earlier connection is filed under "Your key".** Words, Detail. "Leave it" can mean the connection or the tick. In a signed-in tab the offer arrives late and pushes both buttons down by 58 px (96 at 400 px), so a press aimed at Decline
lands on its box. *Instead:* on a line of its own between "Signed in as …" and the buttons: **Also end the connection you approved on 20 Dec 14:02 (last used 3 h ago)**, help "Keep it if you use this application on another device too."; the
guard of F29 covers the late arrival.
**F16. "Tenant: Checking your key."** Detail. `F17-keys.png`, right, shows a check in progress as the tenant's name. *Instead:* one line, "Checking your key.", in place of both rows.
**F17. "Your key may not approve"** reads as "perhaps will not". Words. `F17-keys.png`, left: a red field though nothing was typed, and no word which key is meant. *Instead:* **The key this tab is signed in with, Dana (`viz_Zk4Q…`), cannot approve: it is not an admin's.**
**F22. The desktop is given the phone's layout.** Detail. `connect.css` stacks each label over its value "below 640 px", but asks its container, which is never wider than 630 px: so always. The two columns that the comment and the README describe have never been drawn.
Ask the window (`@media`) instead: 76 px shorter, and Approve ends at y 870, on the first screen of 1440 × 900 (`F22-two-columns-1440.png`).
**F23. The same permissions have other names in Settings.** Words. New key (`F23-settings-new-key-1440.png`) says "Read metrics", "Propose dashboard changes", "Change dashboards"; here "Read your metrics", "Suggest new dashboards and changes, …", "Change dashboards without asking, …".
Only the ids connect them. One set of words in `contracts/`, used by both; then the ids can go from this page and stay in the text form.
**F24. Someone without an admin's key is told to paste one.** Words. Many people who connect an agent will not have one. *Instead,* after the refusal: "If you have none, ask an admin of your viz for a key for the agent instead (how)", linked to `/docs/mcp#api-keys`.
**F25. An agent on another computer (SSH, a container) is not mentioned.** Words. After Approve the browser shows its own error page (`ERR_CONNECTION_REFUSED`), Back no longer leads to viz's page, and yet the approval worked. The manual says "copy the whole address and give it to the agent"; the page says "give it to
nobody". *Instead:* under an address on this device, a link "If the application runs on another computer" to `/docs/mcp#approve`; and "It carries the code: give it only to the application that asks for it."
**F27. In high contrast the marks vanish.** (`forced-colors`; no row of the rubric.) The diamond and the red square are backgrounds, which the browser removes: a gap is left (`F27-high-contrast.png`, left). The words still say it.
This is the system's `.vz-mark`, on every page: one rule there (`forced-color-adjust: none` with `CanvasText`), not here.
**F28. "Allow it to" is not a heading.** Detail (names, roles and announcements, which the Screen reader row asks for, are right). Someone who moves by headings hears "Request to connect to viz", then "Your key", and never what is asked. *Instead:* `<legend><h2 …>`. The endings ("Approved", "Declined", …) are paragraphs under the old title: make them the `h1` (F11).
Approve is described as "acme-prod" only: "in acme-prod, for up to 90 days" would tell more.
**F30. With large text on a phone the key pushes the page sideways.** Detail (truncation). Text alone at 200 %, 400 px wide (`F30-large-text-400.png`): `viz_Zk4QmT7wXb2LrC9e_…` cannot break, so the page becomes 464 px wide, the key's end is cut and its two brackets stand alone on lines of their own;
with the limit of F5 the path makes it 567 px. Everything else reflows, and at 1440 px nothing moves out. *Instead:* on a phone leave the key's handle out of this line ("Signed in as Dana": the title names the tenant); where an error needs it (F17), let it break as the hosts do.

## Nits

**F18.** The dash of "Declined" (`F08-endings-400.png`) and of "Nothing is asking to connect" sits on the baseline and reads as an underscore.
**F19.** A long host in a sentence breaks before its last part ("…example." / "com could have written it", `F19-host-breaks.png`). Never break between the last two labels.
**F20.** Approve and Decline are `space-2` apart. Allowed (the rule of `space-6` names two *toned* buttons), but the reason for that rule, a slip, holds here too.

## The page in my words

Signed in, for an application on this device; the drawings show it without the fifth permission.

```text
viz                                                                                                    acme-prod

An application asks to use acme-prod
Approve only if you started this yourself, just now: anyone can send you a link to this page.
Approving gives access to a program on this device.

Application      “Claude Code”
                 That is what it calls itself. viz has not checked it.          (in ink)
Described at     https://claude.ai/oauth/claude-code-client-metadata            (the host in ink, the rest in ink-muted)
                 Whoever can put files on that site could have written it.
Access goes to   http://localhost:53123/callback                                (the same)
                 If the application runs on another computer                    (a link: /docs/mcp#approve)

Allow it to
[x] Read your metrics
[x] Read monitors and their alerts
[x] Read dashboards and their history
[x] Suggest new dashboards and changes, for a person to apply
[ ] Change dashboards by itself, without asking                                 (only when it is asked for: F4)
    Your colleagues see each change at once; each can be undone.
    acme-prod does not let applications do this now.
For up to 90 days. You can end it sooner.                                       (a link: /docs/mcp#tokens)

Signed in as Dana (viz_Zk4QmT7wXb2LrC9e_…)  [Use another key]                   (on a phone without the handle: F30)
[Approve]  [Decline]
Decline, or close this page: nothing is allowed.
```

| Error | Text |
|---|---|
| not offered | **viz cannot give what this application asks for.** It asked for access that viz gives to no application. Nothing was allowed. [Return to `localhost:53123`] |
| wrong address | **This link asks viz to send the access somewhere the application did not register.** viz sent nothing. If someone gave you the link, close this page. If you started it yourself, connect again from the application. |
| already approved | **You have approved this already.** Nothing more was allowed. Go back to the application; if it is not connected, connect again from there. |
| too many requests | **Too many requests.** Nothing was approved. [Try again], which becomes pressable when the 60 s are over and says so |
| too many approvals | **acme-prod approved 20 applications in the last hour, the most it may.** Nothing was approved. Try again in about 10 minutes. |
| updating | **viz is being updated.** Nothing was approved. Try again in a minute or two. |

## What can be taken away (F14)

- The host as a line of its own above the address that contains it: one line, the host in `ink`, the rest in `ink-muted`, as a browser's address bar does it (twice on the page).
- "That shows only where it is published"; "That is a program on this device, not claude.ai. Any program listening on that port can receive the approval code".
- "It works only at https://viz.example.com/mcp": nobody decides by it; the text form keeps it.
- "The application acts on the tenant your key belongs to, and never gets more than your key holds": the title names the tenant, and "Your key does not hold this" says the rest where it matters.
- The heading "Your key", once the key is only "Signed in as …".
- The scopes' ids, after F23.
- "Decline tells the application. If you did not start this, close the page instead: nothing has been stored, and nothing is sent." (F10)
- Said twice on the page about an old request: "This request was approved already" as title and first sentence.

I agree with what the author left out on purpose (the token's 60 minutes, the handle, the dry run, the hour's deadline).

## What works and must be kept

- Plain sentences for what is allowed, one box each; "Your key does not hold this." where it applies.
- One blue button. No logo, colour or picture of the application's, so nothing borrowed can look trustworthy.
- The full address is there to read, its host never broken at a hyphen, without ligatures; the diamond with words when hosts differ; "This is the copy it read … earlier" when it is old.
- Refusing without signing in; "Signing in approves nothing yet"; nothing focused on load.
- A press on Approve as the page comes up, or before the name and the address were on the screen, does not count and says so. When viz's answer was lost, the page says plainly that it does not know, and that repeating is safe.
- Keyboard: the order is the reading order, every stop has the ring, Enter pressed twice approves nothing. Touch: every control 44 px, none overlap, at 400 and 320 px.
- No sideways scroll at 320 px, at 200 % and at 400 % zoom, not even with the longest name and hosts. The page has no transitions, so reduced motion loses nothing. With text alone twice as large the desktop reflows too; the phone almost (F30).
- Alerts are said once, when something changed; each error is tied to its field; the focus goes to the outcome. Dark is as good as light.
- Speed: every budget met on the author's figures (worst 75th percentile: 52 ms for the facts, 48 ms for a press), 35 of 40 runs at a load within the core count.

## What the newer, unmerged rubric would ask

- **First screen** (blocker): would fail. At 1440 × 900 and 400 × 800 neither button is on the screen, and more than a name and a line stands above the decision.
  The drawing passes at 1440 × 900: Approve ends at y 594. At 400 × 800 it does not yet: Approve ends at y 824. Without the key's handle (F30) "Signed in as Dana" and "Use another key" share a row, which brings it to about y 785 (computed from the rows, not drawn).
- **Once** (major): would fail: the host is written three times inside "Published on", what the key holds twice, the first sentence of "already approved" twice.
- **Way through** (major): the presence test does give each truth of the old page its new place, but no list says how many presses it takes: 1 in a signed-in tab; otherwise paste, Sign in, Approve.
- **States** adds "the row of actions where it was" after a failure: holds for the limit, a lost answer, a press that did not count and a page not yet read.

## What I did not check

No real phone, no Safari or Firefox, no real screen reader (only the accessibility tree, the live regions and the order of focus in Chromium), no person who has never heard of OAuth except as I could play one,
no deployed stage, no times of my own. F29 with a pointer's clicks at both widths, not with a finger's taps. `design-system/tools/check.mjs` and the suites: I read the author's results and did not run them.
