//! Evaluation: log queries (streams) and metric queries (range aggregations over log
//! ranges, then vector operations evaluated by viz-promql's evaluator).

use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use viz_promql::{EvalHooks, EvalOptions, SeriesV};

use crate::ast::*;
use crate::error::Error;
use crate::labels::{label_string, LabelSet, ERROR, ERR_JSON, ERR_LOGFMT, ERR_SAMPLE};
use crate::pipeline::{unwrap_value, Pipeline, PostFilters};
use crate::source::{LogRow, LogSource, SelectRequest};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Direction {
    Forward,
    Backward,
}

/// Query options. `Default` gives Loki's HTTP API defaults.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Options {
    /// Maximum number of log entries a log query returns. Default 100.
    pub limit: u32,
    /// Order of log entries. Default backward (newest first).
    pub direction: Direction,
    /// Maximum steps of a range query. Default 11 000.
    pub max_steps: usize,
    /// The caller's clock, for the `now` template function (the engine has none).
    pub now_ns: Option<i64>,
    /// Maximum number of series a metric query may hold at once. Default 500 000.
    pub max_series: usize,
    /// Bytes the evaluation may hold beyond its source's rows: the label sets its pipeline
    /// makes (stream keys of a log query, series of a metric query), the entries a log query
    /// keeps, a metric query's samples and points, and what the vector operations make, counted
    /// as each is made ([`Meter`]); past it `Error::Memory`, before the thing is built.
    /// Default: no limit.
    pub max_bytes: u64,
    /// Entries of a log query that share a timestamp and labels are ordered by their line instead
    /// of by arrival: for a store whose rows have no order of arrival, so that the answer does not
    /// depend on where they lie. Default false (arrival).
    pub ties_by_line: bool,
    /// Make the series of a range aggregation for the aggregation directly above it where that
    /// changes nothing ([`merges`]). Default true; false makes every series first (for tests that
    /// compare the two).
    pub merge: bool,
}

impl Default for Options {
    fn default() -> Self {
        Options { limit: 100, direction: Direction::Backward, max_steps: 11_000, now_ns: None, max_series: 500_000, max_bytes: u64::MAX, ties_by_line: false, merge: true }
    }
}

/// The bytes an evaluation holds, counted as each structure is made and refused BEFORE the one
/// that would pass `max` is built (`Options::max_bytes`; design/reviews/signals-end-to-end-r2.md
/// R2-M2: label sets from `regexp` and `label_format` were held uncounted). The charges are at
/// or above what the structures take on a 64-bit target; what is let go is released.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Meter {
    pub max: u64,
    pub used: u64,
    pub peak: u64,
}

impl Meter {
    pub fn new(max: u64) -> Meter {
        Meter { max, used: 0, peak: 0 }
    }
    pub fn charge(&mut self, n: u64, what: &'static str) -> Result<(), Error> {
        let next = self.used.saturating_add(n);
        if next > self.max {
            return Err(Error::Memory { what, max: self.max, used: next });
        }
        self.used = next;
        self.peak = self.peak.max(next);
        Ok(())
    }
    pub fn release(&mut self, n: u64) {
        self.used = self.used.saturating_sub(n);
    }
}

/// Bytes charged for a label set held (its vector, and per label its two strings and their
/// headers).
pub(crate) fn labels_bytes(l: &[(String, String)]) -> u64 {
    32 + l.iter().map(|(k, v)| 56 + (k.len() + v.len()) as u64).sum::<u64>()
}
/// Per entry a log query keeps (its tuple, and room for the vector to double), plus its line.
const ENTRY: u64 = 96;
/// Per sample of a metric query's series (`(i64, f64)`, and room to double).
const SAMPLE: u64 = 32;
/// Per point of a range aggregation's output (`Option<f64>`).
const POINT: u64 = 16;
/// Per series or key (map entry, vector header).
const SLOT: u64 = 64;

/// What the query read and returned.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Stats {
    /// `select` calls made.
    pub selects: u64,
    /// Rows read from the source inside the requested ranges.
    pub lines_processed: u64,
    /// Bytes of those rows' lines.
    pub bytes_processed: u64,
    /// Entries (log queries) or samples (metric queries) after the pipeline.
    pub entries_after_pipeline: u64,
    /// Entries returned (log queries) or points returned (metric queries).
    pub returned: u64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct StreamOut {
    pub labels: Vec<(String, String)>,
    /// `(timestamp_ns, line)`, in the query's direction.
    pub entries: Vec<(i64, String)>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct SeriesOut {
    pub labels: Vec<(String, String)>,
    /// `(timestamp_ns, value)`, ascending.
    pub points: Vec<(i64, f64)>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Data {
    Streams(Vec<StreamOut>),
    Matrix(Vec<SeriesOut>),
    Vector(Vec<(Vec<(String, String)>, i64, f64)>),
    Scalar(i64, f64),
}

#[derive(Debug, Clone, PartialEq)]
pub struct QueryResult {
    pub data: Data,
    pub stats: Stats,
    /// What `data` is charged by the evaluation's meter (`Options::max_bytes`).
    pub held_bytes: u64,
}

/// The evaluation grid: `start + i * step` for `i < n`.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Grid {
    pub start: i64,
    pub step: i64,
    pub n: usize,
}

impl Grid {
    pub fn t(&self, i: usize) -> i64 {
        self.start.saturating_add((i as i64).saturating_mul(self.step))
    }
    pub fn last(&self) -> i64 {
        self.t(self.n.saturating_sub(1))
    }
}

// ---------- log queries ----------

pub(crate) fn required_clauses(stages: &[Stage]) -> Vec<Vec<String>> {
    let mut out = Vec::new();
    for s in crate::pipeline::order_stages(stages) {
        match s {
            Stage::LineFilter(f) => match f.op {
                LineFilterOp::Contains => {
                    let lits: Option<Vec<String>> = f
                        .args
                        .iter()
                        .map(|a| match a {
                            FilterArg::Str(s) => Some(s.clone()),
                            FilterArg::Ip(_) => None,
                        })
                        .collect();
                    if let Some(l) = lits {
                        out.push(l);
                    }
                }
                LineFilterOp::Pattern if f.args.len() == 1 => {
                    if let FilterArg::Str(p) = &f.args[0] {
                        if let Ok(p) = crate::pattern::Pattern::parse(p, false) {
                            for l in p.literals() {
                                out.push(vec![l.to_string()]);
                            }
                        }
                    }
                }
                _ => {}
            },
            // Stages that rewrite the line end what can be pushed down.
            Stage::LineFormat(_) | Stage::Unpack | Stage::Decolorize => break,
            _ => {}
        }
    }
    out
}

type Labels = Vec<(String, String)>;

struct Entry {
    ts: i64,
    seq: u64,
    slot: usize,
    line: String,
}

/// A log query's answer while rows are given to it, in any order: the best `limit` entries so far.
///
/// The order of entries is total: by time in the query's direction; entries that share a timestamp
/// by their stream's labels (ascending in both directions, as observed in Loki), then by arrival or
/// by line (`Options::ties_by_line`), reversed for backward. So the limit does not depend on the
/// order streams are read in.
pub(crate) struct Lines {
    pipeline: Pipeline,
    line_only: bool,
    ms: Vec<crate::pipeline::StrMatcher>,
    start: i64,
    end: i64,
    limit: usize,
    fwd: bool,
    by_line: bool,
    /// Pass over rows that cannot be among the best (`Feed`); their pipeline is then not run.
    skip: bool,
    /// What is held beyond the source's rows: every distinct label set an entry was made for
    /// (twice: the map's key and the list), and the entries kept (each line a copy), about
    /// 2 x limit of them at most.
    keys: HashMap<Labels, usize>,
    key_list: Vec<Labels>,
    entries: Vec<Entry>,
    seq: u64,
    /// Whether the current stream's labels match, and its slot once an entry took them unchanged.
    matched: bool,
    slot: Option<usize>,
    /// The timestamp of the last of the best, once `limit` entries are kept.
    worst: Option<i64>,
}

impl Lines {
    pub fn new(e: &LogExpr, start: i64, end: i64, opts: &Options, skip: bool) -> Result<Lines, Error> {
        let mut pipeline = Pipeline::compile(&e.stages)?;
        pipeline.now_ns = opts.now_ns;
        Ok(Lines {
            line_only: pipeline.line_only(),
            pipeline,
            ms: crate::source::compile_matchers(&e.matchers)?,
            start,
            end,
            limit: opts.limit as usize,
            fwd: opts.direction == Direction::Forward,
            by_line: opts.ties_by_line,
            skip,
            keys: HashMap::new(),
            key_list: Vec::new(),
            entries: Vec::new(),
            seq: 0,
            matched: false,
            slot: None,
            worst: None,
        })
    }

    /// The stream of the rows given next.
    pub fn stream(&mut self, labels: &[(String, String)]) {
        self.matched = crate::source::stream_matches(&self.ms, labels);
        self.slot = None;
    }

    pub fn reads(&self, ts: i64) -> bool {
        self.matched && ts >= self.start && ts < self.end
    }

    /// Whether a row at `ts` comes after every entry of a full answer.
    fn beyond(&self, ts: i64) -> bool {
        self.worst.is_some_and(|w| if self.fwd { ts > w } else { ts < w })
    }

    /// One row of the current stream, whose labels are `labels`.
    pub fn row(&mut self, labels: &[(String, String)], row: &LogRow, meter: &mut Meter, stats: &mut Stats) -> Result<(), Error> {
        if !self.reads(row.ts_ns) {
            return Ok(());
        }
        stats.lines_processed += 1;
        stats.bytes_processed += row.line.len() as u64;
        if self.skip && self.beyond(row.ts_ns) {
            return Ok(());
        }
        let (slot, line) = if self.line_only && row.metadata.is_empty() {
            // Labels pass through unchanged: the stream's slot is computed once.
            if !self.pipeline.keep_line(&row.line) {
                return Ok(());
            }
            stats.entries_after_pipeline += 1;
            if self.limit == 0 {
                return Ok(());
            }
            let slot = match self.slot {
                Some(i) => i,
                None => self.slot_of(labels.to_vec(), meter)?,
            };
            self.slot = Some(slot);
            (slot, row.line.clone())
        } else {
            let mut ls = LabelSet::new(labels, &row.metadata);
            let Some(line) = self.pipeline.process(row.ts_ns, &row.line, &mut ls) else { return Ok(()) };
            stats.entries_after_pipeline += 1;
            if self.limit == 0 {
                return Ok(());
            }
            let line = line.into_owned();
            (self.slot_of(ls.sorted(), meter)?, line)
        };
        meter.charge(ENTRY + line.len() as u64, "entries")?;
        self.seq += 1;
        self.entries.push(Entry { ts: row.ts_ns, seq: self.seq, slot, line });
        if self.entries.len() >= self.limit.saturating_mul(2).max(1024) {
            self.trim(meter);
        }
        Ok(())
    }

    /// The slot of a label set, charged when it is first held.
    fn slot_of(&mut self, key: Labels, meter: &mut Meter) -> Result<usize, Error> {
        if let Some(i) = self.keys.get(&key) {
            return Ok(*i);
        }
        meter.charge(SLOT + 2 * labels_bytes(&key), "stream label sets")?;
        let i = self.key_list.len();
        self.keys.insert(key.clone(), i);
        self.key_list.push(key);
        Ok(i)
    }

    /// Keep the best `limit` entries. Entries cut off are released, and so are the label sets no
    /// kept entry refers to (structured metadata such as a trace id makes one per line: they were
    /// held to the end before, uncounted, 30,000 rows' worth); a label set seen again is made again.
    pub fn trim(&mut self, meter: &mut Meter) {
        let (fwd, by_line, keys) = (self.fwd, self.by_line, &self.key_list);
        let way = |o: std::cmp::Ordering| if fwd { o } else { o.reverse() };
        self.entries.sort_by(|a, b| {
            way(a.ts.cmp(&b.ts))
                .then_with(|| if a.slot == b.slot { std::cmp::Ordering::Equal } else { keys[a.slot].cmp(&keys[b.slot]) })
                .then_with(|| way(if by_line { a.line.cmp(&b.line) } else { a.seq.cmp(&b.seq) }))
        });
        if self.entries.len() > self.limit {
            meter.release(self.entries[self.limit..].iter().map(|x| ENTRY + x.line.len() as u64).sum());
        }
        self.entries.truncate(self.limit);
        self.worst = self.entries.last().filter(|_| self.entries.len() == self.limit).map(|x| x.ts);
        let mut used = vec![false; self.key_list.len()];
        for x in self.entries.iter() {
            used[x.slot] = true;
        }
        if used.iter().all(|u| *u) {
            return;
        }
        let mut slot = vec![usize::MAX; self.key_list.len()];
        self.keys.clear();
        for (i, k) in std::mem::take(&mut self.key_list).into_iter().enumerate() {
            if used[i] {
                slot[i] = self.key_list.len();
                self.keys.insert(k.clone(), self.key_list.len());
                self.key_list.push(k);
            } else {
                meter.release(SLOT + 2 * labels_bytes(&k));
            }
        }
        for x in self.entries.iter_mut() {
            x.slot = slot[x.slot];
        }
        // Slots moved: the current stream's is looked up again.
        self.slot = None;
    }

    /// The timestamp of the last entry of a full answer: no row strictly beyond it can change it.
    pub fn settled(&mut self, meter: &mut Meter) -> Option<i64> {
        self.trim(meter);
        self.worst
    }

    pub fn finish(mut self, meter: &mut Meter) -> Result<Vec<StreamOut>, Error> {
        self.trim(meter);
        self.keys = HashMap::new();
        let mut streams: Vec<StreamOut> = Vec::new();
        let mut slot: HashMap<usize, usize> = HashMap::new();
        for x in self.entries {
            let s = match slot.get(&x.slot) {
                Some(s) => *s,
                None => {
                    // An output stream's labels: a copy, charged before it is made.
                    let labels = &self.key_list[x.slot];
                    meter.charge(SLOT + labels_bytes(labels), "streams")?;
                    streams.push(StreamOut { labels: labels.clone(), entries: Vec::new() });
                    slot.insert(x.slot, streams.len() - 1);
                    streams.len() - 1
                }
            };
            streams[s].entries.push((x.ts, x.line));
        }
        streams.sort_by(|a, b| a.labels.cmp(&b.labels));
        Ok(streams)
    }
}

/// The result of a log query's streams.
pub(crate) fn lines_result(streams: Vec<StreamOut>, mut stats: Stats, meter: &Meter) -> QueryResult {
    stats.returned = streams.iter().map(|s| s.entries.len() as u64).sum();
    QueryResult { data: Data::Streams(streams), stats, held_bytes: meter.used }
}

/// Every row `src` has for `req`, stream by stream, to `row`; `stream` when the stream changes.
fn select_into<A>(
    src: &dyn LogSource,
    req: &SelectRequest<'_>,
    acc: &mut A,
    stream: impl Fn(&mut A, &[(String, String)]),
    mut row: impl FnMut(&mut A, &[(String, String)], &LogRow) -> Result<(), Error>,
) -> Result<(), Error> {
    let mut err: Option<Error> = None;
    // Rows of one stream arrive together, by the same slice (`LogSource`).
    let mut last: (*const (String, String), usize) = (std::ptr::null(), 0);
    let mut first = true;
    src.select(req, &mut |labels, r| {
        if err.is_some() {
            return;
        }
        if first || (labels.as_ptr(), labels.len()) != last {
            (first, last) = (false, (labels.as_ptr(), labels.len()));
            stream(acc, labels);
        }
        if let Err(e) = row(acc, labels, r) {
            err = Some(e);
        }
    })?;
    err.map_or(Ok(()), Err)
}

pub(crate) fn eval_logs(src: &dyn LogSource, e: &LogExpr, start: i64, end: i64, opts: &Options) -> Result<QueryResult, Error> {
    let mut lines = Lines::new(e, start, end, opts, false)?;
    let required = required_clauses(&e.stages);
    let mut stats = Stats { selects: 1, ..Stats::default() };
    let mut meter = Meter::new(opts.max_bytes);
    let req = SelectRequest { matchers: &e.matchers, start_ns: start, end_ns: end, required: &required };
    select_into(src, &req, &mut lines, |l, labels| l.stream(labels), |l, labels, r| l.row(labels, r, &mut meter, &mut stats))?;
    let streams = lines.finish(&mut meter)?;
    Ok(lines_result(streams, stats, &meter))
}

// ---------- range aggregations ----------

/// The half-open nanosecond range `[start, end)` a range aggregation reads for a grid.
pub(crate) fn range_bounds(r: &LogRange, grid: &Grid) -> (i64, i64) {
    let lo = grid.start.saturating_sub(r.offset_ns).saturating_sub(r.range_ns).saturating_add(1);
    let hi = grid.last().saturating_sub(r.offset_ns).saturating_add(1);
    (lo, hi)
}

pub(crate) fn pipeline_error(labels: &[(String, String)]) -> Error {
    let err = labels.iter().find(|(n, _)| n == ERROR).map(|(_, v)| v.as_str()).unwrap_or("");
    Error::Eval(format!(
        "pipeline error: '{err}' for series: '{}'.\nUse a label filter to intentionally skip this error. (e.g | __error__!=\"{err}\").\nTo skip all potential errors you can match empty errors.(e.g __error__=\"\")\nThe label filter can also be specified after unwrap. (e.g | unwrap latency | __error__=\"\" )",
        label_string(labels)
    ))
}

/// Prometheus' quantile over a set of values (linear interpolation between ranks).
pub(crate) fn quantile(q: f64, vals: &mut [f64]) -> f64 {
    if vals.is_empty() || q.is_nan() {
        return f64::NAN;
    }
    if q < 0.0 {
        return f64::NEG_INFINITY;
    }
    if q > 1.0 {
        return f64::INFINITY;
    }
    vals.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let n = vals.len() as f64;
    let rank = q * (n - 1.0);
    let lower = rank.floor().max(0.0);
    let upper = (lower + 1.0).min(n - 1.0);
    let w = rank - lower;
    vals[lower as usize] * (1.0 - w) + vals[upper as usize] * w
}

fn mean_var(vals: &[(i64, f64)]) -> (f64, f64) {
    // Welford's algorithm.
    let mut count = 0.0;
    let mut mean = 0.0;
    let mut m2 = 0.0;
    for (_, v) in vals {
        count += 1.0;
        let d = v - mean;
        mean += d / count;
        m2 += d * (v - mean);
    }
    (mean, if count > 0.0 { m2 / count } else { f64::NAN })
}

/// `rate_counter`: the counter's increase over the window (resets compensated) per second
/// of range. Loki (v3.7.10, observed as a black box) extrapolates the sampled interval by the
/// range expressed in milliseconds but added as nanoseconds, so the result is
/// `increase / range * (sampled_ns + range_ms) / sampled_ns`; this reproduces it (see
/// README, "Differences from Loki"). Fewer than two samples give 0.
fn counter_rate(samples: &[(i64, f64)], range_ns: i64) -> f64 {
    if samples.len() < 2 {
        return 0.0;
    }
    let first = samples[0];
    let last = samples[samples.len() - 1];
    let mut increase = last.1 - first.1;
    let mut prev = first.1;
    for &(_, v) in &samples[1..] {
        if v < prev {
            increase += prev;
        }
        prev = v;
    }
    let sampled = (last.0 - first.0) as f64;
    let range_s = range_ns as f64 / 1e9;
    if sampled <= 0.0 {
        return increase / range_s;
    }
    let range_ms = range_ns as f64 / 1e6;
    increase / range_s * ((sampled + range_ms) / sampled)
}

fn aggregate(op: RangeOp, param: Option<f64>, w: &[(i64, f64)], r: &LogRange, unwrapped: bool) -> f64 {
    let secs = r.range_ns as f64 / 1e9;
    let sum = || w.iter().map(|x| x.1).sum::<f64>();
    match op {
        RangeOp::CountOverTime => w.len() as f64,
        RangeOp::Rate if !unwrapped => w.len() as f64 / secs,
        RangeOp::Rate => sum() / secs,
        RangeOp::BytesOverTime => sum(),
        RangeOp::BytesRate => sum() / secs,
        RangeOp::SumOverTime => sum(),
        RangeOp::AvgOverTime => mean_var(w).0,
        RangeOp::MinOverTime => w.iter().map(|x| x.1).fold(f64::NAN, |a, b| if a.is_nan() || b < a { b } else { a }),
        RangeOp::MaxOverTime => w.iter().map(|x| x.1).fold(f64::NAN, |a, b| if a.is_nan() || b > a { b } else { a }),
        RangeOp::StdvarOverTime => mean_var(w).1,
        RangeOp::StddevOverTime => mean_var(w).1.sqrt(),
        RangeOp::QuantileOverTime => {
            let mut v: Vec<f64> = w.iter().map(|x| x.1).collect();
            quantile(param.unwrap_or(f64::NAN), &mut v)
        }
        RangeOp::FirstOverTime => w[0].1,
        RangeOp::LastOverTime => w[w.len() - 1].1,
        RangeOp::RateCounter => counter_rate(w, r.range_ns),
        RangeOp::AbsentOverTime => 1.0,
    }
}

/// Whether `vec` directly over `range` is unchanged when the samples of every series it would put
/// into one group are aggregated as one series, so that the group can be made instead of the series:
///
/// * a sum of counts, bytes, sums or rates of disjoint sets of samples is that of their union
///   (for a rate, the union's number divided once: what Loki prints, `sum(rate(…))` of 0.1 and 0.2
///   being 0.3);
/// * the least of the least, and the greatest of the greatest.
///
/// Not an average, a deviation or a count (they weigh or count the series), not `topk`, `bottomk`
/// or `sort` (their answer is the series), nor any aggregation over an average, a deviation, a
/// quantile, a first or last value or `rate_counter` (each is a series' own).
fn merges(vec: VecOp, range: RangeOp) -> bool {
    match vec {
        VecOp::Sum => matches!(range, RangeOp::CountOverTime | RangeOp::Rate | RangeOp::BytesOverTime | RangeOp::BytesRate | RangeOp::SumOverTime),
        VecOp::Min => range == RangeOp::MinOverTime,
        VecOp::Max => range == RangeOp::MaxOverTime,
        _ => false,
    }
}

/// What the series of a range aggregation are made of.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) enum Makes {
    /// One for each group of a grouping.
    Groups,
    /// One for each label set, where a `sum` above it would make one for each of its groups.
    Sum,
    /// One for each label set beside an unwrapped value; `groups`: the function takes a grouping.
    Unwrapped { groups: bool },
}

/// Of the range aggregations of `e`, what makes the most series. `None`: each makes one.
pub(crate) fn most_series(e: &MetricExpr) -> Option<Makes> {
    let mut ranges: Vec<RangeAt<'_>> = Vec::new();
    collect_ranges(e, None, &mut ranges);
    let many = |g: &Grouping| g.without || !g.labels.is_empty();
    ranges
        .into_iter()
        .filter_map(|(r, above)| match r {
            MetricExpr::Range { op: RangeOp::AbsentOverTime, .. } => None,
            MetricExpr::Range { op, grouping, .. } => match (grouping, above.filter(|a| merges(a.0, *op))) {
                (Some(g), _) => many(g).then_some(Makes::Groups),
                (None, Some((_, g))) => g.as_ref().filter(|g| many(g)).map(|_| Makes::Groups),
                (None, None) if merges(VecOp::Sum, *op) => Some(Makes::Sum),
                (None, None) => Some(Makes::Unwrapped { groups: *op != RangeOp::RateCounter }),
            },
            _ => None,
        })
        .max()
}

/// Whether a line that did not parse (`JSONParserErr`, `LogfmtParserErr`) is refused or counted.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Unparsed {
    /// Any error of the pipeline refuses the query.
    Refuse,
    /// It is counted when a label filter on `__error__` has let it pass.
    IfAsked,
    /// It is counted: the sum is by `__error__`.
    Count,
}

/// As Loki answers (v3.7.11, observed): `sum`, by labels or of everything, directly over a count or
/// rate of lines or bytes, counts lines that did not parse when the query names `__error__` in its
/// grouping or in a label filter. An error of a label filter or a template still refuses: which
/// lines the query means is then not known.
fn unparsed(above: Option<(VecOp, &Option<Grouping>)>, op: RangeOp, r: &LogRange) -> Unparsed {
    let Some((VecOp::Sum, g)) = above else { return Unparsed::Refuse };
    if r.unwrap.is_some() || !matches!(op, RangeOp::CountOverTime | RangeOp::Rate | RangeOp::BytesOverTime | RangeOp::BytesRate) {
        return Unparsed::Refuse;
    }
    match g {
        Some(g) if g.without => Unparsed::Refuse,
        Some(g) if g.labels.iter().any(|l| l == ERROR) => Unparsed::Count,
        _ => Unparsed::IfAsked,
    }
}

/// A series' samples: each of them, or, when they are whole numbers to add up (lines, bytes) and
/// there are many, what every point of the grid gains and loses with them: a sample lies in the
/// windows of consecutive points, so it is added at the first and taken away after the last. That
/// takes the same room however many lines there are, and gives the same numbers.
enum Samples {
    Each(Vec<(i64, f64)>),
    Points { lines: Vec<i64>, bytes: Vec<i64> },
}

/// A grouping, whose names are looked up: a line's every label is asked for.
struct Names {
    without: bool,
    names: HashSet<String>,
}

impl Names {
    fn of(g: &Grouping) -> Names {
        Names { without: g.without, names: g.labels.iter().cloned().collect() }
    }

    fn keeps(&self, name: &str) -> bool {
        self.names.contains(name) != self.without
    }
}

/// A range aggregation while rows are given to it, in any order.
pub(crate) struct RangeAcc {
    op: RangeOp,
    param: Option<f64>,
    range: LogRange,
    /// The groupings that decide which labels a series keeps: the range aggregation's own, then
    /// that of the aggregation above it where [`merges`] says the series may be made for it.
    /// So a label that ends in no answer (a trace id beside every line, what a parser found)
    /// makes no series.
    keep: Vec<Names>,
    unparsed: Unparsed,
    grid: Grid,
    lo: i64,
    hi: i64,
    pipeline: Pipeline,
    post: Option<PostFilters>,
    ms: Vec<crate::pipeline::StrMatcher>,
    line_only: bool,
    max_series: usize,
    /// Series by label set; `index` maps a label set to its slot. Every label set (the map's key
    /// and the series' copy) and every sample is charged before it is held: a pipeline that makes
    /// a label set per line (`regexp`, `label_format`) is refused as it grows, not after.
    index: HashMap<Labels, usize>,
    series: Vec<(Labels, Samples)>,
    key_bytes: u64,
    /// The current stream: whether its labels match, the metadata names it shadows, and the slot
    /// of the series its own labels make.
    matched: bool,
    /// It has a label `__error__` of its own: its lines are refused or counted as others with one are.
    stream_error: bool,
    slot: Option<usize>,
}

impl RangeAcc {
    pub fn new(op: RangeOp, param: Option<f64>, r: &LogRange, own: &Option<Grouping>, above: Option<(VecOp, &Option<Grouping>)>, grid: Grid, opts: &Options) -> Result<RangeAcc, Error> {
        let mut pipeline = Pipeline::compile(&r.log.stages)?;
        pipeline.now_ns = opts.now_ns;
        let nothing = || Names { without: false, names: HashSet::new() };
        let mut keep: Vec<Names> = own.iter().map(Names::of).collect();
        if op == RangeOp::AbsentOverTime {
            // Only whether there is a sample counts; its series has the selector's labels.
            keep = vec![nothing()];
        } else if let Some((_, g)) = above.filter(|a| opts.merge && merges(a.0, op)) {
            keep.push(g.as_ref().map_or_else(nothing, Names::of));
        }
        let (lo, hi) = range_bounds(r, &grid);
        Ok(RangeAcc {
            op,
            param,
            keep,
            unparsed: unparsed(above, op, r),
            grid,
            lo,
            hi,
            line_only: pipeline.line_only() && r.unwrap.is_none(),
            pipeline,
            post: r.unwrap.as_ref().map(|u| PostFilters::compile(&u.post_filters)).transpose()?,
            ms: crate::source::compile_matchers(&r.log.matchers)?,
            max_series: opts.max_series,
            range: r.clone(),
            index: HashMap::new(),
            series: Vec::new(),
            key_bytes: 0,
            matched: false,
            stream_error: false,
            slot: None,
        })
    }

    /// The rows it reads: the selector's matchers, `[start, end)`.
    pub fn bounds(&self) -> (i64, i64) {
        (self.lo, self.hi)
    }

    /// The stream of the rows given next.
    pub fn stream(&mut self, labels: &[(String, String)]) {
        self.matched = crate::source::stream_matches(&self.ms, labels);
        self.stream_error = labels.iter().any(|(n, _)| n == ERROR);
        self.slot = None;
    }

    /// Whether a row of the current stream at `ts` counts: the window of some step holds it. A row
    /// between two windows (a step longer than the range) is no part of the query: a line that
    /// does not parse there fails nothing, as in Loki, and the answer is the same however a caller
    /// cuts the range.
    pub fn reads(&self, ts: i64) -> bool {
        self.matched && ts >= self.lo && ts < self.hi && {
            let (first, end) = self.windows(ts);
            first < end
        }
    }

    fn keeps(&self, name: &str) -> bool {
        self.keep.iter().all(|g| g.keeps(name))
    }

    /// The points of the grid whose window `(t - range, t]` (shifted by `offset`) holds `ts`:
    /// `first..end`, empty when none does.
    fn windows(&self, ts: i64) -> (usize, usize) {
        let step = self.grid.step.max(1) as i128;
        let after = ts as i128 + self.range.offset_ns as i128 - self.grid.start as i128;
        let ceil = |x: i128| (x.div_euclid(step) + (x.rem_euclid(step) != 0) as i128).clamp(0, self.grid.n as i128) as usize;
        (ceil(after), ceil(after + self.range.range_ns as i128))
    }

    /// One row of the current stream, whose labels are `labels`.
    pub fn row(&mut self, labels: &[(String, String)], row: &LogRow, meter: &mut Meter, stats: &mut Stats) -> Result<(), Error> {
        if !self.reads(row.ts_ns) {
            return Ok(());
        }
        let at = self.windows(row.ts_ns);
        stats.lines_processed += 1;
        stats.bytes_processed += row.line.len() as u64;
        let bytes = matches!(self.op, RangeOp::BytesOverTime | RangeOp::BytesRate);
        // Labels pass through unchanged, and no label beside the line is kept: the series is the
        // stream's own, looked up once.
        if self.line_only && !self.stream_error && row.metadata.iter().all(|(n, _)| n != ERROR && (!self.keeps(n) || labels.iter().any(|(l, _)| l == n))) {
            if !self.pipeline.keep_line(&row.line) {
                return Ok(());
            }
            stats.entries_after_pipeline += 1;
            let slot = match self.slot {
                Some(i) => i,
                None => {
                    let key = labels.iter().filter(|(n, _)| self.keeps(n)).cloned().collect();
                    self.slot_of(key, meter)?
                }
            };
            self.slot = Some(slot);
            return self.add(slot, row.ts_ns, if bytes { row.line.len() as f64 } else { 1.0 }, at, meter);
        }
        let mut ls = LabelSet::new(labels, &row.metadata);
        let Some(line) = self.pipeline.process(row.ts_ns, &row.line, &mut ls) else { return Ok(()) };
        let value = match &self.range.unwrap {
            None if bytes => line.len() as f64,
            None => 1.0,
            Some(u) => {
                let Some(raw) = ls.get(&u.label).map(str::to_string) else { return Ok(()) };
                match unwrap_value(&raw, u.conv) {
                    Ok(v) => {
                        ls.remove(&u.label);
                        v
                    }
                    Err(details) => {
                        ls.set_error(ERR_SAMPLE, Some(&details));
                        0.0
                    }
                }
            }
        };
        if let Some(p) = &self.post {
            if !p.keep(&mut ls) {
                return Ok(());
            }
        }
        if let Some(e) = ls.get(ERROR) {
            let counted = matches!(e, ERR_JSON | ERR_LOGFMT)
                && match self.unparsed {
                    Unparsed::Refuse => false,
                    Unparsed::IfAsked => ls.error_asked(),
                    Unparsed::Count => true,
                };
            if !counted {
                return Err(pipeline_error(&ls.sorted()));
            }
        }
        stats.entries_after_pipeline += 1;
        let slot = self.slot_of(ls.sorted_where(|n| self.keeps(n)), meter)?;
        self.add(slot, row.ts_ns, value, at, meter)
    }

    fn slot_of(&mut self, key: Labels, meter: &mut Meter) -> Result<usize, Error> {
        if let Some(i) = self.index.get(&key) {
            return Ok(*i);
        }
        if self.series.len() >= self.max_series {
            return Err(Error::Limit(format!("maximum of series ({}) reached for a single query", self.max_series)));
        }
        let b = labels_bytes(&key);
        meter.charge(SLOT + 2 * b, "series label sets")?;
        self.key_bytes += b;
        self.index.insert(key.clone(), self.series.len());
        self.series.push((key, Samples::Each(Vec::new())));
        Ok(self.series.len() - 1)
    }

    /// The bytes [`Samples::Points`] takes, for an aggregation that adds up whole numbers.
    fn points_bytes(&self) -> Option<u64> {
        let kinds = match self.op {
            RangeOp::CountOverTime | RangeOp::AbsentOverTime => 1,
            RangeOp::Rate if self.range.unwrap.is_none() => 1,
            RangeOp::BytesOverTime | RangeOp::BytesRate => 2,
            _ => return None,
        };
        Some(8 * kinds * (self.grid.n as u64 + 1))
    }

    fn add(&mut self, slot: usize, ts: i64, value: f64, at: (usize, usize), meter: &mut Meter) -> Result<(), Error> {
        let count = |lines: &mut [i64], bytes: &mut [i64], at: (usize, usize), value: f64| {
            lines[at.0] += 1;
            lines[at.1] -= 1;
            if !bytes.is_empty() {
                bytes[at.0] += value as i64;
                bytes[at.1] -= value as i64;
            }
        };
        let fold = self.points_bytes();
        match &mut self.series[slot].1 {
            Samples::Points { lines, bytes } => {
                count(lines, bytes, at, value);
                return Ok(());
            }
            Samples::Each(v) => {
                meter.charge(SAMPLE, "samples")?;
                v.push((ts, value));
                if fold.is_none_or(|b| SAMPLE * (v.len() as u64) < b) {
                    return Ok(());
                }
            }
        }
        // The samples take the room the points would: they become the points.
        meter.charge(fold.unwrap_or(0), "points")?;
        let n = self.grid.n + 1;
        let (mut lines, mut bytes) = (vec![0i64; n], vec![0i64; if matches!(self.op, RangeOp::BytesOverTime | RangeOp::BytesRate) { n } else { 0 }]);
        let Samples::Each(v) = std::mem::replace(&mut self.series[slot].1, Samples::Each(Vec::new())) else { return Ok(()) };
        for (ts, value) in &v {
            count(&mut lines, &mut bytes, self.windows(*ts), *value);
        }
        meter.release(SAMPLE * v.len() as u64);
        self.series[slot].1 = Samples::Points { lines, bytes };
        Ok(())
    }

    /// The value of every point of the grid with a sample in its window.
    fn values(&self, samples: Samples) -> Vec<Option<f64>> {
        let (grid, r) = (&self.grid, &self.range);
        let secs = r.range_ns as f64 / 1e9;
        let mut vals = vec![None; grid.n];
        match samples {
            Samples::Points { lines, bytes } => {
                let (mut n, mut b) = (0i64, 0i64);
                for (i, slot) in vals.iter_mut().enumerate() {
                    n += lines[i];
                    b += bytes.get(i).copied().unwrap_or(0);
                    if n > 0 {
                        *slot = Some(match self.op {
                            RangeOp::Rate => n as f64 / secs,
                            RangeOp::BytesOverTime => b as f64,
                            RangeOp::BytesRate => b as f64 / secs,
                            _ => n as f64,
                        });
                    }
                }
            }
            Samples::Each(mut samples) => {
                // By time; samples that share a timestamp in a fixed order (by value), so that
                // sums and first/last do not depend on the order rows arrive in.
                samples.sort_by(|a, b| a.0.cmp(&b.0).then(a.1.total_cmp(&b.1)));
                for (i, slot) in vals.iter_mut().enumerate() {
                    let t = grid.t(i).saturating_sub(r.offset_ns);
                    let a = samples.partition_point(|x| x.0 <= t.saturating_sub(r.range_ns));
                    let b = samples.partition_point(|x| x.0 <= t);
                    if a < b {
                        *slot = Some(aggregate(self.op, self.param, &samples[a..b], r, r.unwrap.is_some()));
                    }
                }
            }
        }
        vals
    }

    /// The series, sorted by labels.
    pub fn finish(mut self, meter: &mut Meter) -> Result<Vec<SeriesV>, Error> {
        // The index's copies of the label sets are let go.
        self.index = HashMap::new();
        meter.release(self.key_bytes);
        let points = POINT * self.grid.n as u64;
        let mut series = std::mem::take(&mut self.series);
        if self.op == RangeOp::AbsentOverTime {
            meter.charge(points + SLOT, "points")?;
            let some = series.pop().map_or_else(|| vec![None; self.grid.n], |(_, s)| self.values(s));
            let vals: Vec<Option<f64>> = some.into_iter().map(|v| if v.is_none() { Some(1.0) } else { None }).collect();
            let mut labels: Labels = Vec::new();
            for m in &self.range.log.matchers {
                if m.op == MatchOp::Eq && !labels.iter().any(|(n, _)| *n == m.name) {
                    labels.push((m.name.clone(), m.value.clone()));
                }
            }
            labels.sort();
            let any = vals.iter().any(|v| v.is_some());
            return Ok(if any { vec![SeriesV { labels: Arc::new(labels), drop_name: false, vals }] } else { Vec::new() });
        }
        series.sort_by(|a, b| a.0.cmp(&b.0));
        let mut out = Vec::new();
        for (labels, samples) in series {
            // The series' points, charged before they are made; its samples are let go after.
            meter.charge(points, "points")?;
            let held = match &samples {
                Samples::Each(v) => SAMPLE * v.len() as u64,
                Samples::Points { .. } => self.points_bytes().unwrap_or(0),
            };
            let vals = self.values(samples);
            meter.release(held);
            if vals.iter().any(|v| v.is_some()) {
                out.push(SeriesV { labels: Arc::new(labels), drop_name: false, vals });
            } else {
                meter.release(points + SLOT + labels_bytes(&labels));
            }
        }
        Ok(out)
    }
}

// ---------- vector operations through viz-promql ----------

fn prom_num(v: f64) -> String {
    if v.is_nan() {
        "NaN".into()
    } else if v.is_infinite() {
        if v > 0.0 { "Inf".into() } else { "(-Inf)".into() }
    } else if v < 0.0 || (v == 0.0 && v.is_sign_negative()) {
        format!("({v:?})")
    } else {
        format!("{v:?}")
    }
}

fn prom_str(s: &str) -> String {
    let mut out = String::from("\"");
    for c in s.chars() {
        match c {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

fn prom_labels(ls: &[String]) -> String {
    ls.join(", ")
}

/// PromQL text for a metric expression whose range aggregations are replaced by the
/// placeholder selectors `__logql_r<i>`, numbered in source order.
pub(crate) fn to_promql(e: &MetricExpr, next: &mut usize) -> Result<String, Error> {
    Ok(match e {
        MetricExpr::Range { .. } => {
            let s = format!("__logql_r{next}");
            *next += 1;
            s
        }
        MetricExpr::Literal(v) => prom_num(*v),
        MetricExpr::VectorLit(v) => format!("vector({})", prom_num(*v)),
        MetricExpr::Vector { op, param, inner, grouping } => {
            let inner = to_promql(inner, next)?;
            match op {
                VecOp::Sort | VecOp::SortDesc => format!("{}({inner})", op.name()),
                _ => {
                    let g = match grouping {
                        None => String::new(),
                        Some(g) => format!(" {} ({})", if g.without { "without" } else { "by" }, prom_labels(&g.labels)),
                    };
                    match param {
                        Some(p) => format!("{}{g} ({}, {inner})", op.name(), prom_num(*p)),
                        None => format!("{}{g} ({inner})", op.name()),
                    }
                }
            }
        }
        MetricExpr::Binary { op, lhs, rhs, bool_mod, matching } => {
            let l = to_promql(lhs, next)?;
            let r = to_promql(rhs, next)?;
            // Between two scalars, LogQL comparisons return 0 or 1 without `bool`.
            let b = op.is_comparison() && (*bool_mod || (lhs.is_scalar() && rhs.is_scalar()));
            let mut m = String::new();
            if b {
                m.push_str(" bool");
            }
            if let Some((on, ls)) = &matching.on {
                m.push_str(&format!(" {}({})", if *on { "on" } else { "ignoring" }, prom_labels(ls)));
            }
            if let Some((left, ls)) = &matching.group {
                m.push_str(&format!(" {}({})", if *left { "group_left" } else { "group_right" }, prom_labels(ls)));
            }
            format!("({l}) {}{m} ({r})", op.as_str())
        }
        MetricExpr::LabelReplace { inner, dst, replacement, src, regex } => {
            let inner = to_promql(inner, next)?;
            // Go regex semantics: translate before handing the pattern to the Rust engine.
            let re = crate::goregex::translate(regex, true).map_err(|e| Error::Eval(e.to_string()))?;
            format!("label_replace({inner}, {}, {}, {}, {})", prom_str(dst), prom_str(replacement), prom_str(src), prom_str(&re))
        }
    })
}

struct Hooks {
    values: Vec<Vec<SeriesV>>,
}

impl EvalHooks for Hooks {
    fn replace(&self, node: &viz_promql::Expr, _s: i64, _e: i64, _st: i64) -> Option<Result<Vec<SeriesV>, viz_promql::Error>> {
        if let viz_promql::Expr::VectorSelector(vs) = node {
            if let Some(i) = vs.name.as_deref().and_then(|n| n.strip_prefix("__logql_r")).and_then(|n| n.parse::<usize>().ok()) {
                return self.values.get(i).map(|v| Ok(v.clone()));
            }
        }
        None
    }
}

/// A range aggregation of a query, with the vector aggregation directly above it.
pub(crate) type RangeAt<'a> = (&'a MetricExpr, Option<(VecOp, &'a Option<Grouping>)>);

/// The accumulator of each range aggregation of `e`, in source order.
pub(crate) fn range_accs(e: &MetricExpr, grid: Grid, opts: &Options) -> Result<Vec<RangeAcc>, Error> {
    let mut ranges: Vec<RangeAt<'_>> = Vec::new();
    collect_ranges(e, None, &mut ranges);
    let mut out = Vec::with_capacity(ranges.len());
    for (r, above) in ranges {
        if let MetricExpr::Range { op, param, range, grouping } = r {
            out.push(RangeAcc::new(*op, *param, range, grouping, above, grid, opts)?);
        }
    }
    Ok(out)
}

pub(crate) fn eval_metric(src: &dyn LogSource, e: &MetricExpr, grid: Grid, instant: bool, opts: &Options) -> Result<QueryResult, Error> {
    let mut meter = Meter::new(opts.max_bytes);
    let mut stats = Stats::default();
    let mut values = Vec::new();
    for mut acc in range_accs(e, grid, opts)? {
        stats.selects += 1;
        let log = acc.range.log.clone();
        let required = required_clauses(&log.stages);
        let (start_ns, end_ns) = acc.bounds();
        let req = SelectRequest { matchers: &log.matchers, start_ns, end_ns, required: &required };
        select_into(src, &req, &mut acc, |a, labels| a.stream(labels), |a, labels, r| a.row(labels, r, &mut meter, &mut stats))?;
        values.push(acc.finish(&mut meter)?);
    }
    metric_result(e, values, grid, instant, stats, meter)
}

/// The answer of a metric query from the series of its range aggregations, in source order.
pub(crate) fn metric_result(e: &MetricExpr, values: Vec<Vec<SeriesV>>, grid: Grid, instant: bool, mut stats: Stats, mut meter: Meter) -> Result<QueryResult, Error> {
    // The vector operations run on viz-promql, which this meter cannot see into. Charged before
    // they run: the range results' points once more (each is handed over as a copy), and for
    // every operation above them what its inputs hold (an aggregation, a binary operation or
    // `label_replace` makes at most as many series as its inputs, with at most their labels;
    // `label_replace` twice, for the label it writes). Released once they are done, and the
    // answer charged instead.
    let input: u64 = values.iter().flatten().map(|s| SLOT + labels_bytes(&s.labels) + POINT * s.vals.len() as u64).sum();
    let copies: u64 = values.iter().flatten().map(|s| POINT * s.vals.len() as u64).sum();
    let phase = copies.saturating_add(input.saturating_mul(vector_ops(e)));
    meter.charge(phase, "series of vector operations")?;
    let mut next = 0;
    let text = to_promql(e, &mut next)?;
    let expr = viz_promql::parse_query(&text).map_err(|e| Error::Eval(format!("internal: translated query does not parse: {e}")))?;
    let hooks = Hooks { values };
    let popts = EvalOptions { max_steps: grid.n + 1, ..EvalOptions::default() };
    let empty = viz_promql::MemSource::new();
    let data = if instant {
        match viz_promql::query_instant_expr(&empty, &expr, 0, &popts, Some(&hooks))? {
            viz_promql::Value::Vector(v) => {
                let mut out: Vec<_> = v.into_iter().map(|s| (s.metric, grid.start, s.value)).collect();
                if !sorted(e) {
                    out.sort_by(|a, b| a.0.cmp(&b.0));
                }
                stats.returned = out.len() as u64;
                Data::Vector(out)
            }
            viz_promql::Value::Scalar { value, .. } => {
                stats.returned = 1;
                Data::Scalar(grid.start, value)
            }
            _ => return Err(Error::Eval("internal: unexpected result type".into())),
        }
    } else {
        let m = viz_promql::query_range_expr(&empty, &expr, 0, grid.n as i64 - 1, 1, &popts, Some(&hooks))?;
        let out: Vec<SeriesOut> = m
            .series
            .into_iter()
            .map(|s| SeriesOut { labels: s.metric, points: s.points.into_iter().map(|(i, v)| (grid.t(i as usize), v)).collect() })
            .collect();
        stats.returned = out.iter().map(|s| s.points.len() as u64).sum();
        Data::Matrix(out)
    };
    drop(hooks);
    meter.release(phase.saturating_add(input));
    let held = match &data {
        Data::Matrix(v) => v.iter().map(|s| SLOT + labels_bytes(&s.labels) + 16 * s.points.len() as u64).sum(),
        Data::Vector(v) => v.iter().map(|(l, _, _)| SLOT + labels_bytes(l)).sum(),
        _ => 0,
    };
    meter.charge(held, "series")?;
    Ok(QueryResult { data, stats, held_bytes: meter.used })
}

/// Whether an instant answer is in the order of a `sort` or `sort_desc` in the query, which stays as
/// the evaluator left it; any other answer is put in the order of its labels. As Loki 3.7.11 answers
/// (observed): the order holds through `label_replace`, `topk` and `bottomk` (the largest or least
/// first) and an operator with a scalar; between two vectors it is that of the side whose elements
/// are the answer's. An aggregation that makes new elements loses it.
fn sorted(e: &MetricExpr) -> bool {
    match e {
        MetricExpr::Vector { op: VecOp::Sort | VecOp::SortDesc, .. } => true,
        MetricExpr::Vector { op: VecOp::Topk | VecOp::Bottomk, inner, .. } | MetricExpr::LabelReplace { inner, .. } => sorted(inner),
        MetricExpr::Binary { lhs, rhs, matching, .. } => {
            let right = lhs.is_scalar() || matches!(matching.group, Some((false, _)));
            sorted(if right { rhs } else { lhs })
        }
        _ => false,
    }
}

/// The vector operations above a query's range aggregations (each holds a result while its
/// parent is evaluated); `label_replace` counts twice.
fn vector_ops(e: &MetricExpr) -> u64 {
    match e {
        MetricExpr::Range { .. } | MetricExpr::Literal(_) | MetricExpr::VectorLit(_) => 0,
        MetricExpr::Vector { inner, .. } => 1 + vector_ops(inner),
        MetricExpr::LabelReplace { inner, .. } => 2 + vector_ops(inner),
        MetricExpr::Binary { lhs, rhs, .. } => 1 + vector_ops(lhs) + vector_ops(rhs),
    }
}

pub(crate) fn collect_ranges<'a>(e: &'a MetricExpr, above: Option<(VecOp, &'a Option<Grouping>)>, out: &mut Vec<RangeAt<'a>>) {
    match e {
        MetricExpr::Range { .. } => out.push((e, above)),
        MetricExpr::Vector { op, inner, grouping, .. } => collect_ranges(inner, Some((*op, grouping)), out),
        MetricExpr::LabelReplace { inner, .. } => collect_ranges(inner, None, out),
        MetricExpr::Binary { lhs, rhs, .. } => {
            collect_ranges(lhs, None, out);
            collect_ranges(rhs, None, out);
        }
        MetricExpr::Literal(_) | MetricExpr::VectorLit(_) => {}
    }
}
