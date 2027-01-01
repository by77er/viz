import { describe, expect, it } from 'vitest'
import { ApiFailure, kindOfStatus } from './failure'

describe('a request that brought no result (ApiFailure)', () => {
  it('is an error whose message is what the server said, with everything else known of it or plainly absent', () => {
    const plain = new ApiFailure('network', 'Failed to fetch')
    expect(plain).toBeInstanceOf(Error)
    expect(plain).toMatchObject({ name: 'ApiFailure', message: 'Failed to fetch', kind: 'network', status: 0, code: '', fix: '', retryAfterMs: null, tooMuch: null, at: null, fields: [] })
    const whole = new ApiFailure('query', 'parse error at line 2, col 7: unexpected }', { status: 400, code: 'bad_data', at: { line: 2, column: 7 } })
    expect(whole).toMatchObject({ kind: 'query', status: 400, code: 'bad_data', at: { line: 2, column: 7 } })
    expect(new ApiFailure('busy', 'too many requests', { status: 429, retryAfterMs: 3000 }).retryAfterMs).toBe(3000)
    expect(new ApiFailure('limit', 'too many lines', { status: 400, tooMuch: 'lines' }).tooMuch).toBe('lines')
  })

  it('a status says this much by itself', () => {
    const said = (...statuses: number[]) => [...new Set(statuses.map(kindOfStatus))]
    expect(said(0)).toEqual(['network'])
    expect(said(401)).toEqual(['auth'])
    expect(said(403)).toEqual(['scope'])
    expect(said(404)).toEqual(['missing'])
    expect(said(429, 502, 503, 504)).toEqual(['busy'])
    expect(said(400, 405, 409, 410, 413, 422)).toEqual(['refused'])
    expect(said(500, 501, 505)).toEqual(['server'])
    // A page where an answer of viz should be: what a proxy sends, or a redirect nobody followed.
    expect(said(200, 204, 302)).toEqual(['response'])
  })
})
