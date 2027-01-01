# The approval page for MCP clients (D107)

**Who is looking, and what they are trying to do:** someone whose agent just opened this page wants to know whether it is really
their agent asking and what it could do in which tenant, and then to get back to the agent.

Until now `GET /oauth/authorize` answered the browser with a plain-text page that said how to approve with `curl`. At 400 px its
columns fell apart and there was no way to approve by touch (findings C7, C8 and R2-6 of `../mcp-consent-a7/review.md`). Now the
browser goes to a page of the app, `/connect`, that shows the same facts and takes the answer. This folder has what a reviewer needs;
it does not judge the page. The decision and its threat model are D107 in `../../../design/DECISIONS.md`.

## The images

`compare/` holds the 11 requests that the text page answered too, before and after side by side. `states/` holds the page's other 40 states, and what a browser
without JavaScript is shown: `no-script`, and `no-script-text` one link further. Every one is there four ways, `<state>-<theme>-<width>.png`: light and dark, 1440 px and 400 px (44 and 168 images). The
comparisons at 400 px have two image pixels for a CSS pixel, all others one.

To begin with:

- what most people see: `compare/request-light-1440.png`, `compare/request-light-400.png`, then `states/signed-in-light-400.png` and `states/approved-light-400.png`;
- what should make a person stop: `compare/other-host-dark-400.png`, `compare/stale-light-400.png`, `compare/hostile-light-400.png`;
- what is asked for goes further than reading: `states/apply-light-1440.png`, `states/linked-light-400.png`, `states/wider-only-dark-400.png`;
- the application was connected before: `states/earlier-light-1440.png`, `states/earlier-several-dark-400.png`;
- what cannot be approved now: `states/limit-light-1440.png`, `states/limit-earlier-light-400.png`, `states/limit-hour-dark-400.png`;
- what the page cannot approve at all: `compare/unknown-app-light-400.png`, `compare/not-offered-light-1440.png`, `states/expired-light-400.png`;
- no: `states/declined-light-400.png` for a program on this device, `states/declined-site-light-1440.png` for a website;
- waiting: `states/signing-in-long-light-400.png`, `states/approving-long-light-400.png`, `states/stopped-light-1440.png`, `states/stopped-early-light-400.png`;
- the key: `states/key-refused-light-400.png`, `states/key-agent-dark-400.png`, `states/fewer-light-1440.png`.

One set of numbers and times is used everywhere: the clock is 2026-12-24 22:50 UTC, the tenant `acme-prod`, the person Dana, the application
Claude Code, and the names of the applications in the other states are the applications' own words. No agent wrote anything on this page.

## Reading order

The first three things the eye should reach:

1. **What this is**: an application asks to use your viz, and, once you are signed in, which tenant.
2. **The rule**, with who gets access: approve only if you started this yourself, just now.
3. **Who asks and where the access goes.**

Then what you allow, your key, and the two buttons, one beside the other. Signed in or not, the page reads in the same order as it is laid out and as Tab moves.
Signed in, both buttons are on the first screen of a 1440 x 900 window and of a 400 x 800 phone (`e2e/connect.cjs` holds it, for a request of four things).

## Presence test

Each element, the question it answers, and what became of it from the text page. Nothing the text page said was dropped; what is
said in another way, or by doing it, says so.

| Element | The question it answers | On the text page |
|---|---|---|
| Title, "An application asks to use your viz"; signed in, "… to use acme-prod" | What is this page, and whose telemetry is it about? | "An application asks to use your viz". The tenant was not said: it was whatever the key belonged to |
| The bar: viz, and the tenant once it is known | Which site am I on? No links: this page asks one question | Not there |
| "Approve only if you started this yourself, just now: anyone can send you a link to this page." | Should I be here at all? | The same sentence, in the same place |
| "Approving gives access to a program on this device", or "to whoever runs claude.ai: go on only if you know it" | Who gets it? | The same |
| Application, in quotation marks, with "That is what it calls itself. viz has not checked it" (or "viz does not know who made it: …") | Who says it is asking? | The same. A long name is cut at 40 signs; "Show the whole name" shows the rest |
| Described at: the address, and "Whoever can put files on that site could have written it" | What does viz know about who that is? | The same. Not there for an application that registered itself: viz knows nothing about it |
| "This is the copy it read 3 h 39 min earlier", with a mark | Is that still true? Only when viz could not read the address again | The same |
| Access goes to: the address | Where exactly? | The same |
| "If the application runs on another computer: what to do" | Why does my browser show an error afterwards? Only for a program on a device | A sentence about any program on that port of that computer |
| "That is not claude.ai, which published the description", with a mark | Is that who I think it is? Only when the two differ | The same |
| Allow it to: each scope in words, reading first and what acts by itself last | What could it do? | "Asks for", with the scopes' ids, which only a program needs. Each can be unticked: the text's `"scopes": [...]` |
| Under "Change dashboards by itself, without asking": "Your colleagues see each change at once; each can be undone. acme-prod does not let applications do this now" | What does that mean here? Only when it is asked for | Not said |
| "Your key does not hold this", at a scope | Why can I not allow this? Only when it is so | "It never gets a scope the approving key does not hold" |
| "For up to 90 days. You can end it sooner." | How long, and can it be undone? | "If approved" |
| API key, its help, Show the key, Sign in | How do I say who I am, and is it safe here? | The `curl` command, with `$VIZ_ADMIN_KEY` |
| "Signed in as Dana (viz_…)"; the key's public part not on a phone | As whom do I say yes? | Not said |
| Use another key | What if that is the wrong tenant? | A different `$VIZ_ADMIN_KEY` |
| "Also end the connection you approved on 20 Dec 14:02 (last used 3 h ago)", a box that is not ticked | Does the one I approved before go on? Only when there is one | Not said: it went on for up to 90 days |
| "Nothing can be approved now: acme-prod has 50 connections of applications, …", with Check again | Why can I not press Approve, and what ends that? Only at a limit | The answer to the `curl` command |
| Approve | Yes | The `curl` command, then opening the answer's `redirect` by hand |
| Decline | No | Not possible: "To refuse, close this page" |
| "Decline, or close this page: nothing is allowed."; after an approval that got no answer, what becomes of it if it did go through | What if I do nothing? | "To refuse, close this page. Nothing has been stored." |

The line about an earlier connection stands beside the key, whose approval that was, and only once the key is known. It is not among the facts about who
asks: that the person approved this application before says nothing about who opened this page now.

Not on the page, and why: **the ids of the scopes** and **the address of the MCP server** (for programs; the text form has them), **how long an access token lasts** (60 minutes, and the
application renews it by itself), the **request handle** (the page sends it itself; the text form keeps it for whoever approves from a terminal), the **dry run**
(signing in is one: the page shows what the key could grant before it is granted), and **"approve within 60 minutes"** (the page counts, and says so when the time has
passed; a deadline an hour away would be read by everyone and concern almost nobody). "Open the link within 10 minutes" is done by the page; it is said once, beside the link that is
there in case the browser did not follow it.

**What ends the page** is its title, with one mark that says how bad it is: a square for what must not be gone on with, a diamond for what a minute or a press mends, a hollow square for
what is done. Then what it means for the person and what to do, at most one button, and last, for whoever makes the application, control's own sentence with its parameters.
"Try again" after too many requests waits as long as control asks, and counts down.

**Declining** a request of a program on this device tells it at once. A website is told only by a press of its own, "Tell claude.ai": telling it opens it, and somebody
who has just said no may not want to go there.

## States

The page has 51 drawn states (`app/e2e/connect-states.cjs`, where the answers behind each are written).

| State | What it shows | Images |
|---|---|---|
| `request` | A request, no key in this tab | `compare/` |
| `registered` | An application that registered itself: nothing about it is verified | `compare/` |
| `site` | The answer goes to a website | `compare/` |
| `other-host` | The answer goes to another site than the one that published the description | `compare/` |
| `stale` | The description could not be read again just now | `compare/` |
| `hostile` | A long name that speaks for viz, and long host names | `compare/` |
| `key-refused` | A key viz does not accept | `states/` |
| `key-agent` | An agent's key | `states/` |
| `key-unanswered` | The key could not be checked | `states/` |
| `tab-key-refused` | This tab is signed in to viz with a key that may not approve | `states/` |
| `signing-in` | The key is being checked: Sign in is busy | `states/` |
| `signed-in` | Signed in, ready to approve | `states/` |
| `focus` | Approve reached with the Tab key | `states/` |
| `hover` | The pointer over Approve | `states/` |
| `pressed` | Approve held down | `states/` |
| `fewer` | The key holds less than is asked for | `states/` |
| `apply` | It asks to change dashboards without a person: not ticked beforehand | `states/` |
| `apply-allowed` | The same, in a tenant that allows it | `states/` |
| `linked` | Reading dashboards was unticked: suggesting changes went with it | `states/` |
| `wider-only` | It asks only for the wider permission: what that includes is listed | `states/` |
| `earlier` | The application was connected before | `states/` |
| `earlier-several` | Connected before several times, and all of it is to end | `states/` |
| `nothing-chosen` | Nothing left ticked | `states/` |
| `unread` | A press before who is asking has been on screen | `states/` |
| `not-counted` | A press that came as the page came up | `states/` |
| `signing-in-long` | The key has been checked for more than 2 s: said with the time that runs; Decline is the way out | `states/` |
| `long-tenant` | A tenant of 64 characters | `states/` |
| `approving-long` | The approval has been on its way for more than 2 s: "Stop waiting", and Decline waits | `states/` |
| `stopped` | The person stopped waiting: the approval may have gone through | `states/` |
| `stopped-early` | A press too soon after that: it did not count, and the approval sent before may have gone through | `states/` |
| `approving` | The approval is on its way: Approve is busy | `states/` |
| `limit` | The tenant has no room for another connection | `states/` |
| `limit-earlier` | No room, and the application has an earlier connection that could make some | `states/` |
| `limit-hour` | The tenant approved as many connections in the last hour as it may | `states/` |
| `lost` | No answer to the approval | `states/` |
| `approved` | Approved, on the way back | `states/` |
| `declined` | Declined, on the way back | `states/` |
| `declined-site` | Declined, and the answer would go to a website: it is told only by a press | `states/` |
| `already` | Approved before | `states/` |
| `expired` | The page is older than an approval may be | `states/` |
| `unknown-app` | An application viz does not know | `compare/` |
| `wrong-address` | An address the application did not register | `compare/` |
| `not-offered` | Something viz does not offer; the application may be told | `compare/` |
| `no-description` | The application's address serves no usable description | `compare/` |
| `description-away` | The application's address did not answer | `compare/` |
| `too-many` | Too many requests | `states/` |
| `nothing` | The page opened by itself | `states/` |
| `updating` | An older viz answers for a minute during a release | `states/` |
| `no-answer` | viz does not answer | `states/` |
| `reading` | Loading the request takes long | `states/` |
| `tab-key` | This tab is signed in to viz: its key is being checked | `states/` |
| `no-script` | A browser without JavaScript, at `/oauth/authorize`: control's own page, which links to the text | `states/` |
| `no-script-text` | The text, as that browser gets it | `states/` |

## Tokens and components

No new token, and no new component in the system. The page uses `vz-page`, `vz-page-title`, `vz-page-sub`, `vz-nav`, `vz-section`, `vz-kv`, `vz-field`, `vz-check`, `vz-button`, `vz-help`, `vz-mark`, `vz-notice`,
`vz-link`, `vz-progress`, `vz-num` and `vz-qty`. What they leave to it is `app/src/connect/connect.css`, all of it tokens:

- one column no wider than `measure`: the page is read and answered, not scanned;
- below 640 px a fact's name stands over its value (`vz-kv` keeps two columns at every width): a host and an address have to be read whole, so they get the
  width of the phone;
- a host that fits a line is never broken, so no line ends in "claude." with "ai could have written it" under it; a longer one is broken after a dot and never at a hyphen inside a
  part, where a browser would break it and `login.acme-corp.example` would read as another host. Its end (`acme-corp.example`) stays together. The host inside an address keeps the same rule;
- no ligatures in hosts and addresses: the mono face draws `://` as one sign with a gap, and an address is read letter by letter;
- a waiting line lies over the row above the two answers ("Show the key", then "Signed in as …"), which keeps its place: in the window where the press was, and nothing moves when it comes or goes;
- the tenant in the bar takes a second line on a phone when it is long;
- the scopes are one column, each box on the first line of its words, the rows as tall whether the words take one line or two;
- the line about the key keeps its height while the key is checked, so nothing under it moves when the answer comes. One thing cannot be known before the key's answer: in a tab that was signed in already, the
  offer to end an earlier connection pushes the two buttons down when it comes (within the budget for layout shift; `e2e/connect.cjs` holds it);
- the sentence about who gets access and the one about the unchecked name stand in the full ink: they decide;
- Approve and Decline are `space-4` apart, more than two controls that belong together: a slip here is not undone by the next press;
- an outcome's mark is as high as `space-3`, beside its title.

`vz-qty` is used for every number, identifier and address in a sentence, `vz-num` for a value that stands alone. A host in a sentence may take a second line, which a
quantity may not.

Two of these could be the system's: no ligatures in `vz-num` and `vz-qty` (any address in the app has the same gap), and a `vz-kv` that stacks on a phone. They are kept to
this page because they would change other views, which this change neither draws nor measures.

## Checks

Measured here on 2027-01-01, on the build the images show:

- `node design-system/tools/check.mjs app/src/connect`: 781 of 781, no literal value.
- `app/e2e/connect.cjs`: 955 of 955. Each of the 51 states in both themes at 1440 px with a mouse and 400 px with touch, and once at 720 px (what a 1440 px window holds at 200 % zoom) and
  at 320 px: no sideways scroll, every control within reach and large enough for a finger, at most one blue button, one `h1`, only colours of the tokens, the gutter and the gaps between regions as on every page, and
  no serious or critical finding of axe. Then what the page does: the order of reading and of Tab, that both answers are on the first screen, where the focus is and is not, what is sent and where, what is not
  counted as a press, what stays of a key, the sentences a person decides by, what each refusal says, that a host is never broken at a hyphen, that an address is copied in one piece.
- `app/e2e/connect-flow.cjs`: 52 of 52. The whole way with the official MCP client against the real control plane, gateway and MCP server of this repository, on this machine: from the application's first
  request to a tool call with the token, refusal of every tool whose permission was unticked, a decline, a second sign-in that ends the first, a request from another site, and that each drawn answer has the
  shape of a real one.
- What each safety property's removal breaks is listed in `../../../app/README.md` ("The approval page") and `../../../control/README.md`.

## Speed

Measured here on 2027-01-01 (01:23 to 01:27 UTC) with `app/e2e/measure-connect.cjs`, in a quiet slot of the machine: 25 runs each at 1440 px with a mouse and at 400 px with touch, every run a new browser with
nothing in its cache, the processor slowed 4 times, the network as Fast 4G (165 ms a round trip). 75th percentile, and the worst run in brackets. Every budget of the design system is met.
From 01:24:50 to 01:26:35 somebody else ran a small test suite and one browser on the machine. The load average stayed between 0.85 and 1.71 on 4 cores and the runs of that time are like the others, so none was taken again.

| What the person waits for | Budget | 1440 px | 400 px |
|---|---|---|---|
| Who is asking, once control answered | 100 ms | 49.4 ms (61.1) | 66.5 ms (76.2) |
| A box unticked | 100 ms | 32.4 ms (43.4) | 39.6 ms (52.5) |
| Sign in is busy | 100 ms | 29.1 ms (37.2) | 49.9 ms (63.3) |
| The tenant and Approve, once the key was checked | 100 ms | 19.7 ms (29.3) | 21.4 ms (31.6) |
| Approve is busy | 100 ms | 22.2 ms (24.6) | 40.1 ms (49.2) |
| "Approved", once control answered | 100 ms | 23.7 ms (27.2) | 25.2 ms (28.3) |
| The slowest press of a run, as the browser reports it | 200 ms | 32 ms (40) | 48 ms (64) |
| Layout shift, first frame to last | 0.05 | 0.0014 (0.0014) | 0.0023 (0.0023) |

Opening it costs more than the text did: who is asking is on screen 1.4 s after the address is opened (1.2 s for the title), where the text took 0.2 s. That is four round trips one after another
at 165 ms and the scripts' work on a slowed processor; there is no budget for it.

## Reviews

`review-1.md` (24 December, reject), `review-2.md` (31 December, reject, narrowly) and `review-3.md` (1 January, approve with changes: once its one major is mended, no further design review is
needed), each with its images beside it. What became of the first one's findings is a table in the second. The second one's:

| Finding | What became of it |
|---|---|
| N1, a second press on "Sign in" changes a permission | Every scope has the guard of the other controls, and so have "Show the whole name" and the button that tells an application of a refusal. A press on the words of a box is counted from where it began. `connect.cjs` presses twice at 390 x 664, 390 x 760 and 1280 x 600, with `dashboards:apply`, and compares every box |
| N2, waiting is not told | "Checking your key." and "Approving." after 400 ms with the time that runs. While an approval is on its way Decline cannot be pressed, the closing line says that closing may not stop it, and "Stop waiting" comes at 2 s |
| N3, quantities as prose | `limitWords` gives a sentence in parts and the page draws its quantities; "HTTP 503" at the key's field too. `connect.cjs` looks for a number in prose in twelve states |
| N4, speed not measured | "Speed", above |
| N5, a long tenant on a phone | It takes a second line of the bar |
| N6, the mark of a notice | Not done: the system's (`vz-notice`) |
| N7, "Try again" over a button that works at once | "This ends in about 10 min." |
| N8, unticking a box moves the buttons | Nothing: the reviewer's remark only |

The third one tried the repairs of N1 to N5 and N7 on the running page and found them done. What it found besides:

| Finding | What became of it |
|---|---|
| R1, a press within a second of "Stop waiting" is answered with "Nothing was approved", which the page cannot know | Once an approval was sent and not answered, a press that does not count says "That press did not count. The approval you sent before may or may not have gone through. Press Approve again; it is safe to repeat." The same claim stood in four more places and is gone from them too: a key that stopped working, a key that could not be checked, a request that is over, and a page past its hour. `connect.cjs` looks for it in each; five mutants; the state `stopped-early` |
| R2, "You stopped waiting" has the mark of a failure | It has the yellow mark: something to mind |
| R3, on a phone "That press did not count" is mostly below the edge of the screen after a second press on "Sign in" | Not done, as the reviewer suggests: nothing was changed by that press |

## The documentation pages

`/docs/mcp` describes the page step by step ("Approving a connection"), then what to do when the agent runs on another computer, the way from a terminal, and what an approval makes. Before, it had the approval with `curl` only. `/docs/agents` has a
new part, "Signing in". Text in the components that are there. `docs/<page>-<theme>-<width>.png`: before (`main` at c8cff613) at the left, after at the right, both themes, 1440 and 400 px wide, one image pixel per CSS pixel; of `/docs/mcp` the
section "Sign-in with OAuth".

An independent review of these pages (`docs-review.md`): approve with changes, two majors and six minors, all repaired. Its reviewer asked for no second look. Looking at the images had found what the tests had not: three words in single
asterisks were shown with their asterisks. The pages' generator refuses that now.

## How the images were made

`before/` is what the same browser showed for the same request on `main` at `c98a86f`: the text that main's own code answers, generated by its Worker in the test
runner with the same clock and facts, and drawn by the browser as `text/plain`. `after/` is the build of this change under the headers of `app/serve.json`, with
answers of control's shape (`app/e2e/connect-states.cjs`; `app/e2e/connect-flow.cjs` checks the shapes against the real control plane). Both at device scale 2,
1440 px with a mouse and 400 px with a coarse pointer and touch, in both themes; the whole page is shown, not only the first screen. The old text at 400 px is drawn in a
window 400 px wide, as the review that found it falling apart drew it; a phone's browser lays plain text out 980 px wide and shrinks it, which is smaller still.

```sh
cd app && npm run build
node e2e/connect-shots.cjs <out> --before <texts of main>
VIZ_DOOR_SHOTS=<out>/after node e2e/connect-flow.cjs                    # what a browser without JavaScript is shown
node ../design-system/tools/shots.mjs compare <out>/before <out>/after compare "Before" "After"
```

## Not done

- No real phone, no Safari or Firefox, no screen reader: touch and the coarse pointer are emulated in Chromium, and names, roles, focus and announcements were
  checked in the accessibility tree and by axe.
- Under forced colours (Windows' high-contrast themes) the system's marks lose their shape, here as everywhere: `.vz-mark` is drawn with a background. It is the system's to
  change, with every view that has a mark; the words beside each mark say the same.
- A box that is ticked and cannot be changed is drawn faintly, as everywhere. This page has none; Settings has.
- The mark of a notice stands at the middle of its text and not at its first line: the system's `vz-notice`, with every view that has one.
- Settings still names the scopes in its own words and by their ids.
