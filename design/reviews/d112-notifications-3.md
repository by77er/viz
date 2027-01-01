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
