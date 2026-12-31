/**
 * The Worker's own two pages: the one a visitor gets after the recording expires (status 410), and the
 * one for an address the demo has no page at (404). Each says what is so and leads on. Documents that a phone lays out at its own width, in the design system's sans at `body` size, on the `ground` and `ink` colours of
 * the reader's theme.
 *
 * Every value comes from design-system/project/tokens.json, which the build bundles: nothing
 * here restates a colour, size or font. The sans is served from `PAGE_FONT_PATH`, a copy of
 * the system's own file that `frozen.mjs assets` places in public/; if it is missing, the
 * family's fallbacks apply.
 */
import tokens from '../../../design-system/project/tokens.json'

/** Where these pages load the sans from; the Worker serves it after the expiry too. */
export const PAGE_FONT_PATH = '/page/sans.woff2'

interface Themed {
  light: string
  dark: string
}
interface TypeStyle {
  name: string
  fontSize: string
  lineHeight: string
  fontWeight: number
  letterSpacing?: string
}

function colour(name: string): Themed {
  const t = tokens.color.tokens.find((x) => x.name === name)
  if (!t || typeof t.value !== 'object') throw new Error(`pages: no colour token ${name}`)
  return t.value as Themed
}
function typeStyle(name: string): TypeStyle {
  const s = (tokens.type.groups as { styles: TypeStyle[] }[]).flatMap((g) => g.styles).find((x) => x.name === name)
  if (!s) throw new Error(`pages: no type style ${name}`)
  return s
}
function length(group: { tokens: { name: string; value: string }[] }, name: string): string {
  const t = group.tokens.find((x) => x.name === name)
  if (!t) throw new Error(`pages: no token ${name}`)
  return t.value
}

const font = (s: TypeStyle) => `font-size:${s.fontSize};line-height:${s.lineHeight};font-weight:${s.fontWeight}${s.letterSpacing ? `;letter-spacing:${s.letterSpacing}` : ''}`
const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** The CSS, from the tokens: both themes by the reader's preference. */
function css(): string {
  const ground = colour('ground')
  const ink = colour('ink')
  const focus = colour('focus')
  const vars = (t: keyof Themed) => `--ground:${ground[t]};--ink:${ink[t]};--focus:${focus[t]}`
  const sans = tokens.type.fonts.find((f) => f.family === 'Schibsted Grotesk')
  const face = sans ? `@font-face{font-family:"${sans.family}";src:url(${PAGE_FONT_PATH}) format("woff2");font-weight:${sans.weight};font-display:swap}` : ''
  const space = tokens.spacing as { tokens: { name: string; value: string }[] }
  const size = tokens.size as { tokens: { name: string; value: string }[] }
  // The shell's gutter (.vz-page): space-6, and space-4 below breakpoint-narrow. A media condition
  // cannot read a custom property, so the width is written from the token, as the system's CSS does (639px).
  const narrow = `${parseFloat(length(tokens.breakpoint as { tokens: { name: string; value: string }[] }, 'breakpoint-narrow')) - 1}px`
  return [
    face,
    `:root{color-scheme:light dark;${vars('light')}}`,
    `@media (prefers-color-scheme:dark){:root{${vars('dark')}}}`,
    `body{margin:0;background:var(--ground);color:var(--ink);font-family:${tokens.type.families.sans};${font(typeStyle('body'))}}`,
    `main{max-width:${length(size, 'measure')};padding:${length(space, 'space-8')} ${length(space, 'space-6')}}`,
    `@media (max-width:${narrow}){main{padding-inline:${length(space, 'space-4')}}}`,
    `h1{margin:0 0 ${length(space, 'space-2')};${font(typeStyle('heading'))}}`,
    `p{margin:0}`,
    // As the system's .vz-links and .vz-link: underlined ink, the stroke on hover and on focus, a finger tall with a coarse pointer.
    `ul{list-style:none;margin:${length(space, 'space-4')} 0 0;padding:0;display:flex;flex-direction:column;align-items:flex-start;gap:${length(space, 'space-1')}}`,
    `a{color:inherit;text-decoration:underline;text-underline-offset:${length(space, 'space-half')};text-decoration-thickness:${length(size, 'hairline')}}`,
    `a:hover{text-decoration-thickness:${length(size, 'stroke')}}`,
    `a:focus-visible{outline:${length(size, 'stroke')} solid var(--focus);outline-offset:${length(size, 'stroke')}}`,
    `@media (pointer:coarse){ul{gap:0}a{display:inline-flex;align-items:center;min-height:${length(size, 'control-touch')};min-width:${length(size, 'control-touch')}}}`,
  ].join('')
}

const STYLE = css()

interface OwnPage {
  title: string
  sentence: string
  links: readonly { words: string; href: string }[]
}

function page({ title, sentence, links }: OwnPage): string {
  const list = links.map((l) => `<li><a href="${escape(l.href)}">${escape(l.words)}</a></li>`).join('')
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${escape(title)} · viz</title><style>${STYLE}</style></head><body><main><h1>${escape(title)}</h1><p>${escape(sentence)}</p><ul>${list}</ul></main></body></html>\n`
}

/** After the end: what it was and when it ended, and the product it was a demo of. */
export const endedPage = (sentence: string, product: string): string =>
  page({ title: 'This demo has ended', sentence, links: [{ words: 'Go to viz', href: `${product}/` }, { words: 'Read its documentation', href: `${product}/docs` }] })

/** For an address the demo has no page at: the demo's first page. */
export const notFoundPage = (): string =>
  page({ title: 'Not in this recording', sentence: 'This demo has no page at this address.', links: [{ words: 'Open the demo', href: '/' }] })

/** Their headers: documents that run nothing and load only their own font. */
export const PAGE_HEADERS: Record<string, string> = {
  'Content-Type': 'text/html; charset=utf-8',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
}
