//! What a merge holds in memory, counted by the allocator: the files it was given and the file it
//! writes, plus an amount that each test states (`src/merge.rs`, `src/logs.rs`).
mod common;
use common::*;
use std::alloc::{GlobalAlloc, Layout, System};
use std::collections::BTreeMap;
use std::sync::atomic::{AtomicUsize, Ordering::Relaxed};
use std::sync::{Mutex, MutexGuard};
use viz_storage::batch::{Row, SeriesDef};
use viz_storage::otel::{self, Attr, LogRow, LogStream, Span, SpanEntry, Value};
use viz_storage::{encode_logs, encode_segment, encode_spans, merge_files, merge_signal_files, FileIndex, SignalFile, SignalTable, Table};

struct Counting;
static NOW: AtomicUsize = AtomicUsize::new(0);
static PEAK: AtomicUsize = AtomicUsize::new(0);
unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, l: Layout) -> *mut u8 {
        let p = System.alloc(l);
        if !p.is_null() {
            PEAK.fetch_max(NOW.fetch_add(l.size(), Relaxed) + l.size(), Relaxed);
        }
        p
    }
    unsafe fn dealloc(&self, p: *mut u8, l: Layout) {
        System.dealloc(p, l);
        NOW.fetch_sub(l.size(), Relaxed);
    }
}
#[global_allocator]
static A: Counting = Counting;

/// One test at a time: the count is of the whole process.
static ONE: Mutex<()> = Mutex::new(());
fn alone() -> MutexGuard<'static, ()> {
    ONE.lock().unwrap_or_else(|e| e.into_inner())
}

const MIB: usize = 1 << 20;

/// What `f` held at its peak beyond what was held before it.
fn peak<T>(f: impl FnOnce() -> T) -> (T, usize) {
    let before = NOW.load(Relaxed);
    PEAK.store(before, Relaxed);
    let out = f();
    (out, PEAK.load(Relaxed) - before)
}

/// Flush `files` files of the table, each of the series `series(file)` with one sample.
fn flushed(table: Table, files: usize, series: impl Fn(usize) -> Vec<SeriesDef>) -> Vec<Vec<u8>> {
    (0..files)
        .map(|i| {
            let series = series(i);
            let rows = (0..series.len()).map(|k| Row::new(k as u32, MID + i as i64, 1.0)).collect();
            let b = GenBatch { series, rows }.bytes();
            encode_segment(&[&b]).unwrap().into_iter().find(|f| f.table == table).unwrap().bytes
        })
        .collect()
}

/// Merge them and check that the merge held at most the inputs, the output's room and `more`.
fn merged(table: Table, files: &[Vec<u8>], more: usize) -> viz_storage::EncodedFile {
    let inputs: Vec<&[u8]> = files.iter().map(Vec::as_slice).collect();
    let stored: usize = files.iter().map(Vec::len).sum();
    let (out, held) = peak(|| merge_files(table, &inputs).unwrap());
    // The copies of the inputs, and the output, for which as much is set aside.
    assert!(held <= 2 * stored + more, "{table:?}: held {:.1} MiB for {:.1} MiB of files", held as f64 / MIB as f64, stored as f64 / MIB as f64);
    out
}

#[test]
fn label_sets_are_not_held_together() {
    let _one = alone();
    let pad = "x".repeat(900);
    let def = |k: usize| labels(&[("__name__", "http_requests_total"), ("id", &k.to_string()), ("pad", &pad)]);
    // 120,000 series of 1 KB, each in two files: 230 MB of labels.
    let files = flushed(Table::MetricSeries, 8, |i| (0..30_000).map(|k| def((i / 2) * 30_000 + k)).collect());
    let out = merged(Table::MetricSeries, &files, 20 * MIB);
    assert_eq!(out.rows, 120_000);
    assert_eq!(FileIndex::from_json(&out.index).unwrap().row_groups.iter().map(|g| g.rows).collect::<Vec<_>>(), [100_000, 20_000]);
}

#[test]
fn large_label_sets_are_held_a_few_at_a_time_and_kept() {
    let _one = alone();
    let pad = "y".repeat(8_000);
    // Every third set is small, so that what the rows before hold says nothing about the next.
    let def = |k: usize| SeriesDef::new([("__name__".to_string(), "fat".to_string()), ("id".into(), k.to_string())].into_iter().chain((0..if k % 3 == 0 { 0 } else { 13 }).map(|j| (format!("pad{j:02}"), pad.clone()))));
    let files = flushed(Table::MetricSeries, 8, |i| (0..250).map(|k| def(i * 200 + k)).collect());
    let out = merged(Table::MetricSeries, &files, 16 * MIB);
    let mut want: BTreeMap<i64, String> = (0..1_650)
        .map(|k| {
            let d = def(k);
            let pairs: Vec<String> = d.labels.iter().map(|(n, v)| format!("\"{n}\":\"{v}\"")).collect();
            (d.series_id, format!("{{{}}}", pairs.join(",")))
        })
        .collect();
    for (_, id, labels, ..) in read_series(&out.bytes) {
        assert!(want.remove(&id).expect("a series of the input, once") == labels, "labels of {id}");
    }
    assert!(want.is_empty());
}

#[test]
fn long_metric_names_end_a_row_group_early() {
    let _one = alone();
    let pad = "n".repeat(8_000);
    let series = |i: usize| (0..1_000).map(|k| labels(&[("__name__", &format!("m{:05}{pad}", k * 8 + i))])).collect::<Vec<_>>();
    for table in [Table::MetricSamples, Table::MetricSeries] {
        let files = flushed(table, 8, series);
        let out = merged(table, &files, 48 * MIB);
        assert_eq!(out.rows, 8_000);
        let groups = FileIndex::from_json(&out.index).unwrap().row_groups;
        assert!(groups.len() >= 7, "{} row groups", groups.len());
    }
}

#[test]
fn streams_that_the_fragment_will_not_list_are_not_held() {
    let _one = alone();
    let pad = "z".repeat(1_500);
    let files: Vec<Vec<u8>> = (0..8)
        .map(|i| {
            let streams: Vec<LogStream<String>> = (0..4_000)
                .map(|k| {
                    let labels = vec![("id".to_string(), format!("{i}-{k}")), ("pad".into(), pad.clone()), ("service_name".into(), "api".into())];
                    LogStream { stream_id: viz_storage::batch::series_id(&labels), labels }
                })
                .collect();
            let rows: Vec<LogRow<String>> = (0..streams.len())
                .map(|k| LogRow { entry: k as u32, ts: MID * 1_000_000 + k as i64, observed_ts: 0, trace_id: [0; 16], span_id: [0; 8], flags: 0, severity_number: 0, line: "x".into(), severity_text: String::new(), metadata: vec![] })
                .collect();
            let b = otel::encode_logs(&streams, &rows).unwrap();
            encode_logs(&[&b]).unwrap().remove(0).bytes
        })
        .collect();
    let inputs: Vec<&[u8]> = files.iter().map(Vec::as_slice).collect();
    let stored: usize = files.iter().map(Vec::len).sum();
    let (out, held) = peak(|| merge_signal_files(SignalTable::Logs, &inputs).unwrap());
    assert_eq!(out.rows, 32_000);
    assert!(!out.index.contains("\"streams\""));
    // Their labels are 48 MB.
    assert!(held <= 3 * stored + 32 * MIB, "held {:.1} MiB for {:.1} MiB of files", held as f64 / MIB as f64, stored as f64 / MIB as f64);
}

#[test]
fn rows_of_one_long_name_share_it() {
    let _one = alone();
    let pad = "n".repeat(8_000);
    // More names than a dictionary holds, each with 40 rows: written out they are 125 MB a file.
    let files: Vec<Vec<Vec<u8>>> = (0..8)
        .map(|i| {
            let series = (0..400).map(|k| labels(&[("__name__", &format!("m{k:05}{pad}"))])).collect();
            let rows = (0..16_000).map(|j| Row::new((j % 400) as u32, MID + (i * 1_000 + j / 400) as i64, 1.0)).collect();
            encode_segment(&[&GenBatch { series, rows }.bytes()]).unwrap().into_iter().map(|f| f.bytes).collect()
        })
        .collect();
    let of = |k: usize| files.iter().map(|f| f[k].clone()).collect::<Vec<_>>();
    assert_eq!(merged(Table::MetricSamples, &of(0), 48 * MIB).rows, 128_000);
    assert_eq!(merged(Table::MetricSeries, &of(1), 40 * MIB).rows, 400);
    // And series: 30 to each of 400 names.
    let series = |_| (0..12_000).map(|k| labels(&[("__name__", &format!("m{:05}{pad}", k / 30)), ("id", &format!("{k}"))])).collect();
    assert_eq!(merged(Table::MetricSeries, &flushed(Table::MetricSeries, 2, series), 40 * MIB).rows, 12_000);
}

/// Merge files of a signal table and check that the merge held at most `more` beside the inputs and the output.
fn merged_signal(table: SignalTable, files: &[Vec<u8>], more: usize) -> SignalFile {
    let inputs: Vec<&[u8]> = files.iter().map(Vec::as_slice).collect();
    let stored: usize = files.iter().map(Vec::len).sum();
    let (out, held) = peak(|| merge_signal_files(table, &inputs).unwrap());
    // The copies of the inputs, and the output twice (`merge_signal_files` joins it).
    assert!(held <= stored + 2 * out.bytes.len() + more, "{table:?}: held {:.1} MiB for {:.1} MiB of files", held as f64 / MIB as f64, stored as f64 / MIB as f64);
    out
}

/// Flush `files` files of `each` spans, every one with the entry `entry(number)`.
fn spans(files: usize, each: usize, entry: impl Fn(usize) -> SpanEntry<String>) -> Vec<Vec<u8>> {
    (0..files)
        .map(|i| {
            let entries: Vec<_> = (0..each).map(|k| entry(i * each + k)).collect();
            let spans: Vec<Span<String>> = (0..each)
                .map(|k| {
                    let n = (i * each + k) as u64 + 1;
                    let mut trace_id = [0; 16];
                    trace_id[8..].copy_from_slice(&n.to_be_bytes());
                    let start = MID * 1_000_000 + n as i64;
                    Span { entry: k as u32, trace_id, span_id: n.to_be_bytes(), parent_span_id: [0; 8], start, end: start + 5, flags: 0, dropped: [0; 3], kind: 1, status: 0, name: "GET".into(), trace_state: String::new(), status_message: String::new(), attrs: vec![], events: vec![], links: vec![] }
                })
                .collect();
            let b = otel::encode_spans(&entries, &spans).unwrap();
            encode_spans(&[&b]).unwrap().into_iter().find(|f| f.table == SignalTable::Spans).unwrap().bytes
        })
        .collect()
}
fn resource(n: usize, attrs: usize, len: usize) -> SpanEntry<String> {
    let pad = "x".repeat(len);
    let mut resource = vec![Attr { key: "id".to_string(), value: Value::Str(n.to_string()) }];
    resource.extend((0..attrs).map(|j| Attr { key: format!("r{j:03}"), value: Value::Str(pad.clone()) }));
    SpanEntry { resource_fp: n as i64, resource, scope_name: String::new(), scope_version: String::new(), scope_attrs: String::new() }
}

#[test]
fn large_resources_are_held_a_few_at_a_time() {
    let _one = alone();
    // 128 resources of 192 KB, then 1,600 of 126 attributes: 24 MB and 22 MB of strings.
    assert_eq!(merged_signal(SignalTable::Spans, &spans(8, 16, |n| resource(n, 3, 64_000)), 40 * MIB).rows, 128);
    assert_eq!(merged_signal(SignalTable::Spans, &spans(8, 200, |n| resource(n, 126, 120)), 40 * MIB).rows, 1_600);
}

#[test]
fn large_scopes_are_held_a_few_at_a_time() {
    let _one = alone();
    let pad = "\\u0001".repeat(24_000);
    let scope = |n: usize| SpanEntry { scope_name: "s".into(), scope_attrs: format!("[{{\"key\":\"id{n}\",\"value\":{{\"stringValue\":\"{pad}\"}}}}]"), ..resource(1, 0, 0) };
    assert_eq!(merged_signal(SignalTable::Spans, &spans(8, 32, scope), 40 * MIB).rows, 256);
}

/// Flush `files` files of `each` log rows, every one of the stream and with the metadata given by its number.
fn logs(files: usize, each: usize, stream: impl Fn(usize) -> Vec<(String, String)>, metadata: impl Fn(usize) -> Vec<(String, String)>) -> Vec<Vec<u8>> {
    (0..files)
        .map(|i| {
            let mut streams: Vec<LogStream<String>> = Vec::new();
            let mut rows: Vec<LogRow<String>> = Vec::new();
            for k in 0..each {
                let n = i * each + k;
                let mut labels = stream(n);
                labels.sort();
                let stream_id = viz_storage::batch::series_id(&labels);
                if streams.last().is_none_or(|s| s.stream_id != stream_id) {
                    streams.push(LogStream { stream_id, labels });
                }
                rows.push(LogRow { entry: streams.len() as u32 - 1, ts: MID * 1_000_000 + n as i64, observed_ts: 0, trace_id: [0; 16], span_id: [0; 8], flags: 0, severity_number: 0, line: "x".into(), severity_text: String::new(), metadata: metadata(n) });
            }
            encode_logs(&[&otel::encode_logs(&streams, &rows).unwrap()]).unwrap().remove(0).bytes
        })
        .collect()
}
fn pair(n: impl Into<String>, v: impl Into<String>) -> (String, String) {
    (n.into(), v.into())
}

#[test]
fn labels_that_grow_when_written_are_counted_as_written() {
    let _one = alone();
    let pad = "\u{1}".repeat(8_000);
    let stream = |n: usize| (0..28).map(|j| pair(format!("l{j:02}"), pad.clone())).chain([pair("id", n.to_string()), pair("service_name", "api")]).collect();
    assert_eq!(merged_signal(SignalTable::Logs, &logs(8, 16, stream, |_| vec![]), 72 * MIB).rows, 128);
}

#[test]
fn many_small_pairs_of_metadata_end_a_row_group_early() {
    let _one = alone();
    let md = |n: usize| (0..120).map(|j| pair(format!("m{j:03}"), if j < 20 { format!("{:08x}", (n * 20 + j) as u32 ^ 0x9e37_79b9) } else { "v".into() })).collect();
    let out = merged_signal(SignalTable::Logs, &logs(8, 1_800, |_| vec![pair("service_name", "api")], md), 64 * MIB);
    assert_eq!(out.rows, 14_400);
}

#[test]
fn many_small_labels_of_many_streams_are_not_held_parsed() {
    let _one = alone();
    let stream = |n: usize| (0..30).map(|j| pair(format!("l{j:02}"), "v")).chain([pair("id", n.to_string()), pair("service_name", "api")]).collect();
    let md = |n: usize| (0..20).map(|j| pair(format!("m{j:02}"), format!("{:05x}", n * 20 + j))).collect();
    let out = merged_signal(SignalTable::Logs, &logs(8, 5_000, stream, md), 80 * MIB);
    assert_eq!(out.rows, 40_000);
}
