"""Test-strength check: apply one semantic mutation at a time to a COPY of this crate in a scratch directory
(never to the shared tree: AGENTS.md, Evidence), run the three test suites, restore the copy's file. The suites
must first pass without a mutant: one that fails anyway, or cannot be built, says nothing about any of them.

Usage: [MUTATE_DIR=/path/to/scratch] python3 tools/mutate.py [index ...]
       python3 tools/mutate.py --check   runs nothing: every mutant's text still occurs exactly once
"""
import subprocess, sys, re, os, shutil, tempfile
CRATE=os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # read, never written
MUTS=[
 ("range window closed on the left", 'src/eval.rs',
  '                let lo = s.ts.partition_point(|&t| t <= start);\n                let hi = s.ts.partition_point(|&t| t <= e);\n                if hi <= lo {\n                    continue;\n                }\n                let w = Window',
  '                let lo = s.ts.partition_point(|&t| t < start);\n                let hi = s.ts.partition_point(|&t| t <= e);\n                if hi <= lo {\n                    continue;\n                }\n                let w = Window'),
 ("no extrapolation in rate/increase/delta", 'src/functions.rs',
  'let mut factor = (sampled_interval + duration_to_start + duration_to_end) / sampled_interval;',
  'let mut factor = 1.0; let _ = (duration_to_start, duration_to_end);'),
 ("staleness markers ignored by instant selectors", 'src/eval.rs',
  'if t <= r.saturating_sub(lookback) || is_stale_nan(v) {', 'if t <= r.saturating_sub(lookback) {'),
 ("lookback 4m instead of 5m", 'src/eval.rs',
  'let lookback = self.opts.lookback_delta_ms;', 'let lookback = self.opts.lookback_delta_ms - 60_000;'),
 ("__name__ kept after rate and other range functions", 'src/eval.rs',
  'let keep_name = name == "last_over_time" || name == "first_over_time";', 'let keep_name = true;'),
 ("`without` keeps the listed labels (only drops the name)", 'src/eval.rs',
  'labels.iter().filter(|(k, _)| k != NAME_LABEL && !grouping.iter().any(|g| g == k)).cloned().collect(),',
  'labels.iter().filter(|(k, _)| k != NAME_LABEL).cloned().collect(),'),
 ("counter resets not compensated in rate", 'src/functions.rs',
  '            if v < prev {\n                result += prev;\n            }', '            if v < prev {\n                result += 0.0;\n            }'),
 ("one-to-one matching accepts duplicate right-hand series", 'src/eval.rs',
  '                if one_at[sig].0 == i {', '                if false && one_at[sig].0 == i {'),
 ("offset sign flipped", 'src/eval.rs',
  '        Some(Offset::Pos(d)) => d.as_millis() as i64,\n        Some(Offset::Neg(d)) => -(d.as_millis() as i64),',
  '        Some(Offset::Pos(d)) => -(d.as_millis() as i64),\n        Some(Offset::Neg(d)) => d.as_millis() as i64,'),
 ("subquery steps aligned to the outer start instead of absolute multiples", 'src/eval.rs',
  '    let mut start = interval.saturating_mul(left.div_euclid(interval));\n    if start <= left {\n        start = start.saturating_add(interval);\n    }',
  '    let start = left.saturating_add(interval);'),
 ("comparison without bool keeps non-matching samples", 'src/eval.rs',
  '                if keep {\n                    vals[i] = Some(value);\n                }', '                vals[i] = Some(value); let _ = keep;'),
 ("@ modifier ignored on instant selectors", 'src/eval.rs',
  '                Some(a) => vec![pick(a.saturating_sub(offset)); n],', '                Some(_) => (0..n).map(|i| pick(steps.ts(i).saturating_sub(offset))).collect(),'),
 ("many-to-one without group_left accepted silently", 'src/eval.rs',
  '                } else if one_to_one {', '                } else if false && one_to_one {'),
 ("group_left does not copy the listed labels", 'src/eval.rs',
  '                            if !v.is_empty() {\n                                l.push((ln.clone(), v));\n                            }',
  '                            let _ = v;'),
 ("`and` behaves like `unless`", 'src/eval.rs',
  'let want = id == token::T_LAND;', 'let want = id != token::T_LAND;'),
 ("topk ignores `by` grouping", 'src/eval.rs',
  '                        per_group[series_group[si]].push((x, si));', '                        per_group[0].push((x, si));'),
 ("histogram_quantile bucket search mishandles NaN counts", 'src/functions.rs',
  'let b = merged[..last].partition_point(|x| !(x.1 >= rank));', 'let b = merged[..last].partition_point(|x| x.1 < rank);'),
 ("duplicate check on the one side even when the other side is empty", 'src/eval.rs',
  '            if !many.iter().any(|s| s.vals[i].is_some()) {\n                continue;\n            }', ''),
 ("histogram_quantile does not interpolate inside the bucket", 'src/functions.rs',
  'bucket_start + (bucket_end - bucket_start) * (rank / count)', 'bucket_end'),
 ("stddev aggregation returns the variance", 'src/eval.rs',
  'token::T_STDDEV => (g.value / g.count).sqrt(),', 'token::T_STDDEV => g.value / g.count,'),
]
if '--check' in sys.argv:  # deploy/test/mutants-check.test.mjs runs it
    stale=0
    for name,f,old,new in MUTS:
        n=open(os.path.join(CRATE,f)).read().count(old)
        if n!=1 or old==new:
            stale+=1; print(f'STALE  {name}: its text occurs {n} times in {f}')
    print(f'{len(MUTS)-stale} of {len(MUTS)} mutants apply')
    sys.exit(1 if stale else 0)
scratch=tempfile.mkdtemp(prefix='viz-promql-mutants-', dir=os.environ.get('MUTATE_DIR'))
ROOT=os.path.join(scratch,'promql')
shutil.copytree(CRATE, ROOT, ignore=shutil.ignore_patterns('target','target-*'))
env=dict(os.environ, CARGO_TARGET_DIR=os.path.join(scratch,'target'))
print(f'scratch copy: {ROOT}',flush=True)
only = [int(x) for x in sys.argv[1:]]
def cargo_test(t):
    return subprocess.run(['cargo','test','-j','2','--test',t,'--','--nocapture','--test-threads','2'],cwd=ROOT,env=env,capture_output=True,text=True)
SUITES=['upstream','api','props']
for t in SUITES:
    p=cargo_test(t)
    if p.returncode:
        lines=[l for l in (p.stdout+p.stderr).splitlines() if re.search(r'FAILED|panicked|[Ee]rror',l)]
        print(f'the unmutated tests fail ({t}):\n'+'\n'.join(lines[:8]),file=sys.stderr)
        shutil.rmtree(scratch,ignore_errors=True)
        sys.exit(2)
for idx,(name,f,old,new) in enumerate(MUTS):
    if only and idx not in only: continue
    path=os.path.join(ROOT,f)
    orig=open(path).read()
    assert orig.count(old)==1, (name, orig.count(old))
    open(path,'w').write(orig.replace(old,new))
    try:
        res=[]
        for t in SUITES:
            p=cargo_test(t)
            out=p.stdout+p.stderr
            if 'could not compile' in out:
                res.append(f'{t}: COMPILE ERROR'); print(out[-1500:]); continue
            if t=='upstream':
                tot=[l for l in out.splitlines() if l.startswith('TOTAL')]
                # last TOTAL row printed is unordered between the two tests; take max failed and min passed
                rows=[l.split() for l in tot]
                nf=max(int(r[2]) for r in rows) if rows else '?'
                npass=min(int(r[1]) for r in rows) if rows else '?'
                res.append(f'upstream: {"FAIL" if p.returncode else "pass"} (passed {npass}, failed {nf}; baseline 930-935 / 1-6)')
            else:
                failed=re.findall(r'^test (\S+) \.\.\. FAILED',out,re.M)
                res.append(f'{t}: {"FAIL "+",".join(failed) if p.returncode else "pass"}')
        print(f'[{idx}] {name}\n     '+' | '.join(res),flush=True)
    finally:
        open(path,'w').write(orig)
# The copy and its target directory run to gigabytes on a shared disk: delete them.
shutil.rmtree(scratch,ignore_errors=True)
print(f'scratch copy {scratch} deleted')
