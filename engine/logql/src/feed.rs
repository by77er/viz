//! An evaluation that rows are given to, instead of one that selects them: for a caller that
//! reads its store a part at a time and keeps none of it (`engine/wasm-query`, `logscan.rs`).
//!
//! Rows may come in any order, each row once. The answer is the one [`crate::query_range`] or
//! [`crate::query_instant`] gives over a source of the same rows, with entries that share a
//! timestamp and labels ordered by line ([`crate::Options::ties_by_line`]).

use crate::ast::{Expr, MetricExpr};
use crate::error::Error;
use crate::eval::{lines_result, metric_result, range_accs, Grid, Lines, Meter, Options, QueryResult, RangeAcc, Stats};
use crate::source::LogRow;

enum Kind {
    Lines(Box<Lines>),
    Metric { expr: Box<MetricExpr>, grid: Grid, instant: bool, accs: Vec<RangeAcc> },
}

pub struct Feed {
    kind: Kind,
    meter: Meter,
    stats: Stats,
}

impl Feed {
    /// A range query (`/loki/api/v1/query_range`), as [`crate::query_range`].
    pub fn range(query: &str, start_ns: i64, end_ns: i64, step_ns: i64, opts: &Options) -> Result<Feed, Error> {
        match crate::checked(query)? {
            Expr::Log(l) => {
                if end_ns < start_ns {
                    return Err(crate::backwards());
                }
                let lines = Lines::new(&l, start_ns, end_ns, &Options { ties_by_line: true, ..*opts }, true)?;
                Ok(Feed { kind: Kind::Lines(Box::new(lines)), meter: Meter::new(opts.max_bytes), stats: Stats { selects: 1, ..Stats::default() } })
            }
            Expr::Metric(m) => Feed::metric(m, crate::grid(start_ns, end_ns, step_ns, opts)?, false, opts),
        }
    }

    /// An instant query (`/loki/api/v1/query`), as [`crate::query_instant`].
    pub fn instant(query: &str, time_ns: i64, opts: &Options) -> Result<Feed, Error> {
        match crate::checked(query)? {
            Expr::Log(_) => Err(crate::not_instant()),
            Expr::Metric(m) => Feed::metric(m, Grid { start: time_ns, step: 1, n: 1 }, true, opts),
        }
    }

    fn metric(expr: MetricExpr, grid: Grid, instant: bool, opts: &Options) -> Result<Feed, Error> {
        let accs = range_accs(&expr, grid, opts)?;
        let stats = Stats { selects: accs.len() as u64, ..Stats::default() };
        Ok(Feed { kind: Kind::Metric { expr: Box::new(expr), grid, instant, accs }, meter: Meter::new(opts.max_bytes), stats })
    }

    /// The stream of the rows given next, by its labels (sorted by name, no empty values).
    pub fn stream(&mut self, labels: &[(String, String)]) {
        match &mut self.kind {
            Kind::Lines(l) => l.stream(labels),
            Kind::Metric { accs, .. } => accs.iter_mut().for_each(|a| a.stream(labels)),
        }
    }

    /// Whether some selector of the query reads a row of the current stream at `ts`. Rows that
    /// none reads need not be given.
    pub fn reads(&self, ts: i64) -> bool {
        match &self.kind {
            Kind::Lines(l) => l.reads(ts),
            Kind::Metric { accs, .. } => accs.iter().any(|a| a.reads(ts)),
        }
    }

    /// One row of the current stream; `labels` are those given to [`Feed::stream`]. An error is
    /// the query's (a limit, a line its pipeline cannot take): the evaluation is over.
    pub fn row(&mut self, labels: &[(String, String)], row: &LogRow) -> Result<(), Error> {
        match &mut self.kind {
            Kind::Lines(l) => l.row(labels, row, &mut self.meter, &mut self.stats),
            Kind::Metric { accs, .. } => accs.iter_mut().try_for_each(|a| a.row(labels, row, &mut self.meter, &mut self.stats)),
        }
    }

    /// For a log query that has its `limit` entries: the timestamp of the last of them. No row
    /// strictly after it (in the query's direction) can change the answer. `None`: any row can.
    pub fn settled(&mut self) -> Option<i64> {
        match &mut self.kind {
            Kind::Lines(l) => l.settled(&mut self.meter),
            Kind::Metric { .. } => None,
        }
    }

    /// The bytes held, as [`Options::max_bytes`] counts them.
    pub fn held(&self) -> u64 {
        self.meter.used
    }

    /// Set the bytes it may hold from now on (a caller that shares one budget with it).
    pub fn set_max(&mut self, max_bytes: u64) {
        self.meter.max = max_bytes;
    }

    pub fn finish(self) -> Result<QueryResult, Error> {
        let Feed { kind, mut meter, stats } = self;
        match kind {
            Kind::Lines(l) => {
                let streams = l.finish(&mut meter)?;
                Ok(lines_result(streams, stats, &meter))
            }
            Kind::Metric { expr, grid, instant, accs } => {
                let values = accs.into_iter().map(|a| a.finish(&mut meter)).collect::<Result<Vec<_>, _>>()?;
                metric_result(&expr, values, grid, instant, stats, meter)
            }
        }
    }
}
