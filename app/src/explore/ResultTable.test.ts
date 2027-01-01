import { describe, expect, it } from 'vitest'
import { orderWords, sortRows, type TableRow } from './ResultTable'

const row = (id: string, last: number | null, service = id): TableRow => ({ id, full: id, labels: { service }, last, lastAt: last == null ? null : 100, text: String(last), pad: '' })

describe('the table\'s caption states the order the rows are in', () => {
  const rows = [row('auth', 136), row('gone', null), row('catalog', 572), row('checkout', 102)]
  it('highest value first is the order it opens in; a series with no value comes last either way', () => {
    expect(sortRows(rows, { key: '#value', dir: -1 }).map((r) => r.id)).toEqual(['catalog', 'auth', 'checkout', 'gone'])
    expect(sortRows(rows, { key: '#value', dir: 1 }).map((r) => r.id)).toEqual(['checkout', 'auth', 'catalog', 'gone'])
    // An infinite value has its place in the order; NaN has none, so it is with the series that have no value.
    const odd = [row('nan', NaN), ...rows, row('inf', Infinity), row('-inf', -Infinity)]
    expect(sortRows(odd, { key: '#value', dir: -1 }).map((r) => r.id)).toEqual(['inf', 'catalog', 'auth', 'checkout', '-inf', 'nan', 'gone'])
    expect(sortRows(odd, { key: '#value', dir: 1 }).map((r) => r.id)).toEqual(['-inf', 'checkout', 'auth', 'catalog', 'inf', 'nan', 'gone'])
    expect(orderWords({ key: '#value', dir: -1 })).toBe('highest value first')
    expect(orderWords({ key: '#value', dir: 1 })).toBe('lowest value first')
  })
  it('infinite values are the highest and the lowest, and one that is not a number is with those that have none (APP-F12)', () => {
    const odd = [row('a', NaN), row('b', 5), row('c', Infinity), row('d', -Infinity), row('e', null), row('f', Infinity)]
    expect(sortRows(odd, { key: '#value', dir: -1 }).map((r) => r.id)).toEqual(['c', 'f', 'b', 'd', 'a', 'e'])
    expect(sortRows(odd, { key: '#value', dir: 1 }).map((r) => r.id)).toEqual(['d', 'b', 'c', 'f', 'a', 'e'])
  })
  it('by a label, A to Z or Z to A, numbers in a label read as numbers', () => {
    expect(sortRows(rows, { key: 'service', dir: 1 }).map((r) => r.id)).toEqual(['auth', 'catalog', 'checkout', 'gone'])
    expect(sortRows([row('a', 1, 'pod-10'), row('b', 1, 'pod-9')], { key: 'service', dir: 1 }).map((r) => r.id)).toEqual(['b', 'a'])
    expect(orderWords({ key: 'service', dir: 1 })).toBe('by service, A to Z')
    expect(orderWords({ key: '__name__', dir: -1 })).toBe('by metric, Z to A')
  })
  it('sorting does not change the rows it was given', () => {
    const before = rows.map((r) => r.id)
    sortRows(rows, { key: '#value', dir: -1 })
    expect(rows.map((r) => r.id)).toEqual(before)
  })
})
