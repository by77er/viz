"""Test-strength check: apply one semantic mutation at a time to a copy of the crate, run the four test suites.

Usage: MUTATE_DIR=/path/to/scratch python3 -I tools/mutate.py [index ...]

The copy is `$MUTATE_DIR/promql`; the crate itself is never changed. Exits 1 if a mutant is not caught.
"""
import subprocess, sys, re, os, shutil
CRATE=os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if not os.environ.get('MUTATE_DIR'): sys.exit(__doc__)
ROOT=os.path.join(os.path.abspath(os.environ['MUTATE_DIR']),'promql')
shutil.rmtree(ROOT,ignore_errors=True)
shutil.copytree(CRATE,ROOT,ignore=shutil.ignore_patterns('target','.git'))
env=dict(os.environ, CARGO_TARGET_DIR=ROOT+'/target')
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
 # What a plan refuses, and where a typing error is.
 ("a function that is not implemented refused only when it is evaluated", 'src/eval.rs',
  '            if !FUNCTIONS.contains(&c.func.name) {', '            if false && !FUNCTIONS.contains(&c.func.name) {'),
 ("a function that is implemented missing from the list", 'src/eval.rs', '"deriv", "double_exponential_smoothing"', '"double_exponential_smoothing"'),
 ("limitk refused only when it is evaluated", 'src/eval.rs',
  'if matches!(a.op.id(), token::T_LIMITK | token::T_LIMIT_RATIO) {\n                return lacks', 'if matches!(a.op.id(), token::T_LIMIT_RATIO) {\n                return lacks'),
 ("`or` in a range selector's matchers refused only when it is evaluated", 'src/eval.rs', 'Expr::MatrixSelector(ms) => matchers(&ms.vs.matchers),', 'Expr::MatrixSelector(_) => Ok(()),'),
 ("an aggregation's parameter not looked at", 'src/eval.rs', '                supported(p)?;', '                let _ = p;'),
 ("an operator's right side not looked at", 'src/eval.rs', '            supported(&b.rhs)\n', '            Ok(())\n'),
 ("fill() refused only when it is evaluated", 'src/eval.rs', 'm.fill_values.lhs.is_some() || m.fill_values.rhs.is_some()) {\n                return lacks', 'm.fill_values.lhs.is_some()) {\n                return lacks'),
 ("a range of exactly max_steps steps refused", 'src/lib.rs', 'n as u128 > opts.max_steps as u128', 'n as u128 >= opts.max_steps as u128'),
 ("columns count bytes", 'src/place.rs', 'head[line..].chars().count() + 1', 'head[line..].len() + 1'),
 ("the colon of a subquery taken for a metric's", 'src/place.rs', "            b':' if bracket =>", "            b':' if bracket && next == 0 =>"),
 ("of several calls the first one blamed", 'src/place.rs', '(Some((_, at, args)), None) =>', '(Some((_, at, args)), _) =>'),
 ("a keyword accepted as a function's name", 'src/place.rs', 'if self.is_p("(") && !is(KEYWORDS, w) && !is(FILLS, w) {', 'if self.is_p("(") {'),
 ("what is wrong inside `by (…)` not found", 'src/place.rs', '                _ => return Err(self.unexpected(PLACE, "label")),\n', '                _ => self.i += 1,\n'),
]
only = [int(x) for x in sys.argv[1:]]
SUITES = [('unit',['--lib']),('upstream',['--test','upstream']),('api',['--test','api']),('props',['--test','props'])]
# A suite that fails without a mutant would count every mutant as caught.
for t,args in SUITES:
    p=subprocess.run(['cargo','test',*args],cwd=ROOT,env=env,capture_output=True,text=True)
    if p.returncode: sys.exit(f'{t} fails without a mutant:\n{(p.stdout+p.stderr)[-3000:]}')
print('unmutated: every suite passes',flush=True)
left=[]
for idx,(name,f,old,new) in enumerate(MUTS):
    if only and idx not in only: continue
    path=os.path.join(ROOT,f)
    orig=open(path).read()
    assert orig.count(old)==1, (name, orig.count(old))
    open(path,'w').write(orig.replace(old,new))
    try:
        res=[]
        for t,args in SUITES:
            p=subprocess.run(['cargo','test',*args,'--','--nocapture'],cwd=ROOT,env=env,capture_output=True,text=True)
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
        if not any('FAIL' in r for r in res): left.append(idx)
    finally:
        open(path,'w').write(orig)
print(f'not caught: {left}')
sys.exit(1 if left else 0)
