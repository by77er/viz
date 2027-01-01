# Review: a merge is bounded by the memory it takes (D113, point 10)

Branch `…-storage-rest` at 6e057d4c against 614716a1. Independent review in one round, 2027-01-01. Everything called "measured" ran on this
machine, on copies of the tree; nothing was deployed.

## Verdict: approve with changes

The stored data is right: in 680 merges no row was lost, doubled or changed. Every merge that was compared takes as much memory as `main`'s (within 1 MiB) or less.
But what a merge holds is still not bounded by the size of its files, as the text says it is (M1).

## Findings

### M1 (major): the bound is not a bound

- **Claim under test:** "what a merge holds is bounded by the size of its files, whatever they hold" (`engine/storage/src/merge.rs`, `compact/README.md`), "at most
  79 MiB of WebAssembly memory and 97 with its files" (D113, `DESIGN.md`, `contracts/engine.ts`, the design page, a commit message).
- **Measured:** merges that the policy picks, of files that flush writes from data within the ingest limits, hold more than both figures, in `metric_samples`, `spans`
  and `logs`. None of these holds more than `main`'s engine does.
- **Should be:** either a bound that the code enforces, or a text that says what was measured and over which data.
- **Fix:** three places keep decoded values without counting them as they are held. One of them was repaired on a copy with one line in each of two functions; all tests of
  `engine/storage` passed. `tests/merge_memory.rs` needs a case for each.

**Repaired** in all three places. A name is held once for all the rows that have it (`shared`, `merge.rs`). The resources and scopes of spans are remembered 4 MiB at a
time (`Entries::MAX_BYTES`, `sigmerge.rs`). A row group of `logs` ends at about 16 MiB in memory, with labels as they are written (`log_held`); the weight that the contract
gives a row is as it was, so ordinary files keep their row groups. Large values are decoded fewer at a time (`read_batch`). `tests/merge_memory.rs` has six more cases, and D113
gives what was measured over ordinary data and no bound for all data.

### m1 (minor): what a flush holds beside a merge is more than "about 30 MiB at most (modelled)"

Measured for the widest data: more, for one segment. The text should give the figure as one for ordinary data, or a measured one.

**Repaired** (text, and part of the cause): a flush writes the labels of a series file 4 MiB at a time (`encode.rs`) and no longer holds them all as JSON. The documents give no figure for a flush beside a merge.

### m2 (minor): "the same bytes, but for metric names of 8 KB" is not so

Of 680 merges, 628 gave the same bytes and fragment as `main`'s engine. 52 differ, all in `metric_series`, and many of them have short names (longest 3 or 4 bytes) and label sets
of 141 to 168 KB. The rows and the row groups are the same: a piece of labels that ends at 4 MiB and not at the 1,024th row ends a page elsewhere (`Labels::Pieces`, `pq.rs`). Harmless, since
an object's key has the hash of its content. D113 point 10(b) and `engine/storage/README.md` ("Against the merge …") should say so.

**Repaired** (both texts).

### m3 (minor): more files, and not only "up to 1.6 times"

Measured with the policy alone, a file a minute for a day, prices left out:

| Flush files | In all | Files after the day, new | `main` |
|---|---|---|---|
| 0.5 MiB | 720 MiB | 72 | 48 |
| 4 MiB | 5.6 GiB | 720 | 360 |
| 6 MiB | 8.4 GiB | 1,440 | 720 |
| 11 MiB and 0.1 MiB by turns, every ten minutes | 0.8 GiB | 144 | 72 |

- So up to twice as many. Files of 5 to 10 MiB are each merged alone at the end of the day, which makes none fewer. A file over the bound that arrives between small ones of the same hours also keeps
  those apart, since no merge may jump over it.
- It does not grow for ever: retention and deletion go by the ledger and not by level (by reading), and no run plans the same work again (every series of steps ended).
- **A query that cannot be split is refused above 2,000 files** (`maxFiles`, `query/src/coordinator.ts:959`). At 0.5 MiB a minute, two files a pair, that is after 13 days of data where it was 20 (computed, not run).
  Queries that split, and those of spans and logs that read in waves, are not held by it (by reading).
- **Fix:** correct the 1.6 and name the query limit in "Known risks".

**Repaired** (text): "Known risks" and D113 say up to twice as many, and name the 2,000 files of a query. The cause stays. Leaving a file that would be merged alone saves the merge and no file; two files
of more than 5 MiB do not fit in one merge. To merge past a file that is too large needs another rule in the ledger, which refuses an output that ranks above a file it overlaps and knows only an output's first and last time.

### m4 (minor): merges themselves make files that are "too large"

"Known risks" names files from before the bound and large flush files. A `logs` merge adds the token filter, so its output can be larger than its inputs: 6.6 MiB became
10.9 at level 1 (measured). Such a file stays at level 1, and the maintenance line counts it until it expires. The text should say so, or the line will be read as a fault.

**Repaired** (text, "Known risks").

### m5 (minor): four properties that no test holds

Mutants C, E, F and G below: for `metric_series` the order of an input, the day of `max_ts`, and the later of two rows of one series in one file; for
`logs` the bound of the fragment's list by the bytes of its labels.

**Repaired**: `tests/merge.rs` and `tests/otel.rs` have a test for each; the four are in `tools/mutants.py` and are killed.

### Nits

- `sigmerge.rs` still explains its 2 MiB row groups by "the step budget (8 inputs, 16 MB)". **Repaired.**
- The worktree has an uncommitted change to `deploy/resources.json` (ids of another stage). It must not come into the commit. It did not.

## "Known risks" in `compact/README.md`: can the wording be public?

- **"Memory of a merge beside other work":** to be worded for ordinary data, as the table under "Memory" and the figures in D113, `DESIGN.md`, `contracts/engine.ts`, `engine/wasm/README.md` and the design page. Proposed: "A merge, a flush and
  the Worker's heap share an isolate's 128 MB. Merges of ordinary data leave room for both; for the widest data that ingest accepts that is not shown." **Repaired** so.
- **"A file over `maxInputBytes` stays at its level":** yes, with m4 added.
- **"The prices of `metric_series` …":** yes.

## What was tried and held

- **Rows.** 340 sets of one to eight files for both metric tables: 220 written by PyArrow (pages of both versions, 100 bytes to 64 MiB a page, with and without dictionary and statistics, row groups of 1 to 100,000
  rows, rows out of step with pages, equal keys in and across files, one series with different labels, empty labels and names, ids at the ends of the range, label sets of 300 KB, NaN, infinities, -0.0) and 120 by
  viz's flush. The outputs were read with PyArrow 27 and DuckDB 2 and compared with a union made in Python: same rows in the same order, values bit for bit, the later input wins; 680 of 680.
- **Footers and fragments.** Row counts, name range, times, `sid`, offsets and lengths of every row group, and minimum and maximum of the key columns, against the rows: no difference.
  viz's files have no bloom filter for metrics, and the code of the other tables' filters did not change.
- **Spans, trace index, logs:** every merge of the shapes that were run gave `main`'s bytes and fragment. The listing of streams stops at the same limits.
- **Memory goes back.** One instance that ran all merges of 13 shapes one after another ended at 75.9 MiB; the largest single merge in an instance of its own took 75.6.
- **Time,** best of three by turns with `main`'s engine: `metric_samples` 2 to 6 % slower on ordinary data (1,483 ms against 1,415; 695 against 662), `metric_series` between 20 % faster and 4 % slower, the other tables equal.
- **Deploy and rollback** (by reading): format, keys, ledger calls and engine interface are unchanged, `tooLarge` is an optional field, and an interrupted merge leaves an output that the sweep judges as before.
  An older release reads the new files and merges them up to 16 MiB again.

## Mutants of this review

Unmutated first: 84 tests of `engine/storage` passed in the copy.

| Mutant | Result |
|---|---|
| A: the count of name bytes is not reset after a row group of samples | killed (`long_metric_names_end_a_row_group_early`) |
| B: the same for series | killed (the same) |
| C: the order of a series input is not checked | **survived** |
| D: `max_ts` is the last input's | killed (two tests of `merge`) |
| E: the day of `max_ts` is not checked | **survived** |
| F: of two rows of one series in one input the earlier one's labels stay | **survived** (flush never writes such a file) |
| G: the list of streams is not bounded by its labels' bytes | **survived** |
| H: the list of streams is one shorter | killed (`fragment_stream_list_is_bounded`) |
| I: keys are read a row group at a time | killed (`merge_memory`) |

## Not checked

The TypeScript suites and types, anything on Cloudflare (measured since by the author: `compact/README.md`, "Memory on Cloudflare"), files of an actual older release (PyArrow's stood in for them), the compaction Workflow, and the published Iceberg tables beyond what the unchanged schema and keys say.

## A second look, at the repairs (2027-01-01)

By the one who merges, who wrote neither the change nor the review: the difference between the reviewed version and the one that is merged, read, and one kind of data that
came after the review. Since #71 viz stores an attribute of a log record of up to 65,535 bytes, such as a stack trace.

- **Read**: every place that the review names counts what it holds now, and each repair has a test, which failed on the reviewed version in its author's run. `read_batch` (`sigmerge.rs`) reads a column
  once more than before, and only one whose writer gave up its dictionary for `DELTA_BYTE_ARRAY`.
- **Measured here**, each engine instance new, 48 files of a flush each, merged as the policy picks them: stack traces of 28 KB beside ordinary lines; the longest value in every row, of one letter, of
  random words, of characters that JSON escapes, and each in a stream of its own. 86 merges: the same bytes as `main`'s engine in all of them, at most 45 MiB of WebAssembly memory and 62 with the
  files, in 1.0 to 1.2 times its time.
