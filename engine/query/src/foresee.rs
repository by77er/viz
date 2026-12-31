//! What the limits will say of a query, told before it runs (`/api/v1/plan`).
//!
//! The steps are the query's own and the series come from the series files ([`crate::counted_plan`]),
//! so `max_series` and `max_step_points` are told as evaluation will tell them. Samples are known
//! between two bounds: a query is refused here when the lower one is over the limit, and warned
//! about when only the upper one is.
//!
//! What this cannot know, so that a query with no refusal here can still get one: rows that are
//! not flushed yet, and the points of an answer that is not one series for each loaded one. And
//! what it takes for granted, so that a query at the very edge of a limit may be refused here
//! and answered: a series with samples before and after the query's range in one file has some in
//! it, and no sample is stored twice.
use crate::error::{Limit, QueryError};
use crate::Options;
use promql_parser::parser::Expr;

/// What is known of a query's data before any sample is read.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Known<'a> {
    /// Series each selector loads, in the order of [`crate::selectors`] ([`crate::ReadPlan::per_read`]).
    pub series: &'a [u64],
    /// Samples loaded, over all selectors: at least ([`crate::ReadPlan::sure`]), and at most.
    pub samples: (u64, u64),
}

/// What the limits will say.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Foresight {
    /// The error the query would get.
    pub refusal: Option<QueryError>,
    /// The limits it may pass, in words: only reading the samples would tell.
    pub warnings: Vec<String>,
}

/// `known` against `opts.limits` for a query evaluated from `start_ms` to `end_ms` every `step_ms`
/// (`start_ms == end_ms` for an instant query).
pub fn foresee(query: &str, start_ms: i64, end_ms: i64, step_ms: i64, opts: &Options, known: &Known<'_>) -> Result<Foresight, QueryError> {
    let sels = crate::selectors_with(query, start_ms, end_ms, step_ms, opts)?;
    let l = &opts.limits;
    let (least, most) = known.samples;
    let refused = |limit: Limit, max: u64, reached: u64, what: &str| Ok(Foresight { refusal: Some(QueryError::limit(limit, max, reached, what)), warnings: Vec::new() });
    let mut loaded = 0u64;
    for (s, n) in sels.iter().zip(known.series) {
        loaded = loaded.saturating_add(*n);
        if loaded > l.max_series {
            return Ok(Foresight { refusal: Some(QueryError::too_many_series(l.max_series, loaded)), warnings: Vec::new() });
        }
        let cells = n.saturating_mul(s.steps as u64);
        if cells > l.max_step_points {
            return refused(Limit::MaxStepPoints, l.max_step_points, cells, crate::source::STEP_POINTS);
        }
    }
    if least > l.max_samples {
        return refused(Limit::MaxSamples, l.max_samples, least, "samples loaded at the least");
    }
    let mut warnings = Vec::new();
    if most > l.max_samples {
        warnings.push(format!("between {least} and {most} samples would be loaded; the limit max_samples is {}", l.max_samples));
    }
    // The answer: one series for each that is loaded, or the samples themselves. Of an aggregation
    // or a match between vectors only evaluation knows.
    let expr = viz_promql::parse_query(query).map_err(QueryError::from_promql)?;
    let mut root = &expr;
    while let Expr::Paren(p) = root {
        root = &p.expr;
    }
    let max = l.max_output_points;
    match root {
        // Never a refusal: a staleness marker is a sample loaded and no point of the answer, and how
        // many there are is not known before the samples are read.
        Expr::MatrixSelector(_) if most > max => warnings.push(format!("the answer would have up to {most} points; the limit max_output_points is {max}")),
        Expr::MatrixSelector(_) => {}
        e if crate::split::series_local(e).is_ok() => {
            let steps = if start_ms == end_ms { 1 } else { crate::check_range(start_ms, end_ms, step_ms, opts)? };
            let points = known.series.iter().fold(0u64, |a, n| a.saturating_add(*n)).saturating_mul(steps);
            if points > max {
                warnings.push(format!("the answer would have up to {points} points; the limit max_output_points is {max}"));
            }
        }
        _ => {}
    }
    Ok(Foresight { refusal: None, warnings })
}
