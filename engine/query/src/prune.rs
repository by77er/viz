//! File pruning from the ledger's index fragments (`viz_storage::FileIndex`).
//!
//! A query Worker gets the live files of a time range from the ledger, each with its
//! index fragment. Before fetching anything it asks here which files the fetch plan can
//! possibly read. The engine owns the fragment's format, so the decision lives here.
use crate::catalog;
use crate::error::QueryError;
use crate::plan::FetchRange;
use crate::split::SplitKey;
use std::cell::RefCell;
use std::collections::{BTreeSet, HashMap};
use viz_promql::{CompiledMatcher, MatchOp, NAME_LABEL};
use viz_storage::batch::{Encoder, Row};
use viz_storage::{FileIndex, RowGroupIndex};

/// For each index fragment (one per file, of either table): `true` if the file may hold
/// a row some range of the plan reads, `false` if it provably holds none and need not
/// be fetched.
///
/// A row group can contribute to a range only if its time span overlaps the range and,
/// when the range has an equality matcher on `__name__`, the name lies within the row
/// group's `[min_name, max_name]` (both exact, byte order). A file is skipped only when
/// no row group can contribute to any range. Everything else keeps the file: other
/// matcher kinds are not used, and a fragment that does not parse is kept (a file is
/// never skipped on a guess).
///
/// The same rule is sound for `metric_series` files: a series with a sample in the
/// range in this file has a row whose `[min_ts, max_ts]` covers that sample, so the
/// series row group overlaps whenever the sample row group does.
///
/// Guarantee (tested as `skipping_files_never_changes_a_result`): evaluating over only
/// the files marked `true` gives the same result as evaluating over all of them.
pub fn files_needed(indexes: &[&str], ranges: &[FetchRange]) -> Vec<bool> {
    scan_rows(indexes, ranges).into_iter().map(|rows| rows != Some(0)).collect()
}

/// For each index fragment: an upper bound on the rows a read of `ranges` decodes from
/// the file, or `None` if the fragment does not parse (the bound is then unknown and the
/// file must be read). `Some(0)` is exactly the "skip" of [`files_needed`].
///
/// The bound is the row count of every row group that may contribute to a range, summed
/// over the ranges (a row group two ranges touch is decoded once for each). For a
/// `metric_samples` file this bounds the samples a query can load from it, so a caller
/// can refuse a query that would decode too much BEFORE fetching anything: the limits on
/// loaded samples only fire once a selector's samples are in memory.
pub fn scan_rows(indexes: &[&str], ranges: &[FetchRange]) -> Vec<Option<u64>> {
    // The name each range is pinned to, if any. Two different equalities match nothing,
    // but that is the evaluator's business; here either may be used.
    let names: Vec<Option<&str>> = ranges
        .iter()
        .map(|r| r.matchers.iter().find(|m| m.name == NAME_LABEL && m.op == MatchOp::Eq).map(|m| m.value.as_str()))
        .collect();
    indexes
        .iter()
        .map(|text| {
            let index = FileIndex::from_json(text).ok()?;
            let mut rows = 0u64;
            for g in &index.row_groups {
                for (r, name) in ranges.iter().zip(&names) {
                    if g.min_ts <= r.max_ts
                        && g.max_ts >= r.min_ts
                        && name.is_none_or(|n| n.as_bytes() >= g.min_name.as_bytes() && n.as_bytes() <= g.max_name.as_bytes())
                    {
                        rows = rows.saturating_add(g.rows);
                    }
                }
            }
            Some(rows)
        })
        .collect()
}

// ───────────────────────── reading part of a file ─────────────────────────

/// Ranges less than this many bytes apart are read as one (contracts/TABLES.md, "Reading
/// part of a file"). A range read costs about one round trip whatever its size below
/// 1 MB, so reading 64 KiB too many beats a second read.
pub const RANGE_GAP: u64 = 64 << 10;

/// How a caller should read one file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FileRead {
    /// Nothing in the file is needed.
    Skip,
    /// The whole object: the fragment has no footer location (written before 2026-11-19)
    /// or does not parse, or the ranges would cover at least half of the file anyway.
    Whole,
    /// These `(offset, length)` ranges, sorted and disjoint: the footer and the row groups
    /// needed. The engine takes them as a sparse file container (`viz_storage::sparse`).
    Ranges(Vec<(u64, u64)>),
}

/// One file's plan.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FilePlan {
    pub read: FileRead,
    /// The rows of the row groups the reads may decode, each row group once per read that
    /// may use it (the bound of [`scan_rows`], narrowed); `None` when the fragment does not
    /// parse.
    pub rows: Option<u64>,
}

impl FilePlan {
    /// Bytes a caller fetches for this plan (`size` is the object's size).
    pub fn bytes(&self, size: u64) -> u64 {
        match &self.read {
            FileRead::Skip => 0,
            FileRead::Whole => size,
            FileRead::Ranges(r) => r.iter().map(|x| x.1).sum(),
        }
    }
}

/// What a set of reads needs of a list of files.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct ReadPlan {
    pub files: Vec<FilePlan>,
    /// Series the reads select, summed over the reads as `max_series` counts them: per read,
    /// the distinct series whose labels match and that are in the read's time range in some
    /// series file (decided per file). Exact for the lake; the tail is not in it.
    pub series: u64,
    /// The same per read, in the order of `reads`.
    pub per_read: Vec<u64>,
    /// What the label sets of the series some read selects take ([`crate::split::label_bytes`]), each
    /// series once: what the parts of a split hold together. `None` when every read selects by the
    /// metric's name alone: no label set was read then.
    pub label_bytes: Option<u64>,
    /// Of the rows in `files`, those that are certainly samples the reads load, as they are
    /// stored (one that is in two files counts twice): row groups that lie inside a read's times
    /// and hold no series it does not select. With the sum of [`FilePlan::rows`] this bounds what
    /// the reads load of the lake from both sides. Only from [`counted_plan`].
    pub sure: Option<u64>,
    /// When every read selects by more than its metric's name (so every label set was
    /// parsed): a `VZB1` batch whose series table holds exactly the series some read
    /// selects, with one row each at a timestamp no read covers. Evaluating over the planned
    /// sample files with this batch first among the tail batches, and no series files, gives
    /// the same result as with the series files (the extract's carrier, `crate::split`): the
    /// series are then not resolved a second time, and the series files need not be held.
    /// `None` too when it would be larger than [`CARRIER_MOST_BYTES`].
    pub carrier: Option<Vec<u8>>,
}

/// Most bytes of label sets kept for [`ReadPlan::carrier`]. Only a query that runs in one place
/// uses it; a query over more series than fit runs over leaves, which read the label sets of
/// their own parts, so nothing is lost by letting them go.
pub const CARRIER_MOST_BYTES: usize = 8 << 20;

/// Which row groups of one fragment the reads use, and the rows they decode.
fn groups_of(index: &FileIndex, uses: &dyn Fn(usize, &RowGroupIndex) -> u64) -> (Vec<usize>, u64) {
    let mut groups = Vec::new();
    let mut rows = 0u64;
    for (g, rg) in index.row_groups.iter().enumerate() {
        let k = uses(g, rg);
        if k > 0 {
            groups.push(g);
            rows = rows.saturating_add(rg.rows.saturating_mul(k));
        }
    }
    (groups, rows)
}

fn decide(index: &FileIndex, groups: &[usize], rows: u64, gap: u64) -> FilePlan {
    if groups.is_empty() {
        return FilePlan { read: FileRead::Skip, rows: Some(0) };
    }
    let read = match index.byte_ranges(groups, gap) {
        Some(r) => {
            let size = index.foot.map_or(0, |(o, l)| o + l);
            let held: u64 = r.iter().map(|x| x.1).sum();
            if held.saturating_mul(2) >= size {
                FileRead::Whole
            } else {
                FileRead::Ranges(r)
            }
        }
        None => FileRead::Whole,
    };
    FilePlan { read, rows: Some(rows) }
}

const ANY_SID: [(i64, i64); 1] = [(i64::MIN, i64::MAX)];

/// From the fragments alone: the row groups each file's reads may use by time and, where
/// a read pins `__name__` with `=`, by name; the rows they decode (exactly [`scan_rows`])
/// and the byte ranges to fetch. For either table; no series are resolved.
pub fn file_plan(indexes: &[&str], ranges: &[FetchRange], gap: u64) -> Vec<FilePlan> {
    let names: Vec<Option<&str>> = ranges
        .iter()
        .map(|r| r.matchers.iter().find(|m| m.name == NAME_LABEL && m.op == MatchOp::Eq).map(|m| m.value.as_str()))
        .collect();
    indexes
        .iter()
        .map(|text| {
            let Ok(index) = FileIndex::from_json(text) else { return FilePlan { read: FileRead::Whole, rows: None } };
            let (groups, rows) = groups_of(&index, &|_, g| {
                ranges.iter().zip(&names).filter(|(r, n)| g.overlaps(r.min_ts, r.max_ts) && n.is_none_or(|n| g.may_hold(n.as_bytes(), &ANY_SID))).count() as u64
            });
            decide(&index, &groups, rows, gap)
        })
        .collect()
}

/// One part of a split: only series whose split key falls in part `part` of `parts`.
#[derive(Debug, Clone, Copy)]
pub struct PartFilter<'a> {
    pub key: &'a SplitKey,
    pub part: u32,
    pub parts: u32,
}

/// Series-level pruning (query/CARDINALITY.md, item 2): resolve each read's matchers
/// against the `metric_series` files (whole or sparse; `series_files`), keep the series of
/// `part` if given, and plan each `metric_samples` file (`indexes`: their fragments) to
/// fetch only the footer and the row groups whose key range can hold one of those series
/// and whose time overlaps the read (`viz_storage::RowGroupIndex::may_hold`).
///
/// `series_files` must describe every series of the sample files (the files written with
/// them, as for `viz_storage::select`). A read whose only matcher is `__name__ = x` needs no
/// labels: every series of `x` is wanted. `pairs`, when given, names for each sample file the
/// series file written with it (`contracts/TABLES.md`, "Pairing"), which lists exactly the
/// series that file holds: a sample file is then planned for the selected series of its own
/// series file only (a series of another shard or another time is not looked for in it).
/// Without a pair, a sample file is planned for every selected series.
///
/// The rows of the series files are gone through once and not kept: held are the id and one number
/// a series, a mark a row group, and the carrier within its bound (README, "Many series").
///
/// Guarantee (tested as `the_sample_plan_never_changes_a_result`): evaluating over the
/// sample files read as planned (skipped, whole, or as sparse files of the ranges) gives the
/// same result as over the whole files.
pub fn sample_plan(
    series_files: &[&[u8]],
    indexes: &[&str],
    reads: &[FetchRange],
    part: Option<PartFilter<'_>>,
    pairs: Option<&[Option<usize>]>,
    gap: u64,
) -> Result<ReadPlan, QueryError> {
    resolve(series_files, indexes, reads, part, pairs, gap, false)
}

/// [`sample_plan`] of the whole query, with [`ReadPlan::sure`]: what [`crate::foresee`] judges.
/// Its own call, because telling the two apart also looks for the series that are not selected.
pub fn counted_plan(series_files: &[&[u8]], indexes: &[&str], reads: &[FetchRange], pairs: Option<&[Option<usize>]>, gap: u64) -> Result<ReadPlan, QueryError> {
    resolve(series_files, indexes, reads, None, pairs, gap, true)
}

/// One read, with what is known of the series it selects.
struct Read {
    ms: Vec<CompiledMatcher>,
    name: Option<Vec<u8>>,
    /// Only `__name__ = x`: no labels needed.
    name_only: bool,
    min_ts: i64,
    max_ts: i64,
    /// Distinct series it selects that are in its time range in some file.
    series: u64,
}

/// What one read makes of one series.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
enum Takes {
    No,
    Yes,
    /// Yes, and it is in [`Read::series`].
    Counted,
}

/// A sample file while the series go by: which of its row groups may hold a series a read selects
/// (`wanted`), and which one that it does not (`other`), by read and then by row group.
struct Marks {
    index: FileIndex,
    wanted: Vec<Vec<bool>>,
    other: Vec<Vec<bool>>,
}

impl Marks {
    fn new(index: FileIndex, reads: usize) -> Marks {
        let none = vec![vec![false; index.row_groups.len()]; reads];
        Marks { index, wanted: none.clone(), other: none }
    }

    /// `sids`: sorted, of metric `name`.
    fn mark(&mut self, read: usize, wanted: bool, name: &[u8], sids: &[(i64, i64)]) {
        let list = if wanted { &mut self.wanted[read] } else { &mut self.other[read] };
        for (g, m) in self.index.row_groups.iter().zip(list) {
            if !*m && g.may_hold(name, sids) {
                *m = true;
            }
        }
    }
}

/// Rows of the series files gathered before the marks are made: enough that a mark is not made for
/// a row at a time, few enough to be nothing.
const RUN_ROWS: usize = 1024;

/// The reads against the rows of the series files, one row at a time.
struct Resolver<'a> {
    reads: Vec<Read>,
    part: Option<PartFilter<'a>>,
    /// The `without` labels as they are written in a label set's JSON text.
    needles: Vec<Vec<u8>>,
    /// Also mark what is not selected ([`ReadPlan::sure`]).
    count: bool,
    /// series_id -> its place in `kinds`, decided once from its labels: the same series comes back
    /// in file after file of a day.
    known: HashMap<i64, u32>,
    /// What the reads make of a series, each combination that occurs once.
    kinds: Vec<Vec<Takes>>,
    kind_at: HashMap<Vec<Takes>, u32>,
    /// `None`: the fragment does not parse.
    samples: Vec<Option<Marks>>,
    /// The sample files written with each series file, and those with no series file here.
    paired: Vec<Vec<usize>>,
    loose: Vec<usize>,
    /// Rows of one series file under `run_name`: id, kind, and whether it was new.
    run: Vec<(i64, u32, bool)>,
    run_name: Vec<u8>,
    label_bytes: u64,
    carrier: Option<Encoder>,
}

impl Resolver<'_> {
    /// As canonical JSON keys, `"name":` can only occur in the labels text as a key (a quote inside
    /// a value is escaped), so a text without any `without` label needs no parse to place the series:
    /// its split key is its series_id.
    fn carries(&self, json: &[u8]) -> bool {
        self.needles.iter().any(|n| json.windows(n.len()).any(|w| w == &n[..]))
    }

    fn kind(&mut self, k: Vec<Takes>) -> u32 {
        if let Some(i) = self.kind_at.get(&k) {
            return *i;
        }
        let i = self.kinds.len() as u32;
        self.kinds.push(k.clone());
        self.kind_at.insert(k, i);
        i
    }

    /// What the reads make of a series seen for the first time.
    fn decide(&mut self, row: &catalog::SeriesRow<'_>) -> Result<u32, QueryError> {
        let placed_by_labels = self.part.is_some_and(|p| !p.key.without.is_empty()) && self.carries(row.labels_json);
        let parse = placed_by_labels || self.reads.iter().any(|r| !r.name_only);
        let labels = if parse { Some(catalog::parse_labels(row.labels_json)?) } else { None };
        let labels_or = || labels.as_ref().ok_or_else(|| QueryError::internal("sample plan: labels were not read"));
        let mine = match self.part {
            None => true,
            Some(p) if !placed_by_labels => SplitKey::part_of(row.series_id as u64, p.parts) == p.part,
            Some(p) => p.key.part(labels_or()?, p.parts) == p.part,
        };
        let mut takes: Vec<Takes> = Vec::with_capacity(self.reads.len());
        for r in &self.reads {
            let hit = mine
                && if r.name_only {
                    r.name.as_deref() == Some(row.metric_name)
                } else {
                    let l = labels_or()?;
                    r.ms.iter().all(|m| m.matches(l))
                };
            takes.push(if hit { Takes::Yes } else { Takes::No });
        }
        if let (true, Some(l)) = (takes.contains(&Takes::Yes), &labels) {
            self.label_bytes = self.label_bytes.saturating_add(crate::split::label_bytes(l));
        }
        if let (true, Some(e), Some(l)) = (takes.contains(&Takes::Yes), &mut self.carrier, &labels) {
            e.series(row.series_id, l).map_err(|e| QueryError::internal(format!("sample plan: carrier batch: {e}")))?;
            if e.bytes() > CARRIER_MOST_BYTES {
                self.carrier = None;
            }
        }
        Ok(self.kind(takes))
    }

    fn row(&mut self, file: usize, row: &catalog::SeriesRow<'_>) -> Result<(), QueryError> {
        let before = self.known.get(&row.series_id).copied();
        let mut kind = match before {
            Some(k) => k,
            None => self.decide(row)?,
        };
        let in_time = |r: &Read| row.min_ts <= r.max_ts && row.max_ts >= r.min_ts;
        if self.kinds[kind as usize].iter().zip(&self.reads).any(|(t, r)| *t == Takes::Yes && in_time(r)) {
            let mut takes = self.kinds[kind as usize].clone();
            for (t, r) in takes.iter_mut().zip(&mut self.reads) {
                if *t == Takes::Yes && in_time(r) {
                    *t = Takes::Counted;
                    r.series += 1;
                }
            }
            kind = self.kind(takes);
        }
        if before != Some(kind) {
            self.known.insert(row.series_id, kind);
        }
        // Wanted whatever its time here: the row groups' own times decide.
        if self.count || self.kinds[kind as usize].iter().any(|t| *t != Takes::No) {
            if self.run_name != row.metric_name || self.run.len() >= RUN_ROWS {
                self.mark_run(file);
                self.run_name.clear();
                self.run_name.extend_from_slice(row.metric_name);
            }
            self.run.push((row.series_id, kind, before.is_none()));
        }
        Ok(())
    }

    /// Marks the row groups that may hold the series of the run: of the sample files written with
    /// `file`, and, for a series not seen before, of those with no series file here.
    fn mark_run(&mut self, file: usize) {
        self.run.sort_unstable_by_key(|r| r.0);
        let mut sids: Vec<(i64, i64)> = Vec::new();
        for read in 0..self.reads.len() {
            for wanted in [true, false] {
                if !wanted && !self.count {
                    continue;
                }
                for (files, only_new) in [(&self.paired[file], false), (&self.loose, true)] {
                    if files.is_empty() {
                        continue;
                    }
                    sids.clear();
                    sids.extend(self.run.iter().filter(|(_, k, new)| (*new || !only_new) && (self.kinds[*k as usize][read] != Takes::No) == wanted).map(|r| (r.0, r.0)));
                    if sids.is_empty() {
                        continue;
                    }
                    for i in files {
                        if let Some(m) = &mut self.samples[*i] {
                            m.mark(read, wanted, &self.run_name, &sids);
                        }
                    }
                }
            }
        }
        self.run.clear();
    }
}

fn resolve(
    series_files: &[&[u8]],
    indexes: &[&str],
    reads: &[FetchRange],
    part: Option<PartFilter<'_>>,
    pairs: Option<&[Option<usize>]>,
    gap: u64,
    count: bool,
) -> Result<ReadPlan, QueryError> {
    let rs: Vec<Read> = reads
        .iter()
        .map(|r| {
            let ms = r.matchers.iter().map(|m| m.compile()).collect::<Result<Vec<_>, _>>().map_err(QueryError::from_promql)?;
            let name = r.matchers.iter().find(|m| m.name == NAME_LABEL && m.op == MatchOp::Eq).map(|m| m.value.as_bytes().to_vec());
            let name_only = name.is_some() && r.matchers.iter().all(|m| m.name == NAME_LABEL && m.op == MatchOp::Eq);
            Ok(Read { ms, name, name_only, min_ts: r.min_ts, max_ts: r.max_ts, series: 0 })
        })
        .collect::<Result<_, QueryError>>()?;
    let needles: Vec<Vec<u8>> = part
        .map(|p| {
            p.key
                .without
                .iter()
                .map(|w| {
                    let mut s = String::new();
                    viz_storage::json::write_string(&mut s, w);
                    s.push(':');
                    s.into_bytes()
                })
                .collect()
        })
        .unwrap_or_default();
    let need_labels = !needles.is_empty() || rs.iter().any(|r| !r.name_only);
    let names: Option<BTreeSet<Vec<u8>>> = rs.iter().map(|r| r.name.clone()).collect();
    let want = |n: &[u8]| names.as_ref().is_none_or(|s| s.contains(n));
    let want_range = |lo: &[u8], hi: &[u8]| lo > hi || names.as_ref().is_none_or(|s| s.range(lo.to_vec()..=hi.to_vec()).next().is_some());

    // The selected series' labels, for the carrier: only when every read parses labels, there is a
    // time no read covers, and something will be evaluated with it (a plan evaluates nothing).
    let nowhere = crate::split::outside(reads).filter(|_| !count && part.is_none() && !rs.is_empty() && rs.iter().all(|r| !r.name_only));
    let samples: Vec<Option<Marks>> = indexes.iter().map(|text| FileIndex::from_json(text).ok().map(|i| Marks::new(i, rs.len()))).collect();
    let (mut paired, mut loose) = (vec![Vec::new(); series_files.len()], Vec::new());
    for i in 0..samples.len() {
        match pairs.and_then(|p| p.get(i).copied().flatten()).filter(|fi| *fi < series_files.len()) {
            Some(fi) => paired[fi].push(i),
            None => loose.push(i),
        }
    }
    let resolver = RefCell::new(Resolver {
        reads: rs,
        part,
        needles,
        count,
        known: HashMap::new(),
        kinds: Vec::new(),
        kind_at: HashMap::new(),
        samples,
        paired,
        loose,
        run: Vec::new(),
        run_name: Vec::new(),
        label_bytes: 0,
        carrier: nowhere.map(|_| Encoder::new()),
    });
    // Labels are decoded only where there is an id not decided yet.
    let labels_for = |sids: &[i64]| need_labels && {
        let r = resolver.borrow();
        sids.iter().any(|s| !r.known.contains_key(s))
    };
    for (fi, f) in series_files.iter().enumerate() {
        catalog::for_each_series_with(f, fi, &want_range, &want, &labels_for, &mut |row| resolver.borrow_mut().row(fi, &row))?;
        resolver.borrow_mut().mark_run(fi);
    }
    let Resolver { reads: rs, samples, carrier, label_bytes, .. } = resolver.into_inner();
    let label_bytes = rs.iter().any(|r| !r.name_only).then_some(label_bytes);

    let mut sure = 0u64;
    let mut files = Vec::with_capacity(samples.len());
    for m in &samples {
        let Some(m) = m else {
            files.push(FilePlan { read: FileRead::Whole, rows: None });
            continue;
        };
        // With a name pinned in every read, the series of other metrics were not looked at: a row group
        // that may hold some says nothing.
        for (g, rg) in m.index.row_groups.iter().enumerate().filter(|(_, rg)| count && (names.is_none() || rg.min_name == rg.max_name)) {
            let whole = rs.iter().enumerate().filter(|(k, r)| r.min_ts <= rg.min_ts && rg.max_ts <= r.max_ts && m.wanted[*k][g] && !m.other[*k][g]).count() as u64;
            sure = sure.saturating_add(rg.rows.saturating_mul(whole));
        }
        let (groups, rows) = groups_of(&m.index, &|g, rg| rs.iter().enumerate().filter(|(k, r)| rg.overlaps(r.min_ts, r.max_ts) && m.wanted[*k][g]).count() as u64);
        files.push(decide(&m.index, &groups, rows, gap));
    }
    let carrier = match (carrier, nowhere) {
        (Some(e), Some(nowhere)) => {
            let rows: Vec<Row> = (0..e.n_series()).map(|i| Row::new(i, nowhere, 0.0)).collect();
            Some(e.finish(&rows).map_err(|e| QueryError::internal(format!("sample plan: carrier batch: {e}")))?)
        }
        _ => None,
    };
    let per_read: Vec<u64> = rs.iter().map(|r| r.series).collect();
    Ok(ReadPlan { files, series: per_read.iter().sum(), per_read, label_bytes, sure: count.then_some(sure), carrier })
}

/// The `series_id`s whose split key is in part `part` of `parts` when the key is the
/// `series_id` (`SplitKey::part_of`): sorted, disjoint, inclusive intervals in `i64`
/// order (one, or two when the part spans the sign boundary of the `u64` key space).
pub fn part_sids(part: u32, parts: u32) -> Vec<(i64, i64)> {
    if parts == 0 || part >= parts {
        return Vec::new();
    }
    // Smallest key k with (k * parts) >> 64 == j is ceil(j * 2^64 / parts).
    let first = |j: u32| -> u128 { ((j as u128) << 64).div_ceil(parts as u128) };
    let lo = first(part) as u64;
    let hi = (first(part + 1) - 1) as u64;
    if (lo as i64) <= (hi as i64) {
        vec![(lo as i64, hi as i64)]
    } else {
        // lo < 2^63 <= hi: the part wraps from i64::MAX to i64::MIN.
        vec![(i64::MIN, hi as i64), (lo as i64, i64::MAX)]
    }
}

/// From the fragments alone, for one part of a split: the row groups of each file whose
/// time overlaps a range and whose key range can hold a series of `ranges`' metric (where
/// a range pins `__name__` with `=`) with a `series_id` in the part ([`part_sids`]). Exact
/// for series whose split key is their `series_id`, which is every series that carries
/// none of the key's `without` labels; a reader that finds a series of its part outside
/// this (one that does carry them) must read more, which [`sample_plan`] with the part
/// tells it. A range without a name keeps every row group it overlaps.
pub fn part_plan(indexes: &[&str], ranges: &[FetchRange], part: u32, parts: u32, gap: u64) -> Vec<FilePlan> {
    let sids = part_sids(part, parts);
    let names: Vec<Option<&str>> = ranges
        .iter()
        .map(|r| r.matchers.iter().find(|m| m.name == NAME_LABEL && m.op == MatchOp::Eq).map(|m| m.value.as_str()))
        .collect();
    indexes
        .iter()
        .map(|text| {
            let Ok(index) = FileIndex::from_json(text) else { return FilePlan { read: FileRead::Whole, rows: None } };
            let (groups, rows) = groups_of(&index, &|_, g| {
                ranges.iter().zip(&names).filter(|(r, n)| g.overlaps(r.min_ts, r.max_ts) && n.is_none_or(|n| g.may_hold(n.as_bytes(), &sids))).count() as u64
            });
            decide(&index, &groups, rows, gap)
        })
        .collect()
}
