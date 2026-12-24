# The approval page for MCP clients (D107)

**Who is looking, and what they are trying to do:** someone whose agent just opened this page wants to know whether it is really
their agent asking and what it could do in which tenant, and then to get back to the agent.

Until now `GET /oauth/authorize` answered the browser with a plain-text page that said how to approve with `curl`. At 400 px its
columns fell apart and there was no way to approve by touch (findings C7, C8 and R2-6 of `../mcp-consent-a7/review.md`). Now the
browser goes to a page of the app, `/connect`, that shows the same facts and takes the answer. This folder has what a reviewer needs;
it does not judge the page. The decision and its threat model are D107 in `../../../design/DECISIONS.md`.

## The images

`compare/` holds the 11 requests that the text page answered too, before and after side by side. `states/` holds the page's other 28 states, and what a browser
without JavaScript is shown (`no-script`). Every one is there four ways, `<state>-<theme>-<width>.png`: light and dark, 1440 px and 400 px (44 and 116 images). The
comparisons at 400 px have two image pixels for a CSS pixel, all others one.

To begin with:

- what most people see: `compare/request-light-1440.png`, `compare/request-light-400.png`, then `states/signed-in-light-400.png` and `states/approved-light-400.png`;
- what should make a person stop: `compare/other-host-dark-400.png`, `compare/stale-light-400.png`, `compare/hostile-light-400.png`;
- the application was connected before: `states/earlier-light-1440.png`, `states/earlier-several-dark-400.png`;
- what the page cannot approve: `compare/unknown-app-light-400.png`, `compare/not-offered-light-1440.png`, `states/expired-light-400.png`;
- the key: `states/key-refused-light-400.png`, `states/key-agent-dark-400.png`, `states/fewer-light-1440.png`.

One set of numbers and times is used everywhere: the clock is 2026-12-24 22:50 UTC, the tenant `acme-prod`, the person Dana, the application
Claude Code, and the names of the applications in the other states are the applications' own words. No agent wrote anything on this page.

## Reading order

The first three things the eye should reach:

1. **The rule**: approve only a connection you started yourself.
2. **Who asks**, and where its description is published.
3. **Where the answer goes**, and what the application could do.

Then the key, the tenant it belongs to, and the two buttons. Signed in or not, the page reads in the same order as it is laid out and as Tab moves.

## Presence test

Each element, the question it answers, and what became of it from the text page. Nothing the text page said was dropped; what is
said in another way, or by doing it, says so.

| Element | The question it answers | On the text page |
|---|---|---|
| Title, "Request to connect to viz" | What is this page? | "viz: an application asks to act on your tenant" |
| "Approve only a connection you started yourself, …" | Should I be here at all? | The same two sentences, in the same place |
| Application, with "viz has not checked it" | Who says it is asking? | The same |
| Published on: host, address, what that shows | What does viz know about who that is? | The same. Not there for an application that registered itself: viz knows nothing about it |
| "This is the copy it read 3 h 39 min earlier", with a mark | Is that still true? Only when viz could not read the address again | The same |
| Returns to: host, address | Where does my answer go? | The same |
| "That is a program on this device, not claude.ai. Any program listening on that port …" | Who gets the approval code there? | The same; "on the computer that opens the link" is this one now |
| "That is not claude.ai, which published the description", with a mark | Is that who I think it is? Only when the two differ | The same |
| "Whoever runs that site receives the approval code" | Who gets the approval code there? For every website | New on the page, and added to the text |
| Allow it to: each scope in words, with its name | What could it do? | "Asks for". Each can be unticked: the text's `"scopes": [...]` |
| "Your key does not hold this", at a scope | Why can I not allow this? Only when it is so | "It never gets a scope the approving key does not hold" |
| "It works only at …/mcp, for up to 90 days. An admin can end it sooner" | Where, how long, and can it be undone? | "Resource" and "If approved" |
| "The application acts on the tenant your key belongs to, and never gets more than your key holds" | Why does the page want a key? | The same fact, in the sentence about who approves |
| API key, its help, Show the key, Sign in | How do I say who I am, and is it safe here? | The `curl` command, with `$VIZ_ADMIN_KEY` |
| Tenant, Key | Whose telemetry is this about? | Not said: it was whatever the key belonged to |
| Use another key | What if that is the wrong tenant? | A different `$VIZ_ADMIN_KEY` |
| "End your earlier connection with this application, approved 20 Dec 14:02", a box that is not ticked, with when it was last active | Does the one I approved before go on? Only when there is one | Not said: it went on for up to 90 days |
| Approve | Yes | The `curl` command, then opening the answer's `redirect` by hand |
| Decline | No, and tell the application | Not possible: "To refuse, close this page" |
| "Decline tells the application. If you did not start this, close the page instead: nothing has been stored, …"; after an approval that got no answer, what becomes of it if it did go through | Which of the two do I want, and what has happened so far? | "To refuse, close this page. Nothing has been stored." |

The line about an earlier connection stands beside the key, whose approval that was, and only once the key is known. It is not among the facts about who
asks: that the person approved this application before says nothing about who opened this page now.

Not on the page, and why: **how long an access token lasts** (60 minutes, and the application renews it by itself: the person has nothing to do with it; the text form says
it), the **request handle** (the page sends it itself; the text form keeps it for whoever approves from a terminal), the **dry run**
(signing in is one: the page shows what the key could grant before it is granted), and **"approve within 60 minutes"** (the page counts, and says so when the time has
passed; a deadline an hour away would be read by everyone and concern almost nobody). "Open the link within 10 minutes" is done by the page; it is said once, beside the link that is
there in case the browser did not follow it.

**A request that cannot be approved** ends the page with one mark: what is wrong, control's sentence, what to do, and at most one button (try again, or return to the application and tell it).
Three of control's sentences name parameters (`redirect_uri`, `invalid_scope`): they are for whoever wrote the application, so a sentence that says what it means for the person comes before them.

**The words.** The page speaks to one person, so it says "your key" and "viz", and "your viz administrator" for whoever can do more. Where the shortest wording would have been untrue, the longer
one stays: a suggested dashboard is "for a person to apply" and not certain to be applied, and a press that came too early came "just as this page came up", which is also when its
window comes to the front.

## States

The page has 39 drawn states (`app/e2e/connect-states.cjs`, where the answers behind each are written).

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
| `earlier` | The application was connected before | `states/` |
| `earlier-several` | Connected before several times, and all of it is to end | `states/` |
| `nothing-chosen` | Nothing left ticked | `states/` |
| `unread` | A press before who is asking has been on screen | `states/` |
| `not-counted` | A press that came as the page came up | `states/` |
| `approving` | The approval is on its way: Approve is busy | `states/` |
| `limit` | The tenant has no room for another grant | `states/` |
| `lost` | No answer to the approval | `states/` |
| `approved` | Approved, on the way back | `states/` |
| `declined` | Declined, on the way back | `states/` |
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

## Tokens and components

No new token, and no new component in the system. The page uses `vz-page`, `vz-kv`, `vz-field`, `vz-check`, `vz-button`, `vz-help`, `vz-mark`, `vz-notice`,
`vz-empty`, `vz-progress`, `vz-num` and `vz-qty`. What they leave to it is `app/src/connect/connect.css`, all of it tokens:

- one column no wider than `measure`: the page is read and answered, not scanned;
- below 640 px a fact's name stands over its value (`vz-kv` keeps two columns at every width): a host and an address have to be read whole, so they get the
  width of the phone;
- a host that fits a line is never broken, so no line ends in "claude." with "ai could have written it" under it; a longer one is broken after a dot and never at a hyphen inside a
  part, where a browser would break it and `login.acme-corp.example` would read as another host. The host inside an address keeps the same rule;
- no ligatures in hosts and addresses: the mono face draws `://` as one sign with a gap, and an address is read letter by letter;
- the scopes are one column, each box on the first line of its words, the rows as tall whether the words take one line or two;
- a value still awaited keeps its line (`data-waiting`), so nothing under it moves when it comes. One thing cannot be known before the key's answer: in a tab that was signed in already, the
  offer to end an earlier connection pushes the two buttons down when it comes (within the budget for layout shift; `e2e/connect.cjs` holds it);
- a title of two lines keeps its mark on the first.

`vz-qty` is used for every number, identifier and address in a sentence, `vz-num` for a value that stands alone. A host in a sentence may take a second line, which a
quantity may not.

Two of these could be the system's: no ligatures in `vz-num` and `vz-qty` (any address in the app has the same gap), and a `vz-kv` that stacks on a phone. They are kept to
this page because they would change other views, which this change neither draws nor measures.

## Checks

Measured here on 2026-12-24, on the build the images show:

- `node design-system/tools/check.mjs app/src/connect app/src/main.tsx`: 776 of 776, no literal value.
- `app/e2e/connect.cjs`: 683 of 683. Each of the 39 states in both themes at 1440 px with a mouse and 400 px with touch, and once at 720 px (what a 1440 px window holds at 200 % zoom) and
  at 320 px: no sideways scroll, every control within reach and large enough for a finger, at most one blue button, one `h1`, only colours of the tokens, the gutter and the gaps between regions as on every page, and
  no serious or critical finding of axe. Then what the page does: the order of reading and of Tab, where the focus is and is not, what is sent and where, what is not counted as a press, what stays
  of a key, what each refusal says, that a host is never broken at a hyphen, that an address is copied in one piece.
- `app/e2e/connect-flow.cjs`: 52 of 52. The whole way with the official MCP client against the real control plane, gateway and MCP server of this repository, on this machine: from the application's first
  request to a tool call with the token, a decline, an approval of fewer scopes, a second sign-in that ends the first, a request from another site, and that each drawn answer has the shape of a real one.
- The app's other suites, on the same build: errors 14 of 14, dashboards 129 of 129, monitors 88 of 88, keys 135 of 135, the built app under its headers 31 of 31, spacing (97 states). `app.cjs` 158 of 159: it
  expects Help without its "Documentation" section, which `main` has had since D98; it is nothing of this change.
- What each safety property's removal breaks is listed in `../../../app/README.md` ("The approval page") and `../../../control/README.md`.

## Speed

Measured here on 2026-12-24 with `app/e2e/measure-connect.cjs`, alone on the machine: 20 runs each at 1440 px with a mouse and at 400 px with touch, every run a new browser with
nothing in its cache, the processor slowed 4 times, the network as Fast 4G (165 ms a round trip). 75th percentile, and the worst run in brackets. Every budget of the design system is met.

| What the person waits for | Budget | 1440 px | 400 px |
|---|---|---|---|
| Who is asking, once control answered | 100 ms | 50.4 ms (54.8) | 52 ms (61.7) |
| A box unticked | 100 ms | 31.3 ms (40.4) | 36.8 ms (39.8) |
| Sign in is busy | 100 ms | 31.3 ms (36.6) | 44 ms (50.3) |
| The tenant and Approve, once the key was checked | 100 ms | 20.5 ms (39.5) | 18.5 ms (20.3) |
| Approve is busy | 100 ms | 21.5 ms (26.8) | 37.5 ms (55) |
| "Approved", once control answered | 100 ms | 24.3 ms (28.4) | 23.5 ms (28.5) |
| The slowest press of a run, as the browser reports it | 200 ms | 32 ms (40) | 48 ms (56) |
| Layout shift, first frame to last | 0.05 | 0.0002 (0.0002) | 0.0019 (0.0019) |

Opening it costs more than the text did: who is asking is on screen 1.4 s after the address is opened (1.2 s for the title), where the text took 0.2 s. That is
four round trips one after another at 165 ms (control's page, the document, its scripts, the facts) and the scripts' work on a processor slowed 4 times; there is no budget for it. The line "Loading the request" comes only
after 400 ms of waiting.

In a tab that is already signed in, the offer to end an earlier connection comes with the key's answer and moves the two buttons down. `e2e/connect.cjs` holds that shift under the budget too; it is not in this table.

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
- The page for a browser without JavaScript is unstyled: its policy allows nothing but one script, and it is met by almost nobody.
