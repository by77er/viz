# Review: how label matchers of alerts are matched (D142)

Three looks by one reader who knew the notifier and wrote none of this change, on 1 January 2027: at `11c09de7`, at `c110c030` and at `aab07b32`. Each of the first two rejected the form it
saw. What is on `main` since #77 is the third form with the changes that the third look asked for. What became of a finding stands below it; numbers of mutants are those
of `ruler/scripts/mutants.mjs`. The sentence that the app shows was judged apart (`design-system/reviews/matchers-not-asked/README.md`).

- **First form**: each step of a match is counted, a tick has a bound, and an expression that uses up its share gets no answer any more.
- **Second form**: the same, and an expression without an answer adds receivers in place of taking them away.
- **Third form**: an answer depends on the config, the expression and the text alone. An expression becomes a table when the config is read, and what one alert is asked has a bound that is known beforehand.

# First look

Head 11c09de7, base 4a3d919e.
[run] was run here, [read] is from reading only. Times are from a shared, busy machine, in Node unless it says "notifier", which is the real object in local workerd. Nothing was run on Cloudflare.

## Verdict: reject in this form
The dialect is right and the structure is good. But the bound does not hold for all work, and somebody is no longer told of an alert in two ways.

## Findings

**B1 (blocker) The bound of a tick and of a request does not count all work.** [run]
Some work is charged as far less than it is, and some is done before a config is refused for its size. Measured worst: 5.9 s for one tick and 16 s for one save, where the decision says "about a second". Inputs, causes and repairs: "Told after the release" below (P1 to P3).

**Repaired** in the second form; the third has no such bound, because nothing is counted while it matches.

**B2 (blocker) A stored route whose matcher is now refused no longer tells its receiver, and sometimes nobody is told.** [run, notifier]
Stored config: root receiver without an address, one route `sev=~"(?!test).*"` to `pager`. main takes the route. This branch sends nothing at all. The same for `sev!~"(?=test).*"` and `sev=~"[^]*"`. With a root that has an address, only that one hears.

| Where the unusable matcher stands | main told | D142 tells |
|---|---|---|
| route with its own receiver, `=~` or `!~` | its receiver | the root's |
| the same with `continue: true`, then another | both | the other only |
| the same, then a route that also fits | its receiver | the next route's |
| child of a route that fits | the child's | the parent's |
| a parent of good routes | the good child's | the root's |
| source or target of an inhibition | muted | told |
| a silence | muted | told |

"Once too often and not once too seldom" (D142, `matching.ts`, PR text) is true for the last two rows only.
Cause: `matches()` in `ruler/src/amconfig.ts` gives false for "no answer", and `matchRoutes` reads that as "not this route".
Repair: a route with a matcher that has no answer is taken, and the search goes on as with `continue: true`. Its good matchers must still hold.

**Repaired** as proposed (mutants 534 to 539); an inhibition or a silence that cannot be read does nothing, and says so.

**B3 (blocker) Ordinary expressions are set aside when there are many alerts.** [run, notifier]
200 routes `.*checkout-17[-.].*`, one for each service, and label values of about 99 characters. After a load with 2,500 stored alerts, 168 of 200 expressions were set aside and 17 of 20 new alerts went to the root's receiver. With 4,900 alerts it was 200 of 200 and 20 of 20. Without the load in between, all 20 went to their own routes.
In Node, one pass over the alerts: 200 routes, 5,000 alerts, 35 characters: 344 alerts to the wrong receiver. 100 routes, 5,000 alerts, 99 characters: 1,050. 100 routes, 5,000 alerts, 35 characters: none; nor at 50 routes.
It stays so until the next load or save, and is met again at each load. D142 says "so they are not, at 256 routes and 5,000 alerts"; the test for it uses expressions that fail after a few characters.
Cause: `MAX_TICK_COST` and `costOf` in `ruler/src/matching.ts`; an expression past its share is set aside for good.

**Repaired** in the third form: no expression is set aside.

**M1 (major) When an alert's route is lost between two ticks, its receiver is left with an alert that never ends.** [run, notifier]
A route to `pager` told "firing", then the matcher lost its answer, then the alert ended.
- Root without an address: `pager` hears nothing more, and an alert that began in between is told to nobody.
- Root `chat`: `chat` is told "firing" a second time and then "resolved". `pager` is not told.
- If the object is loaded again before the end, `pager` gets "resolved" and the late alert, seven minutes late in this run.
- Control, the route stays: "firing", the second alert, "resolved", all to `pager`.
The same after the upgrade for a stored route that is now refused. B2's repair covers it if the key of the group stays as it is. Please keep this as a test: told before the change, ended after it.

**Repaired**, with that test.

**M2 (major) After a rollback, one silence saved with Go's syntax stops the older notifier altogether.** [run, notifier of 4a3d919e]
A silence with `(?i)x.*`, which this release accepts, in the store of the older one: loading throws "Invalid group", and the hand-over of an alert for another team fails with it. Nothing was sent. An ended silence that is still stored does the same. Control with `x.*`: the alert is sent.
README and PR text name only the config, and say that alerts and groups are kept and nothing is sent. For a silence the object cannot be loaded at all, so its page and the deletion of that silence fail too [read].
Cause: `load()` of the older release makes the expressions of all stored silences with no catch (`ruler/src/notifier.ts:705` at 4a3d919e).
Repair: two releases. The first reads what it cannot use without failing, and still refuses Go's own syntax on save; the second accepts it. If it must be one release, the README, the PR text and the steps for a rollback have to say: first delete such silences and save a config without such matchers.

**Repaired**: two releases. This one refuses on save what the release before cannot load, or reads as something else (mutants 572 to 574).

**m1 (minor) `.` takes a newline; Alertmanager's does not.** [run for viz, read for the others]
Prometheus compiles `^(?s:…)$` (v0.308.0, `model/labels/regexp.go:70`), Alertmanager `^(?:…)$` (v0.28.1, `pkg/labels/matcher.go:69`). viz does as Prometheus, and as main did. That is a good choice, but the head of `contracts/regex.ts` says both do it so, and neither README, D142 nor the documentation names the difference. Repair: one sentence in each of the comment, `ruler/README.md` and the page on monitors.

**Repaired.**

**m2 (minor) A matcher that took too long gets advice for a mistake in writing.** [run]
`problems` says "the regex took too long on the labels of the alerts. The matcher holds for nothing", and `fix` says "Write a regular expression as Prometheus takes it (RE2)". It is one already. Say what follows (which receiver is not told, who is instead) and what helps (begin with fixed letters, no `.*` in front, one route with `a|b|c`).
The description of a silence's `problem` in `/openapi.json` names only refused expressions, not ones that took too long.

**Repaired**: nothing takes too long any more, and a label that is not asked about has words of its own.

**m3 (minor) Nobody is told that a matcher stopped working.** [read]
`problems` is in the API only; the app does not show it and no message says so. For a route that decides who is woken, that is thin. At least the app's page of receivers should show it in the same release.

*Half done*: a monitor's page says when a route was left out for it. That a stored matcher cannot be read is in the API only; the app has no page for the notification settings yet.

**m4 (minor) mcp: an expression over 4,000 states counts as one that does not take the empty text.** [run]
`a|` 8,000 times takes the empty text in Go; mcp says it does not, so the check passes and the query service decides. That errs on the harmless side and the comment says so. Look-around is now "not empty" too, where main said "empty". A refused expression gets no message from mcp's check; `mcp/README.md` says "Regexes are not validated", which is true. 16 KiB take under 0.1 s. Left as it is.

**n1 (nit) `\x{d800}` is read as U+FFFD.** [run] It then matches U+FFFD and half a pair; in Go it matches nothing. So `[ﬅ-\x{d800}]` is a range here and refused in Go. Nobody writes this. Name it in `contracts/README.md` beside the other differences. (It is named there.)

**n2 (nit)** Reading `[` with thousands of `[:alpha:]` looks for the end from the first character each time: 140 ms at 32 KiB. [run] **Repaired.**

## What held
- **Against Go 1.27.5, my own generator** [run]: 500,000 expressions in five seeds, 2.5 million texts, 0.42 million matches, 217,000 expressions both refuse. It has groups with flags, folding outside ASCII, empty parts, all kinds of counts, assertions inside, classes with negated names, `\Q…\E`, octal and hex, newlines, half pairs and characters beyond the BMP. Every difference has `\x{d800}` in it (n1). 182 more are over 4,000 states, as said.
- **Reading and compiling** [run]: 24 shapes at the limit of length (deep groups, nested counts, long alternations, many ranges and names, open brackets). None throws anything but `RegexError`; none takes over 25 ms but n2.
- **Time for each step** [run]: no kind is over five times the median. Text that is all half pairs, pairs, word boundaries or 45 scripts in a class is near it or below.
- **Ordinary use** [run]: one route for 60 services and 5,000 alerts: 21 ms. 200 routes that begin with the service's name and 5,000 alerts: 0.16 s, none set aside.
- **Two releases** [run]: each of 15 kinds that main took and this one refuses is named and takes nothing else with it. `\pL`, `[[:digit:]]`, `\Q…\E`, `\x{61}` now mean what they say, so routes that took nothing before can begin to take alerts. `\a` no longer means the letter a. The PR text says most of it.

## Mutants [run]
Ten, on a copy, against `regex.test.ts` and `matchers.test.ts`; both pass unchanged (7 and 14).

| | Change | Caught by |
|---|---|---|
| R1 | a step over a set is not paid | both |
| R2 | an expression at the end of its share is not stopped at once | **survives**; a match that needs more is still stopped, so little changes (gone with the first form) |
| R3 | what an expression spent is not counted to it | matchers: "a tick has a bound" |
| R4 | a match need not reach the end of the text | both |
| R5 | a class does not negate outside ASCII | regex: "reads and refuses the expressions Go does" |
| R6 | no folding outside ASCII | the same |
| R7 | `!~` without an answer holds | matchers, two tests |
| R8 | names in a class are not paid outside ASCII | **survives** (now 523) |
| R9 | `$` under `(?m)` holds only at the end of the text | **survives**: the table has no such text. `(?m)a$.b` on "a", newline, "b" settles it (now 510) |
| R10 | two sets with the same number count as one | **survives**; a pair of sets with one number is needed (now 513) |

## Not checked
- On Cloudflare: nothing. Whether an object over its memory comes back and fails again is not known.
- Unicode tables of workerd against Go's: the comparison ran in Node 22.
- Inhibitions and silences at the bound through the real notifier; routes only.
- The whole suites of `ruler` and `mcp`; only the two named files.

# Second look

Head c110c030, the second form.

## Verdict: reject in this form
Time is bounded now, and the repairs of the first round are good. But the new answer to "no answer" makes alerts times routes, and nothing bounds that product. In that state the notifier runs out of memory or sends tens of thousands of messages.

## What became of each finding
| | Now | How I know |
|---|---|---|
| B1 cost not counted | **repaired** | my inputs again: 0.1 to 0.9 s for a tick, under 0.9 s for a save of 4 MB, kept memory 7 to 25 MB [run, Node] |
| B2 a stored route without an answer | **repaired** | `=~` and `!~` in five places: the route's own receiver is told each time, the one above it or the next one as well [run] |
| B3 ordinary expressions set aside | **half repaired** | my old cases pass. New limits below (R2-M1); and what follows is now too much instead of too little (R2-B1) |
| M1 an end that is never told | **repaired** | with the other route, or its own, set aside, also over an eviction: who read "firing" reads "resolved", and nobody reads a false end [run, notifier] |
| M2 rollback | **repaired** | 100,000 expressions of mine: 47,319 can be saved, main reads every one, in a config and in a silence; the two ways agree on each. There are three places that write a silence: a new one (checked), its end (same matchers) and an acknowledgement (no expressions) [run, read] |
| m1 `.` and a newline | repaired in code, README and D142 | [read] |
| m2 advice | repaired | [read] |
| m3 the app shows nothing | open, and said so | weighs more now, see R2-B1 |
| m4 mcp | as it was, harmless | |
| n1 `\x{d800}` | the same difference | 300,000 expressions against Go: three differences, all of this kind |
| n2 | repaired | [read] |

## New findings

**R2-B1 (blocker) When expressions are set aside, every alert gets a group for every route.** [run, notifier]
200 routes, `group_by: [alertname, pod]`, all expressions set aside (by hand, to measure only what follows):

| Alerts | Groups, and rows written | Store | The request | Messages |
|---|---|---|---|---|
| 250 | 50,451 | 27 MB | 1.2 s | **50,201**, to all 61 receivers |
| 500 | 100,701 | 53 MB | 2.3 s | not waited for |
| 1,000 | 201,201 | 103 MB | 4.9 s | not waited for |

The limit of 5,000 alerts and 256 routes allows 1.28 million. With longer labels the process ran out of memory at 2,000 alerts.
The groups are stored, and so is what was set aside, so a load makes the same state again. Saving the config is the only way out, and it needs a load first. An object with 128 MB may not get that far; then nobody is told of anything [modelled from the sizes, not run on Cloudflare].
Cause: `keepAsides` and `joinGroups` in `ruler/src/notifier.ts`; an expression that took too long loses its answer for all alerts, not for the values that were dear.

**Repaired** in the third form: a route that was not asked is not taken, unless nobody would be told; then it is one route for an alert (mutants 537, 540 to 543).

**R2-M1 (major) Ordinary names beyond Latin, Greek, Cyrillic, Hebrew and Arabic use up the bound early.** [run, Node]
200 routes `.*<service>[-.].*`, one pass over the alerts. Values with 50 Chinese letters: set aside at alert 2,597 when 300 different letters occur, at 547 with 600, at 192 with 2,000. Latin text of 430 characters: at alert 4,190.
Cause: each expression learns each letter by itself, and when all keep more than 6 MB together all forget everything (`Matching.keep`) and learn it again.
Repair: one table of letters for all expressions, or forget the oldest only.

**Repaired** in the third form: a table is whole when it is made, and nothing is learnt or forgotten.

**R2-m1 (minor) After the same config is saved again, who was told only because of a missing answer never reads the end.** [run, notifier]
The other team read "firing" twice. Somebody saves the config again, as advised, and the alert ends: that team hears nothing. Taking a route out of a config does the same, also on main. Here nobody took anything out.

**Repaired** in the third form, as the two below.

**R2-m2 (minor) "Until the config is saved again" is not so for a silence.** [read]
An expression that only silences use stays set aside until no silence has it. A new silence with the same expression is set aside from the start. README and D142 say otherwise.

**R2-m3 (minor) After a rollback some expressions that were saved mean something else.** [run]
`\pL` and `[[:alpha:]]` can be saved; main loads them and matches other letters. D142 says so, the PR text says only that main loads them. A route that relies on one does not reach its receiver during a rollback. Refuse them too until the next release, or say it in the PR text.

**Repaired**: they are refused until the next release.

**R2-n1 (nit)** For `(?-s:.)` the advice is "Write the expression without it. `.` takes every character, a newline too". That is what the person did not want; `[^\n]` is the answer. **Repaired.**

## The questions of the order
- **Is the bound one?** For time, yes. The worst tick I found takes 1.6 s of processor time, with config and silences at their weight and steps up to 95 million. That is fine for 30 s. It is paid once for each config: the next pass over the same values takes 2 to 50 ms, and after an eviction nothing that is set aside is asked again. Saving the same config tries again and may cost it again; I think that is right. Just below the bound a tick can cost up to 0.7 s each time the values are new.
- **The key `aside`**: at most about 3,900 entries, 75 KB. It is written only when the set changes and removed when it is empty. [read]
- **What is remembered is not charged.** 1,000 silences with 32 matchers each and 5,000 alerts take 5 s in one go, with a cost of almost nothing counted. main takes about 3.7 s for the same, at every tick; here it is once after a change of the silences or a load. Better than before, and not under the bound. [run, Node]
- **`keepSecrets`**: repaired. There is a second place like it, older than this change and not on the way of a save: P7 below.

## The cure that was proposed (a share for each alert, one group for each route)

(The third form was built in its place, after the reviewer had checked its design. Points 1 to 3 led to it: nothing that was done, kept or sent by others decides an answer.)

It is the right direction: nobody's data takes an answer from other alerts, and the product of groups goes away. It holds only if these are settled too.
1. **The share must not count what was done.** One ordinary alert at 200 routes costs 5,600 steps when its kind has been seen, 426,000 as the first after a load, and 381,000 just after text that pushed out what is kept [run]. A share of the bound by 5,000 alerts is 10,000. So the same alert would have an answer or none depending on the order and on evictions. Count a cost that depends on text and expressions alone, for example length times states, or charge learning to all.
2. **The share must not depend on how many alerts there are.** Otherwise an alert loses its answer because others came. Use a fixed limit for each alert, and store on the alert's row that it has none, until the config is saved.
3. **Members still differ by route**, since plain matchers and answers that were given before the share ran out still decide. One shared list is then wrong for some routes. Simplest: an alert without answers has none from any expression, and only its plain matchers decide. Then keep one bit for each alert and route: 160 KB at the most.
4. **The product comes back in five places**: the members of the groups (256 sets of 5,000 are 43 MB [run]); `body.log[…].firing`, a list of fingerprints for each destination of each group, 95 KB each, up to 16 for a route; `about.lists` in the outbox; the body of each message, up to 1 MB for each route, and `outboxRows()` reads what waits at every pass; and the monitor's history, one entry for each route. Store a number for the state of the shared list instead of the list, and let such a message name at most some 20 alerts and the count.
5. **Each change of the list is news** to every route, so "one message in its repeat interval" holds only if a new member alone does not send. Otherwise it is one in each group interval, to everybody.
6. **The end**: such an alert leaves its group only when it ends. If a saved config gives it an answer, tell the group's receivers that it is no longer theirs (R2-m1).
The preview and `viz_receiver` are no product: a named receiver holds for certain and ends the search. The text of a route is made once. A load still asks each alert about each route, one look each, which is fine.
Test for it: the limits of alerts and routes, all without an answer, then a load, a tick and an end, with the count of rows, messages and bytes.

## Mutants [run]
Twelve, on a copy, against `regex.test.ts` and `matchers.test.ts`; S4 to S7 and S11 also against the tests of the notifier, the acknowledgements and the monitors. All pass unchanged (106). **8 caught, 4 survive.**

| | Change | |
|---|---|---|
| S1 | a source that may hold both sides of a rule inhibits one that does | caught |
| S2 | a target whose source side nobody knows is inhibited by any source | **survives** (now 548) |
| S3 | the other silences take no room from a new one | caught |
| S4 | an ended silence still mutes | caught |
| S5 | a silence made from an alert is not seen at once | caught |
| S6 | what was set aside while the next tick was asked for waits for that tick | **survives** (gone with that form, as S9 and S12) |
| S7 | a route nobody knows of ends the search of `mayTakeOthers` | caught |
| S8 | looks that are known already are not counted | caught |
| S9 | when the table of sets gets wider, the looks of other sets are read | **survives**: whether a text has an answer then depends on what is kept |
| S10 | the same states in another order are another set | caught |
| S11 | an undone silence still mutes | caught |
| S12 | an expression on the label `l` that is set aside is not stored | **survives**; it is aimed at one label only, so this is a weak sign |

## Not checked
- On Cloudflare: nothing. That an object does not come up again is modelled from sizes.
- The state after the out-of-memory stop: the test process was gone.
- The ticks for 500 and 1,000 alerts.
- The whole suites; only the files named above.

# Third look

Tree `aab07b32`, the third form, main `d3095044`. Marks: [run] I ran it here; [read] from the code only; [model] calculated. Times are of a busy machine. Nothing was run on Cloudflare.

**Verdict: approve with changes.** No blocker, no major. The five changes below can be checked without me.

## Earlier findings
| | Now | How I know |
|---|---|---|
| R2-B1 | repaired | 200 plain and 50 long alerts, 200 routes: 250 groups and 250 messages, where the same kind of input gave 50,451 and 50,201. The long ones went to the root only [run, notifier] |
| R2-M1 | repaired | 200 expressions with Chinese names: all have tables, 700 KB, count 200 a byte, no note needed [run] |
| R2-m1 | repaired for what it was about | The same config saved again sends nothing, and no answer changes by it [run]. An upgrade has a like case: R3-m2 |
| R2-m2 | repaired | Nothing is set aside any more; a silence that goes leaves no trace, lived-in against fresh [run] |
| R2-m3 | repaired | Refused until the next release [run] |
| R2-n1 | repaired | The advice is `[^\n]` [run] |
| P6, P7 | repaired | "Told after the release" below |
| D1, D2, D6 (from the check of the design) | repaired | States count; one closure a set; order by time, then id, ended ones last [run through the comparison below] |
| D3 | repaired | 52,970 random trees with a long label: whenever somebody would hear if everything were asked, somebody hears; never more than one route added, and only when nobody else has an address [run] |
| D4 | measured | My numbers are higher than the author's: see "The bound" |
| D5 | repaired | The next tick asks nothing again [run] |

## New findings
**R3-m1 (minor) "Routes by x were not looked at" is also said when that label did not matter.** [run]
`Answers.notAsked` in `ruler/src/amconfig.ts` gives every label over the allowance. It names one for an alert whose monitor names its receiver, for one that a plain route takes first, and when only an inhibition asks about the label. In all three the alert went where it should. The page then warns of nothing. `tight()` says "no route is taken by it" for a label that only inhibitions ask about.

**Repaired** (mutants 583 to 585).

**R3-m2 (minor, once at the upgrade) Who was told of an alert before the upgrade does not read its end when this release no longer asks about its label.** [run, both releases on one storage]
120 expressions on a label with 903 bytes. The team reads "firing" under main. After the upgrade the root reads "firing" and later the end; the team reads nothing more, and its group's row stays until a config is saved. An alert that ended during the change is told to nobody as over. Saving another config does the same on main; here nobody saved one. It needs a value times expressions over 50,000 bytes at the moment of the upgrade.

Said in `ruler/README.md` ("Risks") and in the changelog of the documentation.

**R3-m3 (minor) After a rollback, a route that cannot be read tells again, and some ends are missing.** [run, both releases on one storage]
Main does not know the joined group. It tells the receiver once more of each alert that fires, one message each. An alert that ended around the rollback is never told as over, and the root, which this release told too, reads no end at all. Forward again, the alerts are joined again and nothing is lost that was not lost before. Upgrade without a rollback is right: one message for the joined group, all ends told. README says of a rollback only that everything loads.

Said in `ruler/README.md` ("Risks").

**R3-m4 (minor) A table that did not fit is made again at every `use()`.** [run, Node]
With 60 silences whose tables are large, every save of a silence takes 1.4 to 1.7 s, also of `a|b`; without them 1 to 17 ms. It is paid twice, in `roomWith` and in `use`, and also when a silence ends. It does not grow past that: the 50,000,000 steps hold.

**Repaired** (mutants 586 and 587).

**R3-m5 (minor) Reading the silences costs the same again each time when many alerts have no room.** [run, Node]
5,000 alerts, 1,000 silences with 31 plain matchers that hold and one expression without room: 13 s the first time, then 5.9 to 7.1 s for every GET. When all fit, 1 to 3 ms.

**Repaired** (mutant 588): 0.1 s from the second time on.

**R3-n1 (nit) "Reads them alike, but for `\s`" is not all.** [run, 57,227 expressions that this release saves]
Main loads every one. It also reads three more things otherwise: a character outside the Basic Multilingual Plane is two for `.` and in `[…]`; `k{01}` repeats there and is text here; a few classes such as `[\w--x]`.

Said in `ruler/README.md` ("Risks").

## The changes

All five are made.

1. **`Answers.notAsked`, `ruler/src/amconfig.ts`**: give a label only when, on the way through the routes, a matcher on it came out `unasked` and decided that its route was not taken. Empty for the three cases of R3-m1; unchanged for a route that was left out. In `tight()`, say "no route is taken by it" only when a route asks about the label. Test the three cases.
2. **`Patterns.make`, `ruler/src/matching.ts`**: keep the bytes of a table that did not fit beside its looks, and make it again only when it would fit now. Who gets a table must not change. Check: a second `use()` with the same silences makes no table.
3. **`Silencing.problems`, `ruler/src/silencing.ts`**: keep with the answers of an alert which silences it missed, for as long as the order is the same. Check: a second read with nothing changed goes over no matcher.
4. **Tests** for what survived below: T1, T4, T5, T6 and T13. For T1: nine silences with nine Unicode categories, delete the first, and the ninth must mute an alert that was known before.
5. **Words.** README "Risks" and the PR text: R3-m2, R3-m3, and R3-n1 in place of "but for `\s`". The changelog page: one sentence for R3-m2. README's times: the numbers below beside "5.0 s together at the most".

## Questions
**2. Does an answer depend on what was before?** No. 82 random lives of 60 steps (saves, ends, deletions, 1,100 silences at once so that numbers begin anew, alerts made anew, equal times): after each step the lived-in object and a fresh one had the same silences and the same `problem` in all of about 14,000 comparisons [run]. That program does not reach T1; a direct case does, and the source is right there. Routes are made from the labels and the config alone [read]; I compared them with the full answers in D3.

**3. The bound.**
- Mine, everything at once (22 large tables for routes and for silences, 5,000 alerts that use up both allowances, 1,000 silences with 31 plain matchers that hold): load and first answers **11.9 to 16.0 s** of processor time in Node; through the notifier in workerd with 4,750 alerts **2.5 s for the load and 9.5 s** for the first read of the silences. The author's 5.0 s is without the plain matchers. It is under 30 s.
- The next tick: 0.02 s in Node, 0.1 to 0.3 s through the notifier.
- Making the tables: 0.6 to 2.1 s for a config; at most about 50 ns a step for a large table. `pack` hides no loop.
- (a) 6.9 to 7.2 s once. This branch is the better one here ("Told after the release").
- (b) R3-m5. (c) R3-m4. 1,000 saves of ordinary silences: 1.1 to 1.8 s together.
- One silence more is asked about alone, unless an alert has nearly used up its allowance: then all are asked again, 9 s at this worst. The reason is that `ask` does not know which expressions are paid already. It is right, only dear; a later improvement.
- (d) 200 groups with 5,000 members: 33 MB, and 40 MB for what each has told [run, Node]. Main with `continue: true` and one group for each route holds the same; with a group for each alert it would hold several times that [model].
- (e) `listAlerts` over 32 MiB fails on both with the platform's error, and the object goes on. **Nobody calls `listAlerts`** outside the tests, so no person sees it.

**4. Nobody, the wrong ones, missing ends.** Never nobody (D3). The receiver without an address is passed over. Joined groups: all ends are told, nobody hears twice but by the group's next message, which lists all its alerts as always. R3-m2 and R3-m3 are what is left. What the monitor says: R3-m1.

**5. Two releases.** 57,227 saved expressions all load on main; 16,345 that main accepts all load here, 2,336 of them as unreadable, and none of those told fewer than main. 150,000 expressions of my own against Go: no difference but for `\x{d800}`, known before.

**6. Mutants**, on a copy, against the matchers, notifier, regex, acknowledgement and exactly-once tests (106 pass unchanged). 13, **7 caught, 6 survive.**

| | Change | |
|---|---|---|
| T1 | how a silence is matched changes, and old answers stay | **survives**; a silence then does not mute (now 578) |
| T2 | a silence that is gone still holds | caught |
| T3 | numbers begin anew, old answers stay | caught |
| T4 | joined groups: what may have been heard is lost | **survives** (now 579) |
| T5 | joined groups: messages are counted from 0 | **survives** (now 580) |
| T6 | joined groups: the last anchor, not the first | **survives** (now 581) |
| T7 | an undone silence still mutes | caught |
| T8 | a silence made from an alert is not seen | caught |
| T9 | the alarm does not see that a silence has ended | **survives**; only the room for others comes later, at the next request (left) |
| T10 | what an alert has spent is forgotten | caught |
| T11 | the monitor asks about its own labels, not its alerts' | caught |
| T12 | half a pair without a table | caught |
| T13 | joined groups: the time of the last message is lost | **survives** (now 582) |

**7. Words.** Nothing in the text tells how to hurt an older viz. Two places lean that way. (Changed before the merge.)

## Not checked
The whole suites; anything on Cloudflare; memory at the limits in workerd; the sentence on the monitor's page (judged by somebody else).

# Told after the release

Written down apart while an earlier release was in use. #77 has been in production since 21:33 UTC on 1 January 2027.

**What `main` did before.** The notifier matched with JavaScript's own regular expressions, which go back and try again: an expression such as `(a+)+$` on forty letters that end wrongly takes longer
than a Worker may. It did so again at every tick. Whoever could save the notification settings or a silence of a tenant could stop that tenant's own notifications in this way, and make the
account pay for the time. `mcp/src/promql.ts` asked the same engine whether an agent's expression takes the empty text. **Repaired**: both ask `contracts/regex.ts`.

**At its limits it was slow without any such expression** [run, workerd, a busy machine]: with 4,750 alerts and 1,000 silences of 31 plain matchers that hold, each tick took 38 to 42 s and
a save of one silence 15 s. Now a tick takes 0.1 to 0.3 s.

**P1 to P3, the first form: work that was not counted.** One counted step could make a table of 128 answers (`(?i)` and many letters: 3.2 s and 255 MB); everything in a config was read before it was refused for its size
(4 MB of `.{999}…`: 16 s); and steps were up to five times as dear as the usual one. This form was never released. **Repaired** in the second; the builder then read the module line by line for
places where one step hides more work, and let a program look for the dearest input.

**P4 and P6, the first and the second form: somebody who may only send data.** A tick's bound was spent by the values of labels, so a few alerts with long or unusual values could take the answers of
everybody's expressions away: in the first form alerts then went to the wrong receiver, in the second to all of them (300 alerts at 200 routes: 80,400 groups; with 2,000 alerts the process ran out of memory). Neither
was released. **Repaired** in the third form: what one alert is asked has no effect on another.

**P7, older than this change.** `group_by` and an inhibition's `equal` had no limit: 200,000 names fitted a config, and each alert then cost 8 ms for its groups and 24 ms for a rule, at every tick. **Repaired**: only names
that the alert has are looked at (mutants 551 to 553); 200,000 names and 100 alerts take under 1 ms.

**A receiver with very many destinations, older than this change too.** Each was compared with each other for its secrets before their number was checked: 8,000 took 9.6 s. **Repaired**: more than 16 are refused first (mutant 577).
