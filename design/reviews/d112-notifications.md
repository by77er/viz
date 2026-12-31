# Review of the ruler branch: who is told, and when (D112)

By somebody who had not written the change, 24 December 2026, for the commit `8cb07db6` against `c98a86f1`; an earlier version was for `e6c9cc41`. The text is
the reviewer's, but for this head, the section after it, and what is left out. Line numbers are those of `8cb07db6`. "[run]" was run in local workerd, "[read]" is from the
code alone. The findings with the numbers RUL-2, 4, 6, 7, 10, 12, 13, 16, 17, 19 and 20 are not in this file; `d112-notifications-2.md` says what became of them.
Test files with `zz-` in their name were the reviewer's own and are not in the repository.

## What became of the findings

All of them were tried again in the second review (`d112-notifications-2.md`), for the commit `afa3bb0f`.

| Finding | |
|---|---|
| RUL-1, RUL-5 (blockers) | Repaired: what waits when the settings change stays only for the same address and the same messages; anything else is decided anew for whoever the settings name now (D112; `ruler/README.md`, part 17) |
| RUL-11 (major) | Repaired: a new notification waits for its address only when nobody is there. An error of the receiver's own, a 500 too, may mean only the one message (part 19) |
| RUL-3 (major) | Repaired: the documentation is built with the change |
| RUL-14, RUL-15 | Repaired: memory counts only once it was read in full, and an alarm that cannot work out when to come back does so after a pause (part 18) |
| RUL-8 | Repaired, but for the app, which does not show `lastFailure` yet: it is in the README under "Not implemented" |
| RUL-18 | Stated in the README under "Risks" |
| The points of "Not checked" | The random histories, the upgrade and the rollback were run in the second review. Nothing was run on Cloudflare |

## Verdict: approve with changes; not ready for a release at `8cb07db6`

The design is right: a destination counts as told once it accepted something, and every tick decides anew. It repaired the blocker of version 1 (RUL-1) and does what it says
in the ordinary cases. One new blocker came with it (RUL-5).

- **Before a release:** RUL-5, RUL-11, RUL-3, and four that are not in this file.
- **Later:** RUL-14, 15, 18, the texts (RUL-8), and the others.

## Repaired

**RUL-1 (was a blocker). A waiting notification whose receiver was renamed, replaced, or taken out and put back was told to nobody for 4 h.** On `8cb07db6` every one of these
changes is told once, at once or when the entry is back: renamed, another receiver, replaced in place (0 s); removed and put back, added and then the old one removed (30 s, the time of
the change); so are a changed route and a changed `group_by` [run, `zz-lost.test.ts`]. Alertmanager does the same with the four of them that were tried on it [run]. The deployed release never had this loss.

## Findings that hold

### Blocker

**RUL-5. Somebody repairs the settings because the receiver refuses a message, and the repair never reaches the message that waits.** [run, `zz-told.test.ts`, T1]
An alert fires, the receiver answers 4xx because of how the message looks, and after two minutes the settings are corrected:

| What was corrected | First message the receiver could accept |
|---|---|
| `format`, at the same address | never in the 26 h of the run (638 requests, all refused) |
| address and `format` together | never (639) |
| the channel of a Slack entry | never (637) |
| `max_alerts`, for a receiver that takes ten | never (630) |

*Should:* a destination hears what is true now (README, part 19), in the form the settings ask for now. In version 1 the repeat after 4 h had the new form; now there is no repeat while
something waits, so the alert is told to nobody for as long as it fires. *Cause:* `decideFor` keeps the waiting row and its bytes while the alerts are the same (`notifier.ts:773`), and
`settle` changes only where the row goes (`:1082`). *Fix:* when a saved config changes what is sent (kind, `format`, `channel`, `max_alerts`, `external_url`), the row is decided anew,
with a new key.

### Major

**RUL-11. A message that a receiver answers with a 500 delays every other new alert for that receiver.** [run, T5] One alert's message always gets a 500, all others are accepted. The next
alert arrives 23 s late after 10 minutes, 108 s after 12 hours, and 662 s after 4 days with `max_backoff: 1h`. README, part 19, and the comment at `:1190` say that such a message "holds up no
other". *Cause:* only a refusal (4xx) lets a notification that was never tried pass the pause of the address (`dueAt`, `:1001`). *Fix:* let the first try of a new notification pass until two
different messages in a row have failed there; then it is the address, and one try for all is right.

**RUL-3. The documentation check is red.** [run on both] `npm run check` in `docs/`: green on `c98a86f1`, red on `8cb07db6`, because `docs/site.json` was not built again. *Fix:* `npm run build` in
`docs/`, last of all.

### Minor

**RUL-14. Two storage errors in a row, and the notifier forgets its settings while it goes on.** [run, `zz-amnesia.test.ts`, M in `zz-alarm.test.ts`] When a transaction fails and the first or second read of the
`load()` after it fails too (`:451` to `:460`), the object works with empty memory: the next alarm deletes everything that waits, with the reason "the destination was removed", and alerts that
begin later are not told either while the object lives. (This replaces RUL-9.) *Fix:* if `load()` throws, `ctx.abort()`, so that the next call starts from storage.

**RUL-15. After three storage errors in one alarm no next alarm is set.** [run] One error at any of the 25 statements of an alarm loses nothing, but one inside `rearm` (2 of the 25) already leaves no next alarm. Three in a row leave none whichever statement is the first (in 16 of the 25 cases an alert is then not told), because `rearm` itself
throws (`:1255`); then only the platform's own six retries, about two minutes, are left. README, part 18, says "An alarm sets the next one whatever became of it". *Fix:* if `recover` or `rearm` throws, `setAlarm(now + pause)`.

**RUL-8. Texts.**
- The public page says a message "can arrive twice when its answer is lost". A receiver that acts on a message and answers with an error, or too late, gets it 604 to 614 times on the first day, always
  under one key [run, T7]. Say that a receiver has to look at the key.
- The app shows neither `lastFailure` nor that nobody was told, except as a line of the history. Put it under "Not implemented".
- The mutants this branch adds to `scripts/mutants.mjs` have no result in the README (`AGENTS.md`, "Evidence").

### Nit

**RUL-18.** A receiver that was renamed under `c98a86f1` while an alert fired: at the first save after the upgrade its firing alerts are told once more [run, T10]. That release kept the old name in its group rows.

## What I tried that held

- **A dead address costs the same whatever waits for it.** [run, T8] First day: 612 requests with one group waiting, 607 with 500; 4 rows for each try, and the alarm. D112's 5 to 8 rows is right. With a receiver that
  refuses (404), 1,088 requests for 500 groups. Once it is back, everything that waited is told, 47 to 202 s later.
- **Sizes.** [run, `zz-bounds.test.ts`] 5,000 alerts in one group with 16 destinations: the group's row is 1.5 MB, `about` 0.29 MB, the history 1.1 MB after four notifications (3.8 MB at most, calculated); Cloudflare
  documents 8 MB for a row, not 2 MB. An alarm takes 0.14 s (median; 1.2 s at most). With 5,000 groups waiting: 0.18 s an alarm, 0.04 s a hand-off.
- **A storage error at each statement** of an alarm (25) and of a saved config (17): nothing lost, nothing half done [run].
- **1,020 random histories, 23,760 requests** (late answers, 500, 4xx, 429, lost and unanswered requests; settings, silences and acknowledgements that change, also while a request is out;
  crashes, evictions): nothing went to an address the settings did not hold, no key was accepted twice without a crash, nothing was left waiting after 25 quiet minutes, and no "firing" arrived more than one tick after the
  end [run, `zz-heard.test.ts`]. For the question whether everybody has heard of everything this run proves nothing: see below.
- As in Alertmanager, and not a finding: an alert that came and went between two ticks is named as resolved beside other news, and the end of an alert that is silenced is not told. By design (README, part 17): a 2xx
  from an address that was replaced while the request was out counts for the new one too, which then hears of the alert at the repeat [run, T6].

## Not checked

- **"Can anybody be told nothing", at random.** My first model let an alert end and begin again within one second, which no ruler does; the notifier ignores that, and the model counted it as a loss. Of the
  violations it reported I read some, not all: those come from that, are Alertmanager's behaviour, or are a destination that was taken out and put back and is told again, by design. The
  corrected test has not run, so a real loss could still be among the ones I did not read.
- **Upgrade and rollback by random histories** (an object that changes between `c98a86f1` and `8cb07db6`): written, never run with a correct model. Read only: the old release ignores `about` and finishes the rows by its own rules.
- **My 23 mutants: none has run.** The author's results for this commit are not in the README either.
- T1, T5 and T7 on `c98a86f1`: read, not run. Nothing ran on Cloudflare.
