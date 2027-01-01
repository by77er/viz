/**
 * Reading PromQL text without parsing it: past a string, a name, white space, a block of matchers. For code
 * that has to find a piece of an expression and leave the rest as it is written (`sli.ts`), or to
 * name what an expression reads (`carry.ts`). An expression that is not well formed is the engine's to report.
 */

export const SPACE = /\s/
export const NAME_START = /[a-zA-Z_:]/
const NAME = /[a-zA-Z0-9_:]/

/** Past a string literal that starts at `i`; the end of the text when it is not closed (the engine reports that). */
export function pastString(s: string, i: number): number {
  const quote = s[i]
  i++
  while (i < s.length && s[i] !== quote) i += quote !== '`' && s[i] === '\\' ? 2 : 1
  return Math.min(s.length, i + 1)
}

/** Past white space and comments. */
export function pastSpace(s: string, i: number): number {
  for (;;) {
    while (i < s.length && SPACE.test(s[i] as string)) i++
    if (s[i] !== '#') return i
    while (i < s.length && s[i] !== '\n') i++
  }
}

/** Past an identifier at `i` (`i` itself when there is none). */
export function pastName(s: string, i: number): number {
  if (i >= s.length || !NAME_START.test(s[i] as string)) return i
  while (i < s.length && NAME.test(s[i] as string)) i++
  return i
}

/** Past a `{…}` block at `i`, or null when it is not closed. */
export function pastBraces(s: string, i: number): number | null {
  i++
  while (i < s.length && s[i] !== '}') {
    const c = s[i] as string
    if (c === '"' || c === "'" || c === '`') i = pastString(s, i)
    else if (c === '#') i = pastSpace(s, i)
    else i++
  }
  return i < s.length ? i + 1 : null
}
