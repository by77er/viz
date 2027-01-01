//! Series made for the aggregation above them (`Options::merge`) against every series made first,
//! and rows given one at a time in any order (`Feed`) against a source that is selected from:
//! the answers are the same text.

use std::collections::BTreeMap;
use viz_logql::*;

const S: i64 = 1_000_000_000;

fn pairs(l: &[(&str, &str)]) -> Vec<(String, String)> {
    let mut v: Vec<(String, String)> = l.iter().map(|(a, b)| (a.to_string(), b.to_string())).collect();
    v.sort();
    v
}

/// Two minutes of three streams: JSON and logfmt lines, some that do not parse, values that are
/// quarters (so that every order of adding them gives the same number), several lines at one
/// time, and a trace id beside every line, as OpenTelemetry senders give.
fn data() -> Vec<LogStream> {
    let mut out = Vec::new();
    for (n, (app, pod)) in [("web", "a"), ("web", "b"), ("api", "c")].iter().enumerate() {
        let mut rows = Vec::new();
        for i in 0..80i64 {
            let level = ["info", "warn", "error", "info"][(i as usize + n) % 4];
            let v = ((i * 7 + n as i64) % 23) as f64 / 4.0;
            let line = match (i + n as i64) % 9 {
                0 => format!("plain line {i}"),
                1 | 2 => format!("level={level} v={v} n={i}"),
                3 => String::new(),
                4 => format!(r#"{{"level":"{level}","v":"many"}}"#),
                _ => format!(r#"{{"level":"{level}","v":"{v}","n":{i}}}"#),
            };
            let mut metadata = vec![("trace_id".to_string(), format!("{:04x}", i * 31 + n as i64))];
            if i % 5 == 0 {
                metadata.push(("zone".to_string(), format!("z{}", i % 3)));
            }
            rows.push(LogRow { ts_ns: 1_000 * S + (i / 2) * 3 * S + (n as i64) * 100_000_000, line, metadata });
        }
        out.push(LogStream { labels: pairs(&[("app", app), ("pod", pod)]), rows });
    }
    out
}

fn body(r: Result<QueryResult, Error>) -> Result<String, String> {
    match r {
        Ok(r) => {
            let j = r.data_json();
            Ok(j[..j.find(",\"stats\":").unwrap_or(j.len())].to_string())
        }
        // Which line an error names depends on the order lines come in; what is wrong does not.
        Err(e) => Err(e.to_string().split(" for series").next().unwrap_or_default().to_string()),
    }
}

const GRID: (i64, i64, i64) = (1_000 * S, 1_130 * S, 7 * S);

/// Every vector aggregation over every range aggregation, in every way of grouping. The windows are
/// powers of two, so that a rate is exact however its counts are added: `sum(rate(…))` adds the
/// counts and divides once, as Loki does, where every series by itself is divided and then added.
fn queries() -> Vec<String> {
    let mut out = Vec::new();
    let sel = r#"{app=~"web|api"}"#;
    let pipelines = ["", r#"|= "l""#, "| json", r#"| json | __error__="""#, r#"| json | __error__!="""#, "| logfmt", r#"| json | level="info""#, "| json | keep level", "| drop trace_id", r#"| label_format lvl=pod"#, r#"| json | line_format "{{.level}}" | __error__="""#];
    let groups = ["", "by (app)", "by (level)", "by (app, level)", "by ()", "by (nothing)", "by (trace_id)", "by (__error__)", "by (zone, pod)", "without (trace_id)", "without (app, trace_id, v, n)", "without ()"];
    let vecs = ["sum", "min", "max", "avg", "count", "stddev", "stdvar", "topk 2", "bottomk 1", "sort", "sort_desc", ""];
    let around = |range: &str, out: &mut Vec<String>| {
        for v in vecs {
            for g in groups {
                match v.split_once(' ') {
                    Some((f, k)) => out.push(format!("{f} {g} ({k}, {range})")),
                    None if v.starts_with("sort") || v.is_empty() => {
                        if g.is_empty() {
                            out.push(format!("{v}({range})"));
                        }
                    }
                    None => out.push(format!("{v} {g} ({range})")),
                }
            }
        }
    };
    for p in pipelines {
        for f in ["count_over_time", "rate", "bytes_over_time", "bytes_rate", "absent_over_time"] {
            for w in ["4s", "32s"] {
                around(&format!("{f}({sel} {p} [{w}])"), &mut out);
            }
        }
    }
    for p in ["| json", "| logfmt", r#"| json | level!="warn""#] {
        for f in ["sum_over_time", "rate", "avg_over_time", "min_over_time", "max_over_time", "stddev_over_time", "stdvar_over_time", "quantile_over_time", "first_over_time", "last_over_time", "rate_counter"] {
            let q = if f == "quantile_over_time" { "0.5, " } else { "" };
            around(&format!(r#"{f}({q}{sel} {p} | unwrap v | __error__="" [32s])"#), &mut out);
            if !matches!(f, "sum_over_time" | "rate" | "rate_counter") {
                for own in ["by (app, level)", "without (trace_id, n)", "by ()"] {
                    around(&format!(r#"{f}({q}{sel} {p} | unwrap v | __error__="" [32s]) {own}"#), &mut out);
                }
            }
        }
    }
    let count = format!("count_over_time({sel} | json | __error__=\"\" [30s])");
    out.extend([
        format!("max by (app) (sum by (app, level) ({count}))"),
        format!("topk(1, sum by (level) ({count}))"),
        format!("sum(sum by (level) ({count})) / sum({count})"),
        format!("sum by (level) ({count}) / ignoring (level) group_left sum({count})"),
        format!("sum by (app) (label_replace({count}, \"app\", \"$1\", \"level\", \"(.*)\"))"),
        format!("sum by (level) ({count}) or sum by (app) ({count})"),
        format!("sum by (app) ({count} * 2)"),
        format!("sum by (app) (count_over_time({sel} [30s] offset 11s)) - sum by (app) (count_over_time({sel} [30s]))"),
    ]);
    out
}

/// An answer without what `topk` leaves open: which of several series with equal values it takes
/// (Loki answers one or another from one request to the next). Its values, by time.
fn values_only(j: &str) -> String {
    // `body` cuts the answer off before its `stats`.
    let v: serde_json::Value = serde_json::from_str(&format!("{j}}}")).unwrap();
    let mut out: Vec<String> = Vec::new();
    for s in v["result"].as_array().unwrap() {
        out.extend(s["values"].as_array().into_iter().flatten().map(|p| p.to_string()));
        out.extend(s.get("value").map(|p| p.to_string()));
    }
    out.sort();
    out.join(" ")
}

#[test]
fn series_made_for_the_aggregation_above_change_nothing() {
    let src = MemSource::new(data());
    let (mut answered, mut points) = (0, 0);
    let all = queries();
    for q in &all {
        let run = |merge: bool, instant: bool| {
            let o = Options { merge, ..Options::default() };
            body(if instant { query_instant(&src, q, GRID.1 - 20 * S, &o) } else { query_range(&src, q, GRID.0, GRID.1, GRID.2, &o) })
        };
        for instant in [false, true] {
            let (a, b) = (run(true, instant), run(false, instant));
            answered += a.is_ok() as usize;
            points += a.as_ref().map_or(0, |x| x.matches(",\"").count());
            match (&a, &b) {
                (Ok(a), Ok(b)) if q.contains("topk") || q.contains("bottomk") => assert_eq!(values_only(a), values_only(b), "{q}"),
                _ => assert_eq!(a, b, "{q}"),
            }
        }
    }
    // Not vacuous: most are answered, with numbers.
    assert!(all.len() > 20_000 && answered > all.len() && points > 100_000, "{} queries, {answered} answers, {points} points", all.len());
}

/// The rows of `data`, each with its stream, in an order that mixes streams and times.
fn shuffled(seed: u64) -> Vec<(Vec<(String, String)>, LogRow)> {
    let mut all: Vec<(u64, Vec<(String, String)>, LogRow)> = Vec::new();
    let mut x = seed | 1;
    for s in data() {
        for r in s.rows {
            x = x.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            all.push((x >> 20, s.labels.clone(), r));
        }
    }
    all.sort_by_key(|a| a.0);
    all.into_iter().map(|(_, l, r)| (l, r)).collect()
}

fn feed(mut f: Feed, rows: &[(Vec<(String, String)>, LogRow)]) -> Result<QueryResult, Error> {
    for (labels, r) in rows {
        f.stream(labels);
        if f.reads(r.ts_ns) {
            f.row(labels, r)?;
        }
    }
    f.finish()
}

#[test]
fn a_feed_answers_as_a_source_does_in_any_order() {
    let src = MemSource::new(data());
    // As the store keeps them: rows of one time by line.
    let sorted = MemSource::new({
        let mut d = data();
        d.iter_mut().for_each(|s| s.rows.sort_by(|a, b| (a.ts_ns, &a.line).cmp(&(b.ts_ns, &b.line))));
        d
    });
    for (n, q) in queries().iter().enumerate().filter(|(n, _)| n % 7 == 0) {
        let rows = shuffled(n as u64);
        let o = Options::default();
        assert_eq!(body(Feed::range(q, GRID.0, GRID.1, GRID.2, &o).and_then(|f| feed(f, &rows))), body(query_range(&src, q, GRID.0, GRID.1, GRID.2, &o)), "{q}");
        assert_eq!(body(Feed::instant(q, GRID.1 - 20 * S, &o).and_then(|f| feed(f, &rows))), body(query_instant(&src, q, GRID.1 - 20 * S, &o)), "{q}");
    }
    for (n, q) in [r#"{app="web"}"#, r#"{app=~".+"} | json | level="info""#, r#"{app=~".+"} | drop pod, trace_id, zone"#, r#"{app=~".+"} | json | keep level"#, r#"{app=~".+"} |= "nowhere""#, r#"{app=~".+"} | label_format pod=trace_id"#].iter().enumerate() {
        for direction in [Direction::Forward, Direction::Backward] {
            for limit in [0, 1, 7, 50, 5000] {
                let o = Options { limit, direction, ties_by_line: true, ..Options::default() };
                let want = body(query_range(&sorted, q, GRID.0 + 5 * S, GRID.1 - 9 * S, S, &o));
                assert_eq!(body(Feed::range(q, GRID.0 + 5 * S, GRID.1 - 9 * S, S, &o).and_then(|f| feed(f, &shuffled(n as u64 + 9)))), want, "{q} limit {limit} {direction:?}");
            }
        }
    }
}

/// Once a log query has its `limit` entries, `settled` names the time past which no row can change
/// the answer: leaving those rows out gives the same answer, and leaving out one at that time does not.
#[test]
fn a_settled_feed_needs_no_row_past_its_last_entry() {
    let mut rows = shuffled(3);
    for (direction, fwd) in [(Direction::Forward, true), (Direction::Backward, false)] {
        rows.sort_by_key(|(_, r)| if fwd { r.ts_ns } else { -r.ts_ns });
        let o = Options { limit: 20, direction, ..Options::default() };
        let q = r#"{app=~".+"} | json | level="info""#;
        let whole = body(feed(Feed::range(q, GRID.0, GRID.1, S, &o).unwrap(), &rows));
        let mut f = Feed::range(q, GRID.0, GRID.1, S, &o).unwrap();
        let mut stopped = None;
        for (i, (labels, r)) in rows.iter().enumerate() {
            if let Some(t) = f.settled() {
                if if fwd { r.ts_ns > t } else { r.ts_ns < t } {
                    stopped = Some(i);
                    break;
                }
            }
            f.stream(labels);
            f.row(labels, r).unwrap();
        }
        let n = stopped.expect("it settles before the last row");
        assert!(n < rows.len() / 2, "{n} of {} rows", rows.len());
        assert_eq!(body(f.finish()), whole);
    }
    // A metric query needs every row.
    let mut f = Feed::range(r#"count_over_time({app="web"}[5s])"#, GRID.0, GRID.1, GRID.2, &Options::default()).unwrap();
    assert_eq!(f.settled(), None);
}

/// A row between two windows (a step longer than the range) is no part of the query: a line that
/// fails there fails nothing, and cutting the range around it changes nothing (found by
/// `split_range_concatenates` with the seed 2149610342864709075; Loki 3.7.11 answers so too).
#[test]
fn a_line_between_windows_fails_nothing() {
    let (t0, step) = (1_000 * S, 300 * S);
    let end = t0 + 2 * step;
    // The windows, in seconds: (-30, 0], (270, 300], (570, 600].
    let places = [(-31, false), (-30, false), (-29, true), (0, true), (1, false), (120, false), (270, false), (271, true), (300, true), (301, false), (570, false), (599, true), (600, true), (601, false)];
    let not_a_number = r#"{"level":"info","x":"abc"}"#;
    for (q, bad) in [
        (r#"sum_over_time({a="b"} | json | unwrap x [30s]$)"#, not_a_number),
        (r#"bottomk(3, min_over_time({a="b"} | json | unwrap x [30s]$))"#, not_a_number),
        (r#"count_over_time({a="b"} | json | x > 0 [30s]$)"#, not_a_number),
        (r#"sum by (level) (count_over_time({a="b"} | json [30s]$))"#, r#"{"level":"#),
        (r#"rate({a="b"} | logfmt --strict [30s]$)"#, r#"level="info"#),
    ] {
        for (offset, shift) in [("", 0), (" offset 1m", 60)] {
            let q = q.replace('$', offset);
            let row = |s: i64, line: &str| LogRow { ts_ns: t0 + (s - shift) * S, line: line.into(), metadata: Vec::new() };
            let good: Vec<LogRow> = [-10, 290, 590].iter().map(|s| row(*s, r#"{"level":"info","x":1}"#)).chain([row(295, r#"level=info x=2"#)]).filter(|r| q.contains("logfmt") != r.line.starts_with('{')).collect();
            let labels = pairs(&[("a", "b")]);
            let ask = |rows: &[LogRow], from: i64, to: i64| {
                let src = MemSource::new(vec![LogStream { labels: labels.clone(), rows: rows.to_vec() }]);
                let selected = body(query_range(&src, &q, from, to, step, &Options::default()));
                let given: Vec<_> = rows.iter().map(|r| (labels.clone(), r.clone())).collect();
                assert_eq!(body(feed(Feed::range(&q, from, to, step, &Options::default()).unwrap(), &given)), selected, "{q}");
                selected
            };
            let want = ask(&good, t0, end).unwrap();
            assert!(want.contains("values"), "{q}: {want}");
            for (at, inside) in places {
                let mut rows = good.clone();
                rows.push(row(at, bad));
                rows.sort_by_key(|r| r.ts_ns);
                let (whole, left, right) = (ask(&rows, t0, end), ask(&rows, t0, t0 + step), ask(&rows, end, end));
                assert_eq!(whole.is_err(), inside, "{q}, the line at {at}: {whole:?}");
                assert_eq!(left.is_err() || right.is_err(), inside, "{q}, the line at {at}, in two halves");
                if !inside {
                    assert_eq!(whole.as_ref(), Ok(&want), "{q}, the line at {at}");
                }
            }
        }
    }
}

/// Before 2026-12-24 a chart of lines by a label was refused for its series, one per line.
#[test]
fn a_sum_by_labels_makes_a_series_per_group_not_per_line() {
    let src = MemSource::new(data());
    let run = |q: &str, merge: bool| query_range(&src, q, GRID.0, GRID.1, GRID.2, &Options { max_series: 4, merge, ..Options::default() }).map(|r| r.stats.returned);
    for q in [
        r#"sum by (app) (count_over_time({app=~".+"}[30s]))"#,
        r#"sum by (level) (count_over_time({app=~".+"} | json | __error__="" [30s]))"#,
        r#"sum(rate({app=~".+"}[30s]))"#,
        r#"max(max_over_time({app=~".+"} | json | unwrap v | __error__="" [30s]))"#,
        r#"absent_over_time({app=~".+"}[1s])"#,
    ] {
        assert!(run(q, true).is_ok(), "{q}: {:?}", run(q, true));
        if !q.starts_with("absent") {
            assert!(run(q, false).unwrap_err().to_string().contains("maximum of series"), "{q}");
        }
    }
    // Where the series themselves are the answer, or are counted, they are still all made.
    for q in [r#"count_over_time({app=~".+"}[30s])"#, r#"count by (app) (count_over_time({app=~".+"}[30s]))"#, r#"avg by (app) (count_over_time({app=~".+"}[30s]))"#, r#"topk(1, count_over_time({app=~".+"}[30s]))"#] {
        assert!(run(q, true).unwrap_err().to_string().contains("maximum of series"), "{q}");
    }
}

/// Counts are added before they are divided by the range: 0.1 and 0.2 a second are 0.3, as Loki
/// 3.7.11 prints, not 0.30000000000000004.
#[test]
fn a_sum_of_rates_is_the_rate_of_the_sum() {
    let stream = |pod: &str, n: i64| LogStream { labels: pairs(&[("app", "web"), ("pod", pod)]), rows: (0..n).map(|i| LogRow { ts_ns: (995 + i) * S, line: "abc".into(), metadata: vec![] }).collect() };
    let src = MemSource::new(vec![stream("a", 1), stream("b", 2)]);
    for (q, want) in [(r#"sum(rate({app="web"}[10s]))"#, 0.3), (r#"sum by (app) (rate({app="web"}[10s]))"#, 0.3), (r#"sum(bytes_rate({app="web"}[10s]))"#, 0.9)] {
        let r = query_instant(&src, q, 1_000 * S, &Options::default()).unwrap();
        assert!(matches!(&r.data, Data::Vector(v) if v.len() == 1 && v[0].2 == want), "{q}: {:?}", r.data);
    }
}

/// The room a count takes does not grow with its lines (`Samples::Points`).
#[test]
fn a_count_holds_points_not_lines() {
    let rows = |n: i64| -> MemSource {
        MemSource::new(vec![LogStream { labels: pairs(&[("app", "web")]), rows: (0..n).map(|i| LogRow { ts_ns: 1_000 * S + i * (100 * S / n), line: "x".repeat((i % 5) as usize), metadata: vec![] }).collect() }])
    };
    let o = Options { max_bytes: 40_000, ..Options::default() };
    for (q, last) in [(r#"count_over_time({app="web"}[10s])"#, 1), (r#"bytes_over_time({app="web"}[10s])"#, 2), (r#"rate({app="web"}[10s])"#, 1), (r#"sum(bytes_rate({app="web"}[10s]))"#, 2)] {
        let few = query_range(&rows(1_000), q, 1_010 * S, 1_100 * S, S, &Options::default()).unwrap();
        let Data::Matrix(m) = &few.data else { panic!() };
        assert_eq!(m[0].points.len(), 91);
        let many = query_range(&rows(100_000), q, 1_010 * S, 1_100 * S, S, &o).unwrap_or_else(|e| panic!("{q}: {e}"));
        let Data::Matrix(many) = &many.data else { panic!() };
        // A hundred times the lines, a hundred times the number.
        let ratio = many[0].points[5].1 / m[0].points[5].1;
        assert!((ratio - 100.0).abs() < 1e-9, "{q}: {ratio} ({last})");
    }
    // An average needs its samples: refused.
    let src = MemSource::new(vec![LogStream { labels: pairs(&[("app", "web")]), rows: (0..100_000).map(|i| LogRow { ts_ns: 1_000 * S + i * 1_000_000, line: "v=1".into(), metadata: vec![] }).collect() }]);
    let e = query_range(&src, r#"avg_over_time({app="web"} | logfmt | unwrap v [10s])"#, 1_010 * S, 1_100 * S, S, &o).unwrap_err();
    assert!(matches!(e, Error::Memory { .. }), "{e}");
}

/// Lines that did not parse are counted when the query names `__error__` in the grouping of a sum
/// directly over a count or rate, or in a label filter; else they refuse. The answers are Loki
/// 3.7.11's to the same queries over the same lines (README, "Lines that did not parse").
#[test]
fn lines_that_did_not_parse_are_counted_when_asked_for() {
    let src = MemSource::new(vec![LogStream {
        labels: pairs(&[("app", "x")]),
        rows: [r#"{"level":"info","v":"1.5"}"#, r#"{"level":"warn","v":"abc"}"#, "not json", r#"{"level":"info","v":"2.25"}"#, "broken {"]
            .iter()
            .enumerate()
            .map(|(i, l)| LogRow { ts_ns: (1_000 + i as i64) * S, line: l.to_string(), metadata: pairs(&[("trace_id", &format!("t{}", i + 1))]) })
            .collect(),
    }]);
    let ask = |q: &str| match query_instant(&src, &q.replace("J", r#"{app="x"} | json"#), 1_010 * S, &Options::default()) {
        Ok(QueryResult { data: Data::Vector(v), .. }) => Ok(v.into_iter().map(|(l, _, v)| (l.into_iter().filter(|(n, _)| n != "__error_details__").map(|(_, v)| v).collect::<Vec<_>>().join(","), v)).collect::<BTreeMap<String, f64>>()),
        Ok(r) => panic!("{r:?}"),
        Err(e) => Err(e.to_string().split('\'').nth(1).unwrap_or_default().to_string()),
    };
    let ok = |l: &[(&str, f64)]| Ok(l.iter().map(|(k, v)| (k.to_string(), *v)).collect::<BTreeMap<_, _>>());
    let no = |e: &str| Err(e.to_string());
    let (json, filter) = ("JSONParserErr", "LabelFilterErr");
    for (q, want) in [
        ("sum by (__error__) (count_over_time(J [1m]))", ok(&[("", 3.0), (json, 2.0)])),
        (r#"sum by (__error__) (count_over_time(J | __error__!="" [1m]))"#, ok(&[(json, 2.0)])),
        (r#"sum by (__error__) (count_over_time(J | level!="info" [1m]))"#, ok(&[("", 1.0), (json, 2.0)])),
        (r#"sum by (__error__, __error_details__) (count_over_time(J | __error__!="" [1m]))"#, ok(&[(json, 2.0)])),
        (r#"sum by (__error__) (bytes_over_time(J | __error__!="" [1m]))"#, ok(&[(json, 16.0)])),
        (r#"topk(1, sum by (__error__) (count_over_time(J | __error__!="" [1m])))"#, ok(&[(json, 2.0)])),
        (r#"sum(count_over_time(J | __error__!="" [1m]))"#, ok(&[("", 2.0)])),
        (r#"sum(count_over_time(J | __error__!="LabelFilterErr" [1m]))"#, ok(&[("", 5.0)])),
        (r#"sum by (level) (count_over_time(J | __error__!="LabelFilterErr" [1m]))"#, ok(&[("", 2.0), ("info", 2.0), ("warn", 1.0)])),
        (r#"sum by (app) (count_over_time(J | level="info" or __error__!="" [1m]))"#, ok(&[("x", 4.0)])),
        (r#"sum by (app) (count_over_time(J | __error__!="" | level!="x" [1m]))"#, ok(&[("x", 2.0)])),
        // Nothing said about them: refused.
        ("sum by (level) (count_over_time(J [1m]))", no(json)),
        ("sum by (app) (count_over_time(J [1m]))", no(json)),
        ("sum by (__error_details__) (count_over_time(J [1m]))", no(json)),
        (r#"sum by (level) (count_over_time(J | level!="info" [1m]))"#, no(json)),
        // Not under a sum by labels.
        (r#"count_over_time(J | __error__!="" [1m])"#, no(json)),
        (r#"sum without (trace_id) (count_over_time(J | __error__!="" [1m]))"#, no(json)),
        (r#"max by (__error__) (count_over_time(J | __error__!="" [1m]))"#, no(json)),
        (r#"count by (__error__) (count_over_time(J | __error__!="" [1m]))"#, no(json)),
        // A filter or an unwrap that could not be applied: which lines are meant is not known.
        (r#"sum by (__error__) (count_over_time(J | v > 2 | __error__!="" [1m]))"#, no(filter)),
        (r#"sum by (__error__) (sum_over_time(J | unwrap v | __error__!="" [1m]))"#, no("SampleExtractionErr")),
    ] {
        assert_eq!(ask(q), want, "{q}");
    }
}

/// A regular expression that does not compile is a parse error with its place in a line filter as
/// anywhere else, when the query is planned or run (`parse` alone accepts it, as Loki's does).
#[test]
fn a_bad_line_filter_pattern_has_a_place() {
    let src = MemSource::new(data());
    for (q, col) in [(r#"{app="web"} |~ "(""#, 16), (r#"{app="web"} |= "a" !~ "a" or "x[""#, 30), (r#"count_over_time({app="web"} |~ "(" [1m])"#, 32)] {
        assert!(parse(q).is_ok(), "{q}");
        for e in [query_range(&src, q, 0, S, S, &Options::default()).unwrap_err(), selectors(q, 0, S, S).unwrap_err()] {
            assert!(matches!(&e, Error::Parse { line: 1, col: c, msg } if *c == col && msg.contains("invalid regex")), "{q}: {e:?}");
        }
    }
}

/// Exactly `max_steps` steps are answered (`max_steps` + 1 points), as Loki and Prometheus do.
#[test]
fn the_step_limit_counts_steps() {
    let src = MemSource::new(data());
    let q = r#"sum(count_over_time({app="web"}[1m]))"#;
    let run = |steps: i64, more: i64| query_range(&src, q, 1_000 * S, 1_000 * S + steps * S + more, S, &Options { max_steps: 50, ..Options::default() });
    assert_eq!(run(50, 0).map(|r| r.stats.returned).ok(), Some(50 + 1));
    assert!(run(50, S - 1).is_ok());
    assert!(run(51, 0).unwrap_err().to_string().contains("exceeded maximum resolution of 50 points"));
}

/// An answer that is asked whether it is settled between two rows of one stream lets go of what it
/// does not need, and what it keeps is the same: a row at the time of its last entry still counts
/// (the streams of one time go by their labels), and so does the stream whose rows are being given.
#[test]
fn settling_between_rows_changes_no_answer() {
    let row = |t: i64, line: &str| LogRow { ts_ns: 1_000 * S + t, line: line.into(), metadata: vec![] };
    let (a, b, c) = (pairs(&[("app", "a")]), pairs(&[("app", "b")]), pairs(&[("app", "c")]));
    for (direction, sign) in [(Direction::Forward, 1), (Direction::Backward, -1)] {
        let o = Options { limit: 2, direction, ..Options::default() };
        let rows = [
            (&c, row(50 * sign, "let go")), (&c, row(51 * sign, "let go too")),
            (&b, row(20 * sign, "b 1")), (&b, row(20 * sign, "b 2")), (&b, row(10 * sign, "b 3")),
            (&a, row(20 * sign, "a, of the time of the last entry")), (&a, row(20 * sign, "a, the same")), (&a, row(9 * sign, "a, first")),
        ];
        let q = r#"{app=~".+"}"#;
        let answer = |settle: bool| {
            let mut f = Feed::range(q, 900 * S, 1_100 * S, S, &o).unwrap();
            let mut given = None;
            for (labels, r) in rows.iter() {
                if given != Some(*labels) {
                    f.stream(labels);
                    given = Some(*labels);
                }
                f.row(labels, r).unwrap();
                if settle {
                    f.settled();
                }
            }
            body(f.finish()).unwrap()
        };
        assert_eq!(answer(true), answer(false), "{direction:?}");
        // At one time the stream `a` comes first, though its row was given last.
        let mut f = Feed::range(q, 900 * S, 1_100 * S, S, &o).unwrap();
        for (labels, r) in [&rows[2], &rows[3], &rows[5]] {
            f.stream(labels);
            f.row(labels, r).unwrap();
            f.settled();
        }
        let got = body(f.finish()).unwrap();
        assert!(got.contains("a, of the time of the last entry"), "{got}");
    }
}

/// The elements of an instant answer in its order, as `p=value`.
fn elements(src: &MemSource, q: &str) -> String {
    match query_instant(src, q, 1_010 * S, &Options::default()).unwrap_or_else(|e| panic!("{q}: {e}")).data {
        Data::Vector(v) => v.iter().map(|(l, _, x)| format!("{}={x}", l.iter().find(|(n, _)| n == "p").map_or("", |(_, v)| v))).collect::<Vec<_>>().join(" "),
        d => panic!("{q}: {d:?}"),
    }
}

/// `n` lines in a stream of its own for each `p`.
fn counted(of: &[(&str, i64)]) -> MemSource {
    MemSource::new(of.iter().map(|(p, n)| LogStream { labels: pairs(&[("app", "x"), ("p", p)]), rows: (0..*n).map(|i| LogRow { ts_ns: (990 + i) * S, line: "line".into(), metadata: pairs(&[("trace_id", &format!("{p}{i}"))]) }).collect() }).collect())
}

/// The order of a `sort` holds through what stands around it, and any other answer is in the order of
/// its labels. Each `want` is Loki 3.7.11's answer to the same query over the same lines; where it
/// gives several orders from one request to the next, the order of the labels is one of them.
#[test]
fn the_order_of_a_sort_holds_through_what_stands_around_it() {
    let src = counted(&[("a", 5), ("b", 1), ("c", 3), ("d", 9), ("e", 2)]);
    let c = r#"sum by (p) (count_over_time({app="x"}[1m]))"#;
    for (q, want) in [
        ("sort(C)", "b=1 e=2 c=3 a=5 d=9"),
        ("sort_desc(C)", "d=9 a=5 c=3 e=2 b=1"),
        ("sort_desc(C) > 1", "d=9 a=5 c=3 e=2"),
        ("sort(C) > bool 2", "b=0 e=0 c=1 a=1 d=1"),
        ("sort_desc(C) / 2", "d=4.5 a=2.5 c=1.5 e=1 b=0.5"),
        ("2 * sort(C)", "b=2 e=4 c=6 a=10 d=18"),
        ("sort_desc(C) * 0", "d=0 a=0 c=0 e=0 b=0"),
        ("sort(C) / on(p) C", "b=1 e=1 c=1 a=1 d=1"),
        ("sort_desc(C) * on(p) group_left C", "d=81 a=25 c=9 e=4 b=1"),
        ("C * on(p) group_right sort_desc(C)", "d=81 a=25 c=9 e=4 b=1"),
        ("sort_desc(C) and C", "d=9 a=5 c=3 e=2 b=1"),
        ("sort(C) or C", "b=1 e=2 c=3 a=5 d=9"),
        (r#"label_replace(sort(C), "z", "$1", "p", "(.*)")"#, "b=1 e=2 c=3 a=5 d=9"),
        ("topk(3, sort(C))", "d=9 a=5 c=3"),
        ("bottomk(3, sort_desc(C))", "b=1 e=2 c=3"),
        ("topk(3, sort(C)) * 2", "d=18 a=10 c=6"),
        ("sort(topk(3, C))", "c=3 a=5 d=9"),
        ("sort_desc(sort(C))", "d=9 a=5 c=3 e=2 b=1"),
        // No order but the labels': no sort, one that an aggregation made new elements of, or one on
        // the side whose elements are not the answer's.
        ("C", "a=5 b=1 c=3 d=9 e=2"),
        ("topk(3, C)", "a=5 c=3 d=9"),
        ("bottomk(3, C)", "b=1 c=3 e=2"),
        ("max by (p) (sort(C))", "a=5 b=1 c=3 d=9 e=2"),
        ("max by (p) (sort(C)) > 1", "a=5 c=3 d=9 e=2"),
        ("C / on(p) sort(C)", "a=1 b=1 c=1 d=1 e=1"),
        ("C or sort(C)", "a=5 b=1 c=3 d=9 e=2"),
    ] {
        assert_eq!(elements(&src, &q.replace('C', c)), want, "{q}");
    }
    // Loki leaves this one open; by labels here, though the left side came largest first.
    assert_eq!(elements(&src, &"topk(3, C) / on(p) sort(C)".replace('C', c)), "a=1 c=1 d=1");
    // Equal values by their labels (they change places in Loki), and they keep their places.
    let src = counted(&[("f", 2), ("b", 3), ("d", 2), ("a", 3), ("c", 2), ("e", 1)]);
    for (q, want) in [("sort(C)", "e=1 c=2 d=2 f=2 a=3 b=3"), ("sort_desc(C)", "a=3 b=3 c=2 d=2 f=2 e=1"), ("sort_desc(C) * 0", "a=0 b=0 c=0 d=0 f=0 e=0"), ("topk(4, sort(C)) / 2", "a=1.5 b=1.5 c=1 d=1")] {
        assert_eq!(elements(&src, &q.replace('C', c)), want, "{q}");
    }
}

/// Equal values under a `sort` are in the order of their labels, whatever order their series came in.
#[test]
fn equal_values_of_a_sort_do_not_depend_on_their_series() {
    let src = MemSource::new([("1", "c"), ("2", "a"), ("3", "b")].iter().map(|(n, p)| LogStream { labels: pairs(&[("app", "x"), ("n", n), ("p", p)]), rows: vec![LogRow { ts_ns: 1_000 * S, line: "line".into(), metadata: vec![] }] }).collect());
    for q in ["sort(A)", "sort_desc(A)", "sort(A) * 2 / 2"] {
        assert_eq!(elements(&src, &q.replace('A', r#"count by (p) (count_over_time({app="x"}[1m]))"#)), "a=1 b=1 c=1", "{q}");
    }
}

/// Unwrapped values of a group are added one after the other, as Loki 3.7.11 adds them, without the
/// compensation that the sum of finished series has: the answers are Loki's to the same lines.
#[test]
fn a_sum_of_unwrapped_values_is_added_plainly() {
    for (values, want) in [(["0.1", "0.2", "0.3"], 0.6000000000000001), (["1e16", "1", "-1e16"], 0.0)] {
        let src = MemSource::new(values.iter().enumerate().map(|(i, v)| LogStream { labels: pairs(&[("app", "x"), ("pod", &i.to_string())]), rows: vec![LogRow { ts_ns: 1_000 * S + i as i64, line: format!("v={v}"), metadata: vec![] }] }).collect());
        let q = r#"sum(sum_over_time({app="x"} | logfmt | unwrap v [1m]))"#;
        let r = query_instant(&src, q, 1_010 * S, &Options::default()).unwrap();
        assert!(matches!(&r.data, Data::Vector(v) if v.len() == 1 && v[0].2 == want), "{values:?}: {:?}", r.data);
        // Each series by itself, and then their sum with compensation.
        let r = query_instant(&src, q, 1_010 * S, &Options { merge: false, ..Options::default() }).unwrap();
        assert!(matches!(&r.data, Data::Vector(v) if v.len() == 1 && v[0].2 != want), "{values:?}: {:?}", r.data);
    }
}

/// A line with an error is refused, and not passed over, wherever the query does not say that it
/// counts: an `__error__` that came beside the line or with its stream, one that a parser left where a
/// value is unwrapped, one that was asked about before the parser ran, and one under two groupings.
#[test]
fn an_error_that_is_not_asked_about_refuses() {
    let src = |labels: &[(&str, &str)], line: &str, beside: &[(&str, &str)]| MemSource::new(vec![LogStream { labels: pairs(labels), rows: vec![LogRow { ts_ns: 1_000 * S, line: line.into(), metadata: pairs(beside) }] }]);
    let x = [("app", "x")];
    let cut = r#"{"v":"3","w":"#;
    for (q, src, error) in [
        (r#"sum(count_over_time({app="x"}[1m]))"#, src(&x, "line", &[("__error__", "mine")]), "mine"),
        (r#"sum(count_over_time({app="x"}[1m]))"#, src(&[("app", "x"), ("__error__", "mine")], "line", &[("trace_id", "1")]), "mine"),
        (r#"sum(count_over_time({app="x"}[1m]))"#, src(&[("app", "x"), ("__error__", "mine")], "line", &[]), "mine"),
        (r#"sum by (__error__) (rate({app="x"} | json | unwrap v [1m]))"#, src(&x, cut, &[]), "JSONParserErr"),
        (r#"sum(count_over_time({app="x"} | __error__="" | json [1m]))"#, src(&x, "not json", &[]), "JSONParserErr"),
        (r#"max by (app) (max_over_time({app="x"} | json | unwrap v [1m]) by (app))"#, src(&x, cut, &[]), "JSONParserErr"),
        (r#"min(min_over_time({app="x"} | json | unwrap v [1m]) by (app, __error__))"#, src(&x, cut, &[]), "JSONParserErr"),
    ] {
        let r = query_instant(&src, q, 1_010 * S, &Options::default());
        assert!(matches!(&r, Err(e) if e.to_string().contains(&format!("'{error}'"))), "{q}: {r:?}");
    }
}

/// What a count holds while it runs is given back: one line and a thousand leave the same held, the
/// answer, whether its samples were kept or became points.
#[test]
fn a_count_gives_back_what_it_held() {
    let held = |n: i64, q: &str| {
        let src = MemSource::new(vec![LogStream { labels: pairs(&[("app", "web")]), rows: (0..n).map(|i| LogRow { ts_ns: 1_000 * S - i * 1_000, line: "abc".into(), metadata: vec![] }).collect() }]);
        let r = query_range(&src, q, 1_000 * S, 1_100 * S, S, &Options::default()).unwrap();
        assert!(matches!(&r.data, Data::Matrix(m) if m.len() == 1 && m[0].points.len() == 101), "{q}");
        r.held_bytes
    };
    for q in [r#"count_over_time({app="web"}[10m])"#, r#"sum(rate({app="web"}[10m]))"#, r#"bytes_over_time({app="web"}[10m])"#] {
        assert_eq!(held(1, q), held(1_000, q), "{q}");
    }
}

/// The names that a query lists are looked up, not compared one by one: ten thousand of them take
/// about as long as one. The times of one process are compared with each other, the least of some runs
/// each, and the room between them is wide.
#[test]
fn a_grouping_s_names_are_looked_up() {
    let fields = |sep: &str, f: &dyn Fn(usize) -> String| (0..40).map(f).collect::<Vec<_>>().join(sep);
    let json = format!("{{{}}}", fields(",", &|i| format!(r#""f{i}":"{i}""#)));
    let logfmt = fields(" ", &|i| format!("f{i}={i}"));
    let src = |line: &str, n: i64| MemSource::new(vec![LogStream { labels: pairs(&[("app", "web")]), rows: (0..n).map(|i| LogRow { ts_ns: 1_000 * S + i, line: line.into(), metadata: vec![] }).collect() }]);
    let (json, logfmt) = (src(&json, 2_000), src(&logfmt, 100));
    let least = |src: &MemSource, q: &str| {
        (0..5)
            .map(|_| {
                let t = std::time::Instant::now();
                query_instant(src, q, 1_010 * S, &Options::default()).unwrap_or_else(|e| panic!("{e}"));
                t.elapsed()
            })
            .min()
            .unwrap()
    };
    let names = |n: usize| (0..n).map(|i| format!("g{i}")).collect::<Vec<_>>().join(",");
    for (src, q) in [
        (&json, r#"sum by (N) (count_over_time({app="web"} | json [1m]))"#),
        (&json, r#"sum without (N) (count_over_time({app="web"} | json [1m]))"#),
        (&json, r#"min(min_over_time({app="web"} | json | unwrap f1 [1m]) by (N))"#),
        (&json, r#"sum(count_over_time({app="web"} | json | drop N [1m]))"#),
        (&json, r#"sum(count_over_time({app="web"} | json | keep N [1m]))"#),
    ] {
        let (one, many) = (least(src, &q.replace('N', "g0")), least(src, &q.replace('N', &names(10_000))));
        assert!(many < one * 5, "{q}: {one:?} for one name, {many:?} for ten thousand");
    }
    // Here every name makes a label: the time may grow with their number, not with its square.
    let q = r#"sum(count_over_time({app="web"} | logfmt N [1m]))"#;
    let (few, many) = (least(&logfmt, &q.replace('N', &names(500))), least(&logfmt, &q.replace('N', &names(5_000))));
    assert!(many < few * 30, "{few:?} for 500 names, {many:?} for ten times as many");
}

/// A refusal for too many series says why there are so many, and what makes fewer of this query's.
#[test]
fn the_way_to_fewer_series_is_the_query_s_own() {
    let way = |q: &str| fewer_series(q, false).unwrap_or_default();
    for (q, want) in [
        (r#"avg(count_over_time({app="x"}[1h]))"#, "Put sum by (<labels>) directly around the range, or add | keep <labels>"),
        (r#"topk(3, rate({app="x"} | json [1h]))"#, "Put sum by (<labels>) directly around the range"),
        (r#"sum(avg_over_time({app="x"} | json | unwrap v [1h]))"#, "Put by (<labels>) after the range aggregation"),
        (r#"rate_counter({app="x"} | json | unwrap v [1h])"#, "count. Add | keep <labels> to the query, with only the labels that it needs and the one"),
        (r#"sum by (order) (count_over_time({app="x"}[1h]))"#, "Group by labels with fewer values."),
        (r#"avg(max_over_time({app="x"} | json | unwrap v [1h]) by (order))"#, "Group by labels with fewer values."),
        (r#"{app="x"} | json"#, "is a stream"),
    ] {
        assert!(way(q).contains(want) && way(q).contains("what stands beside a line"), "{q}: {}", way(q));
    }
    assert_eq!(fewer_series(r#"sum(count_over_time({app="x"}[1h]))"#, false), None);
    assert_eq!(fewer_series(r#"sum by (order) (sum_over_time({app="x"} | json | unwrap v [1h]))"#, true), None);
}
