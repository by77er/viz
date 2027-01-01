//! The label set of one log entry while it moves through a pipeline: stream labels,
//! structured metadata and labels extracted by parsers, plus the error labels.

use std::collections::HashMap;

pub const ERROR: &str = "__error__";
pub const ERROR_DETAILS: &str = "__error_details__";

pub const ERR_JSON: &str = "JSONParserErr";
pub const ERR_LOGFMT: &str = "LogfmtParserErr";
pub const ERR_LABEL_FILTER: &str = "LabelFilterErr";
pub const ERR_TEMPLATE: &str = "TemplateFormatErr";
pub const ERR_SAMPLE: &str = "SampleExtractionErr";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Cat {
    Stream,
    Meta,
    Parsed,
}

/// Up to this many labels a name is found by looking at each, which is quicker than an index.
const FEW: usize = 24;

#[derive(Debug, Clone, Default)]
pub struct LabelSet {
    /// In no particular order; each name once.
    items: Vec<(String, String, Cat)>,
    /// Where each name is in `items`, once there are more than [`FEW`]; empty until then.
    index: HashMap<String, usize>,
    /// A label filter that names `__error__` has met this entry's error.
    asked: bool,
}

impl LabelSet {
    pub fn new(stream: &[(String, String)], meta: &[(String, String)]) -> LabelSet {
        let mut out = LabelSet { items: Vec::with_capacity(stream.len() + meta.len() + 4), ..LabelSet::default() };
        for (k, v) in stream {
            out.push(k.clone(), v.clone(), Cat::Stream);
        }
        for (k, v) in meta {
            if !out.has(k) {
                out.push(k.clone(), v.clone(), Cat::Meta);
            }
        }
        out
    }

    fn at(&self, name: &str) -> Option<usize> {
        if self.index.is_empty() {
            self.items.iter().position(|(n, _, _)| n == name)
        } else {
            self.index.get(name).copied()
        }
    }

    /// Add a label whose name is not there yet.
    fn push(&mut self, name: String, value: String, cat: Cat) {
        if !self.index.is_empty() {
            self.index.insert(name.clone(), self.items.len());
        }
        self.items.push((name, value, cat));
        if self.index.is_empty() && self.items.len() > FEW {
            self.reindex();
        }
    }

    fn reindex(&mut self) {
        self.index.clear();
        if self.items.len() > FEW {
            self.index.extend(self.items.iter().enumerate().map(|(i, (n, _, _))| (n.clone(), i)));
        }
    }

    pub fn get(&self, name: &str) -> Option<&str> {
        self.at(name).map(|i| self.items[i].1.as_str())
    }

    pub fn has(&self, name: &str) -> bool {
        self.at(name).is_some()
    }

    pub fn set(&mut self, name: &str, value: String, cat: Cat) {
        match self.at(name) {
            Some(i) => self.items[i].1 = value,
            None => self.push(name.to_string(), value, cat),
        }
    }

    pub fn remove(&mut self, name: &str) {
        let Some(i) = self.at(name) else { return };
        self.items.swap_remove(i);
        if !self.index.is_empty() {
            self.index.remove(name);
            if let Some((n, _, _)) = self.items.get(i) {
                self.index.insert(n.clone(), i);
            }
        }
    }

    pub fn retain(&mut self, mut f: impl FnMut(&str, &str) -> bool) {
        self.items.retain(|(n, v, _)| f(n, v));
        self.reindex();
    }

    /// Add a label extracted by a parser: a name that is already a stream label or
    /// structured metadata gets the suffix `_extracted`; a name already extracted keeps its
    /// first value.
    pub fn add_parsed(&mut self, name: &str, value: &str) {
        let mut name = std::borrow::Cow::Borrowed(name);
        if let Some(i) = self.at(&name) {
            if self.items[i].2 == Cat::Parsed {
                return;
            }
            name = std::borrow::Cow::Owned(format!("{name}_extracted"));
            if self.has(&name) {
                return;
            }
        }
        self.push(name.into_owned(), value.to_string(), Cat::Parsed);
    }

    /// Set the error labels unless an error is already set (the first error wins).
    pub fn set_error(&mut self, err: &str, details: Option<&str>) {
        if self.has(ERROR) {
            return;
        }
        self.push(ERROR.to_string(), err.to_string(), Cat::Parsed);
        if let Some(d) = details.filter(|_| !self.has(ERROR_DETAILS)) {
            self.push(ERROR_DETAILS.to_string(), d.to_string(), Cat::Parsed);
        }
    }

    pub fn has_error(&self) -> bool {
        self.has(ERROR)
    }

    /// Note that a label filter on `__error__` meets the entry: if it has an error and passes, the
    /// query has said what to do with it.
    pub fn ask_error(&mut self) {
        self.asked |= self.has_error();
    }

    pub fn error_asked(&self) -> bool {
        self.asked
    }

    /// The labels as sorted pairs.
    pub fn sorted(&self) -> Vec<(String, String)> {
        self.sorted_where(|_| true)
    }

    /// The labels whose names `keep` admits, as sorted pairs.
    pub fn sorted_where(&self, keep: impl Fn(&str) -> bool) -> Vec<(String, String)> {
        let mut v: Vec<(String, String)> = self.items.iter().filter(|(n, _, _)| keep(n)).map(|(n, v, _)| (n.clone(), v.clone())).collect();
        v.sort();
        v
    }
}

/// Make an extracted key a valid label name: every character other than ASCII letters,
/// digits and `_` becomes `_` (colons too, as observed in Loki, although its documentation
/// allows them), and a leading digit gets a `_` prefix. Empty stays empty.
pub fn sanitize(key: &str) -> String {
    let mut out = String::with_capacity(key.len() + 1);
    for (i, c) in key.chars().enumerate() {
        if i == 0 && c.is_ascii_digit() {
            out.push('_');
        }
        if c.is_ascii_alphanumeric() || c == '_' {
            out.push(c);
        } else {
            out.push('_');
        }
    }
    out
}

/// `{a="1", b="2"}` with Go-quoted values, as Loki prints a label set in messages.
pub fn label_string(labels: &[(String, String)]) -> String {
    let parts: Vec<String> = labels.iter().map(|(k, v)| format!("{k}={}", crate::template::gofmt::go_quote(v))).collect();
    format!("{{{}}}", parts.join(", "))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A large set and a plain list of the same changes name the same labels.
    #[test]
    fn a_set_with_an_index_is_the_set_without_one() {
        let mut set = LabelSet::new(&[("s".into(), "1".into())], &[("m".into(), "2".into()), ("s".into(), "no".into())]);
        let mut want: Vec<(String, String)> = vec![("s".into(), "1".into()), ("m".into(), "2".into())];
        let mut x = 7u64;
        for i in 0..6_000 {
            x = x.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            let name = format!("n{}", (x >> 40) % if i % 1_500 < 700 { 90 } else { 9 });
            let at = want.iter().position(|(n, _)| *n == name);
            match (x >> 20) % 16 {
                0..=7 => {
                    set.add_parsed(&name, &i.to_string());
                    if at.is_none() {
                        want.push((name.clone(), i.to_string()));
                    }
                }
                8..=9 => {
                    set.set(&name, i.to_string(), Cat::Parsed);
                    match at {
                        Some(p) => want[p].1 = i.to_string(),
                        None => want.push((name.clone(), i.to_string())),
                    }
                }
                15 if i % 100 == 0 => {
                    set.retain(|n, _| n != "n1" && n != "n2");
                    want.retain(|(n, _)| n != "n1" && n != "n2");
                }
                _ => {
                    set.remove(&name);
                    want.retain(|(n, _)| *n != name);
                }
            }
            assert_eq!(set.get(&name), want.iter().find(|(n, _)| *n == name).map(|(_, v)| v.as_str()), "{i} {name}");
            if i % 50 == 0 {
                let mut w = want.clone();
                w.sort();
                assert_eq!(set.sorted(), w);
            }
        }
        set.add_parsed("s", "x");
        set.add_parsed("s", "y");
        assert_eq!((set.get("s"), set.get("s_extracted")), (Some("1"), Some("x")));
    }
}
