# Review 2: who is told, and what a read shows (D112)

By somebody who had written neither the change nor the first review (`d112-notifications.md`), 31 December 2026: first for `afa3bb0f`, then a look at the repairs, for `938c81ac`.
The later part stands first. The text is the reviewer's, but for the next section and for what is left out: details of points that concern more than this change. Test files with `zy-` or `zz-` in their
name were the reviewer's own and are not in the repository.

## What became of the findings of the second look

| Finding | |
|---|---|
| R2-9 | Repaired as proposed: a message that tells of an end is sent again after 4 h at the latest (`Notifier.takenUpAt`). Test in `ruler/test/destinations.test.ts`, mutants 382 and 399 |
| R2-12 | Repaired as proposed (`Notifier.owed`). Test in the same file, mutant 400 |
| The two tests asked for | Added: stored annotations are bounded when they are read (mutant 401), and a message with several ends goes when one of the alerts fires again (mutant 402) |
| R2-10, R2-11, and the ends of other alerts in a message that is withdrawn | **Open.** Stated in D112 and in `ruler/README.md` ("Not covered"), and on the page for users: routes and `group_by` are best changed while the receivers answer. The proposed repair of R2-10 changes what every notification after a change of the settings is decided from, so it wants a change and a review of its own |
| `accepted` and `deliver` without the check of memory | The README says now that a test holds it for a failed try only |
| The other three survivors | Left: no difference was found that a test could show |

# Second look (`938c81ac`)

About half an hour, on copies, in local workerd on a fake clock. "[run]" was run, "[read]" is from the code alone.

## Verdict: approve with changes

Every finding is repaired for the case it described. The rest of R2-1 (R2-9) is one line and should be fixed before the merge, because a common `repeat_interval` of 24 h or more loses an end and the users' page promises otherwise.
R2-10 to R2-12 can be fixed with it or recorded under "Not covered". No firing alert was left untold in 1,020 random histories, except those that somebody had acknowledged.
The ruler's whole suite passes on the copy: 628 of 628 [run].

## The findings of `afa3bb0f`, and what became of them

| Finding | Now | How I know |
|---|---|---|
| R2-1 a redirect ends all repeats | repaired; one remainder, R2-9 | [run] 302 for 2 min, then 200: told at 5 min, 4 h and 7 days for a `repeat_interval` of that length, and repeated after that. Also after an eviction, and at the next tick once a silence is over. Acknowledged: no copy; given back 10 h later: told at once; over while acknowledged: the end is told |
| R2-2 control and the rule for addresses | repaired | [run] `control/test/service.test.ts` 9 of 9; [read] every refusal names the field, what is wrong and what to do |
| R2-3 two storage errors with two requests out | repaired | [run] the second answered 404, 500 with `max_attempts: 1`, 302 and 200: both addresses are told in every case |
| R2-4 an old "resolved" after the new "firing" | repaired | [run] the reproduction hears only `firing` |
| R2-5 an end between two ticks when `group_by` changes | repaired for the order "end, then change" | [run] told at the change. The other order: R2-10; a last message that does not get through: R2-11 |
| R2-6 texts | repaired | [read] |
| R2-7 alerts that differ only in what is cut off | documented on the users' page | [read] |
| R2-8 promises without a test | repaired | [read] tests and mutants 390, 391, 397, 398 are there; the author's mutants were not run again |
| Two points that are not in this file | both closed | [run] |

## What was asked

- **Is a fixed 4 h, for a day, right for a message that only tells ends?** Yes. A receiver that does its work and then redirects gets at most seven copies of an end, all under one `Idempotency-Key` [run], and one that did not take it hears it the same day.
  The rule must also hold for an end that shares its message with a firing alert: R2-9.
- **Does control's refusal say what to correct?** Yes, also to somebody who only wanted to change the e-mail address: the field is `webhookUrl`, and the text says, for example, that it must not hold a user name or a password, and "Take them out. Or send null for none."
- **May the declared item stay open** (ends of other alerts go when a waiting end is withdrawn)? Yes, for this merge. [run] X and Y end while the receiver is away, `group_by` changes, X fires again: Y's end is never told. It takes a receiver that is away, a
  change of settings and an alert that returns, and it errs towards "still firing". It has the same cause as R2-10 and would go with it.
- **The leftovers of the random histories** [run], again 1,020, six sets, with more redirects than before and 30 quiet hours at the end:

| Report | Histories or alerts | What it is |
|---|---|---|
| a firing alert not heard of | 10 | all ten were acknowledged while a redirected message waited: by design, told when given back |
| an end not told | 45 histories | R2-9 in most. With the one-line fix below in a copy, 20 are left |
| of those 20 | | ends of alerts silenced before the end got through, as in Alertmanager; R2-10; R2-11; one is R2-12 |
| told of an end without having heard the beginning; told again what it knew | the rest | surplus messages, no loss. The repeats after 24 h are in my model's count only because the runs are longer now. Not read one by one |

## New

**R2-9 (minor, but fix before the merge). An end that shares its message with a firing alert waits `repeat_interval` after a redirect, and with 24 h or more it is lost.** [run] X and Y fire, both told. X ends, and that message (`+Y -X`) meets a single 302; the receiver answers 200 from then on:

| `repeat_interval` | X's end is told |
|---|---|
| 4 h | after 4 h |
| 23 h | after 23 h |
| 25 h, 7 days | never: the next message is `+Y` alone |

`takenUpAt` asks only whether something fires, and the end is kept for `END_KEPT_MS`, a day. `docs/pages/50-dashboards-and-monitors.md` says "the end of an alert after four hours, for a day", and D112 (5) promises the end to whoever heard the beginning.
*Fix, tried in a copy:* where the message lists an end, wait `min(repeat_interval, END_AGAIN_MS)`. Told after 4 h in all four cases; no history without settings changes and silences then loses an end, but for R2-12.

**R2-10 (minor; the same on `1a09d992`). An end is lost when `group_by` changes first and the alert ends before the new group has been heard.** [run] X was told. The receiver is away; `group_by` changes; X ends; the receiver comes back: it is told nothing in 30 h (without
the change it hears `-X`). With a receiver that is up the window is only until the next alarm. `lastWords` speaks of what is over at the change; X still fires then, and the new group does not know that this address was told of it. By the traces, changing routes away and back can do the same.
*Fix, not tried:* give the new groups what their addresses were told, as `maybe.firing`, which `settle` already does for other changes. That would cover the declared item too.

**R2-11 (minor). The last message of a group that goes is not kept as other ends are.** [run] It meets one 302: never sent again until the settings change. Its receiver is away for ten minutes: given up after `max_attempts`, here after 105 s. The limit was there so that an
outdated end could not arrive late; `takeBackEnds` now sees to that. *Fix, not tried:* keep such a message for `END_KEPT_MS` with the usual pauses, or say in the README that it is tried `max_attempts` times, and once after a redirect.

**R2-12 (minor, very rare). An end that arrives in the very millisecond of a group's tick, after that tick was decided, can be lost if the message then waits for its receiver.** [run; one millisecond later it is told] `forget` drops the alert, because `undecided` passes over a tick that is decided
already and `owed` does not count what the waiting message says fires. The message is then delivered, and nobody corrects it. *Fix, tried in a copy:* add `o.about.lists.firing` to `owed`; the end is told.

## Mutants of my own

Twelve in the new code, after the unmutated tests had passed (195 in eight files). Killed, five: a parked message counted from its creation; `nextAttemptAt` of a parked one left out; an acknowledgement also holds back an end; an alert inhibits itself; only the first rule of a target counts.
Survived, seven:

| Mutant | |
|---|---|
| `load()` bounds the labels but not the annotations | wants a test |
| `takeBackEnds` withdraws a message only if all its ended alerts fire again | wants a test: the message with one of two would tell a firing alert's end, which is R2-4 |
| `accepted`, or `deliver`, without `if (!this.loaded) this.load()` (two mutants) | my own test with two storage errors saw no difference either. The README's "every answer is recorded only after memory was loaded again" is held by a test for `missed` alone |
| the last words ignore who is muted | no difference in my test with a silenced alert |
| the last words also carry out "nothing to say"; a message taken up again keeps its `parked` mark | probably without effect [read] |

## Not checked

Cloudflare itself, `tsc`, the author's mutants, control's other suites, rollback from `938c81ac` to an older release, and the fixes for R2-10 and R2-11. Times are single runs on a shared machine.

---

# The review of `afa3bb0f`

Against `1a09d992`. Line numbers are those of `afa3bb0f`. "[run]" was run in local workerd on a fake clock; "[read]" is from the code alone.

## Verdict: approve with changes

The first review's blockers and majors are repaired; I ran each of them again. Nothing I found loses an alert in the ordinary cases (a receiver that is down, slow, or refuses).
Fix R2-1 and settle R2-2 before merging. The rest can be fixed with them or recorded.

## The findings of the first review

| Finding | Now | How I know |
|---|---|---|
| RUL-1 a changed receiver is told nothing for 4 h | repaired | [run] renamed, replaced, other route, other `group_by`: 0 s; removed and put back, added beside: 30 s, the time of the change |
| RUL-5 (blocker) repaired settings do not reach what waits | repaired | [run] format, address and format, channel, `max_alerts`: told at the moment of the save, all four |
| RUL-2, 4, 6, 7, 10, 13, 16, 17 and 20 (not in these files) | repaired; RUL-17 with a cost, R2-1 | [run], RUL-6 and RUL-10 [read] |
| RUL-12 and RUL-19 (not in these files) | reduced; RUL-19 closed since, see the second look | [run] |
| RUL-3 documentation check | repaired | [run] `npm run check` in `docs/`: green |
| RUL-8 texts | repaired but for the ones in R2-6 | [read] |
| RUL-11 a message that is answered 500 delays others | repaired | [run] after 10 min, 3 h, 12 h and 4 days: 0 s late |
| RUL-14 memory after two storage errors | repaired for one request at a time | [run] nobody missed in 27 positions; with two requests out see R2-3 |
| RUL-15 no next alarm after three errors | repaired | [run] three errors, and errors without end, from each of 27 statements: an alarm is always set, everybody is told |
| RUL-18 | documented; better than that | [run] the reproduction no longer shows a second message |

## New findings

### Major

**R2-1. A receiver that answers with a redirect once is not told of an alert for as long as it fires, also not after `repeat_interval`.** [run, `zy-mine.test.ts`, Z3]
A receiver answers 302 for the first two minutes (a maintenance page, a sign-in page in front of it) and 200 from then on. One alert fires for 48 hours:

| | Requests |
|---|---|
| this branch | one, at 0 s; nobody is told in 48 h |
| `1a09d992`, same test | tries for 94 s, then told at 4 h and every 4 h |
| this branch, told at 0 s, the first repeat meets a single 302 | none after 4 h: all later repeats are gone too |

The end of an alert is lost in the same way: the receiver goes on believing that it fires. Of 1,020 random histories with 302 among the
answers, 60 ended with a firing alert that a receiver had not heard of, though it had answered 200 for 25 minutes; of 1,020 without it, one did (R2-4).
*Should:* D112: "tried for as long as it is true"; and `repeat_interval`, as in Alertmanager, says that an alert that goes on is said again. D112 and the README's risks do say "not until the settings change", so this is a decision, but neither
says that repeats end, and it is a step back from what runs today.
*Cause:* `decideFor` returns nothing for a `parked` row with the same alerts (`notifier.ts:921`), and `rearm` arms no repeat while something is open (`:1444`).
*Fix:* a parked notification is taken up again once `repeat_interval` has passed since `about.triedAt`. That is six copies a day at the default. The same for an end, until `END_KEPT_MS`.

**R2-2. D112 says that control applies the rule for addresses; on this branch it does not.** [read] D112: "The ruler applies it to every receiver of a notifier config, control to the default destination", and "refused when it is saved".
`control/src/ops-settings.ts:331` has a check of its own that is not the same. So the default destination can be saved with an address that this ruler then never sends to:
the save says 200, and only a monitor's history says why nobody is told. *Fix:* call `webhookUrlProblem` there (a few lines and a test), in this change or in one that is
merged first. If it comes later, D112 and `contracts/webhook.ts` have to say so.

### Minor

**R2-3. Two storage errors in one lane, and what another lane is waiting for can be lost.** [run, Z2] Two addresses, both requests out. Recording the answer of the first fails, and so does the `load()` after it. The second is then answered 404 (or
500, with `max_attempts: 1`): `missed` finds no group in the empty memory, takes the row for one that belongs to nobody and deletes it (`notifier.ts:1336` to `:1346`), while the stored group says that it was told. Nobody asks that receiver
again in the 3 h of the run; by the code, not before the repeat. Sending side by side is what made this possible. *Fix:* `accepted` and `missed` begin with `if (!this.loaded) this.load()`, as every RPC does, and `deliver` too.

**R2-4. After a change of `group_by`, an old "resolved" can arrive after the new "firing".** [run, `zy-order.test.ts`] An alert ends while its receiver is away, so its end waits. `group_by` is changed, and the alert fires again a second later.
When the receiver is back it hears, in this order: `firing`, `resolved`. The alert fires on, and the receiver believes the opposite until the repeat, 4 h later. The window is as long as the old row is kept, `max_attempts` tries. *Cause:* `settle` keeps a
notification that only tells an end although its group is gone (`:755`), nothing withdraws it when the alert fires again, and `drain` sends the least tried first (`:1217`). *Fix:* when an alert begins again, withdraw rows without a group that tell its
end; or send to one address in the order of `id`.

**R2-5. An end that falls between two ticks is told to nobody when `group_by` changes before the next tick.** [run, `zy-regroup.test.ts`, Z6; the same on `1a09d992`] Told at 0 s, over at 40 s, `group_by` changed at 45 s: nothing in 30 h. `adopt` deletes the group with its log, and
`groupFiring` takes only alerts that fire. D112, "An end goes to whoever was told of the beginning", promises more. *Fix:* let the groups decide once before they go, or add it to "Not covered".

**R2-6. Texts that are not true.**
- README, part 20, and `contracts/rules.ts` (`WebhookPayload`): a shortened label "ends in how much of it is there, … (900 of 8000 characters)". It ends in `…`; the numbers are in `viz_truncated` [run]. Only lines and titles for Slack are as described.
- D112, "Where a webhook may point", *Why*: "up to `max_attempts` requests for each notification". The second half of D112 replaced that. The comment on `MAX_DESTINATIONS` (`amconfig.ts:171`) says it too.
- README, part 19: a row the earlier release had given up on "is tried again if its alert still fires". True, but only once something wakes the object: the upgrade itself sets no alarm. The dead-man's switch does it soon; a tenant that turned it off waits for the
  next change or repeat [run, in histories that change the release].

**R2-7. Two alerts that differ only in what is cut off cannot be told apart by a person.** [run, Z4] They stay two alerts, and both are in the message. But their labels read the same, `group_by: ['...']` puts them in one group, and a silence made from one of them silences both, although
`silenceAlerts` says "exactly these alerts". The README says that silences see the shortened values; the page for users does not. *Fix:* say it there, or let such a silence name the fingerprint.

**R2-8. Four promises that no test holds**: the surviving mutants 4, 5, 10 and 13 below (11 is no longer reachable with what this branch stores). The one that matters is the bound of five addresses at a time: nothing notices six, and an object's seventh request waits.

## What held

- **Random histories** [run], 1,020 of them, 24,000 requests, without redirects: slow receivers, 500, 4xx, 429, lost and unanswered requests; settings, silences and acknowledgements that change, also while a request is out; crashes; evictions.
  Nothing went to an address outside the settings, no key was accepted twice without a crash, and nothing waited after 25 quiet minutes. I read the shortest trace of each kind for alerts not heard of and for ends not told: one is R2-4, one is like R2-5, the
  rest are ends of silenced alerts, as in Alertmanager. The reports of "nothing new" and of ends never begun I read only in part; those I read are by design.
- **Upgrade and rollback at random** [run], 400 histories in which the object changes between `1a09d992` and `afa3bb0f`: nothing to a wrong address, nothing left pending. What was not heard was given up by the older release while it ran, or needed a call to
  wake the object (R2-6). Two more sets have no result: they stopped at a clash of silence ids in my model, so a rollback with silences or with crashes is not covered.
- **The address is replaced while a request to the old one is out** [run]: the new one is told at once. (The first review's test of this called a stub that was no longer valid; its result there does not count.)
- **A dead address for a day** [run]: 604 requests with one group, 1,098 with 500, 4 rows a try. The README's numbers hold.
- **What a read shows** [read]: the notifier's config, summaries, history, `lastFailure`, dry runs and error messages hold no path, query or secret. The Worker's log line for a failure names the route and the kind of error, not the message. No MCP tool reads the notifier's config.
- **A stored config of the older kind** [run for `http:`]: it goes on working; nothing in it can be saved until the named entry is corrected, and the message says which entry and what to do.
- **Inhibition** [read]: a source that begins or ends in a pass is judged by each group's own tick, and no alert changes between the questions of a pass.
- `contracts/rules.ts` and the ruler's copy are the same but for two import paths.

## Mutants

Seventeen of my own, each on a copy, after the unmutated tests had passed there (240 of 240 in twelve files; `ruler` and `batch`, or `slo`, added where the mutant is in that file). Twelve were killed, five survived.

| | Mutant | |
|---|---|---|
| 1 | no pause of a minute after `max_attempts` | killed |
| 2 | a new notification waits for its address after a 500, too | killed |
| 3 | saving the settings does not take up a redirected one | killed |
| 4 | a pass ends with the first lane that fails, while others are still out (`Promise.all`) | **survived** |
| 5 | six addresses at a time | **survived** |
| 6 | `settle` forgets that a request is out | killed |
| 7 | the number of a given-up notification is used again | killed |
| 8 | a 504 is an answer | killed |
| 9 | a changed `external_url` keeps the old message | killed |
| 10 | `alertname` may be left out when names are too long | **survived** |
| 11 | a message may have no alert when the first is too long | **survived**: needs a row stored without a bound |
| 12 | several hand-off rows count as one | killed |
| 13 | an SLO that is too large forgets the newest absent series first, not the oldest | **survived** |
| 14 | what a history drops for its size is not counted | killed |
| 15 | a redirected notification is taken up at the next tick | killed |
| 16 | the least tried is not sent first | killed |
| 17 | inhibition is judged at one tick for all groups | killed |

## Not checked

Nothing ran on Cloudflare: the row limit, the limit on connections, and how a real `fetch` reports a redirect are as documented. Email and control's own pages. `tsc`, the whole suites and the author's 379 mutants were not run again. promtool and
PyYAML on the export. Slack's own display. Rollback with silences or crashes, see above. Warm-ups and backtests with long labels.
