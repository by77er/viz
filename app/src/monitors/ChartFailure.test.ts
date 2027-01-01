import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it } from 'vitest'
import { PromApiError } from '../api/client'
import { setRecording } from '../lib/recording'
import { ChartFailure } from './ChartFailure'

const nothing = () => undefined
const said = (error: Error, againAt: number | null = null) => renderToStaticMarkup(createElement(ChartFailure, { error, againAt, asking: false, onAgain: nothing, onSignIn: nothing })).replace(/<[^>]+>/g, '')
const LIMIT = new PromApiError('rate_limited', 'Too many queries from this address: the demo answers 120 a minute to each.', 429, 60_000)

describe('a monitor\'s chart that could not be drawn', () => {
  afterEach(() => setRecording(null))

  it('blames the monitor only for a query refused for what it asks, which the monitor is refused too', () => {
    for (const e of [new PromApiError('bad_data', '1:4: parse error: unexpected end', 400), new PromApiError('unsupported', 'not supported', 422), new PromApiError('execution', 'many-to-many matching', 422)]) {
      expect(said(e), e.message).toContain('This query fails, so the monitor cannot be checked.')
    }
    // This page's own trouble: a limit, a range too long, a busy or failed API, no connection, a key.
    for (const e of [LIMIT, new PromApiError('execution', 'query exceeded limit max_series: 5', 422), new PromApiError('bad_data', 'exceeded maximum resolution of 11000 points per timeseries', 400), new PromApiError('unavailable', 'try again', 503), new PromApiError('timeout', 'too slow', 503), new PromApiError('internal', 'internal error', 500), new PromApiError('network', 'Failed to fetch', 0), new PromApiError('unauthorized', 'no', 401)]) {
      expect(said(e), e.message).not.toMatch(/the monitor/)
    }
  })

  it('says what happened and what to do next, as every failed query does', () => {
    expect(said(new PromApiError('unavailable', 'try again', 503))).toBe('viz is busyTry again in a moment.Try againunavailable, HTTP 503: try again')
    // The query's own error is the notice's sentence, so it is not said again under it.
    expect(said(new PromApiError('bad_data', '1:4: parse error: unexpected end', 400))).toBe('The query has an errorParse error: unexpected end. This query fails, so the monitor cannot be checked.bad_data, HTTP 400')
  })

  it('on a recording, says of the limit what it is and when the query goes again', () => {
    setRecording({ tenant: 'demo', notice: 'A shop', frozenAt: 1, expiresAt: 2, heldFrom: null, landing: null, examples: [] })
    const words = said(LIMIT, performance.now() + 56_000)
    expect(words).toBe('Waiting to ask againToo many queries from this address: the demo answers 120 a minute to each. Asked again in about a minute.56 s left')
  })
})
