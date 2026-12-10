/**
 * The page a visitor gets after the recording expires (D97, review 2 B1): status 410, a document
 * that a phone lays out at its own width, in the design system's sans at `body` size, on the
 * `ground` and `ink` colours of the reader's theme.
 *
 * Every value comes from design-system/project/tokens.json, which the build bundles: nothing
 * here restates a colour, size or font. The sans is served from `ENDED_FONT_PATH`, a copy of
 * the system's own file that `frozen.mjs assets` places in public/; if it is missing, the
 * family's fallbacks apply.
 */
import tokens from '../../../design-system/project/tokens.json'

/** Where the ended page loads the sans from; the Worker serves it after the expiry too. */
export const ENDED_FONT_PATH = '/ended/sans.woff2'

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
  if (!t || typeof t.value !== 'object') throw new Error(`ended: no colour token ${name}`)
  return t.value as Themed
}
function typeStyle(name: string): TypeStyle {
  const s = (tokens.type.groups as { styles: TypeStyle[] }[]).flatMap((g) => g.styles).find((x) => x.name === name)
  if (!s) throw new Error(`ended: no type style ${name}`)
  return s
}
function length(group: { tokens: { name: string; value: string }[] }, name: string): string {
  const t = group.tokens.find((x) => x.name === name)
  if (!t) throw new Error(`ended: no token ${name}`)
  return t.value
}

const font = (s: TypeStyle) => `font-size:${s.fontSize};line-height:${s.lineHeight};font-weight:${s.fontWeight}${s.letterSpacing ? `;letter-spacing:${s.letterSpacing}` : ''}`
const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** The CSS, from the tokens: both themes by the reader's preference. */
function css(): string {
  const ground = colour('ground')
  const ink = colour('ink')
  const vars = (t: keyof Themed) => `--ground:${ground[t]};--ink:${ink[t]}`
  const sans = tokens.type.fonts.find((f) => f.family === 'Schibsted Grotesk')
  const face = sans ? `@font-face{font-family:"${sans.family}";src:url(${ENDED_FONT_PATH}) format("woff2");font-weight:${sans.weight};font-display:swap}` : ''
  const space = tokens.spacing as { tokens: { name: string; value: string }[] }
  const size = tokens.size as { tokens: { name: string; value: string }[] }
  // The shell's gutter (.vz-page): space-6, and space-4 below breakpoint-narrow (review 3 N3-3). A media condition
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
  ].join('')
}

const STYLE = css()

/** The whole document: a heading and the sentence that says what it was and when it ended. */
export function endedPage(sentence: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>This demo has ended · viz</title><style>${STYLE}</style></head><body><main><h1>This demo has ended</h1><p>${escape(sentence)}</p></main></body></html>\n`
}

/** Its headers: a document that runs nothing and loads only its own font. */
export const ENDED_HEADERS: Record<string, string> = {
  'Content-Type': 'text/html; charset=utf-8',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
}
