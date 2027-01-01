# Review of "Edge: names and values are built up to their limits"

Reviewer: not the author, and not told the reasons beyond the pull request's text. Branch `claude/cloudflare-observability-platform-ibaqya-sec-labels` at `c5722b0e`
against `main` (`83e88423`), 2026-12-31. A short review, about forty minutes.

"Measured here" is this shared machine, Node 22, the `edge/src` of both commits bundled unchanged, one request in one process: CPU time, peak resident memory over the idle
process. **Nothing was measured on Cloudflare or in workerd**, but for the test suite, which runs in local workerd.

## Verdict: approve

What a request holds of a name or a value now stays close to its limit, in every signal and encoding tried. No stored row changed, but for two
made-up cases (SL-2).
Nothing below has to be repaired before the merge. SL-1 is best repaired soon: it is tests only.

## What held

- **69 request shapes**, before and after: metrics, traces, logs in protobuf and JSON, Loki pushes in both, Remote Write 1; names, values, nested lists, resource, scope and
  point attributes, units, span events and links, structured metadata. The most any of them takes now is +8 MiB. Every shape has the same outcome as before; one the old code did not get through at all.
- **Not there to test:** Remote Write 2, histograms and exemplars are not decoded on `main`.
- **10,800 random requests** of my own, nine signal and encoding pairs, lengths around 128, 1,024, 2,048 and 8,192, colliding, empty, nested and non-ASCII names, 24,453 rows
  stored: every byte of every batch, series id, routing key and count is the same; 6 differ in the reason of a refusal, as the pull request says.
- **UTF-8:** `validUtf8` and a fatal `TextDecoder` agree on 540,088 inputs (all of two bytes, and the edge values of three and four).
- **Remembered names.** The table maps a key to a name that depends on the key alone, so one tenant's names cannot change another's data. At most 4,096 keys of 128 characters.
  A sender can push the others' names out; the next ordinary request then took 77.4 ms against 75.9 (before this change 75.3 against 74.4): within the noise.
- **Ordinary requests are not slower** (medians of 30, by turns in one process, other jobs running beside it):

| Request | Before, ms | After, ms |
|---|---|---|
| OTLP metrics, protobuf, 20,000 points | 71.9 | 72.9 |
| the same with one label that is not ASCII | 122.9 | 89.9 |
| OTLP metrics, JSON, 8,000 points | 34.7 | 36.6 |
| Remote Write, 20,000 series | 20.1 | 17.8 |
| OTLP logs, protobuf, 10,000 records | 66.3 | 62.3 |
| OTLP traces, protobuf, 5,000 spans | 57.9 | 40.4 |
| Loki push, protobuf, 10,000 lines | 10.1 | 10.1 |

  For the two metrics rows that are higher, the middle halves of the runs overlap. The pull request can now say that this was measured.
- `edge`: 214 of 214 tests on a copy, `tsc` clean. `shard`, `stack` and the author's 34 mutants were not run again.

## Findings

**SL-1 (minor, tests): 7 of my 11 mutants are caught by no test.** The code is right in each; a later change could break it unseen. The ones that would store a
wrong name or value matter most.

The seven that survived were run with all 214 tests; the four that were caught with eight of the test files. No test timed out.

| Mutant | Result |
|---|---|
| Y1: remembered names are never dropped (no `clear` at 4,096) | **survived** |
| Y2: the last metric's name is kept when only the unit changed | **survived**: a wrong name would be stored |
| Y3: the same when only gauge or counter changed | **survived**: a wrong name would be stored |
| Y4: a resource stops at half a batch | **survived** |
| Y5: a bytes attribute is cut at 4,096 bytes | **survived**: a wrong value would be stored |
| Y8: an event's attributes are built up to a quarter of the limit | **survived**: broken JSON would be stored |
| Y11: an empty label of a point counts towards the most it may have | **survived** |
| Y6: the UTF-8 of values not checked | caught, `codec.test.ts` |
| Y7: a label string's value kept one short | caught, `names.test.ts` |
| Y9: joined metadata stops at half the limit | caught, `names.test.ts` |
| Y10: a nested metadata name without its `_` | caught, `logs.test.ts` |

A metric followed by one of the same name with another unit, and by a counter of the same name; a bytes attribute of 5,000 bytes; an event whose attributes are 100 KB; and 5,000
different short keys through `labelName` would catch most of them. The author's comparison with `main` (`bench/differential.mjs`) may see some of these; it was not run on the mutants, and it is not part of the tests.

> **Repaired in #54:** a test and a mutant for each of the seven, and three more like them (`edge/test/names.test.ts`, `edge/scripts/mutants.mjs`).

**SL-2 (minor): two more cases change than the pull request names.** Both need a resource that is itself over a limit and a point that takes its label away; I do not
expect a real sender to do either.
1. A resource whose labels are together larger than a batch (1 MiB), when every point replaces or empties enough of them: stored before, refused now (`otlp.ts`, `resourceAttrs`).
2. A resource label with a name over the limit, and a point with an *empty* value under another name that begins with the same 2,048 characters: both are cut to the same name, so
   the point's empty value takes the resource's label away. Refused before ("label name too long"), stored now without that label.
Proposed: name the first in the README's paragraph; the second can stay.

> **Repaired in #54:** the first case is in the README, in D140 and in `contracts/BATCH.md` ("Decode limits"). The second stays as it is.

**SL-3 (note): the texts.** The README, the test names and the commit messages say what is built and held, in neutral words, and call nothing by a severity. The mutant table and
the tests do show which shapes mattered, as tests must. That is fine once the repair is live, so the branch, the pull request and the deployment should follow each other without a pause.

> **Done so.** This review is published after the deployment.

## Not done

Time and memory in workerd or on Cloudflare; bodies near 8 MiB for every shape (most were 0.1 to 6 MiB); mutants of `text.ts`. While this was written the author's worktree had an uncommitted
edit in `edge/test/names.test.ts`; it is not part of what was reviewed.
