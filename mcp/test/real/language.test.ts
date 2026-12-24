import { beforeAll, describe, expect, it } from 'vitest'
import { AGGREGATIONS, FUNCTIONS } from '../../src/promql'
import { LOGQL_NOTES, TRACEQL_NOTES } from '../../src/registry'
import { EXAMPLES } from '../../src/tools/upstream'
import { rest } from '../helpers'
import { incident } from '../incident'
import { type RealWorld, realWorld } from './world'

/**
 * What the tools say about the three languages, held to the engines that run them: every example an
 * agent is given runs, a broken one is placed where the engine places it, and the verdict of
 * validate_query is the engine's own.
 */

let w: RealWorld
let range: { from: string; to: string }

beforeAll(async () => {
  w = await realWorld('language')
  const inc = incident({ end: Math.floor(Date.now() / 60_000) * 60_000, minutes: 10, badMinutes: 5 })
  await w.send(inc)
  range = { from: new Date(inc.start).toISOString(), to: new Date(inc.end).toISOString() }
})

const ask = (tool: string, args: Record<string, unknown>) => rest(w.h, w.agent, tool, { ...range, ...args })
/** The examples of a note: its indented lines. */
const indented = (notes: string): string[] => notes.split('\n').filter((l) => /^ {4}\S/.test(l)).map((l) => l.trim())

describe('the examples an agent is given', () => {
  const examples = [
    ...indented(TRACEQL_NOTES).map((expr) => ['traceql', expr] as const),
    ...indented(LOGQL_NOTES).map((expr) => ['logql', expr] as const),
    ...Object.entries(EXAMPLES).flatMap(([lang, x]) => [[lang, x.search] as const, [lang, x.numbers] as const]),
    // In the description of query.
    ['traceql', '{ status = error }'] as const,
    ['logql', '{service_name="checkout"} |= "error"'] as const,
  ]
  it('are more than a handful', () => expect(examples.length).toBeGreaterThan(20))
  it.each(examples)('%s: %s', async (lang, expr) => {
    const v = await ask('validate_query', { lang, expr })
    expect([v.status, v.structured.valid], v.text).toEqual([200, true])
    const r = await ask('query', { lang, expr })
    expect(r.status, r.text).toBe(200)
    // The kind of answer the plan foretold.
    expect({ traces: 'traces', logs: 'logs', matrix: 'numbers' }[r.structured.resultType as string]).toBe(v.structured.resultType)
  })
})

describe('what does not parse', () => {
  it.each([
    ['traceql', '{ resource.service.name = "a" && }'],
    ['traceql', '{ status = error } | count_over_time() by (name'],
    ['traceql', '{ service.name = "a" }'],
    ['logql', '{service_name="a" |= "x"'],
    ['logql', '{service_name="a"} | json | status >= '],
    ['logql', 'sum by (x) (count_over_time({a="b"}))'],
  ] as const)('%s: %s', async (lang, expr) => {
    const v = await ask('validate_query', { lang, expr })
    expect([v.status, v.structured.valid], v.text).toEqual([200, false])
    expect(v.structured.data.error.code).toBe('syntax')
    const at = v.structured.data.error.position
    expect(at, v.text).toMatchObject({ line: 1, column: expect.any(Number) })
    expect(at.column).toBeGreaterThan(1)
    // The caret stands under that column.
    expect(v.text).toContain(`\n${' '.repeat(at.column - 1)}^\n`)
    const r = await ask('query', { lang, expr })
    expect([r.status, r.structured.error.code]).toEqual([400, 'query-failed'])
    expect(r.text).toContain(`\n${' '.repeat(at.column - 1)}^\n`)
  })

  it('a query in another language is told which', async () => {
    for (const [lang, expr, other] of [
      ['traceql', '{service_name="a"} |= "x" | json', 'logql'],
      ['logql', '{ resource.service.name = "a" && status = error }', 'traceql'],
      ['promql', '{ span.http.route = "/x" }', 'traceql'],
      ['promql', '{service_name="a"} |= "x"', 'logql'],
    ] as const) {
      const r = await ask('query', { lang, expr })
      expect([r.status, r.text.includes(`call again with "lang": "${other}"`)], `${expr}: ${r.text}`).toEqual([400, true])
    }
  })
})
