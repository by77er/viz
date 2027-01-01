#!/usr/bin/env python3
"""Test-strength check: apply one semantic change at a time to a COPY of this crate in a
scratch directory (never in place: others commit and snapshot the tree), run the suites,
and report which suite caught each mutant.

Usage: python3 -I tools/mutate.py <scratch-dir> [--only N,M,...]
       python3 -I tools/mutate.py --check   runs nothing: every mutant's text still occurs exactly once
The scratch directory receives a copy of the crate, a copy of the shared regex crate
(engine/goregex, a path dependency, so `../goregex` resolves to the copy) and its own
CARGO_TARGET_DIR; all are removed at the end. The original sources are never written.
Mutants of the regex crate are also run against its own tests (suite `goregex`).
The suites must first pass without a mutant: one that fails anyway, or cannot be built, says
nothing about any of them. When one does not, the script exits with 2.
"""
import os, shutil, subprocess, sys

CRATE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

MUTANTS = [
    ("missing attribute satisfies !=", "src/value.rs",
     "    if a.is_nil() || b.is_nil() {\n        return false;\n    }",
     "    if a.is_nil() || b.is_nil() {\n        return op == BinOp::Neq;\n    }"),
    ("regex not anchored", "src/parser.rs", "viz_goregex::Wrap::Anchored", "viz_goregex::Wrap::DotNl"),
    ("unconnected spans take part in structural operators", "src/eval.rs",
     "let r: Vec<usize> = r.iter().copied().filter(|&i| connected[i]).collect();",
     "let r: Vec<usize> = r.iter().copied().filter(|&i| connected[i] || true).collect();"),
    ("child relation reversed", "src/eval.rs",
     "SpansetOp::Child | SpansetOp::NotChild | SpansetOp::UnionChild => parents[b] == Some(a),",
     "SpansetOp::Child | SpansetOp::NotChild | SpansetOp::UnionChild => parents[a] == Some(b),"),
    ("structural operators bind looser than && and ||", "src/parser.rs",
     "Tok::Desc => (3, Some(Ok(SpansetOp::Descendant))),",
     "Tok::Desc => (1, Some(Ok(SpansetOp::Descendant))),"),
    ("&& binds tighter than || inside filters", "src/parser.rs",
     "            let (rhs, hr) = self.field_cmp()?;",
     "            let (rhs, hr) = if op == BinOp::Or { self.field_and_only()? } else { self.field_cmp()? };"),
    ("metrics bucket by floor instead of ceil", "src/metrics.rs",
     "let k = ts.div_ceil(self.step_nano) - self.base() - 1;",
     "let k = (ts / self.step_nano).saturating_sub(self.base());"),
    ("span starting exactly at start is counted", "src/metrics.rs",
     "if ts <= self.start_unix_nano || ts > self.end_unix_nano || self.step_nano == 0 {",
     "if ts < self.start_unix_nano || ts > self.end_unix_nano || self.step_nano == 0 {"),
    ("quantile interpolates from half the bucket bound", "src/metrics.rs",
     "let lower = prev.unwrap_or(upper - 1.0);", "let lower = upper - 1.0 + 0.0 * prev.unwrap_or(0.0);"),
    ("rate does not divide by the step", "src/metrics.rs",
     "x as f64 / step_s } else", "x as f64 } else"),
    ("nil group values kept as labels", "src/metrics.rs",
     ".filter(|(_, v)| !matches!(v, Val::Nil | Val::Arr(_)))", ".filter(|(_, v)| !matches!(v, Val::Arr(_)))"),
    ("aggregate over no values passes !=", "src/eval.rs",
     "if !v.is_nil() && compare(&v, *op, &lit) {", "if (v.is_nil() && *op == BinOp::Neq) || compare(&v, *op, &lit) {"),
    ("spansets left in evaluation order", "src/lib.rs",
     "    spansets.sort_by(|a: &SpansetResult, b: &SpansetResult| {",
     "    spansets.sort_by(|a: &SpansetResult, b: &SpansetResult| { if true { return std::cmp::Ordering::Equal; }"),
    ("negated structural operator prunes traces without left-hand matches", "src/plan.rs",
     "                | SpansetOp::NotSibling => tb,", "                | SpansetOp::NotSibling => Pred::and(ta, tb),"),
    ("trace id printed with leading zeros", "src/lib.rs",
     "trace_id: hex_trimmed(&t.trace_id),", "trace_id: hex(&t.trace_id),"),
    ("unscoped attribute looks at the resource first", "src/eval.rs",
     "Scope::None => attr(&span.attrs, name).or_else(|| attr(&span.resource, name)),",
     "Scope::None => attr(&span.resource, name).or_else(|| attr(&span.attrs, name)),"),
    # Nesting and regex limits (tests/limits.rs).
    ("tree height not bounded (chains build trees of any height)", "src/parser.rs",
     "        if h > MAX_DEPTH {", "        if h > usize::MAX - 1 {"),
    ("tree height bound off by one", "src/parser.rs",
     "        if h > MAX_DEPTH {", "        if h > MAX_DEPTH + 1 {"),
    ("parser recursion not bounded", "src/parser.rs",
     "        if self.depth > MAX_DEPTH {", "        if self.depth > usize::MAX - 1 {"),
    ("unary minus before a spanset or number recurses uncounted", "src/parser.rs",
     "                self.enter()?;\n                let (n, hn) = self.atom()?;\n                self.leave();",
     "                let (n, hn) = self.atom()?;"),
    ("field parentheses count one level, not two", "src/parser.rs",
     "            self.enter()?;\n            let (e, h) = self.field_or()?;\n            self.leave();",
     "            let (e, h) = self.field_or()?;"),
    ("regex nesting at the regex crate's default (250)", "src/parser.rs",
     "nest: REGEX_NEST_LIMIT + 2 }", "nest: 250 }"),
    ("regex size at the regex crate's default (10 MiB)", "src/parser.rs",
     "size: REGEX_SIZE_LIMIT,", "size: 10 << 20,"),
    ("regexes per query not counted", "src/parser.rs",
     "        if self.regexes > MAX_REGEXES {", "        if self.regexes > usize::MAX - 1 {"),
    # The nesting bound (100, D40) and Go's regex dialect (tests/regex_dialect.rs).
    ("nesting limit loosened back to 200", "src/parser.rs",
     "pub const MAX_DEPTH: usize = 100;", "pub const MAX_DEPTH: usize = 200;"),
    ("Unicode classes back on: the pattern is compiled untranslated, as before", "src/parser.rs",
     "viz_goregex::compile(text, viz_goregex::Wrap::Anchored, false, &limits).map_err(",
     'regex::RegexBuilder::new(&format!("^(?s:{text})$")).nest_limit(limits.nest).size_limit(limits.size)'
     '.dfa_size_limit(limits.dfa_size).build().map_err(|e| viz_goregex::Error::Invalid(e.to_string())).map_err('),
    ("Unicode classes back on: \\d \\w \\s passed to Rust as written", "../goregex/src/lib.rs",
     'let text = if e.is_ascii_lowercase() { format!("[{body}]") } else { format!("[^{body}]") };',
     'let text = format!("\\\\{e}"); let _ = body;'),
    ("Unicode word boundary", "../goregex/src/lib.rs", "'b' => \"(?-u:\\\\b)\",", "'b' => \"\\\\b\","),
    ("Go's bound on nested counted repetitions dropped", "../goregex/src/lib.rs",
     "if (min >= 2 || m >= 2) && u64::from(m) * u64::from(a.product) > u64::from(MAX_REPEAT) {",
     "if false && u64::from(m) * u64::from(a.product) > u64::from(MAX_REPEAT) {"),
    ("a `{` that starts no repetition is an error, not a literal", "../goregex/src/lib.rs",
     "self.literal('{' as u32);", "return Err(invalid(\"`{` starts no repetition\"));"),
    ("an unmatched `)` passed through (wrapping then rebalances it)", "../goregex/src/lib.rs",
     'return Err(invalid(format!("unexpected ): `{}`", self.src)));',
     "self.out.push(')'); self.i += 1; return Ok(());"),
    # Mutant 31 is equivalent: the unclosed-`(` check refuses every pattern in which an unmatched
    # `)` could be rebalanced by the wrapper. Both checks off is the real regression.
    ("parentheses not balanced at all (unmatched `)` passed, unclosed `(` allowed)", "../goregex/src/lib.rs",
     ['return Err(invalid(format!("unexpected ): `{}`", self.src)));',
      'if self.frames.len() > 1 {\n            return Err(invalid(format!("missing closing ): `{}`", self.src)));'],
     ["self.out.push(')'); self.i += 1; return Ok(());",
      'if false {\n            return Err(invalid(format!("missing closing ): `{}`", self.src)));']),
    # Group names (Go accepts `[A-Za-z0-9_]+`, a leading digit and a repeat included).
    ("a group name that starts with a digit is refused", "../goregex/src/lib.rs",
     "if k >= self.cs.len() || name.is_empty() || !name.chars()",
     "if k >= self.cs.len() || name.is_empty() || name.starts_with(|c: char| c.is_ascii_digit()) || !name.chars()"),
    ("group names may hold any Unicode letter or digit", "../goregex/src/lib.rs",
     "!name.chars().all(|c| c == '_' || c.is_ascii_alphanumeric())", "!name.chars().all(|c| c == '_' || c.is_alphanumeric())"),
    ("names kept: a name the regex crate cannot hold goes to it (its refusal, not Unsupported)", "../goregex/src/lib.rs",
     "        self.names_held()?;\n", ""),
    ("names kept: a repeated name goes to the regex crate", "../goregex/src/lib.rs",
     "} else if self.kept.contains(&name) {", "} else if false {"),
    ("matchers keep names (compile_anchored refuses a name Go accepts)", "../goregex/src/lib.rs",
     "Ok(compile(p, Wrap::Anchored, false, &Limits::default())?)", "Ok(compile(p, Wrap::Anchored, true, &Limits::default())?)"),
    ("`(?<=` and `(?<!` read as Perl syntax, not as a named group (Go's wording)", "../goregex/src/lib.rs",
     "Some('<') if i + 3 < self.cs.len() => self.named(i + 3),",
     "Some('<') if i + 3 < self.cs.len() && !matches!(self.cs.get(i + 3), Some('=' | '!')) => self.named(i + 3),"),
    # Re-wrapping an atom (`a*(?i)*`): the `(?:` is recorded in an offset-ordered list and written once.
    ("recorded re-wraps never written", "../goregex/src/lib.rs",
     "        if self.opens.len() == 1 {\n            return self.out;", "        if true {\n            return self.out;"),
    ("a group's re-wrap linked after the last record, not before the records made inside it", "../goregex/src/lib.rs",
     "next: self.opens[a.after].next });\n                self.opens[a.after].next = id;",
     "next: self.opens[self.last_open].next });\n                self.opens[self.last_open].next = id;"),
    ("a second re-wrap of the same atom not counted", "../goregex/src/lib.rs",
     "                self.opens[a.open].n += 1;\n", ""),
    ("each re-wrap inserted at the atom's start again (moves the atom's text: quadratic)", "../goregex/src/lib.rs",
     "            if a.open == NONE {\n                let id = self.opens.len();\n"
     "                self.opens.push(Open { at: a.start, n: 1, next: self.opens[a.after].next });\n"
     "                self.opens[a.after].next = id;\n                if self.last_open == a.after {\n"
     "                    self.last_open = id;\n                }\n                a.open = id;\n            } else {\n"
     "                self.opens[a.open].n += 1;\n            }\n",
     '            self.out.insert_str(a.start, "(?:");\n'),
    ("names kept: a leading digit is Unsupported at once, before Go's refusal of a later error", "../goregex/src/lib.rs",
     "            if self.unholdable.is_none() {\n                if name.starts_with",
     "            if name.starts_with(|c: char| c.is_ascii_digit()) {\n                return Err(Error::Unsupported(String::new()));\n"
     "            }\n            if self.unholdable.is_none() {\n                if name.starts_with"),
    # The instant answer, nil and root spans (tests/api.rs).
    ("an instant answer written as samples", "src/json.rs", "        if req.instant {", "        if false && req.instant {"),
    ("an instant series without a number written", "src/json.rs",
     "!req.instant || s.values.first().is_some_and(|v| !v.is_nan())", "!req.instant || !s.values.is_empty()"),
    ("`= nil` of what is never missing accepted", "src/parser.rs",
     "                        if *op == BinOp::Eq {\n                            // Every span", "                        if false {\n                            // Every span"),
    ("`!= nil` of what is never missing refused", "src/parser.rs",
     "                        if *op == BinOp::Eq {\n                            // Every span", "                        if true {\n                            // Every span"),
    ("the root names of a trace without its root are nil", "src/eval.rs",
     "Intrinsic::TraceRootName => Val::Str(Cow::Borrowed(trace.summary.root.as_ref().map_or(\"\", |(_, n)| n))),",
     "Intrinsic::TraceRootName => trace.summary.root.as_ref().map_or(Val::Nil, |(_, n)| Val::Str(Cow::Borrowed(n))),"),
    ("nestedSetParent compared with 0 as if every other span were 0", "src/ast.rs",
     "BinOp::Lte | BinOp::Gt | BinOp::Eq | BinOp::Neq => v < 0.0,", "BinOp::Lte | BinOp::Gt | BinOp::Eq | BinOp::Neq => v <= 0.0,"),
    ("nestedSetParent with its sides exchanged compares as written", "src/ast.rs",
     "(FieldExpr::Static(v), b) if is(b) => (op.flipped(), v),", "(FieldExpr::Static(v), b) if is(b) => (*op, v),"),
    ("every span a root", "src/eval.rs", "if span.parent_span_id.is_none() { -1 } else { 0 }", "-1"),
    ("nestedSetParent of a span that is no root shown", "src/lib.rs", "|| v == Val::Int(-1);", "|| true;"),
]

SUITES = [
    ("api", ["cargo", "test", "-j", "2", "--test", "api"]),
    ("regex_dialect", ["cargo", "test", "-j", "2", "--test", "regex_dialect"]),
    ("conformance", ["cargo", "test", "-j", "2", "--test", "conformance"]),
    ("props", ["cargo", "test", "-j", "2", "--test", "props", "--", "--test-threads", "2"]),
    ("limits", ["cargo", "test", "-j", "2", "--test", "limits", "--", "--test-threads", "2"]),
]

# Helper used by the "&& binds tighter" mutant: a second precedence level for `&&`.
AND_HELPER = '''
    fn field_and_only(&mut self) -> Hp<FieldExpr> {
        let (mut lhs, mut h) = self.field_cmp()?;
        while matches!(self.peek(), Tok::AndAnd) {
            self.next();
            let (rhs, hr) = self.field_cmp()?;
            h = h.max(hr) + 1;
            lhs = FieldExpr::Binary(BinOp::And, Box::new(lhs), Box::new(rhs));
        }
        Ok((lhs, h))
    }

    fn field_cmp(&mut self) -> Hp<FieldExpr> {'''


def pairs(old, new):
    """A mutant is one replacement, or a list of them applied together."""
    return list(zip(old, new)) if isinstance(old, list) else [(old, new)]


def check():
    """`--check`: every mutant still applies to the source. Reads only (deploy/test/mutants-check.test.mjs runs it)."""
    stale = 0
    for number, (name, path, old, new) in enumerate(MUTANTS, 1):
        text = open(os.path.join(CRATE, path)).read()
        for o, n in pairs(old, new):
            if text.count(o) != 1 or o == n:
                stale += 1
                print(f"STALE  {number}. {name}: its text occurs {text.count(o)} times in {path}")
                break
            text = text.replace(o, n)
    print(f"{len(MUTANTS) - stale} of {len(MUTANTS)} mutants apply")
    sys.exit(1 if stale else 0)


def main():
    if "--check" in sys.argv:
        check()
    scratch = os.path.abspath(sys.argv[1])
    only = [int(x) for x in sys.argv[sys.argv.index("--only") + 1].split(",")] if "--only" in sys.argv else None
    copy = os.path.join(scratch, "traceql-mutants")
    goregex = os.path.join(scratch, "goregex")
    for d in (copy, goregex):
        if os.path.exists(d):
            shutil.rmtree(d)
    shutil.copytree(CRATE, copy, ignore=shutil.ignore_patterns("target", ".work", "godiff", "__pycache__"))
    shutil.copytree(os.path.join(os.path.dirname(CRATE), "goregex"), goregex, ignore=shutil.ignore_patterns("target", "__pycache__"))
    env = dict(os.environ, CARGO_TARGET_DIR=os.path.join(scratch, "target-mutants"), PROPTEST_CASES="48")
    goregex_env = dict(env, CARGO_TARGET_DIR=os.path.join(scratch, "target-mutants-goregex"))
    chosen = [(number, m) for number, m in enumerate(MUTANTS, 1) if not only or number in only]
    goregex_suite = ("goregex", ["cargo", "test", "-j", "2"], goregex, goregex_env)
    first = [(s, c, copy, env) for s, c in SUITES]
    if any(m[1].startswith("../goregex/") for _, m in chosen):
        first.append(goregex_suite)
    for suite, cmd, cwd, e in first:
        r = subprocess.run(cmd, cwd=cwd, env=e, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        if r.returncode != 0:
            lines = [l for l in r.stdout.splitlines() if l.rstrip().endswith("FAILED") or "panicked" in l or "rror" in l]
            print(f"the unmutated tests fail ({suite}):\n" + "\n".join(lines[:8]), file=sys.stderr)
            for d in (copy, goregex, env["CARGO_TARGET_DIR"], goregex_env["CARGO_TARGET_DIR"]):
                shutil.rmtree(d, ignore_errors=True)
            sys.exit(2)
    results = []
    for number, (name, path, old, new) in chosen:
        f = os.path.join(copy, path)
        original = open(f).read()
        mutated = original
        for o, n in pairs(old, new):
            assert mutated.count(o) == 1, f"{name}: pattern not found exactly once in {path}"
            mutated = mutated.replace(o, n)
        if "field_and_only" in new:
            mutated = mutated.replace("\n    fn field_cmp(&mut self) -> Hp<FieldExpr> {", AND_HELPER, 1)
        open(f, "w").write(mutated)
        caught = []
        suites = [(s, c, copy, env) for s, c in SUITES]
        if path.startswith("../goregex/"):
            suites.append(goregex_suite)
        for suite, cmd, cwd, e in suites:
            r = subprocess.run(cmd, cwd=cwd, env=e, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
            if r.returncode != 0:
                failing = [l.split()[1] for l in r.stdout.splitlines() if l.startswith("test ") and l.rstrip().endswith("FAILED")]
                if not failing and "overflowed its stack" in r.stdout:
                    failing = ["aborted: stack overflow"]
                caught.append(f"{suite} ({', '.join(failing) or 'build failed'})")
        open(f, "w").write(original)
        results.append((name, caught))
        print(f"{number}. {name}: {'; '.join(caught) or 'NOT CAUGHT'}", flush=True)
    # The copies are restored after every mutant; confirm they are green, then remove them.
    clean = all(subprocess.run(cmd, cwd=copy, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0 for _, cmd in SUITES)
    clean = clean and subprocess.run(["cargo", "test", "-j", "2"], cwd=goregex, env=goregex_env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0
    print(f"restored copies green: {clean}")
    for d in (copy, goregex, env["CARGO_TARGET_DIR"], goregex_env["CARGO_TARGET_DIR"]):
        shutil.rmtree(d, ignore_errors=True)
    survivors = [n for n, c in results if not c]
    print(f"{len(results) - len(survivors)} of {len(results)} mutants caught; survivors: {survivors}")


if __name__ == "__main__":
    main()
