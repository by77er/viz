#!/usr/bin/env python3
"""Read the stage's five Iceberg tables as committed on Cloudflare, with readers viz did not write:
PyIceberg plans each retained snapshot through its metadata, manifest list and manifests; DuckDB
reads the current snapshot's data files directly. Fetched at test time (pip), never committed.

Input: a local copy of the bucket's keys (driver.mjs `fetch <dir>`): `cell-0/iceberg/<table>/...`
and the tenant's data files that exist in R2 at the time of the copy. The metadata names
`s3://viz-s20-lake/...`; `LocalIO` maps that prefix onto the copy.

  python3 -I readback.py <copy dir> [--prefix s3://viz-s20-lake/] [--cutoff YYYY-MM-DD]

Prints, per table: the metadata file, the current snapshot, every retained snapshot with how many
data files it names and how many of them are of a day before the cutoff, the current snapshot's
rows by day (PyIceberg and DuckDB), and every file a retained snapshot names that is NOT in the copy
(deleted from R2 while still referenced: must be none). Exit 1 if any such file exists or the
readers disagree.
"""
import argparse
import json
import os
import re
import sys
from collections import Counter

import duckdb
from pyiceberg.io.pyarrow import PyArrowFileIO
from pyiceberg.table import StaticTable

DAY = re.compile(r"/day=(\d{4}-\d{2}-\d{2})/")
TABLES = ["metric_samples", "metric_series", "spans", "trace_index", "logs"]


class LocalIO(PyArrowFileIO):
    """PyArrowFileIO with the bucket's prefix mapped onto the local copy (imported by name: readback.LocalIO)."""

    def _map(self, location):
        root, prefix = os.environ["READBACK_ROOT"], os.environ["READBACK_PREFIX"]
        if location.startswith(prefix):
            return "file://" + os.path.join(root, location[len(prefix):])
        return location

    def new_input(self, location):
        return super().new_input(self._map(location))

    def new_output(self, location):
        return super().new_output(self._map(location))


def latest_metadata(root, table):
    d = os.path.join(root, "cell-0", "iceberg", table, "metadata")
    if not os.path.isdir(d):
        return None
    versions = [f for f in os.listdir(d) if re.fullmatch(r"v\d+\.metadata\.json", f)]
    return os.path.join(d, max(versions, key=lambda f: int(f[1:].split(".")[0]))) if versions else None


def main():
    # PyIceberg imports the FileIO by module name; under `python3 -I` this file's directory is not on
    # the path, so register this module under the name it is asked for.
    sys.modules.setdefault("readback", sys.modules[__name__])
    ap = argparse.ArgumentParser()
    ap.add_argument("root")
    ap.add_argument("--prefix", default="s3://viz-s20-lake/")
    ap.add_argument("--cutoff", default="0000-00-00")
    a = ap.parse_args()
    root = os.path.abspath(a.root)
    os.environ["READBACK_ROOT"], os.environ["READBACK_PREFIX"] = root, a.prefix
    local = lambda uri: os.path.join(root, uri[len(a.prefix):])
    con = duckdb.connect()
    failures, out = [], {}
    for table in TABLES:
        meta = latest_metadata(root, table)
        if meta is None:
            out[table] = None
            continue
        tbl = StaticTable.from_metadata("file://" + meta, properties={"py-io-impl": "readback.LocalIO"})
        cur = tbl.current_snapshot()
        rec = {"metadata": os.path.basename(meta), "current": cur.snapshot_id if cur else None, "snapshots": []}
        for s in tbl.metadata.snapshots:
            files = [t.file.file_path for t in tbl.scan(snapshot_id=s.snapshot_id).plan_files()]
            old = [f for f in files if (m := DAY.search(f)) and m.group(1) < a.cutoff]
            missing = [f for f in files if not os.path.exists(local(f))]
            rec["snapshots"].append({"id": s.snapshot_id, "seq": s.sequence_number, "timestamp_ms": s.timestamp_ms, "files": len(files), "files_before_cutoff": len(old), "old_files": sorted(f[len(a.prefix):] for f in old), "missing_from_r2": sorted(f[len(a.prefix):] for f in missing)})
            if missing:
                failures.append(f"{table} snapshot {s.snapshot_id}: {len(missing)} referenced files not in R2")
        if cur:
            files = [t.file.file_path for t in tbl.scan().plan_files()]
            rows = tbl.scan().to_arrow()
            by_day = Counter()
            for f in files:
                m = DAY.search(f)
                by_day[m.group(1) if m else "?"] += con.execute("SELECT count(*) FROM read_parquet(?)", [local(f)]).fetchone()[0]
            rec["current_rows_pyiceberg"] = rows.num_rows
            rec["current_rows_duckdb_by_day"] = dict(sorted(by_day.items()))
            if rows.num_rows != sum(by_day.values()):
                failures.append(f"{table}: PyIceberg {rows.num_rows} rows, DuckDB {sum(by_day.values())}")
        out[table] = rec
        snaps = ", ".join(f"{s['id']}: {s['files']} files ({s['files_before_cutoff']} before {a.cutoff}, {len(s['missing_from_r2'])} missing)" for s in rec["snapshots"])
        print(f"{table:15} {rec['metadata']:22} current {rec['current']}  rows {rec.get('current_rows_duckdb_by_day')}  snapshots [{snaps}]")
    print(json.dumps({"failures": failures}))
    with open(os.path.join(root, "readback.json"), "w") as f:
        json.dump(out, f, indent=1)
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
