# Design review: the documentation of the approval page (D107), head bcafc6c7

I did not write these pages. I read them running (1440, 400 and 320 px), in the committed before and after images, and against `app/src/connect/ConnectPage.tsx`, `model.ts`, `tab.ts` and `control/src/oauth-http.ts`. Images named `docs/…` and `states/…` are under `design-system/reviews/mcp-approval-page/`. Lines are of `docs/pages/20-mcp.md` unless another file is named.

## Verdict: approve with changes

No blockers, two majors, six minors. The verdict holds if the author agrees to the repairs of D1 and D2. **The repairs need no second look**: they are words, their order, one new anchor and one link target.

The four steps themselves are right: a person who wonders whether to approve meets the rule first, in bold, in step 1. The two other readers, the one at a terminal and the one whose agent runs elsewhere, are not served yet.

## Majors

### D1. The help for an agent on another computer is the last paragraph, and the page's own link does not lead to it

- **Rubric:** Hierarchy. **Images:** `docs/mcp-light-1440.png`, `docs/mcp-dark-400.png`, `states/earlier-light-400.png`. **Lines:** "If the agent runs on another computer"; `ConnectPage.tsx`, the link "what to do".
- The approval page says "If the application runs on another computer: what to do". That link opens `/docs/mcp#approve`, the top of the section. The answer starts 900 px below that heading at 1440 px wide, 1,477 px at 400 and 1,837 px at 320. In a window 900 px high it is not on the first screen at any of these widths.
- Five paragraphs about declining, limits, scopes and grants stand before it. This person is in the middle of an approval, with a code that ends after 10 minutes, and may already be looking at a browser error.
- **Repair:** make it a heading of its own, directly after step 4 and the paragraph on declining, and point the page's link at it (`mcp#approve-remote`). Words:

  > ### If the agent runs on another computer {#approve-remote}
  >
  > This is so over SSH or in a container. After you press Approve, the browser shows an error, because it goes to an address on `localhost` that only the other computer answers. The approval itself worked.
  >
  > 1. Copy the whole address from the browser's address bar.
  > 2. Paste it where the agent asks for it, within 10 minutes.
  >
  > The address holds the approval code. Give it to nobody else.

  Add to the end of step 4: "If it shows an error instead, see [If the agent runs on another computer](#approve-remote)."

### D2. "Approving from a terminal" leaves out its first step: how to get the text

- **Rubric:** Hierarchy (what to do first). **Images:** `docs/mcp-light-1440.png`, `states/no-script-text-light-1440.png`. **Lines:** "Asked by anything but a browser …" and the command under it.
- The section begins with how a server answers, not with what the person does. The command needs "the value in the text", but no command shows how to get that text. The value is several hundred characters long and cannot be guessed.
- There is a trap too. In a browser with scripts, the address bar shows `/connect?…`, not `/oauth/authorize?…` (`DOOR_SCRIPT` in `oauth-http.ts`). Somebody who copies that address into `curl` gets the app's page and not the text. And the address has `&` in it, so without quotes the shell cuts it.
- The text already holds the whole command with the value filled in. The documentation shows it again with a gap to fill, as if it had to be put together by hand.
- **Repair:** three steps in the order in which they are done:

  > 1. Take the address your client opens or prints. It starts with `https://viz.bitcru.sh/oauth/authorize?`. If you copy it from the browser, where it starts with `/connect?`, write `/oauth/authorize?` in its place.
  > 2. Ask for it in the terminal, in quotes: `curl -sS '<the address>'`. The answer is the request as text: who is asking, where the access goes, and the command that approves it. Approve only a connection you started yourself.
  > 3. Run that command with `VIZ_ADMIN_KEY` set to a person's key that has the `admin` scope. Open the `redirect` link of its answer within 10 minutes, in the browser that started the connection.

  Then "The command looks like this:", the block as it is, and the paragraph on `dryRun`. Move the sentence on browsers without scripts to the end.

## Minors

### D3. Rules about grants stand between the steps and the help

- **Rubric:** Hierarchy, in part; the worst of it is D1. **Image:** `docs/mcp-dark-400.png`. **Lines:** "The grant holds …", "A request is approved once …", "An application that connects again …".
- These three paragraphs explain the system and help nobody decide. They also change the word: the page and the steps say "connection", these say "grant", and nothing says that the two are the same.
- **Repair:** move them under a heading "What an approval makes", after "Approving from a terminal", starting: "An approved connection is stored as a **grant**: a key of kind `agent` that ends after 90 days at the latest."

### D4. The introduction promises an address that is often not there

- **Rubric:** Consistency. **Image:** `states/no-script-text-light-1440.png` (an application that registered itself: no "Described at"). **Line:** "Your client opens a page of viz …".
- "It says … where its description is published" is true only for an application that publishes one. For one that registered itself the page has no such row. A careful person then looks for a fact that is missing and wonders whether the page is real.
- **Repair:** "Your client opens a page of viz in the browser, at `https://viz.bitcru.sh`. It says which application is asking, where the access goes, and what you would allow. If the application publishes a description of itself, the page says at which address." Naming the host gives the person something to compare with the address bar.

### D5. Step 2 is not always true, and does not say what to do without an admin's key

- **Rubric:** Consistency. **Images:** `states/tab-key-light-400.png` (the usual case), `states/key-agent-light-400.png`. **Line:** step 2.
- "In a tab that is signed in to viz the page uses that key" has exceptions (`tab.ts`): a tab that showed another request before, and a window that another page opened. There the page asks for the key again, and a reader of this sentence may take that for a trick.
- The page tells a person without an admin's key to ask for an agent's key instead. The documentation does not.
- **Repair:** "Sign in with a person's API key that has the `admin` scope. If the tab is signed in to viz already, the page normally uses that key; it asks again when the tab showed another request before, or when another page opened the window. The page then names the tenant and whose key it is. A key you type goes only to viz and is not stored. If you have no such key, ask an admin for [a key for the agent](#api-keys) instead."

### D6. Step 3 holds two decisions

- **Rubric:** Detail. **Images:** `docs/mcp-dark-400.png`, `states/earlier-light-400.png`. **Line:** step 3.
- At 400 px it is a block of nine lines. On the page the two things are apart: the boxes under "Allow it to", and, below the key and only after signing in, "Also end the connection you approved on …". "Tick the box" comes right after "Untick", about another box.
- **Repair:** make the second half a step of its own: "4. If your key approved this application before, the page offers to end that earlier connection. Tick the box if the new one replaces it. Leave it empty if you use the application on another device too." Press Approve is then step 5.

### D7. Two dead ends: no room, and a page that has become too old

- **Rubric:** Words. **Images:** `states/limit-earlier-light-400.png`, `states/expired-light-400.png`. **Line:** "If your tenant has no room …".
- The sentence says that Approve cannot be pressed "until there is room", and not how to make room. The page does say it. That a request by an application with a published description can be approved for one hour only is nowhere on this page, though the approval page and the text both say so.
- **Repair:** "If your tenant has no room for another connection, or approved 20 in the last hour, the page says so once you have signed in, and Approve cannot be pressed. If there is no room, end the earlier connection on the page or [revoke a grant](#tokens); the hourly limit ends by itself. If the page has been open for more than an hour, it may ask you to load the request again."

### D8. "Only a person's key can" is not enough on the page for agents

- **Rubric:** Consistency. **Image:** `docs/agents-dark-400.png`. **Line:** the last sentence of "Signing in" in `22-agents.md`.
- A person's key without `admin` cannot approve either (`missing-scope`). An agent that reads this page would tell its person the wrong thing. The part also does not tell the agent what to do.
- **Repair:** "An agent cannot approve, not even with an API key of its own: it takes a person's key with the `admin` scope. Give the person the address to open, and never ask for their key."

## What held

- **Page and documentation agree** on the rest: the rule in step 1, the admin key, "Change dashboards by itself" never ticked beforehand, the earlier connection offered and not ticked, declining (a program on the device is told at once, a website only after one more button), 10 minutes for the code, 90 days for the grant.
- **Order:** read, sign in, choose, approve is an order the page allows. The boxes stand above the key there, but what the key cannot give, and the earlier connection, appear only after signing in.
- **A phone:** no sideways scroll on `/docs/mcp`, `/docs/agents`, `/docs/getting-started`, `/docs/keys-and-scopes` and `/docs/changelog` at 400 and 320 px. Only the code strips scroll, with their edge showing.
- **Links:** each of the other changed pages now links to "Approving a connection" and not to the protocol above it. That is the right place for a person.
- **Said twice:** the changed sentences on the other pages point here and repeat none of the steps.
- **System:** no new class, colour or component; both themes read alike.

## Not looked at

- No approval was made and no command was run: what the service does is taken from its code.
- How each client shows the address, and whether it asks for it back over SSH.
- A screen reader, forced colours and browsers other than Chromium. The rest of the MCP page, except where it touches these parts.

## What became of it

All eight are repaired as proposed, in the words of this review but for the points named here. As the verdict says, nobody has looked again.

| Finding | Outcome |
|---|---|
| D1 (major) | repaired: a heading of its own after the steps, `#approve-remote`, and the page's link opens it. A test now holds every link of the app into the documentation against the headings that are there (`docs/test/drift.test.mjs`, mutants D38 and D39). Added: what to do with an agent that does not ask for the address |
| D2 (major) | repaired: three steps, beginning with the address |
| D3 (minor) | repaired: "What an approval makes", after the terminal |
| D4, D5, D6 (minor) | repaired |
| D7 (minor) | repaired; the number comes from `contracts/oauth.ts` |
| D8 (minor) | repaired |
