// A small Markdown renderer for the docs, written here (no dependency): the subset the pages use, rendered straight into the
// design system's classes (design-system/project/README.md; Docs in project/components). It is deterministic, escapes every
// character of text, and refuses what it does not know rather than passing it through, so a page cannot carry markup by accident.
//
// Blocks: front matter (--- key: value ---), ATX headings (## and ###; one # is the page title and is refused in the body),
// paragraphs, "- " and "1. " lists (one level of nesting, by two spaces), GFM pipe tables, fenced code (``` or ````, with an
// info string: the language, then key=value words), "> " notes, and a heading id written as "{#id}" at the end of its line.
// Inline: `code`, [text](href), **strong**. There is no emphasis: the design system sets no italics.

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
export const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ESC[c])

/** A heading's id: lower case, words joined by "-", nothing else. */
export const slug = (text) =>
  text
    .toLowerCase()
    .replace(/`/g, '')
    .replace(/[^a-z0-9_ -]+/g, ' ')
    .trim()
    .replace(/[\s_]+/g, '-')
    .replace(/-+/g, '-')

/** Front matter: `---\nkey: value\n---\n`. Returns { meta, body }. */
export function frontMatter(text) {
  const m = /^---\n([\s\S]*?)\n---\n/.exec(text)
  if (!m) return { meta: {}, body: text }
  const meta = {}
  for (const line of m[1].split('\n')) {
    const kv = /^([a-z][a-z0-9_]*):\s*(.*)$/.exec(line)
    if (!kv) throw new Error(`front matter: cannot read ${JSON.stringify(line)}`)
    meta[kv[1]] = kv[2]
  }
  return { meta, body: text.slice(m[0].length) }
}

/** Inline Markdown to HTML. `link(href)` may rewrite an href (the twin of a page keeps them as written). */
export function inline(text, opts = {}) {
  let out = ''
  let i = 0
  while (i < text.length) {
    const c = text[i]
    if (c === '`') {
      let n = 1
      while (text[i + n] === '`') n++
      const fence = '`'.repeat(n)
      const end = text.indexOf(fence, i + n)
      if (end < 0) throw new Error(`unclosed code span in ${JSON.stringify(text.slice(i, i + 40))}`)
      let code = text.slice(i + n, end)
      if (code.startsWith(' ') && code.endsWith(' ') && code.trim() !== '') code = code.slice(1, -1)
      out += `<code>${codeSpan(code)}</code>`
      i = end + n
      continue
    }
    if (c === '*' && text[i + 1] === '*') {
      const end = text.indexOf('**', i + 2)
      if (end < 0) throw new Error(`unclosed ** in ${JSON.stringify(text.slice(i, i + 40))}`)
      out += `<strong>${inline(text.slice(i + 2, end), opts)}</strong>`
      i = end + 2
      continue
    }
    // Emphasis with one asterisk has no rendering here: the page would show the asterisks. (A `*` by itself is a character like any other.)
    if (c === '*' && /^\*[^\s*](?:[^*]*[^\s*])?\*(?!\*)/.test(text.slice(i))) throw new Error(`*…* is not rendered: write the words plain, in quotation marks or in ** **: ${JSON.stringify(text.slice(i, i + 40))}`)
    if (c === '[') {
      const m = /^\[((?:[^\]\\`]|`[^`]*`|\\.)+)\]\(([^)\s]+)\)/.exec(text.slice(i))
      if (m) {
        const href = opts.link ? opts.link(m[2]) : m[2]
        if (!/^(https?:\/\/|\/|#|mailto:)/.test(href)) throw new Error(`a link must be absolute, a path or a fragment: ${href}`)
        out += `<a class="vz-link" href="${escapeHtml(href)}">${inline(m[1], opts)}</a>`
        i += m[0].length
        continue
      }
    }
    if (c === '\\' && /[\\`*[\]()#|<>_-]/.test(text[i + 1] ?? '')) {
      out += escapeHtml(text[i + 1])
      i += 2
      continue
    }
    out += escapeHtml(c)
    i++
  }
  return out
}

/**
 * A code span's text, escaped. A long one (a URL, a path, a JSON fragment) may break after / ? & , and nowhere else, so it breaks
 * at its joints and never in the middle of a word (design review of D98, R8), nor inside an origin (no break after a dot: review
 * 2, N9; none after the two slashes of https://, without which the gateway would not find the origin and put in its own). A date
 * (2025-06-18) is kept on one line, so it never breaks at its hyphens; the copied text is unchanged.
 */
function codeSpan(code) {
  const html = escapeHtml(code)
  const joints = code.length < 20 ? html : html.replace(/((?<!:\/?)\/|[?,]|&amp;)(?=[^\s])/g, '$1<wbr>')
  return joints.replace(/\b\d{4}-\d{2}-\d{2}\b/g, '<span class="vz-docs-nowrap">$&</span>')
}

/** The plain text of inline Markdown (for ids, titles and the contents list). */
export const plain = (text) => text.replace(/\*\*/g, '').replace(/`/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\\(.)/g, '$1')

function splitRow(line) {
  let s = line.trim()
  if (s.startsWith('|')) s = s.slice(1)
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1)
  const cells = []
  let cur = ''
  let code = false
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]
    if (ch === '\\' && s[i + 1] === '|') {
      cur += '|'
      i++
      continue
    }
    if (ch === '`') code = !code
    if (ch === '|' && !code) {
      cells.push(cur.trim())
      cur = ''
      continue
    }
    cur += ch
  }
  cells.push(cur.trim())
  return cells
}

/**
 * Parse Markdown into blocks: { type: 'h2'|'h3'|'p'|'ul'|'ol'|'table'|'code'|'note', ... }.
 * Headings carry `id` (from "{#id}" or the slug of their text) and `text` (inline Markdown).
 */
export function parse(md) {
  const lines = md.replace(/\r\n/g, '\n').split('\n')
  const blocks = []
  let i = 0
  const isBlank = (l) => l.trim() === ''
  const startsBlock = (l) => /^(#{1,6} |```|````|> |- |\d+\. |\|)/.test(l) || /^<!--/.test(l)
  while (i < lines.length) {
    const line = lines[i]
    if (isBlank(line)) {
      i++
      continue
    }
    if (/^<!--[\s\S]*-->\s*$/.test(line)) {
      i++
      continue
    }
    const fence = /^(`{3,})(.*)$/.exec(line)
    if (fence) {
      const [lang = '', ...rest] = fence[2].trim().split(/\s+/)
      const attrs = {}
      for (const w of rest) {
        const kv = /^([a-z][a-z0-9-]*)=(.*)$/.exec(w)
        if (!kv) throw new Error(`code fence: cannot read ${JSON.stringify(w)} in ${JSON.stringify(line)}`)
        attrs[kv[1]] = kv[2]
      }
      const body = []
      i++
      while (i < lines.length && lines[i] !== fence[1]) body.push(lines[i++])
      if (i >= lines.length) throw new Error(`unclosed code fence: ${line}`)
      i++
      blocks.push({ type: 'code', lang, attrs, text: body.join('\n') })
      continue
    }
    const h = /^(#{1,6}) (.*?)(?:\s+\{#([a-z0-9_-]+)\})?\s*$/.exec(line)
    if (h) {
      const level = h[1].length
      if (level === 1) throw new Error(`a page has one title, in its front matter; "# " in the body: ${line}`)
      if (level > 3) throw new Error(`headings go to ### only: ${line}`)
      blocks.push({ type: `h${level}`, text: h[2], id: h[3] ?? slug(plain(h[2])) })
      i++
      continue
    }
    if (line.startsWith('|')) {
      const rows = []
      while (i < lines.length && lines[i].startsWith('|')) rows.push(lines[i++])
      if (rows.length < 2 || !/^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(rows[1])) throw new Error(`a table needs a header and a separator row: ${rows[0]}`)
      const head = splitRow(rows[0])
      const align = splitRow(rows[1]).map((c) => (c.endsWith(':') ? 'right' : 'left'))
      const body = rows.slice(2).map(splitRow)
      for (const r of body) if (r.length !== head.length) throw new Error(`a table row has ${r.length} cells, the header ${head.length}: ${r.join(' | ')}`)
      blocks.push({ type: 'table', head, align, rows: body })
      continue
    }
    if (line.startsWith('> ')) {
      const body = []
      while (i < lines.length && lines[i].startsWith('> ')) body.push(lines[i++].slice(2))
      blocks.push({ type: 'note', text: body.join(' ') })
      continue
    }
    const li = /^(- |(\d+)\. )(.*)$/.exec(line)
    if (li) {
      const ordered = li[2] !== undefined
      const items = []
      while (i < lines.length) {
        const m = /^(- |(\d+)\. )(.*)$/.exec(lines[i])
        if (m && (m[2] !== undefined) === ordered) {
          // The page numbers a list from 1, so a list that says otherwise is none: "401. The key …" would lose its status.
          if (ordered && Number(m[2]) !== items.length + 1) throw new Error(`a numbered list counts 1, 2, 3: ${lines[i].slice(0, 60)}`)
          items.push({ text: m[3], children: [] })
          i++
          continue
        }
        const sub = /^ {2,4}(- )(.*)$/.exec(lines[i])
        if (sub && items.length) {
          items[items.length - 1].children.push(sub[2])
          i++
          continue
        }
        const cont = /^ {2,4}(\S.*)$/.exec(lines[i])
        if (cont && items.length && !items[items.length - 1].children.length) {
          items[items.length - 1].text += ` ${cont[1]}`
          i++
          continue
        }
        break
      }
      blocks.push({ type: ordered ? 'ol' : 'ul', items })
      continue
    }
    const para = []
    while (i < lines.length && !isBlank(lines[i]) && !(para.length && startsBlock(lines[i]))) para.push(lines[i++].trim())
    blocks.push({ type: 'p', text: para.join(' ') })
  }
  return blocks
}

/**
 * One code block as the Docs component draws it: a head with what it is (and, with the script, Copy), then the code. The code is
 * a named region that takes focus, so it can be scrolled with keys (the script drops both where nothing overflows).
 * `fold=Show_the_…` puts the block in a closed disclosure whose summary says that, as an action: a long schema a person rarely
 * needs (the Markdown keeps it open).
 */
export function codeBlock(b) {
  const label = escapeHtml(b.attrs.title ? b.attrs.title.replace(/_/g, ' ') : LANGS[b.lang] ?? (b.lang || 'Text'))
  const figure = `<figure class="vz-docs-code"><figcaption class="vz-docs-code-head"><span class="vz-label">${label}</span><button type="button" class="vz-button" data-size="sm" data-copy hidden>Copy</button></figcaption><pre tabindex="0" role="region" aria-label="${label} code"><code>${escapeHtml(b.text)}</code></pre></figure>`
  if (b.attrs.fold === undefined) return figure
  if (!/^[A-Z]/.test(b.attrs.fold)) throw new Error(`code fence: fold=<what the summary says, as an action>, not fold=${b.attrs.fold}`)
  return `<details class="vz-details vz-docs-fold"><summary>${escapeHtml(b.attrs.fold.replace(/_/g, ' '))}</summary>${figure}</details>`
}

const LANGS = { sh: 'Shell', json: 'JSON', yaml: 'YAML', text: 'Text', http: 'HTTP', promql: 'PromQL', traceql: 'TraceQL', logql: 'LogQL', alloy: 'Alloy', toml: 'TOML', js: 'JavaScript', ts: 'TypeScript' }

function list(b, opts) {
  const tag = b.type
  return `<${tag} class="vz-docs-list">${b.items.map((it) => `<li>${inline(it.text, opts)}${it.children.length ? `<ul class="vz-docs-list">${it.children.map((c) => `<li>${inline(c, opts)}</li>`).join('')}</ul>` : ''}</li>`).join('')}</${tag}>`
}

/** The first cell of a row that explains a code: the code and nothing else. */
const CODE_CELL = /^`([a-z][a-z0-9_-]*)`$/
/** The id of the row that explains a code, in a table whose first column is headed "Code" (`/docs/errors-and-limits#code-not-found`). */
export const codeId = (code) => `code-${code}`

/** A cell that is a bare number: digits, with thousands commas or a decimal point. */
const NUMBER = /^-?(\d{1,3}(,\d{3})+|\d+)(\.\d+)?$/

/**
 * A reference table as the system's Table in its fold form (design review of D98, R1): below breakpoint-narrow of its own width
 * each row is its first cell on a line, then the other cells under it, each after its column's name, so no column is ever behind a
 * sideways scroll. A cell that is a bare number is set as one (vz-num), and a column of them is aligned right (R7); so is a column
 * whose separator says so (`---:`). In a table of codes each row has an id (`codeId`), so that an error can lead to it; of a
 * code that two tables of a page have, the first one's row. `ids`: the page's ids so far.
 */
function table(b, opts, ids) {
  const numeric = b.head.map((_, k) => b.rows.length > 0 && b.rows.every((r) => NUMBER.test(r[k])))
  const right = (k) => b.align[k] === 'right' || numeric[k]
  const th = b.head.map((c, k) => `<th scope="col" class="vz-label${right(k) ? ' vz-right' : ''}">${inline(c, opts)}</th>`).join('')
  const labels = b.head.map((c) => escapeHtml(plain(c)))
  const td = (c, k) => {
    const cls = [NUMBER.test(c) ? 'vz-num' : '', right(k) ? 'vz-right' : ''].filter(Boolean).join(' ')
    return `<td${k === 0 ? ' data-key' : ` data-label="${labels[k]}"`}${cls ? ` class="${cls}"` : ''}>${inline(c, opts)}</td>`
  }
  const rowId = (r) => {
    const id = plain(b.head[0]) === 'Code' && CODE_CELL.test(r[0]) ? codeId(CODE_CELL.exec(r[0])[1]) : undefined
    if (id === undefined || ids.has(id)) return ''
    ids.add(id)
    return ` id="${id}"`
  }
  const rows = b.rows.map((r) => `<tr${rowId(r)}>${r.map(td).join('')}</tr>`).join('')
  return `<div class="vz-table-wrap"><table class="vz-table vz-docs-table" data-fold><thead><tr>${th}</tr></thead><tbody>${rows}</tbody></table></div>`
}

function block(b, opts, ids) {
  switch (b.type) {
    case 'p':
      return `<p class="vz-text">${inline(b.text, opts)}</p>`
    case 'note':
      return `<p class="vz-secondary">${inline(b.text, opts)}</p>`
    case 'ul':
    case 'ol':
      return list(b, opts)
    case 'table':
      return table(b, opts, ids)
    case 'code':
      return codeBlock(b)
    default:
      throw new Error(`no rendering for ${b.type}`)
  }
}

/**
 * The body of a page: sections at each "##", subsections at each "###", each a vz-section (heading, then its content, space-3
 * apart). What comes before the first "##" is the page's lead. Returns { html, toc: [{ id, text, level }] } with the "##"
 * headings, and the "###" ones too when `opts.tocDepth` is 3 (a long page of many items: the tool catalog, R13).
 */
export function render(md, opts = {}) {
  const blocks = parse(md)
  const toc = []
  const ids = new Set()
  let html = ''
  let open = 0 // 0: lead, 2: in a section, 3: in a subsection
  let lead = false
  const close = (to) => {
    while (open > to) {
      html += open === 3 ? '</div>' : '</section>'
      open = open === 3 ? 2 : 0
    }
  }
  for (const b of blocks) {
    if (b.type === 'h2' || b.type === 'h3') {
      if (ids.has(b.id)) throw new Error(`two headings with the id ${b.id}`)
      ids.add(b.id)
    }
    if (b.type === 'h2') {
      if (lead) html += '</div>'
      lead = false
      close(0)
      toc.push({ id: b.id, text: plain(b.text), level: 2 })
      html += `<section class="vz-section" aria-labelledby="${b.id}"><h2 class="vz-section-title" id="${b.id}">${inline(b.text, opts)}</h2>`
      open = 2
      continue
    }
    if (b.type === 'h3') {
      if (open === 0) throw new Error(`### before any ##: ${b.text}`)
      close(2)
      if (opts.tocDepth === 3) toc.push({ id: b.id, text: plain(b.text), level: 3 })
      html += `<div class="vz-section vz-docs-sub"><h3 class="vz-docs-h3${opts.tocDepth === 3 ? ' vz-docs-item' : ''}" id="${b.id}">${inline(b.text, opts)}</h3>`
      open = 3
      continue
    }
    if (open === 0 && !lead) {
      html += '<div class="vz-section">'
      lead = true
    }
    html += block(b, opts, ids)
  }
  if (lead) html += '</div>'
  close(0)
  return { html, toc, ids }
}
