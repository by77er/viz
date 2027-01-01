import { beforeAll, describe, expect, it } from 'vitest'
import { AGGREGATIONS, FUNCTIONS, type ValueType, parsePromQL } from '../../src/promql'
import { rest } from '../helpers'
import { type RealWorld, realWorld } from './world'

/**
 * Whether a PromQL expression is valid is for the engine to say, and validate_query repeats what it
 * says: over every function and aggregation this server knows, each with arguments of its types, and
 * over the forms that two parsers are likeliest to read differently.
 */

const ARG: Record<ValueType, string> = { vector: 'x', matrix: 'x[5m]', scalar: '0.5', string: '"a"' }
const WITH_NUMBER = new Set(['topk', 'bottomk', 'quantile', 'limitk', 'limit_ratio'])
const EXPRESSIONS = [
  ...Object.entries(FUNCTIONS).map(([fn, s]) => `${fn}(${s.args.map((a) => ARG[a]).join(', ')})`),
  ...[...AGGREGATIONS].map((a) => (a === 'count_values' ? `${a}("v", x)` : WITH_NUMBER.has(a) ? `${a}(1, x)` : `${a}(x)`)),
  ...['x offset -5m', 'x[5m:1m]', 'x @ end()', 'x{a="b" or c="d"}', '{"a.b", c="d"}', '{"x"}', 'sum by ("a.b") (x)', 'x[1h30m]', 'x[300]', 'x offset 5'],
  ...['1 + -x', 'x == bool 1', 'x and on(a) y', 'x / on(a) group_left(b) y', '-1 ^ 2', 'x{a=~"b.*",}', 'sum(x) by (a)', 'x # comment', "x{a='b'}", 'x{a=`b`}', 'x[5m]', '"a"'],
  ...['Inf', '0x1f', '1_000', 'x{}', '{}', 'x > bool y', 'rate(x[5m] offset 1m)', 'histogram_quantile(0.9, sum by (le) (rate(x_bucket[5m])))', 'x[5m] smoothed', 'step()', 'range()'],
  ...['holt_winters(x[5m], 0.5, 0.5)', 'no_such_function(x)', 'rate(x)', 'sum(x', 'x{a=b}', '{service_name="a"} |= "x"', 'x +', 'sum by (a) x', 'x[5m', 'x offset'],
]
/** What PromQL has and the engine does not: the plan refuses it by name, and no place in the expression is wrong. */
const LACKED = /^(?:limitk|limit_ratio|info|step|range|histogram_(?:avg|count|fraction|stddev|stdvar|sum))\(/

let w: RealWorld
const END = 1_795_003_200
const RANGE = { start: String(END - 3600), end: String(END), step: '60' }
const args = { from: new Date((END - 3600) * 1000).toISOString(), to: new Date(END * 1000).toISOString(), step: '1m' }

beforeAll(async () => {
  w = await realWorld('verdict')
})

describe('validate_query and the engine', () => {
  it('agree on every expression', async () => {
    expect(EXPRESSIONS.length).toBeGreaterThan(130)
    const differ: string[] = []
    let refused = 0
    let placed = 0
    let lacked = 0
    for (const expr of EXPRESSIONS) {
      const plan = await w.ask('/api/v1/plan', { query: expr, ...RANGE })
      const r = await rest(w.h, w.agent, 'validate_query', { expr, ...args })
      expect(r.status, `${expr}: ${r.text}`).toBe(200)
      if (r.structured.valid !== (plan.status === 'success')) differ.push(`${expr}: ${r.text.split('\n')[0]} The engine: ${plan.error ?? 'valid'}`)
      if (r.structured.valid) continue
      const error = r.structured.data.items.find((x: any) => x.severity === 'error')
      expect(error, r.text).toBeDefined()
      if (LACKED.test(expr)) {
        lacked++
        expect(error.code, r.text).toBe('unsupported')
        continue
      }
      refused++
      if (error.position) placed++
    }
    expect(differ).toEqual([])
    // The list holds both kinds, and this server's parser finds the place in nearly all that are refused.
    expect(lacked).toBe(EXPRESSIONS.filter((x) => LACKED.test(x)).length)
    expect(refused).toBeGreaterThan(10)
    expect(placed).toBeGreaterThanOrEqual(refused - 3)
  })

  it('what is valid also runs', async () => {
    const failed: string[] = []
    for (const expr of EXPRESSIONS) {
      const r = await rest(w.h, w.agent, 'validate_query', { expr, ...args })
      if (!r.structured.valid) continue
      const run = await w.ask('/api/v1/query', { query: expr, time: String(END) })
      if (run.status !== 'success') failed.push(`${expr}: ${run.errorType}: ${run.error}`)
    }
    expect(failed).toEqual([])
  })

  it('this server\'s own parser takes nearly all that the engine takes, so the names in it are checked', async () => {
    const unread: string[] = []
    for (const expr of EXPRESSIONS) {
      if ((await w.ask('/api/v1/plan', { query: expr, ...RANGE })).status !== 'success') continue
      try {
        parsePromQL(expr)
      } catch {
        unread.push(expr)
      }
    }
    expect(unread).toEqual([])
  })
})
