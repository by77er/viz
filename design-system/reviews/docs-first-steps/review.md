# Design review: the documentation's first steps

Pages: `/docs`, `/docs/getting-started` (steps 1 to 3), `/docs/dashboards-and-monitors` (the sentence above each command), `/docs/errors-and-limits` and `/docs/mcp` (the new tables). I did not write them. I compared the text before and after, looked at the images in `compare/` (light and dark, 1440 and 400 px), and measured "Getting started" and "Errors, limits and retries" running at 1440, 400 and 320 px.

## Verdict: approve with changes

No blockers, two majors, five minors, one nit. **No second look is needed** if the author repairs F1 and F2. The guide can now be followed by somebody who does not know viz's words, except at its very first step.

## What became of it

All eight findings are repaired, by the author. The pictures in `compare/` were redrawn afterwards.

| Finding | What was done |
|---|---|
| F1 | The third case is there: nobody signs up by themselves, whoever runs this viz makes a tenant and its first key, and https://demo.viz.bitcru.sh shows viz without a key. "Tenant" is explained in the line that first uses it. The page cannot say how to reach whoever runs it: no address for that exists, and naming one is the owner's decision |
| F2 | The table has the column "What to do", written from the messages of the service. A code without words, or words for a code that is gone, stop the build |
| F3, F4 | Each sentence names every scope that will do, says whether `admin` is one, and links to where a key is made. A test holds the scopes against the services' own lists |
| F5 | 410 stands in the first row |
| F6 | A sentence with a link on the errors page; the table stays on `/docs/mcp`. A test asks for each of these codes on `/docs/mcp` |
| F7 | The paragraph says that all of it is read in Grafana or over HTTP, and that the app and an agent work with the metrics |
| F8 | The line is titled "In bash or zsh" |

## Majors

### F1. Somebody who has just heard of viz stops at step 1

- **Rubric:** Hierarchy (what to do first). **Place:** "1. Get an API key"; `getting-started-light-400.png`.
- The README names this reader first, and the new start of `/docs` invites them: "New here? Send your first metric". Step 1 then has two cases: somebody in your organization uses viz already, or "you run this tenant yourself". A newcomer is neither. Nothing says whether one can sign up, or whom to ask. I found no page of the documentation that does.
- The second case uses "tenant", which this page does not explain. Its explanation is the last section of `/docs`, which the link jumps past.
- **Repair:** say the third case plainly, whatever the truth is, and explain the word where it is first met. If there is no sign-up:

  > - **Nobody in your organization uses viz yet:** you cannot sign up by yourself. Whoever runs this viz makes a tenant for you, a space of your organization's own, and gives you its first key.
  > - **You were given the first key of a new tenant:** it has the scope `admin`. Sign in to the app with it …

  The author must put in who that is and how to reach them.

### F2. The new table of monitor codes tells the reader what they already know

- **Rubric:** Purpose, for a single element. **Place:** "Monitors API codes"; `errors-and-limits-light-1440.png`.
- Someone "whose program got an error and looks it up" has the code and the status in hand. The table gives back exactly those two. `not_a_monitor`, `reserved`, `over_budget` and `undo_expired` cannot be guessed, and the monitors API, unlike the control plane, has no `fix` for them in its answer.
- **Repair:** a third column, "What to do", at least in this table. From the service's own messages:

  | Code | What to do |
  |---|---|
  | `evaluation_failed` | The backtest's query failed; the message says why |
  | `invalid` | Change what `problems` names |
  | `not_a_monitor` | The rule was saved as part of a group: edit its group at `/api/v1/monitors/groups` |
  | `over_budget` | Shorten the range of the backtest, lengthen its step, or narrow the expression |
  | `reserved` | The group belongs to viz and cannot be deleted |
  | `schema_too_new` | viz is being updated: send it again after `Retry-After` |
  | `undo_expired` | The time to undo is over: end the silence instead |

  The older tables have the same gap. They can follow in another change.

## Minors

### F3. The scopes above the commands leave out `admin`

- **Rubric:** Consistency. **Place:** `/docs/dashboards-and-monitors`, above "List dashboards" and "Rename a panel"; `dashboards-and-monitors-light-400.png`.
- "This needs a key with `dashboards:read`" and "with `dashboards:write` or `dashboards:apply`": the table of routes on the same page lists `admin` for both, and the paragraph just above the second names `dashboards:apply` or `admin`. Somebody with the admin key of step 1 would make another key for nothing. Monitors are different: there `admin` does not count, which makes the sentence worth having.
- **Repair:** "This needs a key with `dashboards:read` or `admin`. The key from Getting started has neither; [make one](/docs/keys-and-scopes#create)." "… `dashboards:write`, `dashboards:apply` or `admin`." "This needs a key with `monitors:write`; `admin` is not enough."

### F4. The sentence ends in a colon and does not say how to get such a key

- **Rubric:** Words. **Place:** the same three sentences.
- "Which the key from Getting started does not have:" leads back to the place where that key was made, not on to where the next one is. The link in F3 repairs the first; the one about monitors has none at all.

### F5. 410 is in the new table and not in the table of retries

- **Rubric:** Consistency. **Place:** "Retries" on `/docs/errors-and-limits`.
- `undo_expired` is answered 410. The table that says for each status whether to send again does not have it.
- **Repair:** add `410` to its first row.

### F6. The same table of eleven codes stands on two pages and repeats a third

- **Rubric:** Purpose, in part. **Place:** "When the control plane refuses …" on `/docs/errors-and-limits` and on `/docs/mcp`.
- On the first page every one of these codes is already in "Control plane codes", further up. At 400 px the second table adds more than a screen without adding a fact.
- **Repair:** on `/docs/errors-and-limits`, a sentence instead: "When the control plane refuses what a tool asked of it, the tool passes on its code, such as `stale-revision`: see [Control plane codes](#control-codes)." Keep the table on `/docs/mcp`, where the others are not.

### F7. The first paragraph of `/docs` promises more of an agent than there is

- **Rubric:** Consistency. **Place:** `/docs`, first and second paragraphs.
- "viz keeps your metrics, logs and traces … You read it in Grafana, over HTTP, or by asking an AI agent" says that an agent reads all three. The next paragraph says that it "queries metrics", and the tools on `/docs/mcp` are for metrics, dashboards and monitors. That the app shows metrics only follows after a semicolon and is easy to miss.
- **Repair:** "You read all of it in Grafana or over HTTP. viz's own app, and an AI agent you connect, work with the metrics: in dashboards, monitors and queries."

## Nit

- **F8.** "Shell" as the title of the line that asks for the key: `read -rs` needs bash or zsh. "In bash or zsh" says so at no cost. At 400 px only the prompt of that line is visible, which does no harm, since it is copied whole.

## What held

- **The start of `/docs`** says in its first sentence what viz does for a person, then with what they send, then where they read, and then what to do. The old one needed two words explained before it said anything.
- **One line that asks for the key** is right: the prompt says what to do, nothing is lost when it is pasted, and the sentence about the list of processes is honest and short.
- **After each command** the reader learns what they should see and what it means if they do not: `{}`, then `"21.5"`, then an empty `result`. That is the best part of this change.
- **What to put in place** of the example's dashboard, revision and panel stands above the command and says where two of the three come from.
- **The contents** show "Monitors API codes", and the four numbered steps.
- **A phone:** no sideways page scroll at 400 or 320 px on the two pages measured; the code tables fold into two lines a row. Both themes read alike.

## Not looked at

- No command was run and no error provoked. What each monitor code means is taken from the messages in `ruler/src/http.ts`; the author should check the words in F2.
- `/docs/query` and `/docs/mcp/tools`, which changed by a sentence each. A screen reader, forced colours, browsers other than Chromium.
