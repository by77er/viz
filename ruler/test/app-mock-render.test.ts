import { describe, expect, it } from 'vitest'
// A cross-component test, on the ruler's side on purpose: the app's mock keeps its own copy of the
// ruler's annotation rendering (the app is built from an export that holds no ruler sources), and
// this test holds that copy to the ruler's code. It imports a pure file of the app's mock, with no
// imports of its own; nothing of the app is built or shipped from here.
import { renderAnnotation } from '../../app/mock/render'
import { expandTemplate, parseTemplate } from '../src/template'

const ruler = (template: string, labels: Record<string, string>, value: number): string => {
  const t = parseTemplate(template)
  if (!t.ok) throw new Error(t.error.message)
  return expandTemplate(t.template, { labels, externalLabels: {}, value })
}

// The forms the mock's monitors use (app/mock/monitors.ts), and the rest of the subset render.ts claims.
const TEMPLATES = [
  'Checkout is failing {{ $value | humanizePercentage }} of requests',
  'Checkout p95 latency is {{ $value | humanizeDuration }}',
  'Catalog p99 latency is {{ $value | humanizeDuration }}',
  'A checkout pod uses {{ $value | humanize1024 }}B',
  'Orders p95 latency is {{ $value | humanizeDuration }}',
  '{{ $labels.service }} is at {{ $value | humanize }} ({{ $value }}) on {{ $labels.missing }}',
  'No ingest batches for 10 minutes',
]
const VALUES = [0, 1e-9, 0.0004, 0.004135, 0.0412, 0.4, 0.999, 1, 1.5, 59.9, 90, 3599, 3600, 86400 * 2 + 7, 1500, 123456, 1e6, 3 * 1024 ** 3, -0.25, -90, NaN, Infinity, -Infinity]

describe('the app mock\'s copy of the annotation rendering (app/mock/render.ts)', () => {
  it('renders every template the mock uses exactly as the ruler does, over values from tiny to huge, negative and not finite', () => {
    const labels = { alertname: 'X', service: 'checkout' }
    for (const t of TEMPLATES) for (const v of VALUES) expect(renderAnnotation(t, labels, v), `${t} @ ${v}`).toBe(ruler(t, labels, v))
  })
  it('agrees on a seeded spread of values', () => {
    let s = 7
    const next = () => ((s = (s * 48271) % 2147483647) / 2147483647)
    for (let i = 0; i < 2000; i++) {
      const v = (next() - 0.2) * 10 ** Math.floor(next() * 24 - 12)
      for (const t of TEMPLATES.slice(0, 6)) expect(renderAnnotation(t, { service: 's' }, v), `${t} @ ${v}`).toBe(ruler(t, { service: 's' }, v))
    }
  })
})
