# Review: notifications, second part (D112, points 7 and 8 and the two sections after them)

Head `e9e74431`, base `origin/main` at `c8cff613`. Independent review, one round, 1 January 2027. [run] was run here in a
copy, in workerd with a fake clock; [read] is from the source only. "The release before" is `main`'s own `ruler/src`, working on
the same stored rows. Nothing was deployed, and no number here was measured on Cloudflare.

## Verdict: approve with changes

The new alarm loop, the routes that move and the shared alerts hold up: in 196 random histories of the new release alone that end with every
receiver answering, no receiver was left with a wrong belief. What needs work is the day of the deploy. Fix N2-1 and
N2-2 before it; N2-3 needs at least a sentence.

## Findings

### N2-1 (major, once, at the upgrade): "resolved" for a `groupKey` of which another alert still fires [run]

Only a webhook is set, and alerts One and Two fire when the release changes. `splitDefault` makes a group for each `alertname`, and
all of them keep the old name, `{}:{}`. Then One ends:

| | `groupKey` | `status` | `alerts` |
|---|---|---|---|
| release before | `{}:{}` | `firing` | Two firing, One resolved |
| this one | `{}:{}` | `resolved` | One resolved |

A receiver that keeps one incident for each `groupKey` and goes by the top-level `status`, as incident tools made for
Alertmanager do, closes the incident while Two burns. It hears of Two again at the next repeat, up to four hours later. The
list of alerts in the message is right, so a receiver that goes by `fingerprint`, like the two in the documentation, is not
misled. That, and that it needs two names firing across the deploy, is why this is not a blocker. `/openapi.json` says `status` is "`firing` while one of its
alerts fires", which is then untrue for the group that `groupKey` names.

Cause: `splitDefault`, `name: old.name ?? key` for every part.
Fix: while another group with the same name and receiver has an alert that fires, send `status: firing`. Giving each part a
name of its own is simpler, but then nothing ever closes the incident `{}:{}`; if that is chosen, say so in the changelog.
A test should read `groupKey` and `status`, not only the alerts.

### N2-2 (minor by how rare it is; it never ends by itself): an alert of the release before that fires for ever [run]

Two rules share an alert. The release before stored it under rule A, while only B still fires (A's end had been dropped there as
older than B's firing, as happens when a hand-off is late). After the upgrade B's end matches no holder, and `applied` returns null. The alert
was sent as firing at every `repeat_interval` until the run stopped, six hours on. The release before ends it.
Cause: `applied`, a resolution without a holder is ignored, also when the stored alert is from before holders existed.
Fix: if the stored alert has no `generator.key` and no `others`, an end that matches nobody ends it, as before.

### N2-3 (minor; for the one it meets, a heartbeat that stops): a watchdog route written as a pattern is not recognised [run]

`alertname=~"DeadMans.*"` got the heartbeat every five minutes before the upgrade and nothing after it. `Route.watchdog` wants the whole
name inside the matcher's value. The same must hold for a route that finds the watchdog by another label [read]. Page 50 says "it must match by this name"; the changelog, which is what an operator reads on the day,
says only "a receiver that a route names for it", and such an operator believes that he has one. The service that waits for the
heartbeat will raise an alarm, so it is noticed, but as a false one.
Fix: recognise a pattern that matches `DeadMansSwitch` and not an arbitrary other name; or say in the changelog that the matcher has to
contain the full name, and warn when a config with such a pattern is saved.

### N2-4 (minor) a tenant's own rule called `DeadMansSwitch`, without labels, never ends at the webhook [run]

It shares the alert of viz's watchdog. `isWatchdog` asks for every holder, also one that is over, to be viz's; so after the
tenant's rule has ended the webhook hears "firing" every four hours. Fix: count only holders that are not over, and tell the end.

### N2-5 (minor) the alarm loop waits for control without a limit of its own [read, not run]

`refreshControl` is awaited inside the loop that is there so that nobody waits for another. If control does not answer, neither
decisions nor requests begin until the call fails. The wait at the start of the alarm is older than this change. Fix: a time limit of a few seconds; the stored copy serves.

### N2-6 (minor) the schema does not say that a secret has at least 16 characters [read]

`amconfig.ts` refuses a shorter one. Page 50 says so; `WebhookConfig.secret` in `/openapi.json` gives only the upper limit.

### Repeats, for the record (minor) [run]

- Two routes with the same matchers that are swapped *and* whose receivers are renamed in the same save seem to be taken for
  each other, and both addresses then hear again what fires. Random histories without faults had 454 messages without news while the
  receivers of two such routes were renamed (30 histories), and 5 when they were not (12 histories). The cause is my reading of `carried`.
- After a rollback everything that fires is told once more, the watchdog too, as the author's notes say.

## The day of the deploy, for a tenant who does nothing

| Who | What changes | Said where an operator reads it |
|---|---|---|
| only a webhook | first message after 30 s, not at the next five-minute mark | changelog, page 50 |
| only a webhook | one message for each `alertname`: 50 names at once gave 50 messages, 1 before [run] | changelog, without the consequence; "an incident with many names sends many messages" would help |
| only a webhook, or a route that takes everything | `DeadMansSwitch` no longer comes, and no "resolved" is sent for it | changelog, in bold; page 50 |
| a route with `alertname="DeadMansSwitch"` | nothing; the heartbeat kept its times across the upgrade [run] | - |
| a route with a pattern for it | the heartbeat stops (N2-3) | page 50 only |
| what was firing | told to nobody again [run] | - |
| `groupKey` | old groups keep their name, new ones have no place in it | changelog |

Nobody who got no notification before gets one now, in the cases run.

## State across releases [run, with `main`'s code]

- Forward: nothing lost and nothing told twice, with the webhook only and with a config; also with a receiver that was away.
- Back: what fires is told once more. An alert of several rules ends with the first end that the old release handles (documented).
- Forward again: nothing twice; ends are told.
- Random histories with 12 s steps of back and forth (48 in the last run, 48 in the one before): three and four ended with a receiver that
  believed an alert still fired. In the two I followed, the end was waiting under the *release before* when a route moved there, and
  that release lost it. The same 24 histories without faults: 18 ended wrong with the release before alone (some of
  that may be its slower timetable and not a loss), none with this one alone.
  I did not follow the other five.

## One turn: a second alert, an end and a retry

Random histories mix new alerts, ends, late and doubled hand-offs, two rules for one alert, silence of a receiver up to five minutes, refusals, lost
answers, evictions, crashes and changes of the config (routes moved, doubled, renamed, taken away). At the end every receiver
answers, and what it believes is compared with what fires. New release alone: 196 histories in the last runs, over 20,000 messages, none
wrong, none with rows left over, no order broken at an address. The longest alarm run was under 13 minutes, below the 15 allowed.
An object torn down while its request was out asked again with the same `Idempotency-Key` [run], so a receiver can tell.
In that run no alarm was left and the next hand-off set it off. The test tears down inside the alarm call, where the platform would
run the alarm again; that is not shown here.

## The receivers of page 50, against `signature.ts` [run]

Node and Python alike, taken from the page as they stand: 204 for a good message, with non-ASCII text and with a body of 1 MB; 401 for a changed body, another key, another
secret, no signature, no key, a time five minutes old or ahead. A second delivery gets 204 and is not handled again. Both compare
in constant time and sign the raw body [read].

## Do the tests have teeth? [run, on copies]

- The author's 452, 454, 458, 471, 473 and 474: all six killed.
- Mine: a change while requests are out sets no alarm: killed (`delivery`). The mark holds only the newest requests: killed, by the
  random test in `belief` only. What is left of a route passes for the one that takes its place: killed (`destinations`).
- Two of mine survived `delivery`, `destinations`, `wiring`, `belief` and `notifier`; I did not run the other files against them.
  - `applied`, without `me.over ||` in the comparison of equal times. It can show only for an alert with an `expiresAt`, which the ruler gives
    to the watchdog alone, and that never ends [read]. No gap in practice.
  - `splitDefault`, without `maybe: mayHaveHeard(about)`: what a receiver may have heard without our knowing is dropped at the split.
    Three scripted cases with lost answers across the upgrade ended the same with and without it [run], so either the line is not
    needed or its case is missing from the tests. Minor.
- No test caught N2-1, N2-2 or N2-3: the test of the split compares single alerts (`said`), not `status` beside `groupKey`, and writes the
  state of the release before by hand.

## Not looked at

The app's screens; delivery on Cloudflare (real alarms, real evictions, the platform's limit on the handler); inhibition and silences beyond reading; `tools/promcheck`; the whole of
`/openapi.json` (the notifier's schemas were compared by eye, in part); the full mutant list; the full suite (here `delivery`, `belief`, `destinations`,
`wiring` and `notifier`: 165 of 165).

## What became of it

All six findings are repaired in `6979b46d`, the words of the documentation in `cab3e2b4`.

| Finding | What was done | Commit |
|---|---|---|
| N2-1 (major) | While another group with the same `groupKey` and receiver has an alert that fires, a message with only ends says `firing`. The last end says `resolved`. A message that waits while that changes is decided again under a new key, so the one delivered last is true. Tests read `groupKey` and `status` in both formats and both orders, and with a receiver that is away. `/openapi.json` says it in those words | `6979b46d` |
| N2-2 | An alert of the release before, without a rule's key and without other rules, ends with an end that matches nobody, unless that end is older than what is stored | `6979b46d` |
| N2-3 | A matcher on `alertname` that `DeadMansSwitch` passes and a name that nobody uses does not. The changelog and the page say that the route must match by `alertname`, and the changelog what happens to one that finds the alert by another label | `6979b46d`, `cab3e2b4` |
| N2-4 | For a group that is not the watchdog's, the alert is over when the last of the tenant's own rules is. That is told, and then it leaves the group. The heartbeat goes on | `6979b46d` |
| N2-5 | Three seconds, then the stored copy serves. Tested with a control that does not answer | `6979b46d` |
| N2-6 | The schema takes an empty secret, which removes the stored one, or 16 characters and more. A test holds it against the constant that the check uses | `6979b46d` |
| `maybe` in `splitDefault` | Needed: an alert that the unanswered message told of, and that ended before the release changed, would end without a word. The test for it showed a second case: a message that was being sent at that moment. It counts as unanswered now | `6979b46d` |
| Two routes swapped and their receivers renamed in one save | Not changed. Stated under the risks in `ruler/README.md` | `6979b46d` |
| One message for each `alertname` | The changelog and the page say what that means for an incident with 50 names | `cab3e2b4` |

The reviewer's own tests were run again on the repaired source, with `main`'s notifier (61db654d) as the release before (measured here, 1 January 2027).
N2-1 to N2-4 are gone: across the upgrade the end of One says `firing` under `{}:{}` while Two fires, the alert of two rules ends, the
pattern goes on getting its heartbeat, and the tenant's own `DeadMansSwitch` is told as over. Of 76 random histories of this release alone
none ended with a wrong belief and none left a row. Of 48 that change between the releases three ended with a receiver that believed an
alert still fired, as in the review; these three were not followed.

# Re-check of the repairs

Head `d1d869b6` (repairs in `6979b46d`, documentation in `cab3e2b4`, `main` at `61db654d` merged in). 1 January 2027, 04:38 to 05:25 UTC. Same marks:
[run] in a copy, in workerd with a fake clock; [read] from the source only. "Old" is `main`'s `ruler/src` at `61db654d`, working on the same stored rows.

## Verdict: approve

N2-1 to N2-6 are repaired. From old to new, 120 random histories ended with no wrong belief; the three that the author did not follow are
all lost by the old release. Two new minors, N2-7 and N2-8 (a line without a test), need not hold up the merge.

## Findings

### N2-7 (minor, only while groups of the upgrade share a name) an address that answers with a redirect gets an end again at every change of `status` [run]

`putNotifierConfig` in `/openapi.json` promises that after a 3xx "it is sent there again only after `repeat_interval` (one that tells of an end after
four hours at the latest), or when the settings change", because the message may have arrived. The new rule in `decide` replaces a waiting
end as soon as its `status` is not true any more, also one that is `parked`, and the new one has a new key. Six, One and Two fire across the
upgrade, One and Six end, the receiver answers 302 and Two comes and goes every 14 minutes, for 30 hours: One's end is sent 206 times under 206 keys;
7 times under 2 keys when Two ends once. If the 302 meant "taken", the receiver hears the end 206 times and cannot tell, as the key is new.
It is bounded: once for each `group_interval` at most, and for a day at most, when the end is given up on.
Fix: leave a `parked` row alone until `takenUpAt`, and decide it again then.

### For the record, no change asked for

- A name that fires again while its end still waits is told as over first, and as firing at its group's next tick, up to one `group_interval` later.
  A message says what was true at the tick, as before the repairs and as in Alertmanager [run].
- After a rollback, an incident that a receiver opened for a new name (`{}:{alertname="Three"}`) is not closed under that key: old tells everything
  under `{}:{}` [run]. Only for receivers that go by `groupKey`; nothing in the new release can help it.

## 1. Are they repaired?

| | Seen with my own tests [run] | My edit of the source |
|---|---|---|
| N2-1 | with Two firing, One's end under `{}:{}` says `firing`; the last end `resolved` | the payload ignores the other group: 2 tests of `wiring` fail. A waiting end is never decided again: 1 test of `wiring` fails |
| N2-2 | the alert of two rules ends with B's end | repair taken out: `delivery`, "…stored under one of its rules ends with the end of the other" fails |
| N2-3 | `alertname=~"DeadMans.*"` keeps its five minutes across the upgrade | any pattern names the watchdog: `wiring`, "…nobody who takes whatever comes" fails |
| N2-4 | the tenant's `DeadMansSwitch` is told as over at 630 s, and nothing after it | who is named for the watchdog hears the end too: `wiring`, "a rule of the tenant with the name and labels of the watchdog…" fails |
| N2-5 | not with a test of mine | 60 s in place of 3: `wiring`, "control does not answer…" fails |
| N2-6 | read: empty, or 16 characters | 12 in the schema: `http`, "…documented field by field…" fails |

The edits for N2-2 to N2-6, and a sixth that takes out "a message being sent counts as unanswered" (two tests fail), were in one copy and one run, to save time;
each has a failing test of its own among the seven. The two for N2-1 ran alone.

One more edit for N2-1 **survived** `delivery`, `destinations`, `wiring`, `belief` and `http` (175 of 175): in `decide`, `(!stale && due(o.row))` made `due(o.row)`. Then an end
whose `status` is out of date and whose next try is due is sent once more as it is. If that is accepted after the other group's `resolved`, nothing is left to correct it and the incident stays open [read].
The source is right; the line has no test (N2-8, minor).

## 2. "Decided again under a new key"

- **Twice to a receiver that answered?** No. The rule looks only at rows that still wait, and an accepted one is gone. In 150 random upgrades with a webhook
  only, or with two addresses, no message repeated what the receiver already had, `status` included. After a lost answer (a timeout) an end can arrive twice
  with another `status`, under two keys; that is needed for the last one to be true. N2-7 is the exception.
- **Lose a "resolved"?** No. The replacement carries the same ends, and after refusals, lost answers, evictions, crashes and requests that stay out every
  receiver believed of each alert what was true in the end. (One history had an end given up after a
  single 400, because its group had gone with a change of the settings. That is older than the repairs and described in `ruler/README.md`, and the alert was told again when it fired.)
- **Without end?** No. A group decides once for each tick. With a receiver that always refuses (400) or fails (500) while the status changes every
  14 minutes, 30 hours took about 1,240 requests, 606 when it changes once: the waits of one message begin anew, those of the address do not.
  The end is given up on after a day, as before.
- **Two receivers, one away?** 20 histories: the one that answers waits for nothing and hears nothing twice, the other has the true state when it is back.

## 3. Histories across releases

The author's three are seeds 3001, 4014 and 4021; I recorded at which step nothing stored speaks any more of an alert that the receiver still believes in:

| Seed | Lost at | By |
|---|---|---|
| 3001 | 3550 s | old: an end waits, a route moves in the settings |
| 4021 | 3600 s, after a change at 3510 s | the same |
| 4014 | 3230 s | old: it ends an alert of two rules with the first end (3200 s), and loses that end when a route moves |

The new release causes none of them. It is the fault that this change repairs, so it can also happen today.

| Direction | Histories | Ended wrong |
|---|---|---|
| old to new, once, with faults, two rules for each alert, settings changed | 120 | 0 |
| new to old, one rule, settings left alone under old | 40 | 0 |
| old, new, old, the same | 40 | 0 |
| new to old, one rule, settings changed under old too | 40 | 8, each lost while old ran |

So a rollback by itself loses nothing. After one, moving a route while an end waits can, as it does today. With two rules for an alert, old
ends it with the first end (documented), and most histories that stop in old then show an alert that fires and is not told.

## 4. The merge

`61db654d` changes two files of `ruler/src`: `index.ts` and the new `bindings.ts`, both for `/healthz`. The result of the merge has no other difference to the branch there [read].
By hand were merged the changelog, `docs/site.json` (generated) and the imports of `http.test.ts`. The difference to `main` in `shard/src/shard.ts` is a comment.
I looked through `deploy`, `e2e`, `stack`, `app` and `contracts` for users of the default route, `groupKey` or the watchdog: the e2e suites set their own routes, and nothing expects
the watchdog at the webhook [read]. I found nothing that the notifier's tests would miss; I did not run the suites of `deploy`, `docs` or `e2e`.

## What I ran, and what not

Random histories: the three sets above; 48 both ways; 150 upgrades judged by `groupKey` and `status` as well as by alert (20 plain, 20 with requests that stay out, 40 with faults,
20 and 30 with two addresses, 20 refusing); the scripted R1 to R7 of the first review; 30-hour runs with 400, 302 and 500. Unchanged, `delivery`, `destinations`, `wiring`,
`belief` and `http`: 175 of 175. Not run: the whole suite, the author's mutants 487 to 502, anything on Cloudflare, the app.

### What became of N2-7 and N2-8

Recorded, not repaired here: neither loses an alert, and the first needs a redirect, an end and a neighbour that comes and goes in the hours after the
upgrade. Both are in `ruler/README.md`, N2-7 under "Risks", N2-8 with the mutants, and are the next change of the notifier.
