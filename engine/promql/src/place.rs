//! Where the text of a refused query stops being PromQL, and what was expected there.
//!
//! `promql-parser` answers most typing errors with "invalid promql query" and none with a place.
//! After it has refused a query, [`explain`] reads the text again, one token at a time, the way the
//! grammar does (Prometheus' `generated_parser.y`, which the parser's is made from), up to the first
//! token that no query could have there. Words and places are Prometheus' where a released
//! Prometheus was asked (`testdata/typing_errors.tsv`). It never decides whether a query is
//! accepted: a refused query that it finds nothing wrong with keeps the parser's message.

/// Nested expressions it follows; a deeper query keeps the parser's message.
const MAX_DEPTH: usize = 200;

/// `query`, which the parser refused with `message`: the byte offset of what is wrong and the
/// words for it. `None` when the place cannot be told.
pub(crate) fn explain(query: &str, message: &str) -> Option<(usize, String)> {
    let mut c = Checker { src: query, toks: lex(query), i: 0, depth: 0, calls: Vec::new() };
    let r = match c.toks.len() {
        1 => Err(Stop::At(0, "no expression found in input".into())),
        _ => c.expr("").and_then(|_| if c.peek() == Tok::End { Ok(()) } else { Err(c.unexpected("", "")) }),
    };
    match r {
        Err(Stop::At(at, what)) => Some((at, what)),
        Err(Stop::GiveUp) => None,
        // The text is well formed: it is refused for what it means.
        Ok(()) => Some((c.meant(message)?, message.to_string())),
    }
}

/// `line:column`, both from 1; the column counts characters.
pub(crate) fn line_col(src: &str, at: usize) -> (usize, usize) {
    let head = &src[..at.min(src.len())];
    let line = head.rfind('\n').map_or(0, |i| i + 1);
    (head.matches('\n').count() + 1, head[line..].chars().count() + 1)
}

#[derive(Clone, Debug, PartialEq)]
enum Tok<'a> {
    /// An identifier or a keyword, as written.
    Word(&'a str),
    /// A name with a colon in it: a metric's, never a function's or a label's.
    Metric(&'a str),
    Number(&'a str),
    Duration(&'a str),
    /// With its quotes.
    Str(&'a str),
    /// Punctuation and operators.
    P(&'static str),
    /// Text that is no token, and why.
    Bad(String),
    End,
}

const OPERATORS: &[&str] = &["+", "-", "*", "/", "%", "^", "==", "!=", ">", "<", ">=", "<="];
const WORD_OPERATORS: &[&str] = &["and", "or", "unless", "atan2"];
const MATCH_OPERATORS: &[&str] = &["=", "!=", "=~", "!~"];
const AGGREGATIONS: &[&str] =
    &["avg", "bottomk", "count", "count_values", "group", "limitk", "limit_ratio", "max", "min", "quantile", "stddev", "stdvar", "sum", "topk"];
const FILLS: &[&str] = &["fill", "fill_left", "fill_right"];
/// Keywords that cannot name a metric.
const RESERVED: &[&str] = &["bool", "on", "ignoring", "group_left", "group_right", "atan2"];
/// Keywords that can, and cannot name a function.
const KEYWORDS: &[&str] = &["and", "or", "unless", "by", "without", "offset"];
/// The longer before the shorter.
const PUNCTUATION: &[&str] =
    &["==", "!=", ">=", "<=", "=~", "!~", "+", "-", "*", "/", "%", "^", ">", "<", "=", "(", ")", "{", "}", "[", "]", ",", "@"];

fn is(list: &[&str], w: &str) -> bool {
    list.iter().any(|k| k.eq_ignore_ascii_case(w))
}

/// The tokens of `src` and where each starts, `End` last. Braces and brackets have words of their
/// own, as in Prometheus' lexer: in `{}` every word is a label's name, in `[]` a colon stands alone.
fn lex(src: &str) -> Vec<(Tok<'_>, usize)> {
    let b = src.as_bytes();
    let word = |c: u8| c.is_ascii_alphanumeric() || c == b'_';
    let mut out = Vec::new();
    let (mut brace, mut bracket) = (false, false);
    let mut i = 0;
    while i < b.len() {
        let at = i;
        let c = b[i];
        i += 1;
        let next = b.get(i).copied().unwrap_or(0);
        let tok = match c {
            _ if c.is_ascii_whitespace() => continue,
            b'#' => {
                while i < b.len() && b[i] != b'\n' && b[i] != b'\r' {
                    i += 1;
                }
                continue;
            }
            b'"' | b'\'' | b'`' => {
                let mut closed = false;
                let mut escape = None;
                while i < b.len() && !closed {
                    match b[i] {
                        b'\\' if c != b'`' => {
                            i += 1;
                            if escape.is_none() && b.get(i).is_some_and(|x| *x != c && !b"abfnrtv\\01234567xuU".contains(x)) {
                                escape = src[i..].chars().next();
                            }
                        }
                        q => closed = q == c,
                    }
                    i += 1;
                }
                match (closed, escape) {
                    (false, _) => {
                        i = b.len();
                        Tok::Bad(if c == b'`' { "unterminated raw string" } else { "unterminated quoted string" }.into())
                    }
                    (true, Some(e)) => Tok::Bad(format!("unknown escape sequence '\\{e}' (write '\\\\{e}', or put the string in backquotes)")),
                    _ => Tok::Str(&src[at..i]),
                }
            }
            _ if !brace && (c.is_ascii_digit() || (c == b'.' && next.is_ascii_digit())) => {
                let hex = c == b'0' && matches!(next, b'x' | b'X');
                while i < b.len() && (word(b[i]) || b[i] == b'.' || (matches!(b[i], b'+' | b'-') && !hex && matches!(b[i - 1], b'e' | b'E'))) {
                    i += 1;
                }
                match &src[at..i] {
                    t if number(t) => Tok::Number(t),
                    t if duration(t) => Tok::Duration(t),
                    t => Tok::Bad(format!("bad number or duration syntax: \"{t}\"")),
                }
            }
            b':' if bracket => Tok::P(":"),
            _ if c.is_ascii_alphabetic() || c == b'_' || (c == b':' && !brace) => {
                while i < b.len() && (word(b[i]) || (b[i] == b':' && !brace && !bracket)) {
                    i += 1;
                }
                match &src[at..i] {
                    w if w.contains(':') => Tok::Metric(w),
                    w if !brace && (w.eq_ignore_ascii_case("inf") || w.eq_ignore_ascii_case("nan")) => Tok::Number(w),
                    w => Tok::Word(w),
                }
            }
            // `{job=="shop"}` is `=` and another `=`, which is the one too many.
            _ => match PUNCTUATION.iter().find(|p| src[at..].starts_with(**p) && !(brace && **p == "==")) {
                Some(p) => {
                    i = at + p.len();
                    match *p {
                        "{" => brace = true,
                        "}" => brace = false,
                        "[" => bracket = true,
                        "]" => bracket = false,
                        _ => {}
                    }
                    Tok::P(p)
                }
                None => {
                    let c = src[at..].chars().next().unwrap_or(' ');
                    i = at + c.len_utf8();
                    Tok::Bad(format!("unexpected character{}: {c:?}", if brace { " inside braces" } else { "" }))
                }
            },
        };
        out.push((tok, at));
    }
    out.push((Tok::End, src.len()));
    out
}

fn number(t: &str) -> bool {
    let t = t.replace('_', "").to_ascii_lowercase();
    match t.strip_prefix("0x") {
        Some(hex) => !hex.is_empty() && hex.bytes().all(|c| c.is_ascii_hexdigit()),
        None => t.bytes().all(|c| c.is_ascii_digit() || matches!(c, b'.' | b'e' | b'+' | b'-')) && t.parse::<f64>().is_ok(),
    }
}

/// `1h30m`: each unit once, the larger first.
fn duration(t: &str) -> bool {
    let mut rest = t;
    let mut units = ["y", "w", "d", "h", "m", "s", "ms"].iter();
    while !rest.is_empty() {
        let (n, tail) = rest.split_at(rest.bytes().take_while(u8::is_ascii_digit).count());
        let (unit, after) = tail.split_at(tail.bytes().take_while(u8::is_ascii_alphabetic).count());
        if n.is_empty() || !units.any(|u| *u == unit) {
            return false;
        }
        rest = after;
    }
    true
}

enum Stop {
    At(usize, String),
    /// Too deep to follow.
    GiveUp,
}

type Step = Result<(), Stop>;

struct Checker<'a> {
    src: &'a str,
    toks: Vec<(Tok<'a>, usize)>,
    i: usize,
    depth: usize,
    /// Every call of a function: its name, where that is, and where each argument starts.
    calls: Vec<(&'a str, usize, Vec<usize>)>,
}

impl<'a> Checker<'a> {
    fn at(&self, i: usize) -> &(Tok<'a>, usize) {
        &self.toks[i.min(self.toks.len() - 1)]
    }

    fn peek(&self) -> Tok<'a> {
        self.at(self.i).0.clone()
    }

    fn is_p(&self, p: &str) -> bool {
        matches!(self.at(self.i).0, Tok::P(x) if x == p)
    }

    fn is_word(&self, list: &[&str]) -> bool {
        matches!(self.at(self.i).0, Tok::Word(w) if is(list, w))
    }

    /// The current token does not fit: what it is, in what, and what would fit.
    fn unexpected(&self, place: &str, expected: &str) -> Stop {
        let (t, at) = self.at(self.i);
        let what = match t {
            Tok::Bad(why) => return Stop::At(*at, why.clone()),
            Tok::P(")") if self.open().is_none() => return Stop::At(*at, "unexpected right parenthesis ')'".into()),
            Tok::End => match self.open() {
                Some(("{", _)) => return Stop::At(*at, "unexpected end of input inside braces".into()),
                Some((p, from)) => {
                    let (line, col) = line_col(self.src, from);
                    let name = if p == "[" { "bracket" } else { "parenthesis" };
                    return Stop::At(*at, format!("unclosed left {name} (opened at {line}:{col})"));
                }
                None => "end of input".to_string(),
            },
            Tok::Word(w) if is(WORD_OPERATORS, w) => format!("<op:{}>", w.to_ascii_lowercase()),
            Tok::Word(w) if is(AGGREGATIONS, w) => format!("<aggr:{}>", w.to_ascii_lowercase()),
            Tok::Word(w) if is(RESERVED, w) || is(KEYWORDS, w) => format!("<{}>", w.to_ascii_lowercase()),
            Tok::Word(w) => format!("identifier \"{w}\""),
            Tok::Metric(w) => format!("metric identifier \"{w}\""),
            Tok::Number(w) => format!("number \"{w}\""),
            Tok::Duration(w) => format!("duration \"{w}\""),
            Tok::Str(w) => format!("string {w}"),
            Tok::P(p) if OPERATORS.contains(p) => format!("<op:{p}>"),
            Tok::P(p) => format!("\"{p}\""),
        };
        let part = |lead: &str, x: &str| if x.is_empty() { String::new() } else { format!("{lead}{x}") };
        Stop::At(*at, format!("unexpected {what}{}{}", part(" in ", place), part(", expected ", expected)))
    }

    /// The innermost bracket that is open before the current token, and where it is.
    fn open(&self) -> Option<(&'static str, usize)> {
        let mut open = Vec::new();
        for (t, at) in &self.toks[..self.i.min(self.toks.len())] {
            match t {
                Tok::P(p) if matches!(*p, "(" | "[" | "{") => open.push((*p, *at)),
                Tok::P(p) if matches!(*p, ")" | "]" | "}") => {
                    open.pop();
                }
                _ => {}
            }
        }
        open.pop()
    }

    fn punct(&mut self, p: &str, place: &str, expected: &str) -> Step {
        if !self.is_p(p) {
            return Err(self.unexpected(place, expected));
        }
        self.i += 1;
        Ok(())
    }

    fn sign(&mut self) -> bool {
        let is = self.is_p("+") || self.is_p("-");
        self.i += usize::from(is);
        is
    }

    /// An expression inside `place`, up to a token that cannot continue it.
    fn expr(&mut self, place: &str) -> Step {
        self.depth += 1;
        if self.depth > MAX_DEPTH {
            return Err(Stop::GiveUp);
        }
        loop {
            while self.sign() {}
            self.operand(place)?;
            self.postfix()?;
            match self.peek() {
                Tok::P(p) if OPERATORS.contains(&p) => {}
                Tok::Word(w) if is(WORD_OPERATORS, w) => {}
                _ => break,
            }
            self.i += 1;
            self.modifiers()?;
        }
        self.depth -= 1;
        Ok(())
    }

    fn operand(&mut self, place: &str) -> Step {
        let next = self.at(self.i + 1).0.clone();
        match self.peek() {
            Tok::Number(_) | Tok::Duration(_) | Tok::Str(_) => self.i += 1,
            Tok::P("(") => {
                self.i += 1;
                self.expr("")?;
                self.punct(")", "", "\")\"")?;
            }
            Tok::P("{") => self.matchers()?,
            Tok::Word(w) if is(AGGREGATIONS, w) && next == Tok::P("(") => {
                self.i += 1;
                self.args("aggregation")?;
                if self.is_word(&["by", "without"]) {
                    self.i += 1;
                    self.labels()?;
                }
            }
            Tok::Word(w) if is(AGGREGATIONS, w) && matches!(next, Tok::Word(k) if is(&["by", "without"], k)) => {
                self.i += 2;
                self.labels()?;
                if !self.is_p("(") {
                    return Err(self.unexpected("aggregation", "\"(\""));
                }
                self.args("aggregation")?;
            }
            Tok::Word(w) if !is(RESERVED, w) => {
                let at = self.at(self.i).1;
                self.i += 1;
                if self.is_p("(") && !is(KEYWORDS, w) && !is(FILLS, w) {
                    let args = self.args("function call")?;
                    self.calls.push((w, at, args));
                } else if self.is_p("{") {
                    self.matchers()?;
                }
            }
            Tok::Metric(_) => {
                self.i += 1;
                if self.is_p("{") {
                    self.matchers()?;
                }
            }
            _ => return Err(self.unexpected(place, "")),
        }
        Ok(())
    }

    /// `(a, b, c)`, at the parenthesis; where each argument starts.
    fn args(&mut self, place: &str) -> Result<Vec<usize>, Stop> {
        self.i += 1;
        let mut starts = Vec::new();
        if self.is_p(")") {
            self.i += 1;
            return Ok(starts);
        }
        loop {
            starts.push(self.at(self.i).1);
            self.expr(place)?;
            if self.is_p(")") {
                self.i += 1;
                return Ok(starts);
            }
            self.punct(",", place, "\",\" or \")\"")?;
        }
    }

    /// Range selectors, subqueries, `offset` and `@`.
    fn postfix(&mut self) -> Step {
        loop {
            if self.is_p("[") {
                self.i += 1;
                self.span("subquery or range selector")?;
                if self.is_p(":") {
                    self.i += 1;
                    if !self.is_p("]") {
                        self.span("subquery selector")?;
                    }
                    self.punct("]", "subquery selector", "\"]\"")?;
                } else {
                    self.punct("]", "subquery or range selector", "\":\" or \"]\"")?;
                }
            } else if self.is_word(&["offset"]) {
                self.i += 1;
                self.sign();
                self.span("offset")?;
            } else if self.is_p("@") {
                self.i += 1;
                if self.is_word(&["start", "end"]) {
                    self.i += 1;
                    self.punct("(", "@", "\"(\"")?;
                    self.punct(")", "@", "\")\"")?;
                    continue;
                }
                self.sign();
                match self.peek() {
                    Tok::Number(_) | Tok::Duration(_) => self.i += 1,
                    _ => return Err(self.unexpected("@", "timestamp, start() or end()")),
                }
            } else {
                return Ok(());
            }
        }
    }

    /// A duration, or a number of seconds.
    fn span(&mut self, place: &str) -> Step {
        match self.peek() {
            Tok::Duration(_) | Tok::Number(_) => self.i += 1,
            _ => return Err(self.unexpected(place, "number or duration")),
        }
        Ok(())
    }

    /// What may stand between a binary operator and its right side.
    fn modifiers(&mut self) -> Step {
        if self.is_word(&["bool"]) {
            self.i += 1;
        }
        if self.is_word(&["on", "ignoring"]) {
            self.i += 1;
            self.labels()?;
            if self.is_word(&["group_left", "group_right"]) {
                self.i += 1;
                if self.is_p("(") {
                    self.labels()?;
                }
            }
        }
        while self.is_word(FILLS) && self.at(self.i + 1).0 == Tok::P("(") {
            self.i += 2;
            self.sign();
            if !matches!(self.peek(), Tok::Number(_)) {
                return Err(self.unexpected("fill", "number"));
            }
            self.i += 1;
            self.punct(")", "fill", "\")\"")?;
        }
        Ok(())
    }

    /// `(a, b)`: the labels of `by`, `without`, `on`, `ignoring`, `group_left`, `group_right`.
    fn labels(&mut self) -> Step {
        const PLACE: &str = "grouping opts";
        self.punct("(", PLACE, "\"(\"")?;
        while !self.is_p(")") {
            match self.peek() {
                Tok::Word(_) | Tok::Str(_) => self.i += 1,
                _ => return Err(self.unexpected(PLACE, "label")),
            }
            if !self.is_p(")") {
                self.punct(",", PLACE, "\",\" or \")\"")?;
            }
        }
        self.i += 1;
        Ok(())
    }

    /// `{job="shop", code=~"5.."}`, at the brace.
    fn matchers(&mut self) -> Step {
        const PLACE: &str = "label matching";
        self.i += 1;
        while !self.is_p("}") {
            let name = self.peek();
            if !matches!(name, Tok::Word(_) | Tok::Str(_)) {
                return Err(self.unexpected(PLACE, "identifier or \"}\""));
            }
            self.i += 1;
            match self.peek() {
                Tok::P(p) if MATCH_OPERATORS.contains(&p) => {
                    self.i += 1;
                    if !matches!(self.peek(), Tok::Str(_)) {
                        return Err(self.unexpected(PLACE, "string"));
                    }
                    self.i += 1;
                }
                // `{"metric.name"}`: a name in quotes alone.
                _ if matches!(name, Tok::Str(_)) => {}
                _ => return Err(self.unexpected(PLACE, "label matching operator")),
            }
            if self.is_word(&["or"]) {
                self.i += 1;
            } else if !self.is_p("}") {
                self.punct(",", PLACE, "\",\" or \"}\"")?;
            }
        }
        self.i += 1;
        Ok(())
    }

    /// The place of what the parser refuses in a well-formed query, where its message names it.
    fn meant(&self, message: &str) -> Option<usize> {
        let quoted = |lead: &str| message.split_once(lead).and_then(|(_, r)| r.split('\'').next());
        if let Some(name) = quoted("unknown function with name '") {
            return self.calls.iter().find(|c| c.0 == name).map(|c| c.1);
        }
        // Only of a function that is called once: of several calls the message does not say which.
        if let Some(name) = quoted("call to function '") {
            let mut of = self.calls.iter().filter(|c| c.0 == name);
            return match (of.next(), of.next()) {
                (Some((_, at, args)), None) => Some(if args.len() == 1 { args[0] } else { *at }),
                _ => None,
            };
        }
        let regex = message.strip_prefix("illegal regex for ")?;
        self.toks.windows(2).find(|w| matches!(w[0].0, Tok::P("=~" | "!~")) && matches!(w[1].0, Tok::Str(s) if &s[1..s.len() - 1] == regex)).map(|w| w[1].1)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `testdata/typing_errors.tsv`: queries that a released Prometheus refuses, each with the
    /// place it gave and, where this crate's is another one, that too.
    #[test]
    fn places_are_the_ones_prometheus_gives() {
        let (mut n, mut wrong) = (0, Vec::new());
        for line in include_str!("../testdata/typing_errors.tsv").lines().filter(|l| !l.starts_with('#') && !l.is_empty()) {
            let f: Vec<&str> = line.split('\t').collect();
            let query = f[2].replace("\\n", "\n");
            let got = crate::parse(&query).map_or_else(|e| e.to_string(), |_| "answered".into());
            let place = got.split_once(": parse error: ").map_or("none", |(p, _)| p);
            if place != if f[1].is_empty() { f[0] } else { f[1] } {
                wrong.push(format!("{query:?}: Prometheus {}, here {got}", f[0]));
            }
            n += 1;
        }
        assert!(wrong.is_empty(), "{} of {n}:\n{}", wrong.len(), wrong.join("\n"));
        assert!(n >= 80, "{n} queries");
    }

    /// The queries of the upstream corpus that the parser accepts.
    fn corpus() -> Vec<String> {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("testdata/upstream");
        let mut out = Vec::new();
        for f in std::fs::read_dir(dir).unwrap() {
            for line in std::fs::read_to_string(f.unwrap().path()).unwrap().lines() {
                // `eval instant at 5m <query>`, `eval range from 0 to 1h step 1m <query>`.
                let words = if line.starts_with("eval") && line.contains(" range from ") { 8 } else { 4 };
                let query = line.splitn(words + 1, ' ').nth(words).unwrap_or("");
                if line.starts_with("eval") && !query.is_empty() && promql_parser::parser::parse(query).is_ok() {
                    out.push(query.to_string());
                }
            }
        }
        assert!(out.len() > 800, "{} queries", out.len());
        out
    }

    /// So that a place is never one in the part of a query that is right.
    #[test]
    fn what_the_parser_accepts_is_well_formed_here() {
        let wrong: Vec<_> = corpus().into_iter().filter_map(|q| explain(&q, "").map(|w| (q, w))).collect();
        assert!(wrong.is_empty(), "{wrong:#?}");
    }

    /// One token left out, or written twice, anywhere: whatever the parser then refuses without
    /// saying why has a place.
    #[test]
    fn a_slip_anywhere_has_a_place() {
        let mut queries = corpus();
        queries.sort();
        queries.dedup();
        let (mut refused, mut without) = (0, Vec::new());
        for q in queries {
            let toks = lex(&q);
            for w in toks.windows(2) {
                let (from, to) = (w[0].1, w[1].1);
                for slip in [format!("{}{}", &q[..from], &q[to..]), format!("{}{}", &q[..to], &q[from..])] {
                    if promql_parser::parser::parse(&slip).is_err_and(|e| e == "invalid promql query") {
                        refused += 1;
                        if explain(&slip, "").is_none() {
                            without.push(slip);
                        }
                    }
                }
            }
        }
        assert!(without.is_empty(), "{} of {refused}:\n{}", without.len(), without[..without.len().min(40)].join("\n"));
        assert!(refused > 1000, "{refused}");
    }

    /// In Prometheus' words, which say when the character stands inside braces.
    #[test]
    fn a_character_that_belongs_nowhere_is_named_with_where_it_stands() {
        let message = |q: &str| crate::parse(q).unwrap_err().to_string();
        assert_eq!(message("{job:x!=\"\"}"), "1:5: parse error: unexpected character inside braces: ':'");
        assert_eq!(message("up $ 3"), "1:4: parse error: unexpected character: '$'");
        assert_eq!(message("up{job=\"a\"} $ 3"), "1:13: parse error: unexpected character: '$'");
    }

    #[test]
    fn a_label_list_holds_labels() {
        for (query, place) in [("sum by (5) (up)", "1:9"), ("sum(up) without (job, 5)", "1:23"), ("up + on (5) up", "1:10")] {
            let e = crate::parse(query).unwrap_err().to_string();
            assert!(e.starts_with(&format!("{place}: parse error: unexpected ")) && e.contains("expected label"), "{query}: {e}");
        }
    }

    /// The parser's message names the function, not which of its calls is wrong: no place is
    /// better than the place of one that may be right.
    #[test]
    fn of_several_calls_none_is_blamed() {
        let message = |q: &str| crate::parse(q).unwrap_err().to_string();
        assert!(message("abs(up) + rate(up)").starts_with("1:16: parse error: expected type matrix in call to function 'rate'"));
        for query in ["rate(up[5m]) + rate(up)", "rate(up) + rate(up[5m])"] {
            assert!(message(query).starts_with("parse error: expected type matrix in call to function 'rate'"), "{query}: {}", message(query));
        }
    }

    #[test]
    fn a_place_is_a_line_and_a_character() {
        assert_eq!(line_col("ab\n\ncd", 5), (3, 2));
        assert_eq!(line_col("{a=\"\u{fc}n\u{ef}\"} x", 12), (1, 11));
        assert_eq!(line_col("ab", 9), (1, 3));
    }
}
