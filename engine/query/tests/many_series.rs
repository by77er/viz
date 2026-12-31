//! Many series of one metric (README, "Many series"): a series file is gone through in pieces of a
//! row group, and what the plan of a query and a reader hold does not grow with the label sets
//! they pass.
//!
//! - `every_row_keeps_its_labels_whatever_the_piece`: the calls that read series files, over row
//!   groups of several pieces with label sets of changing length, against what was written.
//! - `labels_are_the_series_own_after_pieces_that_were_passed_over`: the same calls where whole
//!   pieces hold only series known from another file.
//! - `the_plan_is_the_one_made_by_looking_at_every_series`: `sample_plan` and `counted_plan`
//!   against a plan made the plain way, with every id in hand: several files that share series,
//!   sample files with their series file, without one, and mixed.
//! - `what_is_held_does_not_grow_with_the_label_sets`: the peak of the heap, counted.
mod common;

use common::*;
use std::alloc::{GlobalAlloc, Layout as Mem, System};
use std::collections::BTreeSet;
use std::sync::atomic::{AtomicUsize, Ordering::Relaxed};
use std::sync::Mutex;
use viz_promql::{MatchOp, Matcher};
use viz_query::{counted_plan, sample_plan, split, FetchRange, FilePlan, FileRead, Limits, Options, PartFilter, ScanInput, SplitKey, CARRIER_MOST_BYTES};
use viz_storage::batch::{self, Row, SeriesDef};
use viz_storage::{encode_segment_with, FileIndex, Table, WriteOptions};

/// Bytes live and their peak. The tests of this file take turns (`ONE`), so a measurement has the heap to itself.
struct Counting;
static LIVE: AtomicUsize = AtomicUsize::new(0);
static PEAK: AtomicUsize = AtomicUsize::new(0);
static ONE: Mutex<()> = Mutex::new(());

unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, l: Mem) -> *mut u8 {
        let p = System.alloc(l);
        if !p.is_null() {
            PEAK.fetch_max(LIVE.fetch_add(l.size(), Relaxed) + l.size(), Relaxed);
        }
        p
    }
    unsafe fn dealloc(&self, p: *mut u8, l: Mem) {
        LIVE.fetch_sub(l.size(), Relaxed);
        System.dealloc(p, l)
    }
}
#[global_allocator]
static ALLOC: Counting = Counting;

/// The result of `f` and the most it held beyond what was live before it.
fn peak<T>(f: impl FnOnce() -> T) -> (T, usize) {
    let before = LIVE.load(Relaxed);
    PEAK.store(before, Relaxed);
    let out = f();
    (out, PEAK.load(Relaxed).saturating_sub(before))
}

fn alone() -> std::sync::MutexGuard<'static, ()> {
    ONE.lock().unwrap_or_else(|e| e.into_inner())
}

fn eq(n: &str, v: &str) -> Matcher {
    Matcher::new(n, MatchOp::Eq, v)
}
fn re(n: &str, v: &str) -> Matcher {
    Matcher::new(n, MatchOp::Re, v)
}
fn read(matchers: Vec<Matcher>, min_ts: i64, max_ts: i64) -> FetchRange {
    FetchRange { matchers, min_ts, max_ts }
}

const MINUTE: i64 = 60_000;

/// Three metrics, the middle one with several pieces of series; label sets of every length up to
/// about 150 bytes.
fn defs() -> Vec<SeriesDef> {
    let mut out = Vec::new();
    for (name, n) in [("a_small", 300usize), ("x_many", 3000), ("z_last", 900)] {
        for i in 0..n {
            let note = "n".repeat(i % 97);
            let l = [("__name__", name.to_string()), ("ns", format!("n{}", i % 20)), ("pod", format!("p{i:05}")), ("note", note)];
            out.push(SeriesDef::new(l));
        }
    }
    out
}

/// One segment: its series, their samples and its two files, the series file in one row group and
/// the sample file in row groups of 500 rows.
struct Segment {
    held: Vec<usize>,
    at: i64,
    series: Vec<u8>,
    samples: Vec<u8>,
    index: String,
}

/// The time of sample `m` (0 or 1) of series `i` in a segment that starts at `at`: the series of one
/// file do not share their first and last times, so times read from another row show.
fn time_of(at: i64, i: usize, m: i64) -> i64 {
    at + m * MINUTE + (i % 7) as i64 * 5_000
}

/// Three segments, two minutes apart, each without another third of the series, two samples a series.
fn segments(defs: &[SeriesDef]) -> Vec<Segment> {
    (0..3usize)
        .map(|k| {
            let held: Vec<usize> = (0..defs.len()).filter(|i| (i + k) % 3 != 0).collect();
            let at = MID + 2 * k as i64 * MINUTE;
            let mine: Vec<SeriesDef> = held.iter().map(|i| defs[*i].clone()).collect();
            let rows: Vec<Row> = (0..held.len()).flat_map(|j| [0, 1].map(|m| Row::new(j as u32, time_of(at, held[j], m), held[j] as f64 + m as f64))).collect();
            let b = batch::encode(&mine, &rows).unwrap();
            let one = encode_segment_with(&[&b], &WriteOptions::default()).unwrap();
            let cut = encode_segment_with(&[&b], &WriteOptions { max_row_group_rows: 500, ..Default::default() }).unwrap();
            let series = one.into_iter().find(|f| f.table == Table::MetricSeries).unwrap();
            let samples = cut.into_iter().find(|f| f.table == Table::MetricSamples).unwrap();
            assert_eq!(FileIndex::from_json(&series.index).unwrap().row_groups.len(), 1);
            assert!(series.rows > 2 * 1024, "several pieces");
            Segment { held, at, series: series.bytes, samples: samples.bytes, index: samples.index }
        })
        .collect()
}

fn reads() -> Vec<Vec<FetchRange>> {
    let (t0, t5) = (MID, MID + 5 * MINUTE);
    let x = || eq("__name__", "x_many");
    vec![
        vec![read(vec![x(), re("pod", "p00.*")], t0, t5)],
        vec![read(vec![x(), eq("ns", "n3")], t0 + 2 * MINUTE, t0 + 3 * MINUTE)],
        vec![read(vec![x()], t0, t5), read(vec![eq("__name__", "z_last"), Matcher::new("note", MatchOp::Ne, "")], t0 + MINUTE, t0 + 2 * MINUTE)],
        vec![read(vec![eq("ns", "n5")], t0, t0 + MINUTE)],
        vec![read(vec![eq("__name__", "a_small")], t0, t5)],
        vec![read(vec![re("__name__", ".+")], t0, t5), read(vec![re("__name__", "[ax].*")], t0, t5)],
        vec![read(vec![x(), eq("pod", "p01234")], t0, t5), read(vec![x(), eq("pod", "p01235")], t0, t0), read(vec![x(), re("pod", ".*4")], t0 + 4 * MINUTE, t5)],
        vec![read(vec![x(), eq("pod", "nothing")], t0, t5)],
        vec![read(vec![x(), eq("ns", "n3")], t0 - 10 * MINUTE, t0 - MINUTE)],
    ]
}

/// Which of `defs` a read selects, whatever their times.
fn taken(r: &FetchRange, defs: &[SeriesDef]) -> Vec<bool> {
    let ms: Vec<_> = r.matchers.iter().map(|m| m.compile().unwrap()).collect();
    defs.iter().map(|d| ms.iter().all(|m| m.matches(&d.labels))).collect()
}

fn name_of(d: &SeriesDef) -> &str {
    &d.labels.iter().find(|(n, _)| n == "__name__").unwrap().1
}

#[test]
fn every_row_keeps_its_labels_whatever_the_piece() {
    let _one = alone();
    let defs = defs();
    let segs = segments(&defs);
    let input = ScanInput {
        series_files: segs.iter().map(|s| &s.series[..]).collect(),
        sample_files: segs.iter().map(|s| &s.samples[..]).collect(),
        tail_batches: vec![],
    };
    for rs in reads() {
        let takes: Vec<Vec<bool>> = rs.iter().map(|r| taken(r, &defs)).collect();
        for (r, takes) in rs.iter().zip(&takes) {
            // What was written: per series, its samples in the range.
            let mut want: Vec<(Labels, Vec<(i64, f64)>)> = Vec::new();
            for (i, d) in defs.iter().enumerate().filter(|(i, _)| takes[*i]) {
                let mut pts: Vec<(i64, f64)> = Vec::new();
                for s in segs.iter().filter(|s| s.held.contains(&i)) {
                    pts.extend([0, 1].map(|m| (time_of(s.at, i, m), i as f64 + m as f64)));
                }
                pts.retain(|(t, _)| *t >= r.min_ts && *t <= r.max_ts);
                if !pts.is_empty() {
                    want.push((d.labels.clone(), pts));
                }
            }
            want.sort_by(|a, b| a.0.cmp(&b.0));
            let ms: Vec<viz_storage::Matcher> = r.matchers.iter().map(viz_query::to_storage_matcher).collect();
            let got = viz_storage::select(&input, &ms, r.min_ts, r.max_ts).unwrap();
            let got: Vec<(Labels, Vec<(i64, f64)>)> = got.into_iter().map(|s| (s.labels, s.ts.into_iter().zip(s.values).collect())).collect();
            assert!(got == want, "select {r:?}: {} series, {} written", got.len(), want.len());
            // The listing of series (no range lies between the two samples a series has in a file, so
            // its times there say what its samples do).
            let listed = viz_query::series(&input, std::slice::from_ref(&r.matchers), r.min_ts, r.max_ts).unwrap();
            assert!(listed == want.iter().map(|w| w.0.clone()).collect::<Vec<_>>(), "series {r:?}");
        }
        // The readers of a split: together, every sample of the reads once.
        let key = SplitKey::default();
        let mut seen: BTreeSet<(i64, i64)> = BTreeSet::new();
        let mut rows = 0;
        for part in 0..4 {
            let x = split::extract(&input.series_files, &input.sample_files, &key, part, 4, &rs).unwrap();
            rows += x.rows;
            if x.batch.is_empty() {
                continue;
            }
            let b = batch::decode(&x.batch).unwrap();
            for s in b.series() {
                let d = defs.iter().find(|d| d.series_id == s.series_id).unwrap();
                assert!(s.labels.iter().map(|(n, v)| (n.to_string(), v.to_string())).eq(d.labels.iter().cloned()), "extract {rs:?}");
                assert_eq!(SplitKey::part_of(s.series_id as u64, 4), part);
            }
            seen.extend((0..b.n_rows()).map(|i| (b.series()[b.series_idx(i) as usize].series_id, b.ts(i))));
        }
        let want: BTreeSet<(i64, i64)> = segs
            .iter()
            .flat_map(|s| s.held.iter().flat_map(move |i| [0, 1].map(|m| (*i, time_of(s.at, *i, m)))))
            .filter(|(i, t)| rs.iter().zip(&takes).any(|(r, takes)| takes[*i] && *t >= r.min_ts && *t <= r.max_ts))
            .map(|(i, t)| (defs[i].series_id, t))
            .collect();
        assert_eq!(seen, want, "extract {rs:?}");
        assert!(rows >= want.len() as u64);
    }
}

/// The first file has the series with small ids, the second has all: whole pieces of it hold only
/// series known from the first, whose labels are passed over, and the pieces after them hold new ones.
#[test]
fn labels_are_the_series_own_after_pieces_that_were_passed_over() {
    let _one = alone();
    let mut all: Vec<SeriesDef> = defs().into_iter().filter(|d| name_of(d) == "x_many").collect();
    all.sort_by_key(|d| d.series_id);
    let few = &all[..2100];
    let files: Vec<_> = [few, &all[..]]
        .iter()
        .enumerate()
        .map(|(k, held)| {
            let rows: Vec<Row> = (0..held.len()).map(|j| Row::new(j as u32, MID + k as i64 * MINUTE, 1.0)).collect();
            encode_segment_with(&[&batch::encode(held, &rows).unwrap()], &WriteOptions::default()).unwrap()
        })
        .collect();
    let of = |t: Table| files.iter().map(|f| f.iter().find(|x| x.table == t).unwrap()).collect::<Vec<_>>();
    let (series, samples) = (of(Table::MetricSeries), of(Table::MetricSamples));
    let input = ScanInput { series_files: series.iter().map(|f| &f.bytes[..]).collect(), sample_files: samples.iter().map(|f| &f.bytes[..]).collect(), tail_batches: vec![] };
    let r = read(vec![eq("__name__", "x_many"), re("pod", "p0[01].*")], MID, MID + MINUTE);
    let mut want: Vec<Labels> = all.iter().zip(taken(&r, &all)).filter(|(_, t)| *t).map(|(d, _)| d.labels.clone()).collect();
    want.sort();
    assert!(want.len() > 1000);
    let ms: Vec<viz_storage::Matcher> = r.matchers.iter().map(viz_query::to_storage_matcher).collect();
    let mut got: Vec<Labels> = viz_storage::select(&input, &ms, r.min_ts, r.max_ts).unwrap().into_iter().map(|s| s.labels).collect();
    got.sort();
    assert!(got == want, "select");
    assert!(viz_query::series(&input, std::slice::from_ref(&r.matchers), r.min_ts, r.max_ts).unwrap() == want, "series");
    let index: Vec<&str> = samples.iter().map(|f| &f.index[..]).collect();
    let plan = sample_plan(&input.series_files, &index, std::slice::from_ref(&r), None, None, 0).unwrap();
    let carrier = plan.carrier.unwrap();
    let b = batch::decode(&carrier).unwrap();
    let mut carried: Vec<Labels> = b.series().iter().map(|s| s.labels.iter().map(|(n, v)| (n.to_string(), v.to_string())).collect()).collect();
    carried.sort();
    assert!(carried == want, "the carrier");
}

#[test]
fn the_plan_is_the_one_made_by_looking_at_every_series() {
    let _one = alone();
    let defs = defs();
    let segs = segments(&defs);
    let series: Vec<&[u8]> = segs.iter().map(|s| &s.series[..]).collect();
    let index: Vec<&str> = segs.iter().map(|s| &s.index[..]).collect();
    let parsed: Vec<FileIndex> = index.iter().map(|t| FileIndex::from_json(t).unwrap()).collect();
    assert!(parsed.iter().all(|i| i.row_groups.len() > 8));
    // The series whose key each row group may hold.
    let near: Vec<Vec<Vec<usize>>> = parsed
        .iter()
        .map(|ix| ix.row_groups.iter().map(|g| (0..defs.len()).filter(|i| g.may_hold(name_of(&defs[*i]).as_bytes(), &[(defs[*i].series_id, defs[*i].series_id)])).collect()).collect())
        .collect();
    let holds: Vec<BTreeSet<usize>> = segs.iter().map(|s| s.held.iter().copied().collect()).collect();
    let key = SplitKey::default();
    let mut ranged = 0;
    for rs in reads() {
        let takes: Vec<Vec<bool>> = rs.iter().map(|r| taken(r, &defs)).collect();
        for pairs in [None, Some(vec![Some(0), Some(1), Some(2)]), Some(vec![Some(0), None, Some(2)]), Some(vec![None, Some(1), Some(9)])] {
            for part in [None, Some(0u32), Some(1), Some(2)] {
                for gap in [0u64, 1 << 14] {
                    let mine = |i: usize| part.is_none_or(|p| SplitKey::part_of(defs[i].series_id as u64, 3) == p);
                    // Distinct series a read selects that a file has in its time.
                    let per_read: Vec<u64> = rs
                        .iter()
                        .zip(&takes)
                        .map(|(r, takes)| {
                            let on = |s: &Segment, i: usize| time_of(s.at, i, 0) <= r.max_ts && time_of(s.at, i, 1) >= r.min_ts;
                            (0..defs.len()).filter(|i| takes[*i] && mine(*i) && (0..3).any(|k| on(&segs[k], *i) && holds[k].contains(i))).count() as u64
                        })
                        .collect();
                    let mut sure = 0;
                    let files: Vec<FilePlan> = parsed
                        .iter()
                        .enumerate()
                        .map(|(f, ix)| {
                            let from: Vec<usize> = match pairs.as_ref().and_then(|p| p[f]).filter(|s| *s < 3) {
                                Some(s) => vec![s],
                                None => vec![0, 1, 2],
                            };
                            let mut groups = Vec::new();
                            let mut rows = 0;
                            for (g, rg) in ix.row_groups.iter().enumerate() {
                                let mut uses = 0;
                                for (r, takes) in rs.iter().zip(&takes) {
                                    let here: Vec<bool> = near[f][g].iter().filter(|i| from.iter().any(|k| holds[*k].contains(i))).map(|i| takes[*i] && mine(*i)).collect();
                                    uses += u64::from(rg.overlaps(r.min_ts, r.max_ts) && here.contains(&true));
                                    let looked_at = rg.min_name == rg.max_name || rs.iter().any(|r| r.matchers.iter().all(|m| m.name != "__name__" || m.op != MatchOp::Eq));
                                    if looked_at && r.min_ts <= rg.min_ts && rg.max_ts <= r.max_ts && here.contains(&true) && !here.contains(&false) {
                                        sure += rg.rows;
                                    }
                                }
                                if uses > 0 {
                                    groups.push(g);
                                    rows += rg.rows * uses;
                                }
                            }
                            let size = ix.foot.map(|(o, l)| o + l).unwrap();
                            let read = match ix.byte_ranges(&groups, gap).unwrap() {
                                _ if groups.is_empty() => FileRead::Skip,
                                r if 2 * r.iter().map(|x| x.1).sum::<u64>() >= size => FileRead::Whole,
                                r => FileRead::Ranges(r),
                            };
                            ranged += u32::from(matches!(read, FileRead::Ranges(_)));
                            FilePlan { read, rows: Some(rows) }
                        })
                        .collect();
                    let pf = part.map(|part| PartFilter { key: &key, part, parts: 3 });
                    let got = sample_plan(&series, &index, &rs, pf, pairs.as_deref(), gap).unwrap();
                    let what = format!("{rs:?}, pairs {pairs:?}, part {part:?}");
                    assert_eq!(got.per_read, per_read, "{what}");
                    assert_eq!(got.series, per_read.iter().sum::<u64>(), "{what}");
                    assert_eq!(got.files, files, "{what}");
                    // The label sets of the series some read selects, once each; unknown when names alone select.
                    let by_name = rs.iter().all(|r| r.matchers.iter().all(|m| m.name == "__name__" && m.op == MatchOp::Eq));
                    let selected = (0..defs.len()).filter(|i| mine(*i) && takes.iter().any(|t| t[*i]) && (0..3).any(|k| holds[k].contains(i)));
                    assert_eq!(got.label_bytes, (!by_name).then(|| selected.map(|i| split::label_bytes(&defs[i].labels)).sum::<u64>()), "{what}");
                    assert_eq!(got.sure, None, "{what}");
                    if part.is_none() {
                        let counted = counted_plan(&series, &index, &rs, pairs.as_deref(), gap).unwrap();
                        assert_eq!((counted.files, counted.per_read, counted.sure), (files, per_read, Some(sure)), "{what}");
                    }
                }
            }
        }
    }
    assert!(ranged > 40, "row groups are left out: {ranged}");
}

/// `n` series of one metric with label sets of about 600 bytes, and 200 of another, in one row
/// group of one file each.
fn rich(n: usize) -> (Vec<u8>, Vec<u8>, String, usize) {
    let mut defs: Vec<SeriesDef> = Vec::with_capacity(n + 200);
    let mut text = 0;
    for i in 0..n + 200 {
        let mut l: Vec<(String, String)> = vec![("__name__".into(), if i < n { "large_bucket" } else { "small" }.into()), ("pod".into(), format!("p{i:06}")), ("ns".into(), format!("n{}", i % 10))];
        l.extend((0..9).map(|k| (format!("resource_attribute_{k}"), format!("some-value-that-every-series-has-{k}-{}", i % 50))));
        text += l.iter().map(|(a, b)| a.len() + b.len() + 6).sum::<usize>();
        defs.push(SeriesDef::new(l));
    }
    let mut parts: Vec<Vec<u8>> = Vec::new();
    for c in defs.chunks(2000) {
        let rows: Vec<Row> = (0..c.len()).map(|j| Row::new(j as u32, MID, j as f64)).collect();
        parts.push(batch::encode(c, &rows).unwrap());
    }
    let files = encode_segment_with(&parts.iter().map(|b| &b[..]).collect::<Vec<_>>(), &WriteOptions::default()).unwrap();
    let index = files[0].index.clone();
    let [samples, series] = [0, 1].map(|i| files[i].bytes.clone());
    (series, samples, index, text)
}

#[test]
fn what_is_held_does_not_grow_with_the_label_sets() {
    let _one = alone();
    const MIB: usize = 1 << 20;
    let all = [read(vec![eq("__name__", "large_bucket"), re("ns", "n.*")], MID, MID)];
    let mut held = Vec::new();
    for n in [5_000usize, 60_000] {
        let (series, samples, index, text) = rich(n);
        let (p, bytes) = peak(|| sample_plan(&[&series], &[&index], &all, None, Some(&[Some(0)]), 0).unwrap());
        assert_eq!((p.series, p.files[0].rows), (n as u64, Some(n as u64 + 200)));
        // The carrier: within its bound, and left out when it would pass it.
        assert_eq!(p.carrier.is_some(), n == 5_000, "{n} series, {text} bytes of labels");
        assert!(p.carrier.as_ref().is_none_or(|c| c.len() <= CARRIER_MOST_BYTES + 32 * n));
        drop(p);
        let (_, counted) = peak(|| counted_plan(&[&series], &[&index], &all, Some(&[Some(0)]), 0).unwrap());
        // A few series beside many: the label sets passed over are not held.
        let input = ScanInput { series_files: vec![&series], sample_files: vec![&samples], tail_batches: vec![] };
        let opts = Options { limits: Limits::default(), ..Options::default() };
        let (small, one_place) = peak(|| viz_query::query_range_with(&input, "count(small)", MID, MID, 1000, &opts).unwrap());
        assert_eq!(small.stats.series, 200);
        let (listed, listing) = peak(|| viz_query::label_values_with(&input, "ns", &[eq("__name__", "large_bucket")], MID, MID, &Limits::unlimited()).unwrap());
        assert_eq!(listed.len(), 10);
        // One part of eight: its own label sets, not those of the others in its row groups.
        let (x, extract) = peak(|| split::extract(&input.series_files, &input.sample_files, &SplitKey::default(), 0, 8, &all).unwrap());
        assert!((x.series as usize).abs_diff(n / 8) < n / 40, "{} of {n}", x.series);
        held.push([bytes - series.len(), counted - series.len(), one_place - series.len().max(samples.len()), listing - series.len(), extract - series.len().max(samples.len())]);
        println!("{n} series, {} MiB of labels, series file {} KiB: held beside it (plan, counted, one place, listing, extract) {:?} KiB", text / MIB, series.len() / 1024, held.last().unwrap().map(|b| b / 1024));
        if n == 60_000 {
            assert!(text > 32 * MIB, "{text}");
            // A part with more label bytes than it may hold: it holds that much, its ids and pages, and no more.
            let (e, refused) = peak(|| split::extract_within(&input.series_files, &input.sample_files, &SplitKey::default(), 0, 2, &all, MIB as u64).unwrap_err());
            let refused = refused - series.len().max(samples.len());
            println!("refused: {} KiB, {:?}", refused / 1024, e.limit);
            assert!(e.limit.is_some_and(|l| l.2 > 16 * MIB as u64));
            assert!(refused < 6 * MIB, "a part refused for its label sets: {refused}");
        }
    }
    let [plan, counted, one_place, listing, extract] = held[1];
    // The bounds are the numbers measured (README, "Many series") and a tenth to a half more. All the
    // label sets are 35 MiB, and as many again as they are decoded.
    // The plan: the carrier up to its bound (twice while it grows), 40 bytes a series, and a page
    // of each column. Counted: the same without a carrier, the series' numbers twice while they grow.
    let ids = 60_000 * 40;
    assert!(plan < 3 * CARRIER_MOST_BYTES + ids + 2 * MIB, "plan: {plan}");
    assert!(counted < 2 * ids + 2 * MIB, "counted: {counted}");
    assert!(one_place < 3 * MIB / 2, "a small metric beside a large one: {one_place}");
    // One short value a series, its id twice, and what the lists have to grow.
    assert!(listing < 60_000 * 200 + 2 * MIB, "listing one label: {listing}");
    // A part's label sets as they are decoded, twice (the series it looks for and those found),
    // and written, twice.
    assert!(extract < 7_500 * 4_500 + 2 * MIB, "extract: {extract}");
}
