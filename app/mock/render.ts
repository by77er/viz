/**
 * The mock's rendering of an alert's annotation templates, as the ruler renders them
 * (ruler/src/template.ts `expandTemplate`), for the subset the mock's monitors use:
 * `{{ $value }}`, `{{ $value | humanize }}`, `humanize1024`, `humanizeDuration`,
 * `humanizePercentage`, and `{{ $labels.<name> }}`. Anything else is left as written.
 *
 * It is a copy of the ruler's number formatting (Go's `%.4g` and the `humanize` family, as the
 * ruler transcribed them from Prometheus), not an import of it: the app is built from an export
 * of app/ and what deploy/workers.json says it needs, and the ruler's sources are not among them
 * (a mock that imported them broke the production build, 2026-12-05). The copy is kept honest by
 * ruler/test/app-mock-render.test.ts, which renders the same templates with the ruler's own code
 * and requires identical text. Pure: no imports.
 *
 * The `humanize` family here is therefore derived from prometheus/template/template.go
 * (Apache-2.0, Copyright The Prometheus Authors); its licence and NOTICE are in
 * ruler/third_party/prometheus/ (THIRD_PARTY.md).
 */

function expPart(exp: number): string {
  return (exp < 0 ? 'e-' : 'e+') + String(Math.abs(exp)).padStart(2, '0')
}

function special(v: number): string | null {
  if (Number.isNaN(v)) return 'NaN'
  if (v === Infinity) return '+Inf'
  if (v === -Infinity) return '-Inf'
  return null
}

/** Go's `%v` for a float64 (what `{{ $value }}` prints). */
export function goFloat(v: number): string {
  const sp = special(v)
  if (sp) return sp
  if (v === 0) return '0'
  const [mant, e] = v.toExponential().split('e') as [string, string]
  const exp = Number(e)
  if (exp < -4 || exp >= 6) return mant + expPart(exp)
  return String(v)
}

/** Go's `%.<prec>g`. */
export function fmtG(v: number, prec: number): string {
  const sp = special(v)
  if (sp) return sp
  if (v === 0) return '0'
  const p = Math.max(1, prec)
  const [mant, e] = v.toExponential(p - 1).split('e') as [string, string]
  const exp = Number(e)
  const strip = (s: string) => (s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s)
  if (exp < -4 || exp >= p) return strip(mant) + expPart(exp)
  return strip(v.toFixed(Math.max(0, p - 1 - exp)))
}

function scale(v: number, prefixes: string[], step: number, down: boolean): [number, string] {
  let prefix = ''
  for (const p of prefixes) {
    if (down ? Math.abs(v) >= 1 : Math.abs(v) < step) break
    prefix = p
    v = down ? v * step : v / step
  }
  return [v, prefix]
}

const SI_UP = ['k', 'M', 'G', 'T', 'P', 'E', 'Z', 'Y']
const SI_DOWN = ['m', 'u', 'n', 'p', 'f', 'a', 'z', 'y']

const HUMANIZE: Record<string, (v: number) => string> = {
  humanize(v) {
    if (v === 0 || !Number.isFinite(v)) return fmtG(v, 4)
    const [x, p] = Math.abs(v) >= 1 ? scale(v, SI_UP, 1000, false) : scale(v, SI_DOWN, 1000, true)
    return fmtG(x, 4) + p
  },
  humanize1024(v) {
    if (Math.abs(v) <= 1 || !Number.isFinite(v)) return fmtG(v, 4)
    const [x, p] = scale(v, ['ki', 'Mi', 'Gi', 'Ti', 'Pi', 'Ei', 'Zi', 'Yi'], 1024, false)
    return fmtG(x, 4) + p
  },
  humanizeDuration(v) {
    if (!Number.isFinite(v)) return fmtG(v, 4)
    if (v === 0) return '0s'
    if (Math.abs(v) >= 1) {
      const sign = v < 0 ? '-' : ''
      const a = Math.abs(v)
      const d = Math.trunc(a)
      const seconds = d % 60
      const minutes = Math.floor(d / 60) % 60
      const hours = Math.floor(d / 3600) % 24
      const days = Math.floor(d / 86400)
      if (days !== 0) return `${sign}${days}d ${hours}h ${minutes}m ${seconds}s`
      if (hours !== 0) return `${sign}${hours}h ${minutes}m ${seconds}s`
      if (minutes !== 0) return `${sign}${minutes}m ${seconds}s`
      return `${sign}${fmtG(a, 4)}s`
    }
    const [x, p] = scale(v, SI_DOWN, 1000, true)
    return `${fmtG(x, 4)}${p}s`
  },
  humanizePercentage(v) {
    return fmtG(v * 100, 4) + '%'
  },
}

/** One annotation template filled in with an alert's labels and value, as the ruler fills it. */
export function renderAnnotation(template: string, labels: Record<string, string>, value: number): string {
  return template.replace(/\{\{\s*([^}]*?)\s*\}\}/g, (whole, inner: string) => {
    const v = /^\$value(?:\s*\|\s*(humanizePercentage|humanizeDuration|humanize1024|humanize))?$/.exec(inner)
    if (v) return v[1] ? HUMANIZE[v[1]]!(value) : goFloat(value)
    const l = /^\$labels\.([a-zA-Z_][a-zA-Z0-9_]*)$/.exec(inner)
    if (l) return Object.hasOwn(labels, l[1]!) ? labels[l[1]!]! : ''
    return whole
  })
}
