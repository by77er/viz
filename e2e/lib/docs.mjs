// What docs.e2e.mjs needs to hold the served documentation against the deployment that serves it.
//
// Everything read through `get` has the deployment's address replaced by HERE, so that no failure
// prints it (e2e/README.md). `shell` is the exception, because it runs what is printed: it gets the
// text as served and hands back an output with the address replaced.
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eventually, http, ok, onCleanup, redact, target } from './viz.mjs'

export const HERE = 'https://viz.example'
const neutral = (s) => redact(s).replaceAll(target().url, HERE).replaceAll(target().hostname, new URL(HERE).hostname)
const real = (s) => s.replaceAll(HERE, target().url)

/** One request, with the address neutral in `text`, `json` and `header(name)`. */
export async function ask(method, path, { accept, ...more } = {}) {
  const res = await http(method, path, { ...more, headers: { ...(accept ? { Accept: accept } : {}), ...more.headers } })
  const text = neutral(res.text)
  return { ...res, text, json: res.json && JSON.parse(text), type: (res.headers.get('content-type') ?? '').split(';')[0], header: (name) => neutral(res.headers.get(name) ?? '') }
}
export const get = (path, more) => ask('GET', path, more)

const once = new Map()
/** A served file, asked for once in a run. */
export const file = (path) => once.get(path) ?? once.set(path, get(path).then((r) => ok(r, 200))).get(path)
/** The addresses of every page of the documentation, from the sitemap. */
export const pages = async () => [...(await file('/sitemap.xml')).text.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => new URL(m[1]).pathname)
export const markdown = async (page) => (await file(`${page}.md`)).text
export const html = async (page) => (await file(page)).text

/**
 * Makes a key that every service takes at once, and deletes it at the end: `{ id, key, name, scopes }`.
 *
 * A key whose answer says `"kv": "pending"` is refused by ingest and query on and off for a minute
 * (CTL-F3), and a test that used it would fail for that alone. Such a key is deleted and made again;
 * for about 40 s once, on 2026-12-24, every new key was one.
 */
export async function newKey(scopes, { name, ...more }) {
  const by = { key: target().owner }
  const made = async () => {
    const { key, secret, kv } = ok(await http('POST', '/api/v1/control/keys', { ...by, json: { name, scopes, ...more } }), 201).json
    const remove = async () => ok(await http('DELETE', `/api/v1/control/keys/${key.id}`, { ...by, query: { confirmName: name } }), 200, 404)
    if (kv !== 'published') {
      await remove()
      return null
    }
    onCleanup(`key ${name}`, remove)
    return { id: key.id, key: secret, name, scopes }
  }
  return (await eventually(`a new key that is published at once (${name})`, made, { within: 150_000, every: 3_000 })).value
}

// ───────────────────────── reading a page ─────────────────────────

const unescape = (s) => s.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"').replaceAll('&#39;', "'").replaceAll('&amp;', '&')
const FENCE = /^(`{3,})([^\n]*)\n([\s\S]*?)\n\1$/gm

/** The code blocks of a page: `{ lang, title, code, checked }`, in order. */
export const samples = (md) =>
  [...md.matchAll(FENCE)].map(([, , info, code]) => ({ lang: info.split(' ')[0], title: /title=(\S+)/.exec(info)?.[1].replaceAll('_', ' ') ?? '', code, checked: /check=curl/.test(info) }))

/** The rows of the tables between the heading `{#id}` and the next heading, header rows left out. */
export function table(md, id) {
  const from = md.indexOf(`{#${id}}`)
  if (from < 0) throw new Error(`the page has no section #${id}`)
  const lines = md.slice(from).split(/\n#{1,4} /)[0].split('\n')
  return lines.filter((l, i) => l.startsWith('|') && !/^\|[-|]+\|$/.test(l) && !/^\|[-|]+\|$/.test(lines[i + 1] ?? '')).map((l) => l.slice(1, -1).split(/(?<!\\)\|/).map((c) => c.trim()))
}
/** The texts in backticks. */
export const codes = (cell) => [...cell.matchAll(/`([^`]+)`/g)].map((m) => m[1])
const UNIT = { KiB: 1024, MiB: 1024 ** 2, s: 1_000, min: 60_000, h: 3_600_000, days: 86_400_000 }
/** `8 MiB`, `1 h`, `200,000` as a number: bytes, milliseconds or a count. */
export const amount = (cell) => {
  const m = /^([\d,]+)(?: (\w+))?$/.exec(cell)
  if (!m || (m[2] && !UNIT[m[2]])) throw new Error(`not an amount: ${cell}`)
  return Number(m[1].replaceAll(',', '')) * (UNIT[m[2]] ?? 1)
}

/** Every address a page links to, without the ones inside code. */
export const linksOf = {
  html: (h) => [...h.matchAll(/\s(?:href|src)="([^"]*)"/g)].map((m) => unescape(m[1])),
  md: (t) => [...t.replace(FENCE, '').matchAll(/(?<!`)\[[^\]]*\]\(([^)\s]+)\)/g)].map((m) => m[1]),
}
export const idsOf = (h) => [...h.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1])

const squeeze = (s) => s.replace(/\s+/g, '')
/** What a page says, without its markup and without spaces, so that the two forms can be compared. */
export const words = {
  html: (h) =>
    squeeze(
      unescape(
        /<main[^>]*>([\s\S]*?)<\/main>/
          .exec(h)[1]
          .replace(/<a [^>]*>This page as Markdown<\/a>/, '')
          .replace(/(<\/summary><figure[^>]*>)<figcaption[\s\S]*?<\/figcaption>/g, '$1') // a folded block's language
          .replace(/<button[\s\S]*?<\/button>/g, '')
          .replace(/<[^>]+>/g, ''),
      ),
    ),
  md: (t) => {
    const prose = (s) => {
      const kept = []
      const text = s
        .replace(/(`+)( ?)([\s\S]*?)\2\1/g, (_, a, b, c) => `\0${kept.push(c) - 1}\0`)
        .replace(/^(?:> |- |\d+\. )/gm, '')
        .replace(/^#{1,4} (.*?)( \{#[^}]+\})?$/gm, '$1')
        .replace(/^\|(?:---\|)+$/gm, '')
        .replace(/(?<!\\)\|/g, ' ')
        .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/\*\*([^*]+)\*\*/g, '$1')
        .replace(/\\([|*_`])/g, '$1')
      return text.replace(/\0(\d+)\0/g, (_, n) => kept[n])
    }
    let out = ''
    let from = 0
    for (const m of t.matchAll(FENCE)) {
      out += prose(t.slice(from, m.index)) + (/(?:title|fold)=(\S+)/.exec(m[2])?.[1].replaceAll('_', ' ') ?? '') + m[3]
      from = m.index + m[0].length
    }
    return squeeze(out + prose(t.slice(from)))
  },
}
/** Where two texts part, or null. */
export function firstDifference(a, b) {
  if (a === b) return null
  let i = 0
  while (a[i] === b[i]) i++
  return `after "${a.slice(Math.max(0, i - 40), i)}": "${a.slice(i, i + 40)}" and "${b.slice(i, i + 40)}"`
}

// ───────────────────────── running what is printed ─────────────────────────

// `curl` as a function that gives the Authorization header to the real curl in a file: the sample
// runs as it stands, and no key is on a command line another user of the machine can list. It also
// says each answer's status on stderr.
const PRELUDE = `
for f in "$VIZ_DOCS_DIR"/var.*; do [ -e "$f" ] && printf -v "\${f##*/var.}" %s "$(<"$f")"; done
curl() {
  local a=() h; h=$(mktemp "$VIZ_DOCS_DIR/header.XXXXXX")
  while [ $# -gt 0 ]; do
    case "$1 \${2-}" in
      '-H Authorization:'* | '--header Authorization:'*) printf '%s\\n' "$2" >> "$h"; shift 2 ;;
      *) a+=("$1"); shift ;;
    esac
  done
  [ -s "$h" ] && a+=(-H "@$h")
  command curl -w '%{stderr}\nstatus %{http_code}\n' "\${a[@]}"
}
`
const run = (script, { dir, stdin = '' }) =>
  new Promise((resolve, reject) => {
    const child = spawn('bash', script, { env: { ...process.env, VIZ_DOCS_DIR: dir }, stdio: ['pipe', 'pipe', 'pipe'], timeout: 60_000 })
    const out = { stdout: '', stderr: '' }
    for (const s of ['stdout', 'stderr']) child[s].setEncoding('utf8').on('data', (d) => (out[s] += d))
    child.on('error', reject)
    child.on('close', (code) => resolve({ code, stdout: neutral(out.stdout), stderr: neutral(out.stderr), statuses: [...out.stderr.matchAll(/^status (\d+)$/gm)].map((m) => Number(m[1])) }))
    child.stdin.end(stdin)
  })
/** Gives `fn` a directory only this user can read, and removes it. */
async function withDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'viz-docs-'))
  try {
    return await fn(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** Runs a printed shell sample in bash with the variables it names. Resolves to `{ code, stdout, stderr, statuses }`. */
export const shell = (code, vars = {}) =>
  withDir((dir) => {
    for (const [name, value] of Object.entries(vars)) writeFileSync(join(dir, `var.${name}`), value, { mode: 0o600 })
    writeFileSync(join(dir, 'sample.sh'), PRELUDE + real(code) + '\n', { mode: 0o600 })
    return run([join(dir, 'sample.sh')], { dir })
  })
/** Types lines into a bash that reads its commands from them, as a terminal without bracketed paste does. */
export const typed = (lines) => withDir((dir) => run([], { dir, stdin: lines.join('\n') + '\n' }))
/** The JSON a sample printed. */
export const printed = (r) => {
  try {
    return JSON.parse(r.stdout)
  } catch {
    throw new Error(`the sample did not print JSON (exit ${r.code}): ${r.stdout.slice(0, 300)} ${r.stderr.slice(0, 300)}`)
  }
}
