import { beforeAll, describe, expect, it } from 'vitest'
import type { ResolvedPanel } from './model'

// The figures' formats are the chart's: its script registers its rules on `window`, and draws nothing here.
let leftOutWords: typeof import('./textForm').leftOutWords
beforeAll(async () => {
  const g = globalThis as unknown as Record<string, unknown>
  g.window = globalThis
  g.document = { readyState: 'loading', addEventListener: () => {} }
  ;({ leftOutWords } = await import('./textForm'))
})

describe('what a panel asks for and viz does not draw yet is said (APP-F19)', () => {
  const panel = (over: object) => ({ kind: 'timeseries', title: 'x', queries: ['a'], ...over }) as unknown as ResolvedPanel
  it('names each instruction left out, and nothing when there is none', () => {
    expect(leftOutWords(panel({}))).toBeNull()
    // What it asks for is what is drawn: lines from zero up.
    expect(leftOutWords(panel({ options: { style: 'line', stack: false, yScale: 'linear', yMin: 0 } }))).toBeNull()
    expect(leftOutWords(panel({ options: { style: 'area', stack: true } }))).toBe('Not drawn yet: stacked areas.')
    expect(leftOutWords(panel({ options: { style: 'bars' } }))).toBe('Not drawn yet: bars.')
    expect(leftOutWords(panel({ options: { yScale: 'log', yMax: 1 } }))).toBe('Not drawn yet: a log scale, a fixed axis.')
    expect(leftOutWords(panel({ unit: 'ratio', thresholds: [{ level: 'crit', above: 0.05 }] }))).toBe('Not drawn yet: thresholds above 5% (critical).')
    // A stat shows its state in words: nothing is left out.
    expect(leftOutWords(panel({ kind: 'stat', unit: 'ratio', thresholds: [{ level: 'crit', above: 0.05 }] }))).toBeNull()
  })
})
