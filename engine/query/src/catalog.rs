//! A series-only read of `metric_series` files (contracts/TABLES.md): one row per series
//! present in a file, with its labels and the first and last sample time in that file.
//!
//! `viz-storage` has no series-only read (its `select` returns samples too), and it is
//! being changed by another engineer, so this reader lives here and reads the table as
//! the contract defines it: an independent reader of the format. It is used by
//!
//! - the leaves of split execution, to find the series of their split before any sample
//!   is decoded, and
//! - the cardinality report (`crate::cardinality`), which never needs samples.
//!
//! Row groups are decoded one at a time, [`PIECE_ROWS`] rows at a time; a row group whose
//! `metric_name` statistics exclude every wanted name is skipped, and so is one the caller did
//! not fetch (a file may be a sparse file container, `viz_storage::sparse`).
use crate::error::QueryError;
use bytes::Bytes;
use parquet::basic::Type as PhysicalType;
use parquet::column::reader::{get_typed_column_reader, ColumnReaderImpl};
use parquet::data_type::{ByteArrayType, DataType, Int64Type};
use parquet::file::reader::{FileReader, RowGroupReader};
use parquet::file::statistics::Statistics;

const COLUMNS: [(&str, PhysicalType); 5] = [
    ("metric_name", PhysicalType::BYTE_ARRAY),
    ("series_id", PhysicalType::INT64),
    ("labels", PhysicalType::BYTE_ARRAY),
    ("min_ts", PhysicalType::INT64),
    ("max_ts", PhysicalType::INT64),
];

/// One row of a `metric_series` file.
#[derive(Debug, Clone, Copy)]
pub struct SeriesRow<'a> {
    pub metric_name: &'a [u8],
    pub series_id: i64,
    /// Canonical JSON object of all labels including `__name__`.
    pub labels_json: &'a [u8],
    pub min_ts: i64,
    pub max_ts: i64,
}

fn perr(file: usize) -> impl Fn(parquet::errors::ParquetError) -> QueryError {
    move |e| QueryError::internal(format!("metric_series file {file}: {e}"))
}

/// Rows decoded at a time. A row group has up to 100,000 rows, whose label sets can be a hundred
/// megabytes of text together: read in pieces, about a page of each column is held.
const PIECE_ROWS: usize = 1024;

/// One column of a row group, read piece by piece beside the others.
struct Column<T: DataType> {
    reader: ColumnReaderImpl<T>,
    file: usize,
    col: usize,
    /// Rows the other columns have passed that this one was not asked for.
    behind: usize,
    vals: Vec<T::T>,
}

impl<T: DataType> Column<T> {
    fn open(rg: &dyn RowGroupReader, col: usize, file: usize) -> Result<Column<T>, QueryError> {
        let reader = get_typed_column_reader::<T>(rg.get_column_reader(col).map_err(perr(file))?);
        Ok(Column { reader, file, col, behind: 0, vals: Vec::new() })
    }

    /// Read the next `n` rows into `vals`, passing over those it is behind (a page that holds none
    /// of the rows read is not decompressed).
    fn read(&mut self, n: usize) -> Result<(), QueryError> {
        let (file, col) = (self.file, self.col);
        let short = |what: &str, want: usize, got: usize| QueryError::internal(format!("metric_series file {file}: column {col}: expected {want} values, {what} {got}"));
        if self.behind > 0 {
            let passed = self.reader.skip_records(self.behind).map_err(perr(file))?;
            if passed != self.behind {
                return Err(short("passed", self.behind, passed));
            }
            self.behind = 0;
        }
        self.vals.clear();
        while self.vals.len() < n {
            let (got, _, _) = self.reader.read_records(n - self.vals.len(), None, None, &mut self.vals).map_err(perr(file))?;
            if got == 0 {
                break;
            }
        }
        if self.vals.len() != n {
            return Err(short("read", n, self.vals.len()));
        }
        Ok(())
    }
}

/// Call `f` for every row of the `metric_series` file `bytes` (index `file` in error
/// messages) whose metric name `want` accepts. `want` is also asked about each row
/// group's `[min_name, max_name]` (`want_range`), so groups that hold no wanted name are
/// not decoded.
pub fn for_each_series(
    bytes: &[u8],
    file: usize,
    want_range: &dyn Fn(&[u8], &[u8]) -> bool,
    want: &dyn Fn(&[u8]) -> bool,
    f: &mut dyn FnMut(SeriesRow<'_>) -> Result<(), QueryError>,
) -> Result<(), QueryError> {
    for_each_series_with(bytes, file, want_range, want, &|_| true, f)
}

/// [`for_each_series`], decoding the `labels` of a piece of a row group only when `labels_for`
/// says so for its `series_id`s (otherwise every row's `labels_json` is empty): a caller that
/// needs only ids and times, or has already seen the labels of every id (the same series
/// in file after file of a day), saves the column that is most of the file.
pub fn for_each_series_with(
    bytes: &[u8],
    file: usize,
    want_range: &dyn Fn(&[u8], &[u8]) -> bool,
    want: &dyn Fn(&[u8]) -> bool,
    labels_for: &dyn Fn(&[i64]) -> bool,
    f: &mut dyn FnMut(SeriesRow<'_>) -> Result<(), QueryError>,
) -> Result<(), QueryError> {
    let src = viz_storage::sparse::Source::from_bytes(Bytes::copy_from_slice(bytes), Some(file)).map_err(|e| QueryError::internal(format!("metric_series file {file}: {e}")))?;
    let r = viz_storage::sparse::reader(src.clone()).map_err(perr(file))?;
    let descr = r.metadata().file_metadata().schema_descr();
    if descr.num_columns() != COLUMNS.len() {
        return Err(QueryError::internal(format!("metric_series file {file}: {} columns, the table has {}", descr.num_columns(), COLUMNS.len())));
    }
    for (i, (name, t)) in COLUMNS.iter().enumerate() {
        let c = descr.column(i);
        if c.name() != *name || c.physical_type() != *t || c.max_def_level() != 0 || c.max_rep_level() != 0 {
            return Err(QueryError::internal(format!("metric_series file {file}: column {i} is not required {name}")));
        }
    }
    for g in 0..r.num_row_groups() {
        let md = r.metadata().row_group(g);
        if !src.has_row_group(md) {
            continue; // not fetched: it holds no series the caller needs
        }
        if let Some(Statistics::ByteArray(st)) = md.column(0).statistics() {
            if let (Some(a), Some(b)) = (st.min_opt(), st.max_opt()) {
                if !want_range(a.data(), b.data()) {
                    continue;
                }
            }
        }
        let n = usize::try_from(md.num_rows()).map_err(|_| QueryError::internal(format!("metric_series file {file}: negative row count")))?;
        let rg = r.get_row_group(g).map_err(perr(file))?;
        let (mut names, mut sids) = (Column::<ByteArrayType>::open(&*rg, 0, file)?, Column::<Int64Type>::open(&*rg, 1, file)?);
        let mut labels = Column::<ByteArrayType>::open(&*rg, 2, file)?;
        let (mut lo, mut hi) = (Column::<Int64Type>::open(&*rg, 3, file)?, Column::<Int64Type>::open(&*rg, 4, file)?);
        let mut at = 0;
        while at < n {
            let k = (n - at).min(PIECE_ROWS);
            at += k;
            names.read(k)?;
            if !names.vals.iter().any(|x| want(x.data())) {
                sids.behind += k;
                labels.behind += k;
                lo.behind += k;
                hi.behind += k;
                continue;
            }
            sids.read(k)?;
            let with_labels = labels_for(&sids.vals);
            if with_labels {
                labels.read(k)?;
            } else {
                labels.behind += k;
            }
            lo.read(k)?;
            hi.read(k)?;
            for i in 0..k {
                let name = names.vals[i].data();
                if want(name) {
                    let labels_json = if with_labels { labels.vals[i].data() } else { &[] };
                    f(SeriesRow { metric_name: name, series_id: sids.vals[i], labels_json, min_ts: lo.vals[i], max_ts: hi.vals[i] })?;
                }
            }
        }
    }
    Ok(())
}

/// Parse a row's labels (canonical JSON, keys sorted).
pub fn parse_labels(json: &[u8]) -> Result<Vec<(String, String)>, QueryError> {
    let text = std::str::from_utf8(json).map_err(|_| QueryError::internal("metric_series labels are not UTF-8"))?;
    viz_storage::json::parse_labels(text).map_err(|e| QueryError::internal(format!("metric_series labels: {e}")))
}
