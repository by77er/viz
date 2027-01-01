# Second design review: the approval page (`/connect`), head 687bb71e

Reviewer: `rev-consent-design-2`. I did not make the change. I looked at the images first, then the first review, the source and the running page (Chromium, built from a copy of 687bb71e).
My images are in `review-2/`; "states/" and "compare/" are the author's. Every key and tenant in them is made up.

## Verdict: reject, narrowly

No row is failed at blocker level, but there are three majors (N1, N2, N3), and three is the rubric's line for "reject". The Speed row (a blocker row) is also still open, because nobody has measured this version (N4).
The redesign itself is right and should stay: both blockers and five of the first review's six majors are repaired. The sixth, F29, is repaired only in part, and what is left can switch on the widest permission.
All of it is small work in `ConnectPage.tsx` and `model.ts`; no layout or wording of the main page has to change. The second look can be short: N1 to N4 and their images.

## After five seconds

| Question | Answer, at 1440 and 400 px, light and dark |
|---|---|
| What is it, which viz? | Yes, from the title: "An application asks to use acme-prod". Before sign-in "your viz", which is all that is known |
| Who asks? | Yes: the quoted name, and in the same ink that viz has not checked it |
| Who gets access? | Yes, in the second sentence |
| For what? | Yes, one list of plain sentences |
| Yes and no? | Yes: side by side, one blue, and one line on what no does |

## Majors

### N1. A second press on "Sign in" still changes a permission, and can tick "Change dashboards by itself" (what is left of F29)
**Row:** States (busy: "ignores a second press"), major, as F29 was. **Images:** `N1-ticks-apply-390x760.png`, `N1-ordinary-390x664.png` (before, after the first tap, after the second; the ring is where the finger is).

When the key is accepted the focus goes to the title, which scrolls the page to its top. The scopes then lie where "Sign in" was. They are the only controls there without the press guard
(`ConnectPage.tsx`: the scopes' `onChange` checks only `approving`; it has no `noteBegan` and no `counts()`).

Measured here: page scrolled to its end, answers after 150 ms, second tap 350 ms after the first, windows 360, 390 and 412 px wide and 600 to 860 px high in steps of 20 (42 per request).

| Request | A box changed, no "did not count" | of these "Change dashboards by itself" went **on** | Told that the press did not count | Hit nothing |
|---|---|---|---|---|
| the ordinary four things | 20 of 42 | not asked for | 15 | 7 |
| with `dashboards:apply` | 31 of 42 | **8 of 42** (390 x 740 to 780, 360 x 800 to 840, 412 x 740 and 760) | 5 | 6 |

It also happens with a mouse in a low window: at 1280 x 600 a double click ticked "Change dashboards by itself"; at 1440 x 500 and 1024 x 500 it unticked two boxes.
At 390 x 760 I then pressed Approve and the approval went through. The box is visibly ticked, but nothing says that it changed, and the person believes they left it alone.
The suite misses it because its double-press test uses only 1440 x 900 and 400 x 800, with the four-scope request.

*Instead:* put the same guard on every scope box (`{...noteBegan}`, and `counts()` before `setPressed`), so that a stray press changes nothing and says so. Keep the focus on the title and the scroll to the top: they are right.
Extend the test to 390 x 664, 390 x 760 and 1280 x 600 with `dashboards:apply`, comparing all boxes before and after, and add a mutant that removes the guard from the scopes.

### N2. Waiting for a key or an approval is not told, and Decline is dead without a word
**Row:** Feedback, major. **Rule:** "Waiting, by duration": over 400 ms `vz-progress`, over 2 s Cancel as well. **Image:** `N2-waiting-11s-400.png`.

After 11 s both waits look as at the first moment: a darker blue button and no word. The page gives up only after 60 s (`api.ts`, `GIVE_UP_MS`). It does follow the rule while it loads the request ("Loading the request. 0.6 s").
While an approval is on its way, Decline and the boxes look alive and do nothing: I tapped Decline after 2.5 s and nothing on the page changed. Under it still stands "Decline, or close this page: nothing is allowed", which is not certain at that moment;
the page itself says so once the answer is lost ("the approval may or may not have gone through").
A slow phone is also where people press "Sign in" twice, which leads to N1.

*Instead:* after 400 ms a waiting line in a place that moves nothing: "Checking your key. 0.6 s", "Approving. 0.6 s". Decline while a key is checked works and is the way out there.
While an approval is on its way, let Decline either stop waiting and lead to the "Declined" page with the sentence for an unanswered approval, or be drawn disabled; and change the closing line to the one the lost answer already has. Add an image of each wait past 2 s.

### N3. The limit notice sets its quantities as plain prose, and breaks "90 / days" over two lines
**Row:** Type ("a quantity in a sentence as `vz-qty`"), major by the row; the harm is small. **Image:** `N3-numbers-limit-1440.png`; also `states/limit-hour-dark-400.png` ("about 10 min").

"90 days" stands twice on the same screen in two faces. `limitWords` returns one string, so nothing in it can be a `vz-qty`.
*Instead:* return the sentence in parts, or let `Limit` draw the quantities. The same for "(HTTP 503)" in the message at the key's field, which is `vz-qty` on the page that could not read the request.

## Open, to be settled before merging

### N4. The speed of this version has not been measured
**Row:** Speed, a blocker row ("every budget row measured"). The author's README says so plainly and gives the figures of the earlier version. I count it neither as passed nor as failed.
I queued `e2e/measure-connect.cjs` twice; it got no turn on the shared machine and I took it out of the queue. Nothing I saw suggests a slow page.
*Instead:* run it at both widths, with the load recorded, after N1 and N2, because both touch what a press does.

## Minors

- **N5. A long tenant is cut in the bar on a phone.** Detail. `N4-long-names-400.png`, first two: a tenant of 64 characters, which `contracts/ledger.ts` allows, runs out of the bar's second row and can be read only by scrolling it sideways. The title has it whole, so nothing is lost. *Instead:* let it wrap, or cut it in the middle.
- **N6. The mark of a notice stands at the middle of its text,** not at its first line (`N3-numbers-limit-1440.png`, `states/tab-key-refused-light-400.png`: beside the third of five lines). Detail. This is the system's `vz-notice`; mend it there.
- **N7. "Try again in about 10 min" stands over a button named "Check again"** that can be pressed at once and answers the same (`states/limit-hour-dark-400.png`). Words. *Instead:* "This ends in about 10 min."
- **N8. Unticking a box moves both buttons down** by 22 px (1440) or 40 px (400) when the line about linked boxes appears. Detail. It is above the buttons and Approve does not come to lie under the finger; a remark only.

## What became of the first review's findings

| Finding | Now | Seen in |
|---|---|---|
| **F21** blocker (text in the private notes) | Repaired on the page: linked boxes move together and say why; what comes with a wider permission is listed | `states/linked-light-400.png`, `states/wider-only-dark-400.png` |
| **F26** blocker, no script | Repaired: a drawn 44 px button, own ground in both themes, the text wraps at 400 px | `states/no-script-light-400.png`, `states/no-script-text-light-400.png` |
| **F1** major, claim looks like knowledge | Repaired: quotation marks, cut at 40, the denial in full ink | `compare/hostile-light-400.png` |
| **F2** major, which viz | Repaired: title and bar; both buttons on the first screen once signed in | `states/signed-in-light-400.png` |
| **F3** major, who gets access | Repaired | `compare/other-host-dark-400.png`, `compare/registered-light-400.png` |
| **F4** major, the permission that acts by itself | Repaired: last, not ticked, says what the tenant allows. N1 undermines it | `states/apply-light-1440.png` |
| **F5** major, limit told as an API call | Repaired (its numbers: N3) | `states/limit-light-1440.png` |
| **F29** major, second press on Sign in | **In part**: "Use another key", the earlier connection and Approve are guarded and say so; the scopes are not | N1 |
| F6 hover images | Repaired: they now differ from `signed-in` in all four variants | `states/hover-*` |
| F7 ticks fade while approving | Repaired | `states/approving-light-400.png` |
| F8 red for what did not fail | Repaired: green, yellow and red as asked | `states/expired-light-400.png`, `states/already-light-400.png` |
| F9 errors for the author first | Repaired: the reason comes last, "To pass on to whoever makes the application" | `compare/wrong-address-light-400.png` |
| F10 refusing sends people away | Repaired: Decline stays here for a website | `states/declined-site-light-1440.png` |
| F11 result pages | Repaired | `states/approved-light-400.png` |
| F12 one next step with its time | Repaired for the ending pages; a remnant in N7 | `states/too-many-light-400.png` |
| F13, F14 words, length | Repaired | `states/signed-in-light-400.png` |
| F15 earlier connection | Repaired: own line, guarded. In a signed-in tab it still pushes the buttons down when it comes; declared | `states/earlier-light-1440.png` |
| F16, F17 the tab's key | Repaired | `states/tab-key-light-400.png`, `states/tab-key-refused-light-400.png` |
| F18, F19, F20 nits | Repaired: no dash; hosts keep their end together; `space-4` between yes and no | `states/declined-light-400.png` |
| F22 two columns on a desktop | Repaired | `states/signed-in-dark-1440.png` |
| F23 same words in Settings | **In part**: this page takes its words from `contracts/`; Settings still says "Read metrics", "Propose dashboard changes". Declared under "Not done"; keep as a follow-up | source |
| F24, F25 no admin's key; another computer | Repaired, both linked | `states/key-agent-dark-400.png` |
| F27 marks in high contrast | **Not**; the system's, declared; the words say the same | README |
| F28 headings, Approve's description | Repaired: `h2` in the legend, endings are the `h1`, Approve is described by title, name, address and duration | source |
| F30 large text on a phone | Repaired: no sideways scroll in six states with text at 200 % | `text-200-400.png` |

## What holds

- `check.mjs app/src/connect`: 776 of 776, no literal value. `e2e/connect.cjs`, run by me on the copy: 826 of 826.
- **First screen, signed in:** both buttons end at y 592 of 900 and y 795 of 800 for four things. With five things, an earlier connection or a long tenant they end below a phone's first screen (y 873 to 911); that is acceptable, since the facts come first.
- **Keyboard only:** Tab follows the reading order, every stop has the 2 px ring, sign-in with Enter and approval with Enter work, and the focus goes to the outcome.
- **A password manager's fill** is accepted with and without input events.
- **Long names:** an application's name of 120 letters without a space, a tenant of 64 and a long person's name cause no sideways scroll at 1440, 400 or 320 px.
- **Zoom:** a 200 px wide window (400 px at 200 %) reflows. **Reduced motion:** nothing on the page moves.
- **Colour and themes:** one blue button at most, marks only for status; dark reads as well as light.
- The guard on Approve held in every double press within 900 ms. From 1.1 s on a second tap at the same place does approve (400 x 800); by then the page has stood changed for over half a second, so I accept it, and N2's waiting line makes it rarer.

## What I did not look at

No real phone, no Safari or Firefox, no real screen reader, no real password manager (its fill was imitated). No speed figures (N4). High contrast: my emulation was not conclusive, so F27 rests on the author's word.
I did not run the flow with a real MCP client, the mutants, or control's own tests, and I did not judge the threat model or read the documentation's pages beyond checking that the linked sections exist.
Of the 192 images I opened about 50, mostly 400 px light; the other variants rest on the suite's checks of colour, contrast and layout.
