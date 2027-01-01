//! Compaction: merge the files of one tenant-day into one sorted, de-duplicated file.
use crate::day::{day_number, format_day};
use crate::error::{Error, Result};
use crate::pq::{self, Column, EncodedFile, FileWriter, Group, Reader, Table, WriteOptions, LABELS_BYTES, PIECE_ROWS};
use bytes::Bytes;
use parquet::data_type::{ByteArray, ByteArrayType, DoubleType, Int64Type};
use parquet::file::reader::{FileReader, RowGroupReader};
use std::cmp::Ordering;
use std::collections::BinaryHeap;

/// Merge several files of one table and one tenant-day into one file with the same
/// schema, sort order and encodings, and a fresh index fragment.
///
/// Both tables are merged as streams: of every input about a page of each column is held, and
/// of the output the file so far and one row group (of `metric_series` without its labels), so what
/// a merge holds follows mostly from the size of its files (`tests/merge_memory.rs`).
///
/// `metric_samples`: a k-way merge on `(metric_name, series_id, ts)`. Rows with the same `(metric_name, series_id, ts)`
/// collapse to one; the row from the later input wins (within one input, the later row).
/// The output is exactly the de-duplicated union of the inputs.
///
/// `metric_series`: rows with the same `(metric_name, series_id)` collapse to one, with
/// `labels` from the later input, the smallest `min_ts` and the largest `max_ts`.
///
/// Errors: [`Error::Unsorted`] if an input is not in sort order, [`Error::MixedDays`] if
/// the rows span more than one UTC day, [`Error::Empty`] if there are no rows at all.
pub fn merge_files(table: Table, inputs: &[&[u8]]) -> Result<EncodedFile> {
    merge_files_with(table, inputs, &WriteOptions::default())
}

/// [`merge_files`] with explicit writer settings.
pub fn merge_files_with(table: Table, inputs: &[&[u8]], opts: &WriteOptions) -> Result<EncodedFile> {
    let shared: Vec<Bytes> = inputs.iter().map(|f| Bytes::copy_from_slice(f)).collect();
    merge_files_shared(table, &shared, opts)
}

/// [`merge_files_with`] over inputs the caller already holds as `Bytes`: nothing is
/// copied, which matters when the inputs are a large share of the memory there is (WASM).
pub fn merge_files_shared(table: Table, inputs: &[Bytes], opts: &WriteOptions) -> Result<EncodedFile> {
    let cap = opts.max_row_group_rows.max(1);
    match table {
        Table::MetricSamples => merge_samples(inputs, cap, opts),
        Table::MetricSeries => merge_series(inputs, cap, opts),
    }
}

/// Tracks that every row seen is in one UTC day.
struct DayCheck(Option<i64>);
impl DayCheck {
    fn see(&mut self, ts: i64) -> Result<()> {
        let d = day_number(ts);
        match self.0 {
            None => self.0 = Some(d),
            Some(first) if first != d => return Err(Error::MixedDays { first: format_day(first), other: format_day(d) }),
            _ => {}
        }
        Ok(())
    }
    fn day(&self) -> Result<String> {
        self.0.map(format_day).ok_or(Error::Empty)
    }
}

/// Rows of the keys (and samples) read at a time from an input: a metric name can be 8 KiB.
const KEY_ROWS: usize = 128;
/// An output row group ends early when its metric names, each counted once, hold this much.
const NAMES_BYTES: usize = 8 << 20;

/// `name`, or the last one again if it is the same: rows of one name share one copy of it. An input whose
/// names are not in a dictionary gives every row a copy of its own.
fn shared(last: Option<&ByteArray>, name: ByteArray) -> ByteArray {
    match last {
        Some(l) if l.data() == name.data() => l.clone(),
        _ => name,
    }
}

/// The bytes of the different names in the row group in hand (rows arrive sorted by name).
#[derive(Default)]
struct NameBytes(usize);

impl NameBytes {
    fn see(&mut self, last: Option<&ByteArray>, name: &ByteArray) {
        if last.is_none_or(|l| l.data() != name.data()) {
            self.0 += name.len();
        }
    }
    fn full(&self) -> bool {
        self.0 >= NAMES_BYTES
    }
}

/// The columns of one row group that a cursor reads beside each other.
struct Open {
    /// Rows not read yet.
    left: usize,
    names: Column<ByteArrayType>,
    sid: Column<Int64Type>,
    ts: Column<Int64Type>,
    val: Column<DoubleType>,
}

/// One input file, read [`KEY_ROWS`] rows at a time.
struct Cursor {
    index: usize,
    reader: Reader,
    next_group: usize,
    open: Option<Open>,
    /// Rows of the piece in hand.
    len: usize,
    pos: usize,
    row: u64,
    prev: Option<(ByteArray, i64, i64)>,
}

impl Cursor {
    /// Make `pos` point at a row, reading the next piece if needed.
    /// Returns false at end of file.
    fn fill(&mut self) -> Result<bool> {
        while self.pos >= self.len {
            if let Some(o) = self.open.as_mut().filter(|o| o.left > 0) {
                let n = o.left.min(KEY_ROWS);
                o.names.read(n)?;
                o.sid.read(n)?;
                o.ts.read(n)?;
                o.val.read(n)?;
                o.left -= n;
                (self.len, self.pos) = (n, 0);
                continue;
            }
            if self.next_group >= self.reader.num_row_groups() {
                return Ok(false);
            }
            let g = self.next_group;
            self.next_group += 1;
            let left = pq::group_rows(&self.reader, g, self.index)?;
            let rg = self.reader.get_row_group(g).map_err(pq::perr(Some(self.index)))?;
            self.open = Some(Open { left, names: Column::open(&*rg, 0, self.index)?, sid: Column::open(&*rg, 1, self.index)?, ts: Column::open(&*rg, 2, self.index)?, val: Column::open(&*rg, 3, self.index)? });
        }
        Ok(true)
    }

    /// Take the current row and check it does not sort before the previous one.
    fn take(&mut self) -> Result<Head> {
        let i = self.pos;
        let o = self.open.as_ref().expect("`fill` found a row");
        let h = Head { name: o.names.vals[i].clone(), sid: o.sid.vals[i], ts: o.ts.vals[i], val: o.val.vals[i], input: self.index, row: self.row };
        if let Some((pn, ps, pt)) = &self.prev {
            if (pn.data(), *ps, *pt) > (h.name.data(), h.sid, h.ts) {
                return Err(Error::Unsorted { index: self.index, row: self.row });
            }
        }
        self.prev = Some((h.name.clone(), h.sid, h.ts));
        self.pos += 1;
        self.row += 1;
        Ok(h)
    }
}

/// The next row of one input, ordered for a min-heap: smallest key first, and among
/// equal keys the earlier input (then earlier row) first, so the winner is popped last.
struct Head {
    name: ByteArray,
    sid: i64,
    ts: i64,
    val: f64,
    input: usize,
    row: u64,
}

impl Head {
    fn key(&self) -> (&[u8], i64, i64, usize, u64) {
        (self.name.data(), self.sid, self.ts, self.input, self.row)
    }
    fn same_sample(&self, o: &Head) -> bool {
        self.sid == o.sid && self.ts == o.ts && self.name.data() == o.name.data()
    }
}
impl PartialEq for Head {
    fn eq(&self, o: &Self) -> bool {
        self.key() == o.key()
    }
}
impl Eq for Head {}
impl PartialOrd for Head {
    fn partial_cmp(&self, o: &Self) -> Option<Ordering> {
        Some(self.cmp(o))
    }
}
impl Ord for Head {
    fn cmp(&self, o: &Self) -> Ordering {
        o.key().cmp(&self.key()) // reversed: BinaryHeap is a max-heap
    }
}

fn merge_samples(inputs: &[Bytes], cap: usize, opts: &WriteOptions) -> Result<EncodedFile> {
    let mut cursors = Vec::with_capacity(inputs.len());
    let mut heap = BinaryHeap::with_capacity(inputs.len());
    for (index, f) in inputs.iter().enumerate() {
        let (reader, _) = pq::open_shared(f.clone(), Table::MetricSamples, index)?;
        let mut c = Cursor { index, reader, next_group: 0, open: None, len: 0, pos: 0, row: 0, prev: None };
        if c.fill()? {
            heap.push(c.take()?);
        }
        cursors.push(c);
    }

    // The merged file is about as large as its inputs together (smaller if rows repeat).
    let mut w = FileWriter::with_capacity(Table::MetricSamples, inputs.iter().map(|f| f.len()).sum::<usize>() + (64 << 10), opts)?;
    let mut days = DayCheck(None);
    let (mut names, mut sid, mut ts, mut val) = (Vec::new(), Vec::new(), Vec::new(), Vec::new());
    let mut held = NameBytes::default();
    let mut pending: Option<Head> = None;
    loop {
        let next = heap.pop();
        if let Some(h) = &next {
            let c = &mut cursors[h.input];
            if c.fill()? {
                heap.push(c.take()?);
            }
        }
        // Emit the pending row unless `next` is a later duplicate of it.
        if let Some(p) = pending.take() {
            if !next.as_ref().is_some_and(|h| h.same_sample(&p)) {
                days.see(p.ts)?;
                held.see(names.last(), &p.name);
                names.push(shared(names.last(), p.name));
                sid.push(p.sid);
                ts.push(p.ts);
                val.push(p.val);
                if names.len() == cap || held.full() {
                    w.write_group(Group::Samples { names: &names, series_id: &sid, ts: &ts, value: &val })?;
                    names.clear();
                    sid.clear();
                    ts.clear();
                    val.clear();
                    held = NameBytes::default();
                }
            }
        }
        match next {
            Some(h) => pending = Some(h),
            None => break,
        }
    }
    w.write_group(Group::Samples { names: &names, series_id: &sid, ts: &ts, value: &val })?;
    if w.rows() == 0 {
        return Err(Error::Empty);
    }
    w.finish(days.day()?)
}

/// The row groups of one `metric_series` file, one after another, for the columns in `cols`.
struct Pieces<T> {
    index: usize,
    reader: Reader,
    next_group: usize,
    /// Rows of the open row group not read yet.
    left: usize,
    open: Option<T>,
}

impl<T> Pieces<T> {
    fn new(f: &Bytes, index: usize) -> Result<Pieces<T>> {
        let (reader, _) = pq::open_shared(f.clone(), Table::MetricSeries, index)?;
        Ok(Pieces { index, reader, next_group: 0, left: 0, open: None })
    }

    /// Open the next row group that has rows, if the one in hand has none left. False at end of file.
    fn more(&mut self, cols: impl Fn(&dyn RowGroupReader, usize) -> Result<T>) -> Result<bool> {
        while self.left == 0 {
            if self.next_group >= self.reader.num_row_groups() {
                return Ok(false);
            }
            let g = self.next_group;
            self.next_group += 1;
            self.left = pq::group_rows(&self.reader, g, self.index)?;
            let rg = self.reader.get_row_group(g).map_err(pq::perr(Some(self.index)))?;
            self.open = Some(cols(&*rg, self.index)?);
        }
        Ok(true)
    }
}

/// One input's keys and times: name, series id, min and max.
type KeyCols = (Column<ByteArrayType>, Column<Int64Type>, Column<Int64Type>, Column<Int64Type>);
struct Keys {
    file: Pieces<KeyCols>,
    len: usize,
    pos: usize,
    row: u64,
}

impl Keys {
    /// The next row, checked not to sort before `prev` (this input's last).
    fn next(&mut self, prev: Option<&Key>) -> Result<Option<Key>> {
        if self.pos >= self.len {
            if !self.file.more(|rg, i| Ok((Column::open(rg, 0, i)?, Column::open(rg, 1, i)?, Column::open(rg, 3, i)?, Column::open(rg, 4, i)?)))? {
                return Ok(None);
            }
            let n = self.file.left.min(KEY_ROWS);
            let (names, sid, min, max) = self.file.open.as_mut().expect("`more` opened it");
            names.read(n)?;
            sid.read(n)?;
            min.read(n)?;
            max.read(n)?;
            self.file.left -= n;
            (self.len, self.pos) = (n, 0);
        }
        let i = self.pos;
        let (names, sid, min, max) = self.file.open.as_ref().expect("a piece is in hand");
        let k = Key { name: names.vals[i].clone(), sid: sid.vals[i], min_ts: min.vals[i], max_ts: max.vals[i], input: self.file.index, row: self.row };
        if prev.is_some_and(|p| (p.name.data(), p.sid) > (k.name.data(), k.sid)) {
            return Err(Error::Unsorted { index: self.file.index, row: self.row });
        }
        self.pos += 1;
        self.row += 1;
        Ok(Some(k))
    }
}

struct Key {
    name: ByteArray,
    sid: i64,
    min_ts: i64,
    max_ts: i64,
    input: usize,
    row: u64,
}
impl PartialEq for Key {
    fn eq(&self, o: &Self) -> bool {
        self.cmp(o) == Ordering::Equal
    }
}
impl Eq for Key {}
impl PartialOrd for Key {
    fn partial_cmp(&self, o: &Self) -> Option<Ordering> {
        Some(self.cmp(o))
    }
}
impl Ord for Key {
    fn cmp(&self, o: &Self) -> Ordering {
        // Reversed, as `Head`: smallest key first, and of equal ones the earlier input, then the earlier row.
        (o.name.data(), o.sid, o.input, o.row).cmp(&(self.name.data(), self.sid, self.input, self.row))
    }
}

/// One input's labels, asked for by row in ascending order.
struct LabelsOf {
    file: Pieces<Column<ByteArrayType>>,
    /// The first row not read or passed.
    row: u64,
}

impl LabelsOf {
    /// The labels of row `row`. One row is read at a time: a label set can be megabytes, so a number
    /// of rows says nothing about what they take, and a page (256 KiB, or one row) is what is held.
    fn at(&mut self, row: u64) -> Result<ByteArray> {
        loop {
            if !self.file.more(|rg, i| Column::open(rg, 2, i))? {
                return Err(Error::Parquet { index: Some(self.file.index), message: format!("labels: no row {row}") });
            }
            let n = ((row - self.row) as usize).min(self.file.left);
            let col = self.file.open.as_mut().expect("`more` opened it");
            self.row += n as u64;
            self.file.left -= n;
            col.pass(n);
            if self.file.left == 0 {
                continue;
            }
            col.read(1)?;
            self.row += 1;
            self.file.left -= 1;
            return Ok(col.vals.pop().expect("`read` read one"));
        }
    }
}

/// The keys are merged first, a row group of them at a time, noting the input and row whose labels each
/// series takes; then those labels are read and written [`PIECE_ROWS`] or [`LABELS_BYTES`] at a time. Labels are most of what
/// a series file holds, and compress many times over, so they are never held decoded together.
fn merge_series(inputs: &[Bytes], cap: usize, opts: &WriteOptions) -> Result<EncodedFile> {
    let mut keys = Vec::with_capacity(inputs.len());
    let mut labels = Vec::with_capacity(inputs.len());
    let mut heap = BinaryHeap::with_capacity(inputs.len());
    for (index, f) in inputs.iter().enumerate() {
        let mut k = Keys { file: Pieces::new(f, index)?, len: 0, pos: 0, row: 0 };
        heap.extend(k.next(None)?);
        keys.push(k);
        labels.push(LabelsOf { file: Pieces::new(f, index)?, row: 0 });
    }
    let mut w = FileWriter::with_capacity(Table::MetricSeries, inputs.iter().map(|f| f.len()).sum::<usize>() + (64 << 10), opts)?;
    let mut days = DayCheck(None);
    let (mut names, mut sids, mut mins, mut maxs) = (Vec::new(), Vec::new(), Vec::<i64>::new(), Vec::<i64>::new());
    let mut from: Vec<(usize, u64)> = Vec::new();
    let mut held = NameBytes::default();
    loop {
        let next = heap.pop();
        if let Some(k) = &next {
            heap.extend(keys[k.input].next(Some(k))?);
            days.see(k.min_ts)?;
            days.see(k.max_ts)?;
            if names.last().is_some_and(|n: &ByteArray| n.data() == k.name.data()) && sids.last() == Some(&k.sid) {
                let i = names.len() - 1;
                from[i] = (k.input, k.row);
                mins[i] = mins[i].min(k.min_ts);
                maxs[i] = maxs[i].max(k.max_ts);
                continue;
            }
        }
        if !names.is_empty() && (next.is_none() || names.len() == cap || held.full()) {
            let mut at = 0;
            let mut piece = |out: &mut Vec<ByteArray>| -> Result<()> {
                let mut bytes = 0;
                while at < from.len() && bytes < LABELS_BYTES {
                    let (input, row) = from[at];
                    let l = labels[input].at(row)?;
                    bytes += l.len();
                    out.push(l);
                    at += 1;
                    if at % PIECE_ROWS == 0 {
                        break;
                    }
                }
                Ok(())
            };
            w.write_group(Group::Series { names: &names, series_id: &sids, labels: &mut piece, min_ts: &mins, max_ts: &maxs })?;
            names.clear();
            sids.clear();
            mins.clear();
            maxs.clear();
            from.clear();
            held = NameBytes::default();
        }
        let Some(k) = next else { break };
        held.see(names.last(), &k.name);
        names.push(shared(names.last(), k.name));
        sids.push(k.sid);
        from.push((k.input, k.row));
        mins.push(k.min_ts);
        maxs.push(k.max_ts);
    }
    if w.rows() == 0 {
        return Err(Error::Empty);
    }
    w.finish(days.day()?)
}
