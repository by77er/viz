//! Tests of the span and log calls' bounds (ABI 7): the trace bound (D62, review M-1) and the
//! decoded-bytes budget with shared resources (review M-2). Files are written by
//! `viz_storage`'s flush encoders from `VZB1` batches made here; calls go through the request
//! layout the JavaScript binding writes.
use crate::{logs, traces, Fail, Req};
use viz_storage::otel::{self, Attr, LogRow, LogStream, Span, SpanEntry, Value};

const MIN: i64 = 60_000_000_000;
/// 2026-11-19T09:00:00Z.
const T0: i64 = 1_795_078_800_000_000_000;

/// A request as `js/index.ts` writes it.
#[derive(Default)]
struct W(Vec<u8>);
impl W {
    fn u8(mut self, v: u8) -> W {
        self.0.push(v);
        self
    }
    fn u32(mut self, v: u32) -> W {
        self.0.extend_from_slice(&v.to_le_bytes());
        self
    }
    fn u64(mut self, v: u64) -> W {
        self.0.extend_from_slice(&v.to_le_bytes());
        self
    }
    fn i64(mut self, v: i64) -> W {
        self.0.extend_from_slice(&v.to_le_bytes());
        self
    }
    fn item(mut self, b: &[u8]) -> W {
        self.0.extend_from_slice(&(b.len() as u32).to_le_bytes());
        self.0.extend_from_slice(b);
        self
    }
    fn files(self, list: &[Vec<u8>]) -> W {
        let mut w = self.u32(list.len() as u32);
        for f in list {
            w = w.item(f);
        }
        w
    }
}

fn run(f: fn(Req<'_>) -> Result<Vec<u8>, Fail>, w: W) -> Result<Vec<u8>, String> {
    f(Req { b: &w.0, at: 0 }).map_err(|e| match e {
        Fail::Query(q) => format!("{:?}: {}", q.error_type, q.message),
        Fail::Malformed(m) => format!("malformed: {m}"),
        Fail::Limit(name, ..) => format!("limit {name}"),
    })
}

fn tid(c: u8) -> [u8; 16] {
    [c; 16]
}

struct Sp {
    trace: u8,
    span: u8,
    parent: u8,
    name: &'static str,
    from: i64,
    to: i64,
}

/// One `VZB1` span batch: every span with `resource` (and `attrs`, per span).
fn batch(spans: &[Sp], resource: &[(&str, String)], attrs: impl Fn(usize) -> Vec<(String, String)>) -> Vec<u8> {
    let mut res: Vec<Attr<String>> = resource.iter().map(|(k, v)| Attr { key: k.to_string(), value: Value::Str(v.clone()) }).collect();
    res.sort_by(|a, b| a.key.cmp(&b.key));
    let entry = SpanEntry { resource_fp: 7, resource: res, scope_name: String::new(), scope_version: String::new(), scope_attrs: String::new() };
    let rows: Vec<Span<String>> = spans
        .iter()
        .enumerate()
        .map(|(i, s)| {
            let mut a: Vec<Attr<String>> = attrs(i).into_iter().map(|(k, v)| Attr { key: k, value: Value::Str(v) }).collect();
            a.sort_by(|x, y| x.key.cmp(&y.key));
            Span {
                entry: 0,
                trace_id: tid(s.trace),
                span_id: [s.span; 8],
                parent_span_id: if s.parent == 0 { [0; 8] } else { [s.parent; 8] },
                start: T0 + s.from * MIN,
                end: T0 + s.to * MIN,
                flags: 0,
                dropped: [0; 3],
                kind: 2,
                status: 0,
                name: s.name.to_string(),
                trace_state: String::new(),
                status_message: String::new(),
                attrs: a,
                events: Vec::new(),
                links: Vec::new(),
            }
        })
        .collect();
    otel::encode_spans(&[entry], &rows).expect("batch")
}

fn api() -> Vec<(&'static str, String)> {
    vec![("service.name", "api".to_string())]
}

/// The `spans` and `trace_index` files of one flush unit.
fn unit(spans: &[Sp]) -> (Vec<Vec<u8>>, Vec<Vec<u8>>) {
    let b = batch(spans, &api(), |_| Vec::new());
    let files = viz_storage::encode_spans(&[&b]).expect("encode");
    let (mut s, mut t) = (Vec::new(), Vec::new());
    for f in files {
        match f.table {
            viz_storage::SignalTable::Spans => s.push(f.bytes),
            _ => t.push(f.bytes),
        }
    }
    (s, t)
}

fn search(files: &[Vec<u8>], tails: &[Vec<u8>], q: &str, bound: (i64, i64), max_bytes: u64) -> Result<String, String> {
    let w = W::default().u64(1_000_000).u64(max_bytes).i64(bound.0).i64(bound.1).u32(0).u32(100).u32(100).i64(T0 - 5 * MIN).i64(T0 + 10 * MIN).item(q.as_bytes()).files(files).files(tails);
    run(traces::do_tq_search, w).map(|b| String::from_utf8(b[16..].to_vec()).unwrap())
}

fn extent(index: &[Vec<u8>], tails: &[Vec<u8>], bound: (i64, i64)) -> serde_json::Value {
    let w = W::default().i64(T0 - 5 * MIN).i64(T0 + 10 * MIN).u8(0).i64(bound.0).i64(bound.1).u64(BIG).files(index).files(tails);
    serde_json::from_slice(&run(traces::do_tq_extent, w).expect("extent")).unwrap()
}

const BOUND: (i64, i64) = (T0 - 125 * MIN, T0 + 130 * MIN);
const ALL: (i64, i64) = (i64::MIN, i64::MAX);
const BIG: u64 = 1 << 40;

#[test]
fn a_span_outside_the_bound_is_dropped_before_de_duplication_whatever_else_is_read() {
    // The same span twice: in unit 1 inside the bound, again in unit 2 with a start far outside it.
    let (s1, _) = unit(&[Sp { trace: 0xa, span: 1, parent: 0, name: "root", from: 0, to: 5 }]);
    let (s2, _) = unit(&[Sp { trace: 0xa, span: 1, parent: 0, name: "moved", from: 600, to: 601 }]);
    let only = search(&s1, &[], "{ }", BOUND, BIG).unwrap();
    let both = search(&[s1.clone(), s2.clone()].concat(), &[], "{ }", BOUND, BIG).unwrap();
    // Whether unit 2's file was read (pruning off) or not (pruning on), the answer is the same:
    // the copy outside the bound is not part of the data, so it does not hide the one inside.
    assert_eq!(only, both);
    assert!(only.contains("\"rootTraceName\":\"root\""), "{only}");
    // Without a bound the later copy wins, and the trace lies outside the window.
    let all = search(&[s1, s2].concat(), &[], "{ }", ALL, BIG).unwrap();
    assert!(all.starts_with("{\"traces\":[]"), "{all}");
}

#[test]
fn extents_count_only_what_lies_inside_the_bound_and_find_a_trace_whose_pieces_straddle_the_window() {
    // d: 08:30–08:35 and 09:40–09:45 in two units: neither piece overlaps 08:55–09:10, the
    // trace does. e: a root at 09:00 and a child at 12:00, beyond the bound (11:10).
    let (_, t1) = unit(&[Sp { trace: 0xd, span: 1, parent: 0, name: "d1", from: -30, to: -25 }]);
    let (_, t2) = unit(&[Sp { trace: 0xd, span: 2, parent: 1, name: "d2", from: 40, to: 45 }]);
    let (_, t3) = unit(&[Sp { trace: 0xe, span: 3, parent: 0, name: "e1", from: 0, to: 1 }]);
    let (_, t4) = unit(&[Sp { trace: 0xe, span: 4, parent: 3, name: "e2", from: 180, to: 181 }]);
    let index = [t1, t2, t3, t4].concat();
    let e = extent(&index, &[], BOUND);
    assert_eq!(e["traces"], 2, "{e}");
    assert_eq!(e["lo"], (T0 - 30 * MIN).to_string());
    // e's child is passed over: the hull ends at d's end, not at 12:01.
    assert_eq!(e["hi"], (T0 + 45 * MIN).to_string());
    let hours: Vec<i64> = e["hours"].as_array().unwrap().iter().map(|h| h.as_i64().unwrap()).collect();
    assert!(!hours.contains(&((T0 + 180 * MIN) / 3_600_000_000_000)), "{e}");
    // A tail span outside the bound is passed over too; one inside it extends the hull.
    let tail_out = batch(&[Sp { trace: 0xd, span: 9, parent: 1, name: "late", from: 600, to: 601 }], &api(), |_| Vec::new());
    let tail_in = batch(&[Sp { trace: 0xd, span: 8, parent: 1, name: "later", from: 100, to: 101 }], &api(), |_| Vec::new());
    assert_eq!(extent(&index, &[tail_out.clone()], BOUND)["hi"], (T0 + 45 * MIN).to_string());
    assert_eq!(extent(&index, &[tail_out, tail_in], BOUND)["hi"], (T0 + 101 * MIN).to_string());
    // A hull that would pass the bound's end is cut to it (spans are planned by start), and one
    // whose fragment starts before the bound starts at the bound.
    let (_, t5) = unit(&[Sp { trace: 0xf, span: 5, parent: 0, name: "long", from: 0, to: 600 }]);
    assert_eq!(extent(&t5, &[], BOUND)["hi"], BOUND.1.to_string());
    let (_, t6) = unit(&[Sp { trace: 0xb, span: 6, parent: 0, name: "early", from: -140, to: -139 }, Sp { trace: 0xb, span: 7, parent: 6, name: "in", from: 0, to: 1 }]);
    assert_eq!(extent(&t6, &[], BOUND)["lo"], BOUND.0.to_string());
}

#[test]
fn a_resource_is_held_once_however_many_spans_carry_it() {
    // 1,000 spans with a 180 KB resource: 176 MiB of WASM memory before (review M-2).
    let fat: Vec<(&str, String)> = vec![("service.name", "api".into()), ("blob0", "x".repeat(60_000)), ("blob1", "y".repeat(60_000)), ("blob2", "z".repeat(60_000))];
    let spans: Vec<Sp> = (0..1000).map(|i| Sp { trace: (i % 200) as u8 + 1, span: (i / 200) as u8 + 1, parent: 0, name: "op", from: 0, to: 1 }).collect();
    let b = batch(&spans, &fat, |_| Vec::new());
    let files: Vec<Vec<u8>> = viz_storage::encode_spans(&[&b]).unwrap().into_iter().filter(|f| f.table == viz_storage::SignalTable::Spans).map(|f| f.bytes).collect();
    // Held once: well under 4 MiB, from the files and from the tail alike.
    search(&files, &[], "{ }", ALL, 4 << 20).expect("files");
    search(&[], &[b.clone()], "{ }", ALL, 4 << 20).expect("tail");
    // Each span with its own 60 KB attribute: nothing to share, refused before 1,000 are held.
    let own = batch(&spans, &api(), |i| vec![("blob".to_string(), format!("{}{i}", "w".repeat(60_000)))]);
    assert_eq!(search(&[], &[own], "{ }", ALL, 16 << 20), Err("limit max_decoded_bytes".into()));
}

#[test]
fn trace_by_id_charges_its_answer_as_it_is_written() {
    let spans: Vec<Sp> = (0..200).map(|i| Sp { trace: 0xa, span: i as u8 + 1, parent: 0, name: "op", from: 0, to: 1 }).collect();
    let b = batch(&spans, &api(), |i| vec![("blob".to_string(), format!("{}{i}", "v".repeat(20_000)))]);
    // `u8 version, [16 bytes id], u64 max_spans, u64 max_bytes, i64 bound_lo, i64 bound_hi, files, tails`.
    let req = |max: u64| {
        let mut w = W::default().u8(1);
        w.0.extend_from_slice(&tid(0xa));
        w.u64(1_000_000).u64(max).i64(ALL.0).i64(ALL.1).u32(0).files(&[]).files(&[b.clone()])
    };
    let ok = run(traces::do_tq_trace, req(BIG)).unwrap();
    assert_eq!(ok[0], 1);
    // Room for the spans (about 4 MB) but not for the answer charged four times over (16 MB).
    assert_eq!(run(traces::do_tq_trace, req(10 << 20)), Err("limit max_decoded_bytes".into()));
}

fn log_batch(lines: &[String]) -> Vec<u8> {
    let labels = vec![("job".to_string(), "a".to_string())];
    let streams = vec![LogStream { stream_id: otel::stream_id(&labels), labels }];
    let rows: Vec<LogRow<String>> = lines
        .iter()
        .enumerate()
        .map(|(i, l)| LogRow { entry: 0, ts: T0 + i as i64, observed_ts: 0, trace_id: [0; 16], span_id: [0; 8], flags: 0, severity_number: 0, line: l.clone(), severity_text: String::new(), metadata: Vec::new() })
        .collect();
    otel::encode_logs(&streams, &rows).expect("log batch")
}

fn log_query(tails: &[Vec<u8>], q: &str, max_rows: u64, max_bytes: u64, limit: u32) -> Result<Vec<u8>, String> {
    let w = W::default().u64(max_rows).u64(max_bytes).u64(10_000).u64(11_000).u32(limit).u8(0).u8(0).i64(T0).i64(T0 + 60 * MIN).i64(60_000_000_000).item(q.as_bytes()).files(&[]).files(tails);
    run(logs::do_lq_query, w)
}

#[test]
fn log_rows_and_answers_are_charged_and_refused_past_the_budget() {
    // 400 lines of 200 KB (review M-2: 158 MiB of WASM memory and a 19 MiB answer before).
    let fat: Vec<String> = (0..400).map(|i| format!("{}{i}", "x".repeat(200_000))).collect();
    assert_eq!(log_query(&[log_batch(&fat)], "{job=\"a\"}", 1_000_000, 40 << 20, 100), Err("limit max_decoded_bytes".into()));
    // Fifty of them fit as rows (10 MB), and with their answer once (20 MB), but not with it
    // charged four times (50 MB): the answer's copies count.
    assert_eq!(log_query(&[log_batch(&fat[..50])], "{job=\"a\"}", 1_000_000, 24 << 20, 50), Err("limit max_decoded_bytes".into()));
    assert!(log_query(&[log_batch(&fat[..50])], "{job=\"a\"}", 1_000_000, 24 << 20, 1).is_ok());
    // Rows no selector reads are not held, so they cost neither rows nor bytes.
    assert!(log_query(&[log_batch(&fat)], "{job=\"b\"}", 1, 1 << 20, 100).is_ok());
}

/// The longest metadata value a row can hold, 65,535 bytes (contracts/BATCH.md, "Longer metadata
/// values"), is read whole and filtered to its last byte, from a shard's tail and from a file alike.
#[test]
fn a_metadata_value_of_65535_bytes_is_read_from_tails_and_files() {
    let labels = vec![("job".to_string(), "a".to_string())];
    let streams = vec![LogStream { stream_id: otel::stream_id(&labels), labels }];
    let long = |end: &str| {
        let frame = "é at frame\n";
        let mut s = "x".repeat((65_535 - end.len()) % frame.len());
        while s.len() < 65_535 - end.len() {
            s.push_str(frame);
        }
        s + end
    };
    let row = |i: i64, stack: String| LogRow { entry: 0, ts: T0 + i, observed_ts: 0, trace_id: [0; 16], span_id: [0; 8], flags: 0, severity_number: 0, line: format!("line {i}"), severity_text: String::new(), metadata: vec![("s".to_string(), stack)] };
    let (a, b) = (long("-end-a"), long("-end-b"));
    assert_eq!((a.len(), b.len()), (65_535, 65_535));
    let batch = otel::encode_logs(&streams, &[row(1, a.clone()), row(2, b.clone()), row(3, "short".into())]).expect("log batch");
    let files: Vec<Vec<u8>> = viz_storage::encode_logs(&[&batch]).expect("files").into_iter().map(|f| f.bytes).collect();
    let tails = vec![batch];
    for (what, files, tails) in [("tail", Vec::new(), tails), ("file", files, Vec::new())] {
        let ask = |q: &str| {
            let w = W::default().u64(1000).u64(64 << 20).u64(1000).u64(11_000).u32(100).u8(0).u8(0).i64(T0).i64(T0 + 60 * MIN).i64(60_000_000_000).item(q.as_bytes()).files(&files).files(&tails);
            let out = run(logs::do_lq_query, w).unwrap_or_else(|e| panic!("{what}: {q}: {e}"));
            serde_json::from_slice::<serde_json::Value>(&out[8..]).expect("JSON")
        };
        let stacks = |v: &serde_json::Value| -> Vec<String> {
            let mut s: Vec<String> = v["result"].as_array().expect("result").iter().map(|r| r["stream"]["s"].as_str().expect("s").to_string()).collect();
            s.sort();
            s
        };
        let mut all = vec![a.clone(), b.clone(), "short".to_string()];
        all.sort();
        assert!(stacks(&ask(r#"{job="a"}"#)) == all, "{what}: every value comes back whole");
        assert!(stacks(&ask(r#"{job="a"} | s=~`(?s).*-end-b`"#)) == vec![b.clone()], "{what}: a filter sees the last byte");
    }
}

#[test]
fn a_metric_query_whose_series_do_not_fit_the_budget_is_refused_by_it() {
    // 2,000 streams' worth of series over 11,000 steps cannot fit 8 MiB; under a large budget
    // the same query answers.
    let lines: Vec<String> = (0..2000).map(|i| format!("user={i}")).collect();
    let b = log_batch(&lines);
    let w = |max_bytes: u64| W::default().u64(1_000_000).u64(max_bytes).u64(100_000).u64(11_000).u32(100).u8(0).u8(0).i64(T0).i64(T0 + 10_000 * 1_000_000_000).i64(1_000_000_000).item(b"sum by (user) (count_over_time({job=\"a\"} | logfmt [1m]))").files(&[]).files(std::slice::from_ref(&b));
    // Refused before the series are made (not only when the answer is charged after them).
    let r = w(8 << 20);
    match logs::do_lq_query(Req { b: &r.0, at: 0 }) {
        Err(Fail::Limit("max_decoded_bytes", _, _, m)) => assert!(m.contains("series of 10001 steps do not fit"), "{m}"),
        other => panic!("expected max_decoded_bytes, got {}", other.is_ok()),
    }
    assert!(run(logs::do_lq_query, w(BIG)).is_ok());
}

/// A chart of lines by a label makes a series a group, not one a line: 25,000 JSON lines, each with a
/// request id of its own, under a limit of 10 series.
#[test]
fn a_chart_of_parsed_lines_makes_a_series_a_group() {
    let lines: Vec<String> = (0..25_000).map(|i| format!(r#"{{"level":"{}","request":"{i:08}"}}"#, ["info", "warn", "error"][i % 3])).collect();
    let b = log_batch(&lines);
    let ask = |q: &str| {
        let w = W::default().u64(30_000).u64(40 << 20).u64(10).u64(11_000).u32(100).u8(0).u8(1).i64(T0 + MIN).i64(T0 + MIN).i64(1).item(q.as_bytes()).files(&[]).files(std::slice::from_ref(&b));
        run(logs::do_lq_query, w).map(|r| serde_json::from_slice::<serde_json::Value>(&r[8..]).unwrap()["result"].as_array().unwrap().iter().map(|s| format!("{} {}", s["metric"], s["value"][1])).collect::<Vec<_>>())
    };
    let by_level = Ok(vec![r#"{"level":"error"} "8333""#.to_string(), r#"{"level":"info"} "8334""#.to_string(), r#"{"level":"warn"} "8333""#.to_string()]);
    assert_eq!(ask(r#"sum by (level) (count_over_time({job="a"} | json [5m]))"#), by_level);
    // An average weighs the series, so it needs them all: the refusal names the way out, and that works.
    let q = r#"avg by (level) (count_over_time({job="a"} | json [5m]))"#;
    let e = ask(q).unwrap_err();
    assert!(e.contains("maximum of series (10)") && e.contains("Put sum by (<labels>) directly around the range"), "{e}");
    let e = ask(r#"sum by (request) (count_over_time({job="a"} | json [5m]))"#).unwrap_err();
    assert!(e.contains("maximum of series (10)") && e.ends_with("Group by labels with fewer values."), "{e}");
    assert_eq!(ask(&q.replace("| json", "| json | keep level")), by_level);
}

/// A LogQL or TraceQL text has the limit of a PromQL one, in the plan and in the query.
#[test]
fn a_query_text_has_the_limit_of_a_promql_one() {
    let max = viz_query::Limits::default().max_query_bytes as usize;
    let of = |q: &str, n: usize| format!("{q}{}", " ".repeat(n - q.len()));
    for over in [0, 1] {
        let (lq, tq, m) = (of("{job=\"a\"}", max + over), of("{}", max + over), of("{} | rate()", max + over));
        let plan = |f: fn(Req<'_>) -> Result<Vec<u8>, Fail>, kind: u8, q: &str| run(f, W::default().u8(kind).i64(T0).i64(T0 + MIN).i64(MIN).item(q.as_bytes()));
        let budget = || W::default().u64(1000).u64(BIG).i64(i64::MIN).i64(i64::MAX).u32(0);
        for (what, r) in [
            ("log plan", plan(logs::do_lq_plan, 0, &lq)),
            ("log query", log_query(&[], &lq, 1000, BIG, 10)),
            ("trace plan", plan(traces::do_tq_plan, 0, &tq)),
            ("trace search", search(&[], &[], &tq, (i64::MIN, i64::MAX), BIG).map(String::into_bytes)),
            ("trace metrics", run(traces::do_tq_metrics, budget().u64(10).u64(1000).u8(1).i64(T0).i64(T0 + MIN).i64(MIN).item(m.as_bytes()).files(&[]).files(&[]))),
        ] {
            match (over, r) {
                (0, r) => assert!(r.is_ok(), "{what}: {r:?}"),
                (_, r) => assert!(r.as_ref().is_err_and(|e| e.contains("max_query_bytes")), "{what}: {r:?}"),
            }
        }
    }
}

#[test]
fn the_budget_holds_exactly_its_limit() {
    let mut m = crate::sigfiles::Mem::new(1000);
    assert!(m.charge(999).is_ok());
    assert!(m.charge(1).is_ok());
    assert_eq!(m.left(), 0);
    assert!(matches!(m.charge(1), Err(Fail::Limit("max_decoded_bytes", 1000, 1001, _))));
    let mut a = crate::sigfiles::Mem::new(400);
    assert!(a.charge_answer(100).is_ok());
    assert!(a.charge_answer(1).is_err());
}

#[test]
fn extents_are_charged_to_the_budget_by_trace_not_by_row_cap() {
    // 3,000 traces in one unit: 3,000 fragments, far more than a small row cap would allow, held
    // in well under 1 MiB; refused only when the budget cannot hold their entries.
    let spans: Vec<Sp> = (0..3000).map(|i| Sp { trace: 1, span: 1, parent: 0, name: "op", from: i % 10, to: i % 10 + 1 }).collect();
    let mut b = batch(&spans, &api(), |_| Vec::new());
    // Distinct trace ids: rewrite each row's id (byte 0 and 1 of the id vary).
    let decoded = otel::decode_spans(&b).unwrap();
    let mut rows: Vec<Span<String>> = decoded.rows.iter().map(|r| Span { entry: r.entry, trace_id: r.trace_id, span_id: r.span_id, parent_span_id: r.parent_span_id, start: r.start, end: r.end, flags: 0, dropped: [0; 3], kind: r.kind, status: r.status, name: r.name.to_string(), trace_state: String::new(), status_message: String::new(), attrs: Vec::new(), events: Vec::new(), links: Vec::new() }).collect();
    for (i, r) in rows.iter_mut().enumerate() {
        r.trace_id[0] = (i / 256) as u8 + 1;
        r.trace_id[1] = (i % 256) as u8;
    }
    let entries: Vec<SpanEntry<String>> = decoded.entries.iter().map(|e| SpanEntry { resource_fp: e.resource_fp, resource: e.resource.iter().map(Attr::to_owned_attr).collect(), scope_name: String::new(), scope_version: String::new(), scope_attrs: String::new() }).collect();
    b = otel::encode_spans(&entries, &rows).unwrap();
    let index: Vec<Vec<u8>> = viz_storage::encode_spans(&[&b]).unwrap().into_iter().filter(|f| f.table != viz_storage::SignalTable::Spans).map(|f| f.bytes).collect();
    let call = |max: u64| run(traces::do_tq_extent, W::default().i64(T0 - 5 * MIN).i64(T0 + 10 * MIN).u8(0).i64(BOUND.0).i64(BOUND.1).u64(max).files(&index).files(&[]));
    let ok: serde_json::Value = serde_json::from_slice(&call(1 << 20).expect("fits")).unwrap();
    assert_eq!(ok["traces"], 3000);
    assert_eq!(call(100_000), Err("limit max_decoded_bytes".into()));
}

#[test]
fn a_trace_metric_query_whose_series_do_not_fit_the_budget_is_refused_by_it() {
    let names: Vec<&'static str> = (0..500).map(|i| &*Box::leak(format!("op-{i}").into_boxed_str())).collect();
    let spans: Vec<Sp> = (0..500).map(|i| Sp { trace: (i % 200) as u8 + 1, span: (i / 200) as u8 + 1, parent: 0, name: names[i], from: 0, to: 1 }).collect();
    let b = batch(&spans, &api(), |_| Vec::new());
    // `u64 max_spans, u64 max_bytes, i64 bound_lo, i64 bound_hi, u64 max_series, u64 max_points, u8 instant, i64 start, i64 end, i64 step, str, files, tails`.
    let w = |max_bytes: u64| W::default().u64(1_000_000).u64(max_bytes).i64(ALL.0).i64(ALL.1).u32(0).u64(10_000).u64(11_000).u8(0).i64(T0 - MIN).i64(T0 + 10_000 * 1_000_000_000).i64(1_000_000_000).item(b"{ } | count_over_time() by (name)").files(&[]).files(std::slice::from_ref(&b));
    let r = w(8 << 20);
    match traces::do_tq_metrics(Req { b: &r.0, at: 0 }) {
        Err(Fail::Limit("max_decoded_bytes", _, _, m)) => assert!(m.contains("the series it makes"), "{m}"),
        other => panic!("expected max_decoded_bytes, got ok={}", other.is_ok()),
    }
    assert!(run(traces::do_tq_metrics, w(BIG)).is_ok());
}


// ───────────── review r2 (design/reviews/signals-end-to-end-r2.md): what a call holds peaks within its budget ─────────────
//
// The heap of this test binary is counted per thread (`Counting`), so each case measures the
// most the call held at once, on the 64-bit target (structures are smaller on wasm32). A charge
// that is missing, or made after the structure it pays for, lets the peak pass the budget by the
// structure's size, which is what these assert against.

use std::alloc::{GlobalAlloc, Layout, System};
use std::cell::Cell;

struct Counting;
thread_local! {
    static NOW: Cell<i64> = const { Cell::new(0) };
    static PEAK: Cell<i64> = const { Cell::new(0) };
}
fn count(n: i64) {
    let _ = NOW.try_with(|c| {
        let v = c.get() + n;
        c.set(v);
        let _ = PEAK.try_with(|p| {
            if v > p.get() {
                p.set(v)
            }
        });
    });
}
// SAFETY: every call is forwarded to the system allocator unchanged; only sizes are counted.
unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, l: Layout) -> *mut u8 {
        let p = unsafe { System.alloc(l) };
        if !p.is_null() {
            count(l.size() as i64);
        }
        p
    }
    unsafe fn alloc_zeroed(&self, l: Layout) -> *mut u8 {
        let p = unsafe { System.alloc_zeroed(l) };
        if !p.is_null() {
            count(l.size() as i64);
        }
        p
    }
    unsafe fn dealloc(&self, p: *mut u8, l: Layout) {
        unsafe { System.dealloc(p, l) };
        count(-(l.size() as i64));
    }
    unsafe fn realloc(&self, p: *mut u8, l: Layout, new: usize) -> *mut u8 {
        let q = unsafe { System.realloc(p, l, new) };
        if !q.is_null() {
            // A move holds both blocks for a moment.
            count(new as i64);
            count(-(l.size() as i64));
        }
        q
    }
}
#[global_allocator]
static HEAP: Counting = Counting;

/// The most `f` held at once on this thread's heap, beyond what was held before it.
fn peak<T>(f: impl FnOnce() -> T) -> (T, u64) {
    let start = NOW.with(|c| c.get());
    PEAK.with(|p| p.set(start));
    let r = f();
    (r, (PEAK.with(|p| p.get()) - start).max(0) as u64)
}

const MIB: u64 = 1 << 20;
/// The budget the cases run under: the Worker's default (`maxDecodedBytes`).
const BUDGET: u64 = 32 * MIB;
/// What a call may hold beyond its budget and its inputs: one file's copy while it is opened,
/// the Parquet reader's pages, one row and one value before they are charged (a stated constant,
/// README "Memory").
const SLACK: u64 = 8 * MIB;

fn limit_name(r: &Result<Vec<u8>, String>) -> &str {
    match r {
        Ok(_) => "ok",
        Err(e) => e.as_str(),
    }
}

/// A span batch from `(trace, span, parent, start, end, attrs)`.
fn spans_of(rows: &[([u8; 16], [u8; 8], Option<[u8; 8]>, i64, i64, Vec<(String, String)>)]) -> Vec<u8> {
    let mut res: Vec<Attr<String>> = api().iter().map(|(k, v)| Attr { key: k.to_string(), value: Value::Str(v.clone()) }).collect();
    res.sort_by(|a, b| a.key.cmp(&b.key));
    let entry = SpanEntry { resource_fp: 7, resource: res, scope_name: String::new(), scope_version: String::new(), scope_attrs: String::new() };
    let rows: Vec<Span<String>> = rows
        .iter()
        .map(|(t, s, p, a, b, attrs)| {
            let mut at: Vec<Attr<String>> = attrs.iter().map(|(k, v)| Attr { key: k.clone(), value: Value::Str(v.clone()) }).collect();
            at.sort_by(|x, y| x.key.cmp(&y.key));
            Span { entry: 0, trace_id: *t, span_id: *s, parent_span_id: p.unwrap_or([0; 8]), start: *a, end: *b, flags: 0, dropped: [0; 3], kind: 2, status: 0, name: "op".into(), trace_state: String::new(), status_message: String::new(), attrs: at, events: Vec::new(), links: Vec::new() }
        })
        .collect();
    otel::encode_spans(&[entry], &rows).expect("batch")
}

fn id16(n: u64) -> [u8; 16] {
    let mut t = [0u8; 16];
    t[8..].copy_from_slice(&n.to_be_bytes());
    t[0] = 1;
    t
}

fn span_files(b: &[u8]) -> (Vec<viz_storage::SignalFile>, Vec<viz_storage::SignalFile>) {
    viz_storage::encode_spans(&[b]).expect("encode").into_iter().partition(|f| f.table == viz_storage::SignalTable::Spans)
}

/// `viz_q_tq_metrics` over `files` for 11,000 points over a day (the review's request), or
/// `points` points of a minute; the request is made before the heap is measured.
fn metrics_req(files: &[Vec<u8>], q: &str, max_bytes: u64, points: Option<i64>) -> W {
    let (step, n) = match points {
        None => (7_854_000_000i64, 11_000),
        Some(n) => (60_000_000_000, n),
    };
    let start = T0 - (n / 2) * step;
    W::default().u64(18_000).u64(max_bytes).i64(ALL.0).i64(ALL.1).u32(0).u64(10_000).u64(11_000).u8(0).i64(start).i64(start + (n - 1) * step).i64(step).item(q.as_bytes()).files(files).files(&[])
}

fn metrics(files: &[Vec<u8>], q: &str, max_bytes: u64) -> (Result<Vec<u8>, String>, u64) {
    let w = metrics_req(files, q, max_bytes, None);
    peak(|| run(traces::do_tq_metrics, w))
}

/// The review's histogram and quantile data: `g` groups of `k` spans whose durations are 2^0 to 2^(k-1) ns.
fn grouped(g: u64, k: u64) -> Vec<Vec<u8>> {
    let mut rows = Vec::new();
    let mut n = 1u64;
    for gi in 0..g {
        for ki in 0..k {
            let s = T0 + n as i64 * 1000;
            rows.push((id16(n), [1u8; 8], None, s, s + (1i64 << ki), vec![("g".to_string(), format!("g{gi}"))]));
            n += 1;
        }
    }
    span_files(&spans_of(&rows)).0.into_iter().map(|f| f.bytes).collect()
}

#[test]
fn r2_m2_histogram_series_are_charged_as_each_bucket_appears_and_refused_before_they_are_built() {
    // 8 groups x 60 buckets x 11,000 points (513.7 MiB of WASM memory before, refused after).
    let files = grouped(8, 60);
    let (r, held) = metrics(&files, "{ } | histogram_over_time(duration) by (span.g)", BUDGET);
    eprintln!("PEAK r2_m2_histogram_series_are_charged_as_each_bucket_appears_and_refused_before_they_are_built r: {} bytes, {}", held, limit_name(&r.as_ref().map(|_| Vec::new()).map_err(|e| e.clone())));
    assert_eq!(limit_name(&r), "limit max_decoded_bytes");
    assert!(held <= BUDGET + SLACK, "held {held}");
    // The same data over an hour of minutes answers.
    let w = metrics_req(&files, "{ } | histogram_over_time(duration) by (span.g)", BUDGET, Some(61));
    let (ok, held) = peak(|| run(traces::do_tq_metrics, w));
    eprintln!("PEAK r2_m2_histogram_series_are_charged_as_each_bucket_appears_and_refused_before_they_are_built ok: {} bytes, {}", held, limit_name(&ok.as_ref().map(|_| Vec::new()).map_err(|e| e.clone())));
    assert!(ok.is_ok(), "{ok:?}");
    assert!(held <= BUDGET + SLACK, "held {held}");
}

#[test]
fn r2_m2_one_series_per_quantile_is_charged_when_its_group_is_made() {
    // 100 quantiles x 8 groups x 11,000 points (869.8 MiB before).
    let files = grouped(8, 60);
    let qs: Vec<String> = (1..=100).map(|i| format!("{:.4}", i as f64 / 101.0)).collect();
    let q = format!("{{ }} | quantile_over_time(duration, {}) by (span.g)", qs.join(", "));
    let (r, held) = metrics(&files, &q, BUDGET);
    eprintln!("PEAK r2_m2_one_series_per_quantile_is_charged_when_its_group_is_made r: {} bytes, {}", held, limit_name(&r.as_ref().map(|_| Vec::new()).map_err(|e| e.clone())));
    assert_eq!(limit_name(&r), "limit max_decoded_bytes");
    assert!(held <= BUDGET + SLACK, "held {held}");
    // Three quantiles of the same data over an hour of minutes answer.
    let w = metrics_req(&files, "{ } | quantile_over_time(duration, .5, .9, .99) by (span.g)", BUDGET, Some(61));
    let (ok, held) = peak(|| run(traces::do_tq_metrics, w));
    eprintln!("PEAK r2_m2_one_series_per_quantile_is_charged_when_its_group_is_made ok: {} bytes, {}", held, limit_name(&ok.as_ref().map(|_| Vec::new()).map_err(|e| e.clone())));
    assert!(ok.is_ok(), "{ok:?}");
    assert!(held <= BUDGET + SLACK, "held {held}");
}

#[test]
fn r2_m2_a_metric_answer_is_charged_before_it_is_written() {
    // 60 groups x 11,000 points of rate(): series fit, the answer (about 33 MB of text, four
    // copies) does not; refused before it is written (65 MiB before).
    let files = grouped(60, 1);
    let (r, held) = metrics(&files, "{ } | rate() by (span.g)", BUDGET);
    eprintln!("PEAK r2_m2_a_metric_answer_is_charged_before_it_is_written r: {} bytes, {}", held, limit_name(&r.as_ref().map(|_| Vec::new()).map_err(|e| e.clone())));
    assert_eq!(limit_name(&r), "limit max_decoded_bytes");
    assert!(held <= BUDGET + SLACK, "held {held}");
}

#[test]
fn r2_m2_tag_values_are_charged_as_the_set_grows() {
    // 500 spans with their own 60 KB value (107.7 MiB before), all of one trace: the set grows
    // while every span of the trace is still held (with a trace per span, the spans are let go as
    // the set grows, and the set's charge would not change the peak).
    let rows: Vec<_> = (1..=500u64).map(|i| (id16(1), i.to_be_bytes(), None, T0 + i as i64 * 1_000_000, T0 + i as i64 * 1_000_000 + 1000, vec![("blob".to_string(), format!("{i}{}", "x".repeat(60_000)))])).collect();
    let files: Vec<Vec<u8>> = rows.chunks(10).flat_map(|c| span_files(&spans_of(c)).0.into_iter().map(|f| f.bytes)).collect();
    let w = W::default().u8(2).item(b"span.blob").item(b"").i64(T0).i64(T0 + 60 * MIN).u32(0).u64(18_000).u64(BUDGET).files(&files).files(&[]);
    let (r, held) = peak(|| run(traces::do_tq_tag_values, w));
    eprintln!("PEAK r2_m2_tag_values_are_charged_as_the_set_grows r: {} bytes, {}", held, limit_name(&r.as_ref().map(|_| Vec::new()).map_err(|e| e.clone())));
    assert_eq!(limit_name(&r), "limit max_decoded_bytes");
    assert!(held <= BUDGET + SLACK, "held {held}");
    // Fifty of them answer (3 MB held, 3 MB of values, a 12 MB answer charged).
    let files: Vec<Vec<u8>> = files[..5].to_vec();
    let w = W::default().u8(2).item(b"span.blob").item(b"").i64(T0).i64(T0 + 60 * MIN).u32(0).u64(18_000).u64(BUDGET).files(&files).files(&[]);
    let (ok, held) = peak(|| run(traces::do_tq_tag_values, w));
    eprintln!("PEAK r2_m2_tag_values_are_charged_as_the_set_grows ok: {} bytes, {}", held, limit_name(&ok.as_ref().map(|_| Vec::new()).map_err(|e| e.clone())));
    assert!(ok.is_ok(), "{ok:?}");
    assert!(held <= BUDGET + SLACK, "held {held}");
}

#[test]
fn r2_m2_label_sets_from_regexp_and_label_format_are_charged_as_series_are_made() {
    // 14,000 rows of 2 KB, a series per row whose labels are 14 KB (221.4 MiB before, and 200).
    let lines: Vec<String> = (0..14_000).map(|i| format!("{i:08}{}", "y".repeat(2000))).collect();
    let tails: Vec<Vec<u8>> = lines.chunks(500).map(log_batch).collect();
    let q = r#"count(sum by (x, y, z) (count_over_time({job="a"} | regexp "(?P<x>.+)" | label_format y="{{.x}}{{.x}}", z="{{.y}}{{.y}}" [1h])))"#;
    let w = W::default().u64(30_000).u64(BUDGET).u64(20_000).u64(11_000).u32(100).u8(0).u8(1).i64(T0 + 60 * MIN).i64(T0 + 60 * MIN).i64(1).item(q.as_bytes()).files(&[]).files(&tails);
    let (r, held) = peak(|| run(logs::do_lq_query, w));
    eprintln!("PEAK r2_m2_label_sets_from_regexp_and_label_format_are_charged_as_series_are_made r: {} bytes, {}", held, limit_name(&r.as_ref().map(|_| Vec::new()).map_err(|e| e.clone())));
    assert_eq!(limit_name(&r), "limit max_decoded_bytes");
    assert!(held <= BUDGET + SLACK, "held {held}");
    // The same rows grouped by nothing the lines make answer.
    let w = W::default().u64(30_000).u64(BUDGET).u64(20_000).u64(11_000).u32(100).u8(0).u8(1).i64(T0 + 60 * MIN).i64(T0 + 60 * MIN).i64(1).item(br#"sum(count_over_time({job="a"} [1h]))"#).files(&[]).files(&tails);
    assert!(run(logs::do_lq_query, w).is_ok());
}

/// Log streams of 31 labels of 8,000 bytes, one row each (edge's limits allow 32 of 8,000).
fn fat_streams(n: usize) -> Vec<Vec<u8>> {
    let mut files = Vec::new();
    for chunk in (0..n).collect::<Vec<_>>().chunks(20) {
        let streams: Vec<LogStream<String>> = chunk
            .iter()
            .map(|k| {
                let mut labels: Vec<(String, String)> = vec![("job".into(), "a".into())];
                for l in 0..31 {
                    labels.push((format!("l{l}"), format!("{k}-{l}-{}", "x".repeat(8000))));
                }
                labels.sort();
                LogStream { stream_id: otel::stream_id(&labels), labels }
            })
            .collect();
        let rows: Vec<LogRow<String>> = (0..chunk.len()).map(|i| LogRow { entry: i as u32, ts: T0 + i as i64, observed_ts: 0, trace_id: [0; 16], span_id: [0; 8], flags: 0, severity_number: 0, line: "line".into(), severity_text: String::new(), metadata: Vec::new() }).collect();
        let b = otel::encode_logs(&streams, &rows).expect("log batch");
        files.extend(viz_storage::encode_logs(&[&b]).expect("encode").into_iter().map(|f| f.bytes));
    }
    files
}

fn labels_call(kind: u8, name: &str, files: &[Vec<u8>], max_bytes: u64) -> (Result<Vec<u8>, String>, u64) {
    let w = W::default().u8(kind).item(name.as_bytes()).i64(T0 - MIN).i64(T0 + 60 * MIN).u64(max_bytes).u32(1).item(br#"{job="a"}"#).u32(0).files(files).files(&[]);
    peak(|| run(logs::do_lq_labels, w))
}

#[test]
fn r2_m1_the_label_calls_have_a_budget_and_refuse_past_it_before_they_hold_it() {
    // 300 streams, 3.45 MiB of files: /series held 399 MiB and answered 71 MiB before.
    let files = fat_streams(300);
    let (r, held) = labels_call(2, "", &files, BUDGET);
    eprintln!("PEAK r2_m1_the_label_calls_have_a_budget_and_refuse_past_it_before_they_hold_it r: {} bytes, {}", held, limit_name(&r.as_ref().map(|_| Vec::new()).map_err(|e| e.clone())));
    assert_eq!(limit_name(&r), "limit max_decoded_bytes");
    assert!(held <= BUDGET + SLACK, "held {held}");
    // 60 streams: their label sets (15 MB) and one file's texts fit, their answer charged four
    // times (57 MB) does not, and is refused before it is written.
    let sixty = fat_streams(60);
    let (r, held) = labels_call(2, "", &sixty, BUDGET);
    eprintln!("PEAK r2_m1 series of 60: {held} bytes, {}", limit_name(&r));
    match &r {
        Err(m) => assert_eq!(m, "limit max_decoded_bytes"),
        Ok(_) => panic!("60 fat streams answered"),
    }
    let w = W::default().u8(2).item(b"").i64(T0 - MIN).i64(T0 + 60 * MIN).u64(BUDGET).u32(1).item(br#"{job="a"}"#).u32(0).files(&sixty).files(&[]);
    match logs::do_lq_labels(Req { b: &w.0, at: 0 }) {
        Err(Fail::Limit("max_decoded_bytes", _, _, m)) => assert!(m.contains("its answer"), "{m}"),
        _ => panic!("expected max_decoded_bytes"),
    }
    assert_eq!(limit_name(&r), "limit max_decoded_bytes");
    assert!(held <= BUDGET + SLACK, "held {held}");
    // Names keep only the names: they answer, in little memory, however fat the values.
    let (names, held) = labels_call(0, "", &files, BUDGET);
    eprintln!("PEAK r2_m1_the_label_calls_have_a_budget_and_refuse_past_it_before_they_hold_it names: {} bytes, {}", held, limit_name(&names.as_ref().map(|_| Vec::new()).map_err(|e| e.clone())));
    let names: Vec<String> = serde_json::from_slice(&names.expect("names")).unwrap();
    assert_eq!(names.len(), 32);
    assert!(held <= BUDGET + SLACK, "held {held}");
    // Values of one label: 300 values of 8 KB, a 2.4 MB answer (four times charged) fit.
    let values: Vec<String> = serde_json::from_slice(&labels_call(1, "l0", &files, BUDGET).0.expect("values")).unwrap();
    assert_eq!(values.len(), 300);
    // A few streams' series answer, as `serde_json` wrote them before.
    let few = fat_streams(20);
    let got = labels_call(2, "", &few, BUDGET).0.expect("series");
    let parsed: Vec<serde_json::Map<String, serde_json::Value>> = serde_json::from_slice(&got).unwrap();
    assert_eq!(parsed.len(), 20);
    assert_eq!(serde_json::to_string(&parsed).unwrap().into_bytes(), got);
}

#[test]
fn r2_m3_the_extent_pass_holds_the_window_s_traces_and_the_ids_after_it_not_every_trace_of_the_bound() {
    // Single-span traces at 12 a second, 10-minute units from 08:00 to 12:10; a one-minute window
    // at 10:00 and a 2-hour margin: refused 422 before (an extent per trace of 4 h 1 min).
    let t0 = T0 + 60 * MIN; // 10:00
    let mut index = Vec::new();
    let mut n = 1u64;
    for u in 0..25 {
        let from = t0 - 120 * MIN + u * 10 * MIN;
        let rows: Vec<_> = (0..7200)
            .map(|k| {
                let s = from + k * (10 * MIN / 7200);
                n += 1;
                (id16(n), [1u8; 8], None, s, s + 1_000_000, Vec::new())
            })
            .collect();
        index.extend(span_files(&spans_of(&rows)).1.into_iter().map(|f| f.bytes));
    }
    let bound = (t0 - 120 * MIN, t0 + MIN + 120 * MIN);
    let call = |max: u64| run(traces::do_tq_extent, W::default().i64(t0).i64(t0 + MIN).u8(0).i64(bound.0).i64(bound.1).u64(max).files(&index).files(&[]));
    let w = W::default().i64(t0).i64(t0 + MIN).u8(0).i64(bound.0).i64(bound.1).u64(BUDGET).files(&index).files(&[]);
    let (r, held) = peak(|| run(traces::do_tq_extent, w));
    eprintln!("PEAK r2_m3_the_extent_pass_holds_the_window_s_traces_and_the_ids_after_it_not_every_trace_of_the_bound r: {} bytes, {}", held, limit_name(&r.as_ref().map(|_| Vec::new()).map_err(|e| e.clone())));
    let e: serde_json::Value = serde_json::from_slice(&r.expect("answers")).unwrap();
    // The window's 721 or so traces, found with every piece of the bound read.
    assert!((700..=760).contains(&e["traces"].as_u64().unwrap()), "{e}");
    assert!(held <= BUDGET + SLACK, "held {held}");
    // Under a budget too small for the ids after the window, the refusal says the margin, not the window, is what does not fit.
    let small = call(4 * MIB);
    assert!(small.as_ref().is_err_and(|m| m == "limit max_decoded_bytes"), "{small:?}");
    let w = W::default().i64(t0).i64(t0 + MIN).u8(0).i64(bound.0).i64(bound.1).u64(4 * MIB).files(&index).files(&[]);
    match traces::do_tq_extent(Req { b: &w.0, at: 0 }) {
        Err(Fail::Limit("max_decoded_bytes", _, _, m)) => assert!(m.contains("margin after the window") && m.contains("traceMarginMs") && !m.contains("Narrow the time range"), "{m}"),
        _ => panic!("expected max_decoded_bytes"),
    }
    // A window that ends at the data's end has no trace after it: nothing of the margin is held.
    let end = t0 - 120 * MIN + 25 * 10 * MIN;
    let late = run(traces::do_tq_extent, W::default().i64(end - MIN).i64(end).u8(0).i64(end - MIN - 120 * MIN).i64(end + 120 * MIN).u64(MIB).files(&index).files(&[]));
    assert!(late.is_ok(), "{late:?}");
}

#[test]
fn r2_m3_a_long_trace_adds_the_units_its_pieces_lie_in_not_its_hull() {
    // 5 spans a second in 10-minute units; one trace with a root in the window and a child 1 h
    // 50 min later, in a unit with others' spans (the review: 39,002 rows planned, 422).
    let t0 = T0 + 60 * MIN;
    let (mut spans, mut index) = (Vec::new(), Vec::new());
    let mut n = 10u64;
    let long = id16(1);
    for u in 0..24 {
        let from = t0 - 120 * MIN + u * 10 * MIN;
        let mut rows: Vec<_> = (0..3000)
            .map(|k| {
                let s = from + k * (10 * MIN / 3000);
                n += 1;
                (id16(n), [1u8; 8], None, s, s + 1_000_000, Vec::new())
            })
            .collect();
        if from == t0 {
            rows.push((long, [0xaa; 8], None, t0 + MIN, t0 + 2 * MIN, Vec::new()));
        }
        if from == t0 + 110 * MIN {
            rows.push((long, [0xab; 8], Some([0xaa; 8]), t0 + 110 * MIN, t0 + 111 * MIN, Vec::new()));
        }
        let (s, t) = span_files(&spans_of(&rows));
        spans.extend(s);
        index.extend(t.into_iter().map(|f| f.bytes));
    }
    let window = (t0, t0 + 5 * MIN);
    let bound = (window.0 - 120 * MIN, window.1 + 120 * MIN);
    let e: serde_json::Value = serde_json::from_slice(&run(traces::do_tq_extent, W::default().i64(window.0).i64(window.1).u8(0).i64(bound.0).i64(bound.1).u64(BUDGET).files(&index).files(&[])).unwrap()).unwrap();
    let ranges: Vec<(i64, i64)> = e["ranges"].as_array().unwrap().iter().map(|r| (r[0].as_str().unwrap().parse().unwrap(), r[1].as_str().unwrap().parse().unwrap())).collect();
    // The window's pieces, and the long trace's child: two ranges, the second its child's.
    assert_eq!(ranges.len(), 2, "{e}");
    assert_eq!(ranges[1], (t0 + 110 * MIN, t0 + 111 * MIN));
    assert_eq!(e["hi"], (t0 + 111 * MIN).to_string());
    // Planned by the ranges: the window's units and the child's, not the 11 units of the hull between.
    let plan = |with: &[(i64, i64)]| {
        let mut w = W::default().u64(0).u8(0).i64(e["lo"].as_str().unwrap().parse().unwrap()).i64(e["hi"].as_str().unwrap().parse().unwrap()).u8(0).u32(with.len() as u32);
        for (a, b) in with {
            w = w.i64(*a).i64(*b);
        }
        let idx: Vec<Vec<u8>> = spans.iter().map(|f| f.index.clone().into_bytes()).collect();
        let p: Vec<serde_json::Value> = serde_json::from_slice(&run(traces::do_tq_file_plan, w.files(&idx)).unwrap()).unwrap();
        p.iter().filter(|x| x["read"] != "skip").map(|x| x["rows"].as_u64().unwrap()).sum::<u64>()
    };
    let (by_ranges, by_hull) = (plan(&ranges), plan(&[]));
    assert!(by_ranges <= 3 * 3001, "{by_ranges}");
    assert!(by_hull > 30_000, "{by_hull}");
}

#[test]
fn r2_m4a_trace_by_id_counts_only_the_trace_s_spans() {
    // One flush unit of 20,000 spans is one row group (the README's benchmark unit): refused by
    // max_spans 18,000 before, though the trace has one span.
    let rows: Vec<_> = (1..=20_000u64).map(|i| (id16(i), [1u8; 8], None, T0 + i as i64 * 150_000_000, T0 + i as i64 * 150_000_000 + 1000, Vec::new())).collect();
    let files: Vec<Vec<u8>> = span_files(&spans_of(&rows)).0.into_iter().map(|f| f.bytes).collect();
    assert_eq!(files.len(), 1);
    let mut w = W::default().u8(1);
    w.0.extend_from_slice(&id16(7));
    let w = w.u64(18_000).u64(BUDGET).i64(ALL.0).i64(ALL.1).u32(0).files(&files).files(&[]);
    let (r, held) = peak(|| run(traces::do_tq_trace, w));
    eprintln!("PEAK r2_m4a_trace_by_id_counts_only_the_trace_s_spans r: {} bytes, {}", held, limit_name(&r.as_ref().map(|_| Vec::new()).map_err(|e| e.clone())));
    let out = r.expect("found");
    assert_eq!(out[0], 1);
    assert_eq!(u64::from_le_bytes(out[1..9].try_into().unwrap()), 20_000, "every span is read");
    assert!(held <= BUDGET + SLACK, "held {held}");
    // A trace larger than max_spans is still refused, by its own spans, with advice that can help.
    let big: Vec<_> = (1..=40u64).map(|i| (id16(1), (i as u64).to_be_bytes(), None, T0 + i as i64, T0 + i as i64 + 1, Vec::new())).collect();
    let files: Vec<Vec<u8>> = span_files(&spans_of(&big)).0.into_iter().map(|f| f.bytes).collect();
    let mut w = W::default().u8(1);
    w.0.extend_from_slice(&id16(1));
    let w = w.u64(39).u64(BUDGET).i64(ALL.0).i64(ALL.1).u32(0).files(&files).files(&[]);
    match traces::do_tq_trace(Req { b: &w.0, at: 0 }) {
        Err(Fail::Limit("max_spans", 39, 40, m)) => assert!(m.contains("trace's own spans") && !m.contains("Narrow the time range"), "{m}"),
        _ => panic!("expected max_spans"),
    }
}

#[test]
fn ranges_are_merged_and_joined_closest_first_never_losing_cover() {
    let mut r: Vec<(i64, i64)> = (0..1000).map(|i| (i * 10, i * 10 + 3)).collect();
    r.push((5, 7));
    let all = r.clone();
    traces::merge_for_test(&mut r, 256);
    assert!(r.len() <= 256 && !r.is_empty());
    for (a, b) in all {
        assert!(r.iter().any(|(x, y)| *x <= a && b <= *y), "({a}, {b}) lost");
    }
    let mut t = vec![(0, 5), (6, 9), (20, 30), (25, 26)];
    traces::merge_for_test(&mut t, 256);
    assert_eq!(t, vec![(0, 9), (20, 30)]);
}

#[test]
fn d72_m2_span_local_calls_cut_to_their_window_before_de_duplication() {
    // A span sent with a start inside the window, then re-sent (same ids) with a start 3 h
    // later, in a batch of its own (review of D72, m-2): whether the later batch is read (a shard
    // of the release before, or files planned wider) or skipped (D72), the answer is the same.
    let (t, s) = (id16(0xab), [0xcd; 8]);
    let first = spans_of(&[(t, s, None, T0 + 10 * MIN, T0 + 10 * MIN + 1000, vec![("first.copy".to_string(), "v".to_string())])]);
    let later = spans_of(&[(t, s, None, T0 + 240 * MIN, T0 + 240 * MIN + 1000, vec![("second.copy".to_string(), "v".to_string())])]);
    let (lo, hi) = (T0, T0 + 60 * MIN);
    let tags = |tails: &[Vec<u8>]| run(traces::do_tq_tags, W::default().u8(1).item(b"").i64(lo).i64(hi).u32(0).u64(18_000).u64(BUDGET).files(&[]).files(tails)).map(|b| String::from_utf8(b).unwrap());
    let values = |tails: &[Vec<u8>]| run(traces::do_tq_tag_values, W::default().u8(2).item(b"span.first.copy").item(b"").i64(lo).i64(hi).u32(0).u64(18_000).u64(BUDGET).files(&[]).files(tails)).map(|b| String::from_utf8(b).unwrap());
    let count = |tails: &[Vec<u8>]| {
        let w = W::default().u64(18_000).u64(BUDGET).i64(ALL.0).i64(ALL.1).u32(0).u64(100).u64(1000).u8(1).i64(lo).i64(hi).i64(hi - lo).item(b"{ } | count_over_time()").files(&[]).files(tails);
        run(traces::do_tq_metrics, w).map(|b| String::from_utf8(b[16..].to_vec()).unwrap())
    };
    let both = [first.clone(), later];
    let only = [first];
    assert_eq!(tags(&both), tags(&only));
    assert!(tags(&both).unwrap().contains("first.copy"));
    assert_eq!(values(&both), values(&only));
    assert_eq!(count(&both), count(&only));
    assert!(count(&both).unwrap().contains("\"value\":1"), "{:?}", count(&both));
}

#[test]
fn r2_m3_log_query_lets_go_of_label_sets_no_kept_entry_refers_to() {
    // Structured metadata with a value per line (a trace id) makes each line its own label set.
    // A log query with a limit keeps `limit` entries; it held every label set to the end before,
    // uncounted (measured: 30,000 realistic rows, 36 MiB of WASM against 24 MiB charged).
    let labels = vec![("job".to_string(), "a".to_string())];
    let streams = vec![LogStream { stream_id: otel::stream_id(&labels), labels }];
    let rows: Vec<LogRow<String>> = (0..30_000)
        .map(|i| LogRow { entry: 0, ts: T0 + i as i64, observed_ts: 0, trace_id: [0; 16], span_id: [0; 8], flags: 0, severity_number: 0, line: format!("line {i}"), severity_text: String::new(), metadata: vec![("trace".to_string(), format!("{i:0>200}"))] })
        .collect();
    let b = otel::encode_logs(&streams, &rows).expect("log batch");
    let w = W::default().u64(1_000_000).u64(BUDGET).u64(10_000).u64(11_000).u32(100).u8(0).u8(0).i64(T0).i64(T0 + 60 * MIN).i64(60_000_000_000).item(br#"{job="a"}"#).files(&[]).files(&[b]);
    let (r, held) = peak(|| run(logs::do_lq_query, w));
    eprintln!("PEAK r2_m3_log_query_lets_go_of_label_sets_no_kept_entry_refers_to: {held} bytes, {}", limit_name(&r));
    assert!(r.is_ok(), "{r:?}");
    assert!(held <= BUDGET + SLACK, "held {held}");
}

#[test]
fn r2_m2_tag_names_search_answers_and_kept_log_lines_are_charged_before_they_grow() {
    // Tag names: 400 spans of one trace, each with 120 keys of its own of 500 bytes (27 MB as
    // records): the set of names grows while every record is held, and is refused as it grows.
    let rows: Vec<_> = (1..=400u64).map(|i| (id16(1), i.to_be_bytes(), None, T0 + i as i64 * 1_000_000, T0 + i as i64 * 1_000_000 + 1000, (0..120).map(|k| (format!("{i}-{k}-{}", "k".repeat(490)), "v".to_string())).collect())).collect();
    let files: Vec<Vec<u8>> = rows.chunks(10).flat_map(|c| span_files(&spans_of(c)).0.into_iter().map(|f| f.bytes)).collect();
    let w = W::default().u8(1).item(b"").i64(T0).i64(T0 + 60 * MIN).u32(0).u64(18_000).u64(BUDGET).files(&files).files(&[]);
    let (r, held) = peak(|| run(traces::do_tq_tags, w));
    eprintln!("PEAK r2_m2 tag names: {held} bytes, {}", limit_name(&r));
    assert_eq!(limit_name(&r), "limit max_decoded_bytes");
    assert!(held <= BUDGET + SLACK, "held {held}");
    // A search whose answer echoes a 60 KB attribute of each of 250 spans of one trace: the spans
    // (15 MB) and their results (15 MB) fit, the answer (15 MB, four times) does not, and is
    // refused before it is written; 500 such spans are refused as their results are made.
    for (n, stage) in [(250u64, "its answer"), (500, "the traces and spans its answer lists")] {
    let rows: Vec<_> = (1..=n).map(|i| (id16(1), i.to_be_bytes(), None, T0 + i as i64 * 1_000_000, T0 + i as i64 * 1_000_000 + 1000, vec![("blob".to_string(), format!("{i}{}", "x".repeat(60_000)))])).collect();
    let files: Vec<Vec<u8>> = rows.chunks(10).flat_map(|c| span_files(&spans_of(c)).0.into_iter().map(|f| f.bytes)).collect();
    let q = br#"{ span.blob != "" }"#;
    let w = W::default().u64(18_000).u64(BUDGET).i64(ALL.0).i64(ALL.1).u32(0).u32(20).u32(1000).i64(T0 - 5 * MIN).i64(T0 + 60 * MIN).item(q).files(&files).files(&[]);
    let (r, held) = peak(|| traces::do_tq_search(Req { b: &w.0, at: 0 }));
    eprintln!("PEAK r2_m2 search answer of {n} spans: {held} bytes");
    match r {
        Err(Fail::Limit("max_decoded_bytes", _, _, m)) => assert!(m.contains(stage), "{m}"),
        _ => panic!("expected max_decoded_bytes"),
    }
    assert!(held <= BUDGET + SLACK, "held {held}");
    }
    // A log query keeps up to max(2 x limit, 1024) lines while it reads: 150 lines of 200 KB fit as
    // rows (30 MB), their copies kept for the answer do not.
    let fat: Vec<String> = (0..150).map(|i| format!("{}{i}", "x".repeat(200_000))).collect();
    let b = log_batch(&fat);
    let w = W::default().u64(1_000_000).u64(BUDGET).u64(10_000).u64(11_000).u32(100).u8(0).u8(0).i64(T0).i64(T0 + 60 * MIN).i64(60_000_000_000).item(br#"{job="a"}"#).files(&[]).files(&[b]);
    let (r, held) = peak(|| run(logs::do_lq_query, w));
    eprintln!("PEAK r2_m2 log lines kept: {held} bytes, {}", limit_name(&r));
    assert_eq!(limit_name(&r), "limit max_decoded_bytes");
    assert!(held <= BUDGET + SLACK, "held {held}");
}

// ───────────────────────────── D81 ─────────────────────────────

/// A file plan request (`viz_q_tq_file_plan` / `viz_q_tq_probe`), all time, with an id.
fn fq(table: u8, id: Option<&[u8; 16]>, ranges: &[(i64, i64)], lo: i64, hi: i64) -> W {
    let mut w = W::default().u64(0).u8(table).i64(lo).i64(hi);
    match id {
        Some(id) => {
            w = w.u8(1);
            w.0.extend_from_slice(id);
        }
        None => w = w.u8(0),
    }
    w = w.u32(ranges.len() as u32);
    for (a, b) in ranges {
        w = w.i64(*a).i64(*b);
    }
    w
}

fn plans_of(b: Result<Vec<u8>, String>) -> Vec<serde_json::Value> {
    serde_json::from_slice(&b.expect("plan")).unwrap()
}

fn pairs(v: &serde_json::Value) -> Vec<(u64, u64)> {
    v.as_array().map(|a| a.iter().map(|x| (x[0].as_u64().unwrap(), x[1].as_u64().unwrap())).collect()).unwrap_or_default()
}

/// The file as a plan reads it: skipped (None), whole, or its ranges.
fn as_read(file: &[u8], p: &serde_json::Value) -> Option<Vec<u8>> {
    match &p["read"] {
        serde_json::Value::String(s) if s == "skip" => None,
        serde_json::Value::String(_) => Some(file.to_vec()),
        r => Some(viz_storage::sparse::cut(file, &pairs(r))),
    }
}

/// Probe `files` (with their fragments) for `id`: the plans after the bloom filters.
fn probe(table: u8, files: &[viz_storage::SignalFile], id: &[u8; 16]) -> (Vec<serde_json::Value>, Vec<serde_json::Value>) {
    let idx: Vec<Vec<u8>> = files.iter().map(|f| f.index.clone().into_bytes()).collect();
    let first = plans_of(run(traces::do_tq_file_plan, fq(table, Some(id), &[], ALL.0, ALL.1).files(&idx)));
    let blooms: Vec<Vec<u8>> = files.iter().zip(&first).map(|(f, p)| if p["read"] == "skip" { Vec::new() } else { viz_storage::sparse::cut(&f.bytes, &pairs(&p["bloom"])) }).collect();
    let after = plans_of(run(traces::do_tq_probe, fq(table, Some(id), &[], ALL.0, ALL.1).files(&idx).files(&blooms)));
    (first, after)
}

/// A random-looking trace id (splitmix64): ids of one unit spread over the whole id range, as
/// real ones do, so a `trace_index` row group's id range prunes nothing.
fn rid(n: u64) -> [u8; 16] {
    let mix = |mut z: u64| {
        z = z.wrapping_add(0x9e37_79b9_7f4a_7c15);
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    };
    let mut t = [0u8; 16];
    t[..8].copy_from_slice(&mix(n).to_be_bytes());
    t[8..].copy_from_slice(&mix(n ^ 0x5555).to_be_bytes());
    t
}

/// 30 flush units of 400 single-span traces each, every id distinct.
fn units() -> (Vec<viz_storage::SignalFile>, Vec<viz_storage::SignalFile>) {
    let (mut spans, mut index) = (Vec::new(), Vec::new());
    for u in 0..30u64 {
        let rows: Vec<_> = (0..400u64).map(|i| (rid(u * 1000 + i + 1), [1u8; 8], None, T0 + (u * 400 + i) as i64 * 1_000_000, T0 + (u * 400 + i) as i64 * 1_000_000 + 1000, Vec::new())).collect();
        let (s, t) = span_files(&spans_of(&rows));
        spans.extend(s);
        index.extend(t);
    }
    (spans, index)
}

#[test]
fn d81_trace_by_id_keeps_every_row_group_that_holds_the_id_and_few_others() {
    let (spans, index) = units();
    for (table, files) in [(0u8, &spans), (1u8, &index)] {
        let mut kept_others = 0usize;
        let mut probed = 0usize;
        for u in 0..30u64 {
            for i in [0u64, 137, 399] {
                let id = rid(u * 1000 + i + 1);
                let (first, after) = probe(table, files, &id);
                // Every file read lists its filter (one row group per unit).
                assert!(first.iter().all(|p| p["bloom"].as_array().unwrap().len() == (p["read"] != "skip") as usize), "{first:?}");
                for (k, p) in after.iter().enumerate() {
                    let holds = k as u64 == u;
                    if holds {
                        assert_ne!(p["read"], "skip", "table {table}: the unit holding the id was dropped");
                        assert_eq!(p["skipped"], 0);
                    } else if p["read"] != "skip" {
                        kept_others += 1;
                    }
                    probed += 1;
                }
            }
        }
        // 1% filters, sized for the group: a false positive now and then, not every file.
        assert!(kept_others * 20 < probed, "table {table}: {kept_others} of {probed} kept without the id");
        // An id held nowhere: nearly every file is skipped.
        let (_, after) = probe(table, files, &rid(999_999_999));
        assert!(after.iter().filter(|p| p["read"] != "skip").count() <= 3, "{after:?}");
    }
}

#[test]
fn d81_trace_by_id_answers_the_same_from_the_probed_row_groups() {
    let (spans, _) = units();
    let whole: Vec<Vec<u8>> = spans.iter().map(|f| f.bytes.clone()).collect();
    let trace = |files: &[Vec<u8>], id: &[u8; 16]| {
        let mut w = W::default().u8(2);
        w.0.extend_from_slice(id);
        run(traces::do_tq_trace, w.u64(18_000).u64(BUDGET).i64(ALL.0).i64(ALL.1).u32(0).files(files).files(&[])).unwrap()
    };
    for id in [rid(1), rid(5_200), rid(29_400), rid(999_999)] {
        let (_, after) = probe(0, &spans, &id);
        let read: Vec<Vec<u8>> = spans.iter().zip(&after).filter_map(|(f, p)| as_read(&f.bytes, p)).collect();
        let (a, b) = (trace(&whole, &id), trace(&read, &id));
        assert_eq!(a[0], b[0]);
        assert_eq!(&a[9..], &b[9..], "the trace's answer differs");
        assert!(read.len() <= 2, "{} files read", read.len());
    }
}

#[test]
fn d81_a_filter_that_is_not_named_not_read_or_does_not_parse_keeps_its_row_group() {
    let (spans, _) = units();
    let id = rid(999_999_999);
    let idx: Vec<Vec<u8>> = spans.iter().map(|f| f.index.clone().into_bytes()).collect();
    let first = plans_of(run(traces::do_tq_file_plan, fq(0, Some(&id), &[], ALL.0, ALL.1).files(&idx)));
    let count = |after: &[serde_json::Value]| after.iter().filter(|p| p["read"] != "skip").count();
    // No container: nothing is dropped.
    let none: Vec<Vec<u8>> = spans.iter().map(|_| Vec::new()).collect();
    assert_eq!(count(&plans_of(run(traces::do_tq_probe, fq(0, Some(&id), &[], ALL.0, ALL.1).files(&idx).files(&none)))), 30);
    // A container of other bytes (the footer), or a filter whose header is damaged: nothing is dropped.
    let other: Vec<Vec<u8>> = spans.iter().map(|f| viz_storage::sparse::cut(&f.bytes, &[(f.bytes.len() as u64 - 8, 8)])).collect();
    assert_eq!(count(&plans_of(run(traces::do_tq_probe, fq(0, Some(&id), &[], ALL.0, ALL.1).files(&idx).files(&other)))), 30);
    let damaged: Vec<Vec<u8>> = spans
        .iter()
        .zip(&first)
        .map(|(f, p)| {
            let (o, l) = pairs(&p["bloom"])[0];
            let mut b = f.bytes.clone();
            b[o as usize] ^= 0xff;
            viz_storage::sparse::cut(&b, &[(o, l)])
        })
        .collect();
    assert_eq!(count(&plans_of(run(traces::do_tq_probe, fq(0, Some(&id), &[], ALL.0, ALL.1).files(&idx).files(&damaged)))), 30);
    // A fragment without `bf` (a file written before D81): no filter is listed or used.
    let old: Vec<Vec<u8>> = spans.iter().map(|f| strip_bf(&f.index).into_bytes()).collect();
    let p = plans_of(run(traces::do_tq_file_plan, fq(0, Some(&id), &[], ALL.0, ALL.1).files(&old)));
    assert!(p.iter().all(|x| x["bloom"].as_array().unwrap().is_empty()));
    let blooms: Vec<Vec<u8>> = spans.iter().zip(&first).map(|(f, p)| viz_storage::sparse::cut(&f.bytes, &pairs(&p["bloom"]))).collect();
    assert_eq!(count(&plans_of(run(traces::do_tq_probe, fq(0, Some(&id), &[], ALL.0, ALL.1).files(&old).files(&blooms)))), 30);
    // The same fragments with their filters: all 30 are dropped or nearly so.
    assert!(count(&plans_of(run(traces::do_tq_probe, fq(0, Some(&id), &[], ALL.0, ALL.1).files(&idx).files(&blooms)))) <= 3);
}

/// A fragment as a writer before D81 wrote it: no `bf`.
fn strip_bf(index: &str) -> String {
    let mut out = String::new();
    let mut rest = index;
    while let Some(at) = rest.find(",\"bf\":[") {
        out.push_str(&rest[..at]);
        let end = rest[at..].find(']').unwrap();
        rest = &rest[at + end + 1..];
    }
    out.push_str(rest);
    out
}

#[test]
fn d81_a_search_cut_to_its_traces_ranges_answers_the_same_and_holds_only_their_neighbourhood() {
    // Two units of 6,000 spans over ten minutes each; the search window is two seconds of them.
    let mut files = Vec::new();
    let mut idx = Vec::new();
    for u in 0..2i64 {
        let rows: Vec<_> = (0..6000i64).map(|i| (id16((u * 10_000 + i + 1) as u64), [1u8; 8], None, T0 + u * 10 * MIN + i * 100_000_000, T0 + u * 10 * MIN + i * 100_000_000 + 5_000, Vec::new())).collect();
        let (s, t) = span_files(&spans_of(&rows));
        files.extend(s.into_iter().map(|f| f.bytes));
        idx.extend(t.into_iter().map(|f| f.bytes));
    }
    let (lo, hi) = (T0 + 3 * MIN, T0 + 3 * MIN + 2_000_000_000);
    let bound = (lo - 120 * MIN, hi + 120 * MIN);
    let e: serde_json::Value = serde_json::from_slice(&run(traces::do_tq_extent, W::default().i64(lo).i64(hi).u8(0).i64(bound.0).i64(bound.1).u64(BUDGET).files(&idx).files(&[])).unwrap()).unwrap();
    let ranges: Vec<(i64, i64)> = e["ranges"].as_array().unwrap().iter().map(|r| (r[0].as_str().unwrap().parse().unwrap(), r[1].as_str().unwrap().parse().unwrap())).collect();
    assert!(!ranges.is_empty());
    let search = |max_spans: u64, rs: &[(i64, i64)]| {
        let mut w = W::default().u64(max_spans).u64(BUDGET).i64(bound.0).i64(bound.1).u32(rs.len() as u32);
        for (a, b) in rs {
            w = w.i64(*a).i64(*b);
        }
        run(traces::do_tq_search, w.u32(100).u32(3).i64(lo).i64(hi).item(b"{ }").files(&files).files(&[])).map(|b| String::from_utf8(b[16..].to_vec()).unwrap())
    };
    // Tempo's `metrics` (what was inspected) differ by design; the traces must not.
    let traces = |s: String| s[..s.rfind(",\"metrics\":{").unwrap()].to_string();
    let all = traces(search(1_000_000, &[]).unwrap());
    assert!(all.contains("traceID"), "{all}");
    // Without the ranges every span of the units' row groups is held (12,000): refused at 1,000.
    assert_eq!(search(1_000, &[]), Err("limit max_spans".into()));
    // With them only the spans that start inside the found traces' pieces: the same traces.
    assert_eq!(traces(search(1_000, &ranges).unwrap()), all);
}

#[test]
fn d81_certain_rows_are_the_row_groups_wholly_inside_the_range() {
    // One unit, row groups of 100 spans, one span every second for 1,000 s.
    let rows: Vec<_> = (0..1000i64).map(|i| (id16(i as u64 + 1), [1u8; 8], None, T0 + i * 1_000_000_000, T0 + i * 1_000_000_000 + 1, Vec::new())).collect();
    let b = spans_of(&rows);
    let opts = viz_storage::SignalWriteOptions { max_row_group_rows: 100, ..Default::default() };
    let files: Vec<_> = viz_storage::encode_spans_with(&[&b], &opts).unwrap().into_iter().filter(|f| f.table == viz_storage::SignalTable::Spans).collect();
    let idx: Vec<Vec<u8>> = files.iter().map(|f| f.index.clone().into_bytes()).collect();
    let plan = |lo: i64, hi: i64| {
        let p = &plans_of(run(traces::do_tq_file_plan, fq(0, None, &[], lo, hi).files(&idx)))[0];
        (p["rows"].as_u64().unwrap(), p["certain"].as_u64().unwrap())
    };
    let s = 1_000_000_000i64;
    assert_eq!(plan(T0, T0 + 999 * s), (1000, 1000));
    // Seconds 150..=449: groups 1..=4 overlap (400 rows), groups 2 and 3 lie inside (200).
    assert_eq!(plan(T0 + 150 * s, T0 + 449 * s), (400, 200));
    // Two seconds inside one group: 100 rows read, none certain.
    assert_eq!(plan(T0 + 150 * s, T0 + 151 * s), (100, 0));
}

#[test]
fn d81_certain_log_rows_need_the_range_and_every_stream_of_the_group() {
    // S10's blocks C and D: sent together, far apart in time, one row group.
    let labels = vec![("job".to_string(), "a".to_string())];
    let other = vec![("job".to_string(), "b".to_string())];
    let streams = vec![LogStream { stream_id: otel::stream_id(&labels), labels: labels.clone() }, LogStream { stream_id: otel::stream_id(&other), labels: other }];
    let row = |entry: u32, ts: i64| LogRow { entry, ts, observed_ts: 0, trace_id: [0; 16], span_id: [0; 8], flags: 0, severity_number: 0, line: format!("l{ts}"), severity_text: String::new(), metadata: Vec::new() };
    let mut rows: Vec<LogRow<String>> = (0..300).map(|i| row(0, T0 + i)).collect();
    rows.extend((0..300).map(|i| row(0, T0 + 6 * 60 * MIN + i)));
    let b = otel::encode_logs(&streams[..1], &rows).unwrap();
    let files = viz_storage::encode_logs(&[&b]).unwrap();
    assert_eq!(files.len(), 1);
    let idx = vec![files[0].index.clone().into_bytes()];
    let plan = |start: i64, end: i64, job: &str| {
        let w = W::default().u64(0).u32(1).i64(start).i64(end).u32(1).u8(0).item(b"job").item(job.as_bytes()).files(&idx);
        let p = &plans_of(run(logs::do_lq_file_plan, w))[0];
        (p["rows"].as_u64().unwrap(), p["certain"].as_u64().unwrap())
    };
    // Block C's hour: the group straddles it (C and D), so nothing is certain; the engine counts.
    assert_eq!(plan(T0, T0 + 60 * MIN, "a"), (600, 0));
    // Both blocks: certain.
    assert_eq!(plan(T0, T0 + 7 * 60 * MIN, "a"), (600, 600));
    // A selector the group's stream does not match reads nothing.
    assert_eq!(plan(T0, T0 + 7 * 60 * MIN, "b").1, 0);
    // A group with a stream the selector does not admit is not certain (one group, both streams).
    let mut mixed = rows.clone();
    mixed.extend((0..10).map(|i| row(1, T0 + 100 + i)));
    let b = otel::encode_logs(&streams, &mixed).unwrap();
    let files = viz_storage::encode_logs(&[&b]).unwrap();
    let idx = vec![files[0].index.clone().into_bytes()];
    let w = W::default().u64(0).u32(1).i64(T0).i64(T0 + 7 * 60 * MIN).u32(1).u8(0).item(b"job").item(b"a").files(&idx);
    let p = &plans_of(run(logs::do_lq_file_plan, w))[0];
    assert_eq!(p["certain"], 0, "{p}");
}

/// D81's measurement (measured here, native release build, not WASM): S10's realistic shape
/// scaled to one hour at about 700,000 single-span traces, as 66 flush units of 10,500 spans with
/// S10's attributes; the bytes trace by ID fetches without and with the bloom filters (exact, the
/// same in WASM), and the engine's time for each, alternated. Run with
/// `cargo test --release d81_measure -- --ignored --nocapture`.
#[test]
#[ignore]
fn d81_measure_trace_by_id_over_an_hour_of_units() {
    let units: usize = std::env::var("D81_UNITS").ok().and_then(|v| v.parse().ok()).unwrap_or(66);
    let per = 10_500u64;
    let (mut spans, mut index) = (Vec::new(), Vec::new());
    for u in 0..units as u64 {
        let rows: Vec<_> = (0..per)
            .map(|i| {
                let n = u * per + i;
                let t = T0 + (n as i64) * 5_140_000; // 700,000 an hour
                (rid(n + 1), (n + 1).to_be_bytes(), None, t, t + 2_000_000 + (n % 97) as i64 * 1_000_000, vec![("http.route".to_string(), format!("/api/v1/items/{}", n % 50)), ("http.request.method".to_string(), "GET".to_string())])
            })
            .collect();
        let (s, t) = span_files(&spans_of(&rows));
        spans.extend(s);
        index.extend(t);
    }
    let size = |v: &[viz_storage::SignalFile]| v.iter().map(|f| f.bytes.len()).sum::<usize>();
    let bf: Vec<u64> = spans.iter().flat_map(|f| pairs(&serde_json::from_str::<serde_json::Value>(&f.index).unwrap()["rg"].as_array().unwrap().iter().map(|g| g["bf"].clone()).collect::<serde_json::Value>()).into_iter().map(|p| p.1)).collect();
    eprintln!("MEASURE units {units} spans {} B ({} B/span), trace_index {} B ({} B/span); spans bloom per unit {:?} B", size(&spans), size(&spans) as f64 / (units as f64 * per as f64), size(&index), size(&index) as f64 / (units as f64 * per as f64), bf.iter().min().zip(bf.iter().max()));
    let fetched = |files: &[viz_storage::SignalFile], plans: &[serde_json::Value]| -> u64 {
        files
            .iter()
            .zip(plans)
            .map(|(f, p)| match &p["read"] {
                serde_json::Value::String(s) if s == "skip" => 0,
                serde_json::Value::String(_) => f.bytes.len() as u64,
                r => pairs(r).iter().map(|x| x.1).sum(),
            })
            .sum()
    };
    let trace = |files: &[Vec<u8>], id: &[u8; 16]| {
        let mut w = W::default().u8(2);
        w.0.extend_from_slice(id);
        run(traces::do_tq_trace, w.u64(18_000).u64(BUDGET).i64(ALL.0).i64(ALL.1).u32(0).files(files).files(&[])).unwrap()
    };
    for round in 0..3 {
        for with in [false, true] {
            let id = rid((round as u64 * 7919 + 13) % (units as u64 * per) + 1);
            let t0 = std::time::Instant::now();
            let (ti_bytes, sp_bytes, bloom_bytes, sp_read): (u64, u64, u64, Vec<Vec<u8>>);
            if with {
                let (f1, a1) = probe(1, &index, &id);
                let (f2, a2) = probe(0, &spans, &id);
                bloom_bytes = f1.iter().chain(&f2).map(|p| pairs(&p["bloom"]).iter().map(|x| x.1).sum::<u64>()).sum();
                ti_bytes = fetched(&index, &a1);
                sp_bytes = fetched(&spans, &a2);
                sp_read = spans.iter().zip(&a2).filter_map(|(f, p)| as_read(&f.bytes, p)).collect();
            } else {
                let idx1: Vec<Vec<u8>> = index.iter().map(|f| f.index.clone().into_bytes()).collect();
                let p1 = plans_of(run(traces::do_tq_file_plan, fq(1, Some(&id), &[], ALL.0, ALL.1).files(&idx1)));
                let idx0: Vec<Vec<u8>> = spans.iter().map(|f| f.index.clone().into_bytes()).collect();
                let p0 = plans_of(run(traces::do_tq_file_plan, fq(0, None, &[], ALL.0, ALL.1).files(&idx0)));
                bloom_bytes = 0;
                ti_bytes = fetched(&index, &p1);
                sp_bytes = fetched(&spans, &p0);
                sp_read = spans.iter().zip(&p0).filter_map(|(f, p)| as_read(&f.bytes, p)).collect();
            }
            let out = trace(&sp_read, &id);
            let ms = t0.elapsed().as_secs_f64() * 1000.0;
            assert_eq!(out[0], 1, "found");
            eprintln!("MEASURE round {round} blooms {with}: trace_index {ti_bytes} B, spans {sp_bytes} B, blooms {bloom_bytes} B, total {} B; spans files read {}; plan+probe+trace {ms:.1} ms", ti_bytes + sp_bytes + bloom_bytes, sp_read.len());
        }
    }
}

// ───────────────────────────── D81: extent waves (ABI 10) ─────────────────────────────

/// A small deterministic generator (splitmix64) for the wave cases.
struct Mix(u64);
impl Mix {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    }
    fn below(&mut self, n: u64) -> u64 {
        self.next() % n.max(1)
    }
}

/// `n` traces of 1 to 4 pieces each, the pieces up to 150 minutes apart, written as 10-minute
/// flush units (one `trace_index` file each) from `T0 - 180 min` to `T0 + 180 min`, and the span
/// batch of the last 10 minutes as a tail.
fn wave_world(seed: u64, n: u64) -> (Vec<viz_storage::SignalFile>, Vec<Vec<u8>>) {
    let mut m = Mix(seed);
    let mut by_unit: std::collections::BTreeMap<i64, Vec<([u8; 16], [u8; 8], Option<[u8; 8]>, i64, i64, Vec<(String, String)>)>> = std::collections::BTreeMap::new();
    for t in 0..n {
        let id = rid(seed.wrapping_mul(1_000_003) ^ t);
        let first = T0 - 180 * MIN + m.below(360) as i64 * MIN + m.below(60_000_000_000) as i64;
        for p in 0..1 + m.below(4) {
            let s = (first + m.below(150) as i64 * MIN * (p.min(1) as i64)).min(T0 + 180 * MIN - 1);
            let unit = (s - (T0 - 180 * MIN)).div_euclid(10 * MIN);
            let mut sid = [0u8; 8];
            sid[..8].copy_from_slice(&(t * 8 + p + 1).to_be_bytes());
            by_unit.entry(unit).or_default().push((id, sid, None, s, s + 1 + m.below(5 * MIN as u64) as i64, Vec::new()));
        }
    }
    let last = *by_unit.keys().max().unwrap();
    let (mut index, mut tails) = (Vec::new(), Vec::new());
    for (u, rows) in by_unit {
        if u == last {
            tails.push(spans_of(&rows));
        } else {
            // Every other unit in row groups of a few rows, as compaction cuts a large file.
            let opts = viz_storage::SignalWriteOptions { max_row_group_rows: if u % 2 == 0 { 7 } else { 1 << 20 }, ..Default::default() };
            index.extend(viz_storage::encode_spans_with(&[&spans_of(&rows)], &opts).expect("encode").into_iter().filter(|f| f.table == viz_storage::SignalTable::TraceIndex));
        }
    }
    (index, tails)
}

/// The extent over `files` handed in waves the way the query Worker hands them: per pass, the
/// row groups its plan chooses (pass 1 the window and after, pass 2 before the window, pass 3
/// the bound), in a shuffled order, cut into waves of 1 to `most` files.
fn extent_in_waves(files: &[viz_storage::SignalFile], tails: &[Vec<u8>], window: (i64, i64), bound: (i64, i64), max: u64, m: &mut Mix, most: u64) -> Result<Vec<u8>, String> {
    let new = W::default().i64(window.0).i64(window.1).u8(0).i64(bound.0).i64(bound.1).u64(max).files(tails);
    let h = u32::from_le_bytes(run(traces::do_tq_extent_new, new)?[..4].try_into().unwrap());
    let idx: Vec<Vec<u8>> = files.iter().map(|f| f.index.clone().into_bytes()).collect();
    let (mut found, mut after) = (0u64, 0u64);
    for (pass, lo, hi) in [(1u8, window.0, bound.1), (2, bound.0, window.0 - 1), (3, bound.0, bound.1)] {
        if (pass == 2 && after == 0) || (pass == 3 && found == 0) {
            continue;
        }
        let plans = plans_of(run(traces::do_tq_file_plan, fq(1, None, &[], lo, hi).files(&idx)));
        // A file is handed over whole as planned, or (every other time) cut into its row groups
        // a few at a time, each with the footer, as the query Worker cuts a file larger than a wave.
        let mut read: Vec<Vec<u8>> = Vec::new();
        for (f, p) in files.iter().zip(&plans) {
            let groups = pairs(&p["groups"]);
            if p["read"] == "skip" {
                continue;
            }
            assert!(!groups.is_empty() && p["foot"].is_array(), "{p}");
            // Only the chosen row groups are named: each lies inside the plan's own ranges.
            if p["read"].is_array() {
                let read = pairs(&p["read"]);
                assert!(groups.iter().all(|g| read.iter().any(|r| g.0 >= r.0 && g.0 + g.1 <= r.0 + r.1)), "{p}");
            }
            if groups.len() > 1 && m.below(2) == 0 {
                let foot = (p["foot"][0].as_u64().unwrap(), p["foot"][1].as_u64().unwrap());
                let mut at = 0;
                while at < groups.len() {
                    let n = 1 + m.below(3) as usize;
                    let mut ranges: Vec<(u64, u64)> = groups[at..(at + n).min(groups.len())].to_vec();
                    ranges.push(foot);
                    read.push(viz_storage::sparse::cut(&f.bytes, &ranges));
                    at += n;
                }
            } else {
                read.extend(as_read(&f.bytes, p));
            }
        }
        for i in (1..read.len()).rev() {
            read.swap(i, m.below(i as u64 + 1) as usize);
        }
        // Every pass begins with a call, even when its plan reads nothing: the tail goes through it.
        let mut waves: Vec<Vec<Vec<u8>>> = vec![Vec::new()];
        for f in read {
            if waves.last().unwrap().len() as u64 >= 1 + m.below(most) {
                waves.push(Vec::new());
            }
            waves.last_mut().unwrap().push(f);
        }
        for wave in waves {
            let out = run(traces::do_tq_extent_add, W::default().u32(h).u8(pass).files(&wave))?;
            found = u64::from_le_bytes(out[..8].try_into().unwrap());
            after = u64::from_le_bytes(out[8..16].try_into().unwrap());
        }
    }
    run(traces::do_tq_extent_end, W::default().u32(h))
}

#[test]
fn d81_extent_in_waves_answers_as_the_extent_of_every_file_at_once() {
    let mut cases = 0;
    for seed in 1..=12u64 {
        let (files, tails) = wave_world(seed, 1500);
        let whole: Vec<Vec<u8>> = files.iter().map(|f| f.bytes.clone()).collect();
        let mut m = Mix(seed ^ 0xabc);
        for (window, margin) in [((T0 - 5 * MIN, T0 + 5 * MIN), 120 * MIN), ((T0 + 160 * MIN, T0 + 180 * MIN), 120 * MIN), ((T0 - 60 * MIN, T0), 30 * MIN), ((T0 - 170 * MIN, T0 - 169 * MIN), 120 * MIN)] {
            let bound = (window.0 - margin, window.1 + margin);
            let at_once = run(traces::do_tq_extent, W::default().i64(window.0).i64(window.1).u8(0).i64(bound.0).i64(bound.1).u64(BUDGET).files(&whole).files(&tails)).expect("at once");
            for most in [1, 3, 40] {
                let waved = extent_in_waves(&files, &tails, window, bound, BUDGET, &mut m, most).expect("in waves");
                assert_eq!(String::from_utf8(waved).unwrap(), String::from_utf8(at_once.clone()).unwrap(), "seed {seed} window {window:?} waves of up to {most}");
                cases += 1;
            }
            let e: serde_json::Value = serde_json::from_slice(&at_once).unwrap();
            assert!(e["traces"].as_u64().unwrap() > 0, "seed {seed}: {e}");
        }
    }
    assert_eq!(cases, 12 * 4 * 3);
    assert_eq!(traces::extent_sessions(), 0, "every session ended");
}

#[test]
fn d81_extent_waves_find_a_trace_that_straddles_the_window_across_waves() {
    // d: one piece before the window, one after it, in different files (so different waves).
    let (_, t1) = unit(&[Sp { trace: 0xd, span: 1, parent: 0, name: "d1", from: -30, to: -25 }]);
    let (_, t2) = unit(&[Sp { trace: 0xd, span: 2, parent: 1, name: "d2", from: 40, to: 45 }]);
    let (_, t3) = unit(&[Sp { trace: 0xa, span: 3, parent: 0, name: "a", from: 0, to: 1 }]);
    let window = (T0 - 5 * MIN, T0 + 10 * MIN);
    let h = |tails: &[Vec<u8>]| u32::from_le_bytes(run(traces::do_tq_extent_new, W::default().i64(window.0).i64(window.1).u8(0).i64(BOUND.0).i64(BOUND.1).u64(BIG).files(tails)).unwrap()[..4].try_into().unwrap());
    let add = |h: u32, pass: u8, f: &[Vec<u8>]| run(traces::do_tq_extent_add, W::default().u32(h).u8(pass).files(f)).map(|o| (u64::from_le_bytes(o[..8].try_into().unwrap()), u64::from_le_bytes(o[8..16].try_into().unwrap())));
    let s = h(&[]);
    assert_eq!(add(s, 1, &t2).unwrap(), (0, 1));
    assert_eq!(add(s, 1, &t3).unwrap(), (1, 1));
    assert_eq!(add(s, 1, &t1).unwrap(), (1, 1));
    assert_eq!(add(s, 2, &t3).unwrap(), (1, 1));
    assert_eq!(add(s, 2, &t1).unwrap(), (2, 0));
    for f in [&t1, &t2, &t3] {
        add(s, 3, f).unwrap();
    }
    let e: serde_json::Value = serde_json::from_slice(&run(traces::do_tq_extent_end, W::default().u32(s)).unwrap()).unwrap();
    assert_eq!(e, extent(&[t1.clone(), t2.clone(), t3.clone()].concat(), &[], BOUND));
    assert_eq!(e["traces"], 2);
    // Its piece after the window in the tail: found the same way.
    let tail = batch(&[Sp { trace: 0xd, span: 2, parent: 1, name: "d2", from: 40, to: 45 }], &api(), |_| Vec::new());
    let s = h(&[tail.clone()]);
    assert_eq!(add(s, 1, &[t1.clone(), t3.clone()].concat()).unwrap(), (1, 1));
    assert_eq!(add(s, 2, &t1).unwrap(), (2, 0));
    add(s, 3, &[t1.clone(), t3.clone()].concat()).unwrap();
    let w: serde_json::Value = serde_json::from_slice(&run(traces::do_tq_extent_end, W::default().u32(s)).unwrap()).unwrap();
    assert_eq!(w, extent(&[t1.clone(), t3.clone()].concat(), &[tail], BOUND));
    assert_eq!(w["traces"], 2);
}

#[test]
fn d81_an_extent_session_refuses_a_pass_left_out_or_taken_back_and_ends_on_an_error() {
    let (_, t1) = unit(&[Sp { trace: 0xd, span: 1, parent: 0, name: "d1", from: -30, to: -25 }]);
    let (_, t2) = unit(&[Sp { trace: 0xd, span: 2, parent: 1, name: "d2", from: 40, to: 45 }]);
    let window = (T0 - 5 * MIN, T0 + 10 * MIN);
    let new = || u32::from_le_bytes(run(traces::do_tq_extent_new, W::default().i64(window.0).i64(window.1).u8(0).i64(BOUND.0).i64(BOUND.1).u64(BIG).files(&[])).unwrap()[..4].try_into().unwrap());
    let add = |h: u32, pass: u8, f: &[Vec<u8>]| run(traces::do_tq_extent_add, W::default().u32(h).u8(pass).files(f));
    let end = |h: u32| run(traces::do_tq_extent_end, W::default().u32(h));
    // A trace after the window waits for pass 2: leaving it out is refused, at pass 3 and at the end.
    let s = new();
    add(s, 1, &[t1.clone(), t2.clone()].concat()).unwrap();
    assert!(add(s, 3, &t1).is_err_and(|m| m.contains("pass 2 left out")));
    assert!(end(s).is_err_and(|m| m.contains("no extent session")), "an error ends the session");
    let s = new();
    add(s, 1, &[t1.clone(), t2.clone()].concat()).unwrap();
    assert!(end(s).is_err_and(|m| m.contains("pass 2 was not run")));
    // Found traces wait for pass 3.
    let s = new();
    add(s, 1, &[t1.clone(), t2.clone()].concat()).unwrap();
    add(s, 2, &t1).unwrap();
    assert!(end(s).is_err_and(|m| m.contains("pass 3 was not run")));
    // Also when no id waits after the window and pass 2 is left out, as it may be.
    let (_, t0) = unit(&[Sp { trace: 0xc, span: 1, parent: 0, name: "c", from: 0, to: 1 }]);
    let s = new();
    add(s, 1, &t0).unwrap();
    assert!(end(s).is_err_and(|m| m.contains("pass 3 was not run")));
    // Going back is refused.
    let s = new();
    add(s, 2, &t1).unwrap();
    assert!(add(s, 1, &t1).is_err_and(|m| m.contains("extent pass 1 after pass 2")));
    // Unknown handles; free is quiet.
    assert!(add(987_654, 1, &[]).is_err_and(|m| m.contains("no extent session")));
    run(traces::do_tq_extent_free, W::default().u32(987_654)).unwrap();
    // A budget too small for the window's traces: refused, and the session is gone.
    let s = u32::from_le_bytes(run(traces::do_tq_extent_new, W::default().i64(window.0).i64(window.1).u8(0).i64(BOUND.0).i64(BOUND.1).u64(10).files(&[])).unwrap()[..4].try_into().unwrap());
    let (_, t3) = unit(&[Sp { trace: 0xa, span: 3, parent: 0, name: "a", from: 0, to: 1 }]);
    assert_eq!(add(s, 1, &t3), Err("limit max_decoded_bytes".into()));
    assert!(end(s).is_err_and(|m| m.contains("no extent session")));
    assert_eq!(traces::extent_sessions(), 0);
    // At most 64 live: a 65th is refused, and none is dropped (review of D81 r2, N-2; it was the
    // oldest that went first).
    let hs: Vec<u32> = (0..64).map(|_| new()).collect();
    assert!(run(traces::do_tq_extent_new, W::default().i64(window.0).i64(window.1).u8(0).i64(BOUND.0).i64(BOUND.1).u64(BIG).files(&[])).is_err_and(|m| m.contains("64 extent sessions are open")));
    assert_eq!(traces::extent_sessions(), 64);
    assert!(add(hs[0], 1, &[]).is_ok());
    assert!(add(hs[63], 1, &[]).is_ok());
    for h in hs {
        run(traces::do_tq_extent_free, W::default().u32(h)).unwrap();
    }
    assert_eq!(traces::extent_sessions(), 0);
}

/// Measured here (native release; the bytes are exact and the same in WASM): a one-minute search's
/// extent at S10's single-span volume (700,000 traces an hour, flush units of 10,500 spans), the
/// window ending at the data's end ("now": nothing after it) and two hours earlier (two hours of
/// data after it), with a 2-hour margin: `trace_index` bytes of the bound (read at once, as before
/// ABI 10), and in waves of at most 16 MiB the bytes, waves and session peak of each pass, the
/// engine's time both ways, the same answer. Run with
/// `cargo test --release d81_measure_search -- --ignored --nocapture` (`D81_HOURS`, default 4).
#[test]
#[ignore]
fn d81_measure_search_extent_in_waves() {
    let hours: i64 = std::env::var("D81_HOURS").ok().and_then(|v| v.parse().ok()).unwrap_or(4);
    let per = 10_500u64;
    let step = 5_140_000i64; // 700,000 an hour
    let units = (hours * 3_600_000_000_000 / (per as i64 * step)) as u64 + 1;
    let mut index: Vec<viz_storage::SignalFile> = Vec::new();
    for u in 0..units {
        let rows: Vec<_> = (0..per)
            .map(|i| {
                let n = u * per + i;
                let t = T0 + (n as i64) * step;
                (rid(n + 1), (n + 1).to_be_bytes(), None, t, t + 2_000_000 + (n % 97) as i64 * 1_000_000, vec![("http.route".to_string(), format!("/api/v1/items/{}", n % 50))])
            })
            .collect();
        index.extend(span_files(&spans_of(&rows)).1);
    }
    let end = T0 + (units * per) as i64 * step;
    let total: usize = index.iter().map(|f| f.bytes.len()).sum();
    eprintln!("MEASURE {units} units ({} spans, {hours} h), trace_index {total} B ({:.1} B/span)", units * per, total as f64 / (units * per) as f64);
    let cap = 16u64 << 20;
    for (name, window) in [("ends now", (end - MIN, end)), ("30 min ago", (end - 30 * MIN - MIN, end - 30 * MIN)), ("2 h ago", (end - 120 * MIN - MIN, end - 120 * MIN))] {
        let bound = (window.0 - 120 * MIN, window.1 + 120 * MIN);
        let idx: Vec<Vec<u8>> = index.iter().map(|f| f.index.clone().into_bytes()).collect();
        let plan_of = |lo: i64, hi: i64| -> Vec<Vec<u8>> {
            let plans = plans_of(run(traces::do_tq_file_plan, fq(1, None, &[], lo, hi).files(&idx)));
            index.iter().zip(&plans).filter_map(|(f, p)| as_read(&f.bytes, p)).collect()
        };
        let all = plan_of(bound.0, bound.1);
        let at_bytes: usize = all.iter().map(|f| f.len()).sum();
        let t0 = std::time::Instant::now();
        let at_once = run(traces::do_tq_extent, W::default().i64(window.0).i64(window.1).u8(0).i64(bound.0).i64(bound.1).u64(BUDGET).files(&all).files(&[]));
        let at_ms = t0.elapsed().as_secs_f64() * 1000.0;
        drop(all);
        let t0 = std::time::Instant::now();
        let h = u32::from_le_bytes(run(traces::do_tq_extent_new, W::default().i64(window.0).i64(window.1).u8(0).i64(bound.0).i64(bound.1).u64(BUDGET).files(&[])).unwrap()[..4].try_into().unwrap());
        let (mut found, mut after, mut peak_bytes) = (0u64, 0u64, 0u64);
        let mut report = Vec::new();
        let mut refused = None;
        for (pass, lo, hi) in [(1u8, window.0, bound.1), (2, bound.0, window.0 - 1), (3, bound.0, bound.1)] {
            if (pass == 2 && after == 0) || (pass == 3 && found == 0) {
                report.push(format!("pass {pass}: not run"));
                continue;
            }
            let files = plan_of(lo, hi);
            let bytes: usize = files.iter().map(|f| f.len()).sum();
            let (mut waves, mut wave, mut held) = (0, Vec::new(), 0u64);
            let mut flush = |wave: &mut Vec<Vec<u8>>| {
                let out = match run(traces::do_tq_extent_add, W::default().u32(h).u8(pass).files(wave)) {
                    Ok(o) => o,
                    Err(e) => {
                        refused.get_or_insert(e);
                        wave.clear();
                        return;
                    }
                };
                found = u64::from_le_bytes(out[..8].try_into().unwrap());
                after = u64::from_le_bytes(out[8..16].try_into().unwrap());
                peak_bytes = u64::from_le_bytes(out[16..24].try_into().unwrap());
                wave.clear();
            };
            for f in files {
                if held + f.len() as u64 > cap && !wave.is_empty() {
                    flush(&mut wave);
                    waves += 1;
                    held = 0;
                }
                held += f.len() as u64;
                wave.push(f);
            }
            flush(&mut wave);
            waves += 1;
            report.push(format!("pass {pass}: {bytes} B in {waves} waves, found {found}, after {after}"));
            if refused.is_some() {
                break;
            }
        }
        let waved = match refused {
            Some(e) => Err(e),
            None => run(traces::do_tq_extent_end, W::default().u32(h)),
        };
        let w_ms = t0.elapsed().as_secs_f64() * 1000.0;
        assert_eq!(waved, at_once, "{name}");
        let traces = waved.as_ref().map(|b| serde_json::from_slice::<serde_json::Value>(b).unwrap()["traces"].to_string()).unwrap_or_else(|e| format!("refused ({e}), at once too"));
        eprintln!("MEASURE {name}: bound's trace_index {at_bytes} B at once ({at_ms:.0} ms); waves {} ({w_ms:.0} ms), session peak {peak_bytes} B; traces {traces}", report.join("; "));
    }
}

#[test]
fn d81_a_trace_index_plan_names_only_its_chosen_row_groups_and_the_footer() {
    // A unit in row groups of 7 rows (sorted by trace id): a plan with an id chooses the groups
    // whose id range holds it, and names exactly those.
    let (files, _) = wave_world(3, 400);
    let f = files.iter().find(|f| serde_json::from_str::<serde_json::Value>(&f.index).unwrap()["rg"].as_array().unwrap().len() > 3).expect("a file of several groups");
    let frag: serde_json::Value = serde_json::from_str(&f.index).unwrap();
    let rg = frag["rg"].as_array().unwrap();
    let id = u128::from_str_radix(rg[1]["min_tid"].as_str().unwrap(), 16).unwrap().to_be_bytes();
    let plan = &plans_of(run(traces::do_tq_file_plan, fq(1, Some(&id), &[], ALL.0, ALL.1).files(&[f.index.clone().into_bytes()])))[0];
    let groups = pairs(&plan["groups"]);
    assert!(!groups.is_empty() && groups.len() < rg.len(), "{plan}");
    for g in &groups {
        let named = rg.iter().find(|x| x["off"].as_u64() == Some(g.0)).expect("a group of the file");
        assert_eq!(named["len"].as_u64(), Some(g.1));
        assert!(named["min_tid"].as_str().unwrap() <= rg[1]["min_tid"].as_str().unwrap() && rg[1]["min_tid"].as_str().unwrap() <= named["max_tid"].as_str().unwrap(), "{named}");
    }
    assert_eq!((plan["foot"][0].as_u64(), plan["foot"][1].as_u64()), (frag["foot"][0].as_u64(), frag["foot"][1].as_u64()));
}

/// `n` traces of 1 to 4 spans each over six hours in 10-minute flush units, as `spans` files
/// (every other unit in row groups of a few rows, as compaction cuts a large file), with some
/// spans written again in a later unit with another end (a later file wins), and the last unit
/// as a tail.
fn span_world(seed: u64, n: u64) -> (Vec<viz_storage::SignalFile>, Vec<Vec<u8>>) {
    let mut m = Mix(seed);
    type Row = ([u8; 16], [u8; 8], Option<[u8; 8]>, i64, i64, Vec<(String, String)>);
    let mut by_unit: std::collections::BTreeMap<i64, Vec<Row>> = std::collections::BTreeMap::new();
    let unit_of = |s: i64| (s - (T0 - 180 * MIN)).div_euclid(10 * MIN);
    for t in 0..n {
        let id = rid(seed.wrapping_mul(1_000_003) ^ t);
        let first = T0 - 180 * MIN + m.below(360) as i64 * MIN + m.below(60_000_000_000) as i64;
        for p in 0..1 + m.below(4) {
            let s = (first + m.below(90) as i64 * MIN * (p.min(1) as i64)).min(T0 + 180 * MIN - 1);
            let mut sid = [0u8; 8];
            sid[..8].copy_from_slice(&(t * 8 + p + 1).to_be_bytes());
            let attrs = vec![("k".to_string(), format!("v{}", m.below(5)))];
            by_unit.entry(unit_of(s)).or_default().push((id, sid, None, s, s + 1 + m.below(5 * MIN as u64) as i64, attrs.clone()));
            if m.below(10) == 0 {
                // The same span again, later, with another end.
                let later = (unit_of(s) + 1 + m.below(3) as i64).min(35);
                by_unit.entry(later).or_default().push((id, sid, None, s, s + 7 * MIN, attrs));
            }
        }
    }
    let last = *by_unit.keys().max().unwrap();
    let (mut files, mut tails) = (Vec::new(), Vec::new());
    for (u, rows) in by_unit {
        if u == last {
            tails.push(spans_of(&rows));
        } else {
            let opts = viz_storage::SignalWriteOptions { max_row_group_rows: if u % 2 == 0 { 7 } else { 1 << 20 }, ..Default::default() };
            files.extend(viz_storage::encode_spans_with(&[&spans_of(&rows)], &opts).expect("encode").into_iter().filter(|f| f.table == viz_storage::SignalTable::Spans));
        }
    }
    (files, tails)
}

/// The span call's request head (budget and query) for a search or a metrics query.
fn span_head(kind: u8, bound: (i64, i64), ranges: &[(i64, i64)], max_spans: u64, max_bytes: u64, window: (i64, i64), q: &str) -> W {
    let mut w = W::default().u64(max_spans).u64(max_bytes).i64(bound.0).i64(bound.1).u32(ranges.len() as u32);
    for (a, b) in ranges {
        w = w.i64(*a).i64(*b);
    }
    if kind == 0 {
        w.u32(20).u32(3).i64(window.0).i64(window.1).item(q.as_bytes())
    } else {
        w.u64(10_000).u64(11_000).u8(0).i64(window.0).i64(window.1).i64(60_000_000_000).item(q.as_bytes())
    }
}

/// The call over `files` (in this order) handed in waves of 1 to `most`, every other file with
/// several row groups cut into its groups a few at a time, each with the footer.
fn spans_in_waves(kind: u8, head: W, files: &[viz_storage::SignalFile], plans: &[serde_json::Value], tails: &[Vec<u8>], m: &mut Mix, most: u64) -> Result<Vec<u8>, String> {
    let mut new = W::default().u8(kind);
    new.0.extend_from_slice(&head.0);
    let h = u32::from_le_bytes(run(traces::do_tq_spans_new, new)?[..4].try_into().unwrap());
    let mut read: Vec<Vec<u8>> = Vec::new();
    for (f, p) in files.iter().zip(plans) {
        if p["read"] == "skip" {
            continue;
        }
        let groups = pairs(&p["groups"]);
        assert!(!groups.is_empty() && p["foot"].is_array(), "{p}");
        if groups.len() > 1 && m.below(2) == 0 {
            let foot = (p["foot"][0].as_u64().unwrap(), p["foot"][1].as_u64().unwrap());
            let mut at = 0;
            while at < groups.len() {
                let n = 1 + m.below(3) as usize;
                let mut ranges: Vec<(u64, u64)> = groups[at..(at + n).min(groups.len())].to_vec();
                ranges.push(foot);
                read.push(viz_storage::sparse::cut(&f.bytes, &ranges));
                at += n;
            }
        } else {
            read.extend(as_read(&f.bytes, p));
        }
    }
    let mut waves: Vec<Vec<Vec<u8>>> = vec![Vec::new()];
    for f in read {
        if waves.last().unwrap().len() as u64 >= 1 + m.below(most) {
            waves.push(Vec::new());
        }
        waves.last_mut().unwrap().push(f);
    }
    let mut peak = 0;
    for wave in waves {
        let out = run(traces::do_tq_spans_add, W::default().u32(h).files(&wave))?;
        let p = u64::from_le_bytes(out[8..16].try_into().unwrap());
        assert!(p >= peak, "the peak only grows");
        peak = p;
    }
    run(traces::do_tq_spans_end, W::default().u32(h).files(tails))
}

#[test]
fn review_d81_search_and_metrics_with_span_files_in_waves_answer_as_at_once() {
    let mut cases = 0;
    for seed in 1..=8u64 {
        let (files, tails) = span_world(seed, 1200);
        let idx: Vec<Vec<u8>> = files.iter().map(|f| f.index.clone().into_bytes()).collect();
        let mut m = Mix(seed ^ 0x5a5a);
        for (window, margin) in [((T0 - 5 * MIN, T0 + 5 * MIN), 120 * MIN), ((T0 + 100 * MIN, T0 + 101 * MIN), 60 * MIN), ((T0 - 60 * MIN, T0), 30 * MIN)] {
            let bound = (window.0 - margin, window.1 + margin);
            // The ranges a search would be cut to: its extent's, from the files' own `trace_index`
            // is not built here; the bound split in two leaves a hole the cut must respect.
            let mid = (bound.0 + bound.1) / 2;
            for ranges in [vec![], vec![(bound.0, mid - 20 * MIN), (mid + 20 * MIN, bound.1)]] {
                let plans = plans_of(run(traces::do_tq_file_plan, fq(0, None, &ranges, bound.0, bound.1).files(&idx)));
                let whole: Vec<Vec<u8>> = files.iter().zip(&plans).filter_map(|(f, p)| as_read(&f.bytes, p)).collect();
                for (kind, q) in [(0u8, "{ }"), (0, "{ .k = \"v1\" }"), (0, "{ } >> { }"), (1, "{ } | rate() by (.k)"), (1, "{ .k = \"v2\" } | count_over_time()")] {
                    let head = span_head(kind, bound, &ranges, 1_000_000, BUDGET, window, q);
                    let mut at = head.0.clone();
                    let w = W(std::mem::take(&mut at)).files(&whole).files(&tails);
                    let at_once = run(if kind == 0 { traces::do_tq_search } else { traces::do_tq_metrics }, w).expect("at once");
                    for most in [1, 4] {
                        let waved = spans_in_waves(kind, span_head(kind, bound, &ranges, 1_000_000, BUDGET, window, q), &files, &plans, &tails, &mut m, most).expect("in waves");
                        // The traces counted and the answer; the spans decoded differ when a file
                        // is cut into its chosen groups (a plan's joined ranges hold others too).
                        assert_eq!(String::from_utf8_lossy(&waved[8..]), String::from_utf8_lossy(&at_once[8..]), "seed {seed} window {window:?} {q} ranges {} waves of up to {most}", ranges.len());
                        cases += 1;
                    }
                    if kind == 0 && q == "{ }" {
                        assert!(u64::from_le_bytes(at_once[8..16].try_into().unwrap()) > 0, "seed {seed}: traces found");
                    }
                }
            }
        }
    }
    assert_eq!(cases, 8 * 3 * 2 * 5 * 2);
    assert_eq!(traces::span_sessions(), 0, "every session ended");
}

#[test]
fn review_d81_a_span_session_refuses_past_its_budget_ends_on_an_error_and_is_freed() {
    let (files, tails) = span_world(3, 1200);
    let idx: Vec<Vec<u8>> = files.iter().map(|f| f.index.clone().into_bytes()).collect();
    let window = (T0 - 5 * MIN, T0 + 5 * MIN);
    let bound = (window.0 - 120 * MIN, window.1 + 120 * MIN);
    let plans = plans_of(run(traces::do_tq_file_plan, fq(0, None, &[], bound.0, bound.1).files(&idx)));
    // max_spans across waves: refused as at once, and the session is gone.
    let mut m = Mix(9);
    let small = spans_in_waves(0, span_head(0, bound, &[], 50, BUDGET, window, "{ }"), &files, &plans, &tails, &mut m, 2);
    assert_eq!(small, Err("limit max_spans".into()));
    let whole: Vec<Vec<u8>> = files.iter().zip(&plans).filter_map(|(f, p)| as_read(&f.bytes, p)).collect();
    let at_once = run(traces::do_tq_search, span_head(0, bound, &[], 50, BUDGET, window, "{ }").files(&whole).files(&tails));
    assert_eq!(at_once, Err("limit max_spans".into()));
    assert_eq!(traces::span_sessions(), 0);
    // A bad query is refused when the session is made; an unknown handle, and a freed one.
    let mut bad = W::default().u8(0);
    bad.0.extend_from_slice(&span_head(0, bound, &[], 50, BUDGET, window, "{ ").0);
    assert!(run(traces::do_tq_spans_new, bad).is_err());
    assert!(run(traces::do_tq_spans_add, W::default().u32(9999).files(&[])).is_err());
    let mut ok = W::default().u8(1);
    ok.0.extend_from_slice(&span_head(1, bound, &[], 50, BUDGET, window, "{ } | rate()").0);
    let h = u32::from_le_bytes(run(traces::do_tq_spans_new, ok).unwrap()[..4].try_into().unwrap());
    assert_eq!(traces::span_sessions(), 1);
    run(traces::do_tq_spans_free, W::default().u32(h)).unwrap();
    assert_eq!(traces::span_sessions(), 0);
    assert!(run(traces::do_tq_spans_end, W::default().u32(h).files(&[])).is_err());
}

#[test]
fn review_d81_bloom_ranges_less_than_the_gap_apart_are_joined_and_still_probe() {
    // A unit in row groups of 7 rows: many filters.
    let rows: Vec<_> = (0..60u64).map(|t| (rid(t + 1), [0, 0, 0, 0, 0, 0, 0, 1], None, T0 + t as i64 * 1_000_000, T0 + t as i64 * 1_000_000 + 5, Vec::new())).collect();
    let opts = viz_storage::SignalWriteOptions { max_row_group_rows: 7, ..Default::default() };
    let fs = viz_storage::encode_spans_with(&[&spans_of(&rows)], &opts).expect("encode");
    let f = fs.into_iter().find(|f| f.table == viz_storage::SignalTable::Spans).unwrap();
    let idx = vec![f.index.clone().into_bytes()];
    let id = rid(23);
    let plan = |gap: u64| {
        let mut w = fq(0, Some(&id), &[], T0 - MIN, T0 + MIN);
        w.0[..8].copy_from_slice(&gap.to_le_bytes());
        plans_of(run(traces::do_tq_file_plan, w.files(&idx))).remove(0)
    };
    let apart = pairs(&plan(0)["bloom"]);
    let joined = pairs(&plan(1 << 20)["bloom"]);
    assert!(apart.len() >= 8, "{apart:?}");
    assert_eq!(joined.len(), 1, "{joined:?}");
    // Every filter lies inside the joined read, and the probe over it keeps the group with the id only.
    assert!(apart.iter().all(|a| a.0 >= joined[0].0 && a.0 + a.1 <= joined[0].0 + joined[0].1));
    let probe = |ranges: &[(u64, u64)]| {
        let container = viz_storage::sparse::cut(&f.bytes, ranges);
        plans_of(run(traces::do_tq_probe, fq(0, Some(&id), &[], T0 - MIN, T0 + MIN).files(&idx).files(&[container]))).remove(0)
    };
    let (j, a) = (probe(&joined), probe(&apart));
    assert_eq!(j, a);
    assert!(j["skipped"].as_u64().unwrap() as usize >= apart.len() - 2, "{j}");
}

/// Rows for the tag tests: `n` spans over 30 traces, each with a few of eight keys (values of
/// `pad` bytes), then `re` re-sends of earlier keys with other attributes, some outside the window.
fn tag_world(seed: u64, n: u64, re: u64, pad: usize) -> (Vec<Vec<u8>>, Vec<Vec<u8>>, Vec<(([u8; 16], [u8; 8]), i64, Vec<(String, String)>)>) {
    let mut m = Mix(seed);
    type Row = ([u8; 16], [u8; 8], Option<[u8; 8]>, i64, i64, Vec<(String, String)>);
    let attrs = |m: &mut Mix| -> Vec<(String, String)> {
        let mut v: Vec<(String, String)> = Vec::new();
        for k in 0..8 {
            if m.below(3) == 0 {
                v.push((format!("a{k}"), format!("v{}{}", m.below(5), "x".repeat(pad))));
            }
        }
        v
    };
    let mut rows: Vec<Row> = Vec::new();
    for i in 0..n {
        let (t, s) = (id16(1 + m.below(30)), T0 + m.below(50) as i64 * MIN);
        rows.push((t, (i + 1).to_be_bytes(), None, s, T0 + 51 * MIN, attrs(&mut m)));
    }
    for _ in 0..re {
        let i = m.below(n) as usize;
        let start = if m.below(4) == 0 { T0 + 200 * MIN } else { T0 + m.below(50) as i64 * MIN };
        rows.push((rows[i].0, rows[i].1, None, start, start + MIN, attrs(&mut m)));
    }
    let batches: Vec<Vec<u8>> = rows.chunks(40).map(spans_of).collect();
    let (tails, older) = batches.split_at(batches.len().min(2));
    let files: Vec<Vec<u8>> = older.iter().flat_map(|b| span_files(b).0.into_iter().map(|f| f.bytes)).collect();
    // The order the call reads: files, then the tails; the later copy of a key wins.
    let order: Vec<&Row> = rows[40 * tails.len()..].iter().chain(rows[..40 * tails.len()].iter()).collect();
    let mut latest: std::collections::BTreeMap<([u8; 16], [u8; 8]), (i64, Vec<(String, String)>)> = std::collections::BTreeMap::new();
    for r in order {
        latest.insert((r.0, r.1), (r.3, r.5.clone()));
    }
    (files, tails.to_vec(), latest.into_iter().map(|(k, (s, a))| (k, s, a)).collect())
}

#[test]
fn abi12_tag_names_and_unfiltered_values_answer_as_the_spans_kept_and_as_a_filter_that_keeps_all() {
    let (lo, hi) = (T0, T0 + 60 * MIN);
    for seed in 1..=6u64 {
        let (files, tails, latest) = tag_world(seed, 400, 160, 0);
        let names = run(traces::do_tq_tags, W::default().u8(2).item(b"span").i64(lo).i64(hi).u32(0).u64(18_000).u64(BUDGET).files(&files).files(&tails)).unwrap();
        // Expected: the keys of the latest copy of each span, if that copy starts in the window.
        let want: std::collections::BTreeSet<String> = latest.iter().filter(|(_, s, _)| (lo..=hi).contains(s)).flat_map(|(_, _, a)| a.iter().map(|(k, _)| k.clone())).collect();
        let want = format!("{{\"metrics\":{{}},\"scopes\":[{{\"name\":\"span\",\"tags\":[{}]}}]}}", want.iter().map(|k| format!("\"{k}\"")).collect::<Vec<_>>().join(","));
        assert_eq!(String::from_utf8(names).unwrap(), want, "seed {seed}");
        for tag in ["span.a3", ".a5", "name", "status"] {
            let v = |q: &str| run(traces::do_tq_tag_values, W::default().u8(2).item(tag.as_bytes()).item(q.as_bytes()).i64(lo).i64(hi).u32(0).u64(18_000).u64(BUDGET).files(&files).files(&tails));
            let plain = v("");
            assert_eq!(plain, v("{ }"), "seed {seed} {tag}");
            assert!(plain.as_ref().unwrap().len() > 30, "{plain:?}");
        }
    }
}

#[test]
fn abi12_tag_names_and_values_over_rich_spans_answer_where_the_spans_do_not_fit() {
    // 2,400 spans with eight 20 KB values each (about 48 MB of attributes as records, more than
    // the 32 MiB budget): names and unfiltered values hold a set id per span and answer; a
    // filtered call still holds the spans and is refused, as before.
    let (files, tails, _) = tag_world(7, 2400, 0, 20_000);
    let (lo, hi) = (T0, T0 + 60 * MIN);
    let (names, held) = peak(|| run(traces::do_tq_tags, W::default().u8(1).item(b"").i64(lo).i64(hi).u32(0).u64(18_000).u64(BUDGET).files(&files).files(&tails)));
    eprintln!("PEAK abi12 tag names over rich spans: {held} bytes");
    assert!(names.as_ref().is_ok_and(|b| String::from_utf8_lossy(b).contains("\"a7\"")), "{names:?}");
    assert!(held <= BUDGET + SLACK, "held {held}");
    let (vals, held) = peak(|| run(traces::do_tq_tag_values, W::default().u8(2).item(b"name").item(b"").i64(lo).i64(hi).u32(0).u64(18_000).u64(BUDGET).files(&files).files(&tails)));
    eprintln!("PEAK abi12 tag values over rich spans: {held} bytes");
    assert!(vals.is_ok(), "{vals:?}");
    assert!(held <= BUDGET + SLACK, "held {held}");
    let filtered = run(traces::do_tq_tag_values, W::default().u8(2).item(b"name").item(b"{ }").i64(lo).i64(hi).u32(0).u64(18_000).u64(BUDGET).files(&files).files(&tails));
    assert_eq!(filtered, Err("limit max_decoded_bytes".into()));
}

#[test]
fn abi12_a_span_re_sent_with_other_names_counts_only_its_latest_copy() {
    // The same span (ids and start) sent with `only.first`, then again with `only.second`: tag
    // names list the second and not the first, and the first's values are gone (mutant X3: the
    // first copy winning survived, the seeded worlds' names being the same either way).
    let (t, s) = (id16(0x77), [0x77; 8]);
    let first = spans_of(&[(t, s, None, T0 + 10 * MIN, T0 + 10 * MIN + 1000, vec![("only.first".to_string(), "a".to_string())])]);
    let later = spans_of(&[(t, s, None, T0 + 10 * MIN, T0 + 10 * MIN + 1000, vec![("only.second".to_string(), "b".to_string())])]);
    let (lo, hi) = (T0, T0 + 60 * MIN);
    let tails = [first, later];
    let names = String::from_utf8(run(traces::do_tq_tags, W::default().u8(2).item(b"span").i64(lo).i64(hi).u32(0).u64(18_000).u64(BUDGET).files(&[]).files(&tails)).unwrap()).unwrap();
    assert!(names.contains("only.second") && !names.contains("only.first"), "{names}");
    let values = |tag: &[u8]| String::from_utf8(run(traces::do_tq_tag_values, W::default().u8(2).item(tag).item(b"").i64(lo).i64(hi).u32(0).u64(18_000).u64(BUDGET).files(&[]).files(&tails)).unwrap()).unwrap();
    assert!(!values(b"span.only.first").contains("\"a\""), "{}", values(b"span.only.first"));
    assert!(values(b"span.only.second").contains("\"b\""));
}

/// Review of D81 r2, N-4 (the reviewer's probe): with every span its own 60 KB value over seven
/// traces, the distinct sets are what the call holds; their charge is the only bound on them (X5,
/// a distinct set not charged, held 63.0 MB against 41.9 MB here). 500 such spans fit under the slack.
#[test]
fn r2_n4_distinct_tag_value_sets_are_bounded_by_their_charge() {
    let rows: Vec<_> = (1..=1000u64).map(|i| (id16(1 + i % 7), i.to_be_bytes(), None, T0 + i as i64 * 1_000_000, T0 + i as i64 * 1_000_000 + 1000, vec![("blob".to_string(), format!("{i}{}", "x".repeat(60_000)))])).collect();
    let files: Vec<Vec<u8>> = rows.chunks(10).flat_map(|c| span_files(&spans_of(c)).0.into_iter().map(|f| f.bytes)).collect();
    let w = W::default().u8(2).item(b"span.blob").item(b"").i64(T0).i64(T0 + 60 * MIN).u32(0).u64(18_000).u64(BUDGET).files(&files).files(&[]);
    let (r, held) = peak(|| run(traces::do_tq_tag_values, w));
    eprintln!("PEAK r2_n4_distinct_tag_value_sets_are_bounded_by_their_charge: {} bytes, {}", held, limit_name(&r.as_ref().map(|_| Vec::new()).map_err(|e| e.clone())));
    assert_eq!(limit_name(&r), "limit max_decoded_bytes");
    assert!(held <= BUDGET + SLACK, "held {held}");
}

/// Review of D81 r2, N-2: past 64 sessions of a kind a new one is refused, and no live one is
/// dropped to make room (the dropped one's query failed 500 as a binding bug).
#[test]
fn r2_n2_a_65th_session_is_refused_and_no_live_one_is_dropped() {
    let window = (T0 - 5 * MIN, T0 + 10 * MIN);
    let extent = || run(traces::do_tq_extent_new, W::default().i64(window.0).i64(window.1).u8(0).i64(BOUND.0).i64(BOUND.1).u64(BIG).files(&[])).map(|b| u32::from_le_bytes(b[..4].try_into().unwrap()));
    let hs: Vec<u32> = (0..64).map(|_| extent().unwrap()).collect();
    assert!(extent().is_err_and(|m| m.contains("64 extent sessions are open")));
    // Every one of the 64 still answers, the oldest included.
    for &h in &hs {
        run(traces::do_tq_extent_add, W::default().u32(h).u8(1).files(&[])).unwrap();
    }
    run(traces::do_tq_extent_free, W::default().u32(hs[0])).unwrap();
    let h = extent().unwrap();
    for h in hs[1..].iter().copied().chain([h]) {
        run(traces::do_tq_extent_free, W::default().u32(h)).unwrap();
    }
    // Span sessions alike.
    let spans = || {
        let mut w = W::default().u8(1);
        w.0.extend_from_slice(&span_head(1, BOUND, &[], 50, BUDGET, window, "{ } | rate()").0);
        run(traces::do_tq_spans_new, w).map(|b| u32::from_le_bytes(b[..4].try_into().unwrap()))
    };
    let hs: Vec<u32> = (0..64).map(|_| spans().unwrap()).collect();
    assert!(spans().is_err_and(|m| m.contains("64 span sessions are open")));
    for &h in &hs {
        run(traces::do_tq_spans_add, W::default().u32(h).files(&[])).unwrap();
    }
    for h in hs {
        run(traces::do_tq_spans_free, W::default().u32(h)).unwrap();
    }
    assert_eq!(traces::span_sessions(), 0);
}
