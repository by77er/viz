// Asks Go's regexp what contracts/regex.ts has to answer: one JSON line for each case,
// {"p": expression, "ok": whether Go reads it, "t": [texts], "m": "1" or "0" for each text}.
//
//	go run main.go -seed 1 -n 1000
//
// Expressions are made from Go's grammar, each with texts that were made from it and then changed a
// little, so that most nearly match. A part of the expressions is broken on purpose. The first lines
// are the ones somebody chose (`chosen`).
package main

import (
	"bufio"
	"encoding/json"
	"flag"
	"fmt"
	"math/rand"
	"os"
	"regexp"
	"strings"
)

type line struct {
	P  string   `json:"p"`
	OK bool     `json:"ok"`
	T  []string `json:"t,omitempty"`
	M  string   `json:"m,omitempty"`
}

var rng *rand.Rand

func pick(s ...string) string { return s[rng.Intn(len(s))] }

// Characters with something special about them: folding, words, lines, more than one byte or UTF-16 unit.
var letters = []string{"a", "b", "c", "k", "s", "K", "S", "0", "7", "_", "-", ".", " ", "\n", "\t", "\v", "é", "É", "ß", "ẞ", "ſ", "\u212a", "σ", "ς", "Σ", "ı", "İ", "ж", "漢", "😀", "𐐀", "𐐨", "\ufffd", "\u0000", "\u007f", "\u0085", "\u00a0", "ǅ", "٣"}

func letter() string { return letters[rng.Intn(len(letters))] }

// node makes an expression and a way to make texts for it.
func node(depth int) (string, func() string) {
	kind := rng.Intn(16)
	if depth <= 0 {
		kind = rng.Intn(9)
	}
	switch kind {
	case 0, 1, 2:
		c := pick("a", "b", "c", "k", "s", "K", "0", "_", "-", " ", "é", "σ", "ж", "😀", "\n")
		return c, func() string { return c }
	case 3:
		e := pick(`\d`, `\w`, `\s`, `\D`, `\W`, `\S`, `\pL`, `\p{Lu}`, `\PL`, `\p{Greek}`, `\P{Greek}`, `\p{^Greek}`, `\p{Cyrillic}`, `\pN`, `\p{Han}`, `\pZ`, `.`)
		return e, letter
	case 4:
		e, c := escape()
		return e, func() string { return c }
	case 5, 6:
		return class(), letter
	case 7:
		return pick("^", "$", `\b`, `\B`, `\A`, `\z`), func() string { return "" }
	case 8:
		q := pick("", "a", "a.b", "k*", "(é")
		return `\Q` + q + `\E`, func() string { return q }
	case 9, 10, 11:
		a, as := node(depth - 1)
		b, bs := node(depth - 1)
		return a + b, func() string { return as() + bs() }
	case 12:
		a, as := node(depth - 1)
		b, bs := node(depth - 1)
		return a + "|" + b, func() string {
			if rng.Intn(2) == 0 {
				return as()
			}
			return bs()
		}
	case 13:
		a, as := node(depth - 1)
		return group() + a + ")", as
	default:
		a, as := node(depth - 1)
		if rng.Intn(5) > 0 {
			a = group() + a + ")"
		}
		op, lo, hi := repetition()
		return a + op, func() string {
			var b strings.Builder
			for n := lo + rng.Intn(hi-lo+2); n > 0; n-- {
				b.WriteString(as())
			}
			return b.String()
		}
	}
}

func repetition() (string, int, int) {
	lazy := pick("", "", "", "?")
	switch rng.Intn(7) {
	case 0, 1:
		return "*" + lazy, 0, 3
	case 2:
		return "+" + lazy, 1, 3
	case 3:
		return "?" + lazy, 0, 1
	case 4:
		n := rng.Intn(5)
		return fmt.Sprintf("{%d}%s", n, lazy), n, n
	case 5:
		n := rng.Intn(4)
		return fmt.Sprintf("{%d,}%s", n, lazy), n, n + 2
	default:
		n := rng.Intn(3)
		m := n + rng.Intn(4)
		return fmt.Sprintf("{%d,%d}%s", n, m, lazy), n, m
	}
}

func group() string {
	return pick("(", "(", "(?:", "(?:", "(?i:", "(?i)(", "(?P<n>", "(?<n1>", "(?m:", "(?-s:", "(?s-i:", "(?U:", "(?im:", "(?i-s:")
}

func escape() (string, string) {
	pairs := [][2]string{{`\.`, "."}, {`\*`, "*"}, {`\\`, `\`}, {`\n`, "\n"}, {`\t`, "\t"}, {`\v`, "\v"}, {`\a`, "\a"}, {`\x41`, "A"}, {`\x{1F600}`, "😀"}, {`\x{e9}`, "é"}, {`\101`, "A"}, {`\0`, "\x00"}, {`\07`, "\a"}, {`\-`, "-"}, {`\_`, "_"}, {`\/`, "/"}, {`\"`, `"`}, {`\{`, "{"}}
	p := pairs[rng.Intn(len(pairs))]
	return p[0], p[1]
}

func class() string {
	var b strings.Builder
	b.WriteString("[")
	if rng.Intn(3) == 0 {
		b.WriteString("^")
	}
	for n := 1 + rng.Intn(3); n > 0; n-- {
		switch rng.Intn(8) {
		case 0, 1:
			b.WriteString(pick("a-c", "A-Z", "0-9", "k-t", "é-ž", "α-ω", " -~", `\x00-\x{10FFFF}`, `\n-\r`, "а-я", "--a"))
		case 2:
			b.WriteString(pick(`\d`, `\w`, `\s`, `\S`, `\W`, `\pL`, `\PL`, `\p{Lu}`, `\p{^Lu}`, `\p{Greek}`))
		case 3:
			b.WriteString("[:" + pick("", "^") + pick("alnum", "alpha", "ascii", "blank", "cntrl", "digit", "graph", "lower", "print", "punct", "space", "upper", "word", "xdigit") + ":]")
		case 4:
			e, _ := escape()
			b.WriteString(e)
		default:
			b.WriteString(pick("a", "b", "k", "s", "K", ".", "$", "&&", "|", "_", "é", "ς", "😀", "^", "[", " "))
		}
	}
	return b.String() + pick("", "", "", "-") + "]"
}

// spoil changes a text or an expression in one place.
func spoil(s string, with []string) string {
	r := []rune(s)
	at := rng.Intn(len(r) + 1)
	switch {
	case at < len(r) && rng.Intn(3) == 0:
		return string(r[:at]) + string(r[at+1:])
	case at < len(r) && rng.Intn(2) == 0:
		return string(r[:at]) + with[rng.Intn(len(with))] + string(r[at+1:])
	}
	return string(r[:at]) + with[rng.Intn(len(with))] + string(r[at:])
}

var signs = []string{"(", ")", "[", "]", "{", "}", "*", "+", "?", "|", `\`, "^", "$", "-", ":", "(?", "(?i)", "(?=", "(?!", "(?<=", "(?P", `\1`, `\Q`, `\E`, `\x`, `\p`, `\8`, `\0`, `\u`, `\e`, "{2}", "{3,2}", "{1001}", "{,2}", "{2", "{01}", "[:", ":]", "a-", ",", "0"}

var chosen = strings.Split(strings.TrimSpace(list), "\n")

func ask(w *json.Encoder, p string, texts []string) {
	l := line{P: p}
	re, err := regexp.Compile("^(?s:" + p + ")$")
	// An expression is whole by itself: "a)(b" and "\Qa" are not, whatever stands around them.
	if _, alone := regexp.Compile(p); err == nil && alone == nil {
		l.OK = true
		for _, t := range texts {
			l.T = append(l.T, t)
			if re.MatchString(t) {
				l.M += "1"
			} else {
				l.M += "0"
			}
		}
	}
	if err := w.Encode(l); err != nil {
		panic(err)
	}
}

func main() {
	seed := flag.Int64("seed", 1, "")
	n := flag.Int("n", 1000, "expressions made, besides the chosen ones")
	flag.Parse()
	rng = rand.New(rand.NewSource(*seed))
	out := bufio.NewWriter(os.Stdout)
	defer out.Flush()
	w := json.NewEncoder(out)
	w.SetEscapeHTML(false)
	common := []string{"", "a", "A", "ab", "b", "aa", "a\n", "K", "k", "\u212a", "é", "Σ", "ς", "٣", "x", "xx", "-", "{", "a.b", "web-1", "\ufffd", "\v"}
	for _, p := range chosen {
		p = strings.ReplaceAll(p, "␤", "\n")
		ask(w, p, common)
	}
	for i := 0; i < *n; i++ {
		p, text := node(1 + rng.Intn(5))
		if len(p) > 1000 {
			continue
		}
		var texts []string
		for j := 0; j < 6; j++ {
			t := text()
			for k := j / 2; k > 0; k-- {
				t = spoil(t, letters)
			}
			if len(t) > 200 {
				t = ""
			}
			// A long text is matched in another way than a short one.
			if j > 3 && t != "" && rng.Intn(3) == 0 {
				t = strings.Repeat(t, 1+250/len([]rune(t)))
			}
			texts = append(texts, t)
		}
		if rng.Intn(4) == 0 {
			p = spoil(p, signs)
		}
		ask(w, p, texts)
	}
}

const list = `
(?)a
(?-)a
(?i-)a
(?ii)a
(?i-i)a
(?-i-s)a
(?i)*
a(?i)*
a*(?i)*
a**
a*?*
a*??
a{2}{3}
a{2}*
^*
^**
(?:^*)*
\b+
x{01}
x{1001}
x{2,1}
x{,5}
x{1,}
x{1
{
}
]
[]a]
[]
[^]a]
[a
[a-\d]
[\d-a]
[a-]
[-a]
[a-c-e]
[--a]
[z-a]
[[:alpha:]]
[[:word:]]
[[:^alpha:]]
[[:foo:]]
[[:alpha:]-z]
[\b]
[\Qa\E]
\Qa.b
\Qa\E*
\Qab\E*
\Q\E*
a\Q\E*
\E
a\E*
\pL
\p{Greek}
\p{greek}
\p{^Greek}
\P{^Greek}
\p{L}
\p{Letter}
\p{lu}
\p{Any}
\p{ASCII}
\p{Assigned}
\p{Cn}
\p{LC}
\p{Script=Greek}
\p{Old_Italic}
\p{OldItalic}
\p{old italic}
\p{Grek}
\p{}
\p
\pé
\1
\0
\01
\08
\12
\123
\777
\8
\x4
\x41
\x{41}
\x{110000}
\x{D800}
\x{}
\u0041
\e
\a\f\t\n\r\v
\A\z
\Z
\z*
\C
\G
\h
\_
\é
\/
\ 
\
(?P<a>x)(?P<a>y)
(?<a>x)
(?<1>x)
(?<>x)
(?<é>x)
(?P=a)
(?=a)
(?<=a)
(?#a)
(?>a)
(?i:a|b)
(?i
(?P<a
a)
(a
(|a)*
()*
(*)
a|*
|
(?:(?:a{10}){100})
(?:a{10}){101}
(?:a{0}){1000}
((a{100}){10}){2}
(?:a{2,}){501}
[a\]]
[\]-a]
[\x41-\x43]
[\pL-z]
[^\S\D]
a++
a?+
\bb
\B
(?U)a+
(?m)^a$
[\a]
[\A]
[\/]
[\é]
[\07]
[\p{Greek}]
[\P{L}]
[[a]
[a&&b]
[[:alpha:]
[[:alpha:
[[.a.]]
(?s
(?x)a
(?:
(?
(?P
(?P>a)
x{1,2,3}
x{1000}
x{1,1000}
x{99999999999}
x{2}?
x{2}??
\d{2}
\␤
a)(b
web-.*
(a+)+
api|web
.+
.*
(?i)k
(?i)\x{212a}
\s
(?i)ς
(?i)[k-t]+
(?i)\w
(?i)\W
(?i)[^k]
(?i)\p{Lu}
(?i)\P{Lu}
.{1000}a{1000}
(?:(?:a?){1000}b?)
\p{any}
\p{uppercase-letter}
\p{_L_}
\p{^^L}
\p{ L }
\p{ſm}
\p{digit}
\pl
(?U)
(?-U)a
(?i-U)a
(?s-)
(?^i:a)
(?i)(?-i)k
((?i)k)k
k|(?i)k|k
(?i:k|k)k
(?m)a$␤^b
(?m)$
a\b
\b
\Ba
(?:\b|a)+
(?:|a)+
(?:a|b*)*
[[:^word:]é]
[^[:^digit:]]
[\x{D800}]
[\x{D7FF}-\x{E000}]
x{0}
x{0}*
(?:x{0})*a
(?:x{0,1}){2,}
x{1,2}{1,2}
(?:(?:x{2}){25}){21}
\x{00000041}
\x{g}
\x{41
[a-\]]
[\n-\r]
[a-b-]
[+--]
[%--]
[^]
[^-]
[]-a]
[]]
\p{L
\P
[\p{L]
(?P<n>a)(?P<n>b)
(?P<n
(?<n-1>a)
(?<n
(?<!a)
(?!a)
(?>
(?&a)
(?1)
(?R)
\k<n>
\K
\N
\R
\X
\cA
\"
\-
\<
\>
\&
\u{41}
a{,}
a{}
a{1,,2}
a{ 1}
a{1}{
a{1}{,2}
*
+
?
{1}
(?:)*
(?:)+
()
(())
((((((((((a))))))))))
a\x00b
`
