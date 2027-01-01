import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it } from 'vitest'
import { PromApiError } from '../api/client'
import { setRecording } from '../lib/recording'
import { FailureNotice, queryFailure, readFailure, serverWords, type FailureWords, type What } from './Failure'

const text = (node: FailureWords['next']) => renderToStaticMarkup(createElement('p', null, node)).replace(/<[^>]+>/g, '')
const said = (w: FailureWords) => [w.title, text(w.next), w.act] as const

const E = {
  network: new PromApiError('network', 'Cannot reach the API: Failed to fetch', 0),
  auth: new PromApiError('unauthorized', 'invalid API key', 401),
  scope: new PromApiError('forbidden', 'API key lacks the read scope', 403),
  busy: new PromApiError('unavailable', 'the query service is busy; retry', 503, 1000),
  timeout: new PromApiError('timeout', 'query timed out', 503),
  proxy: new PromApiError('parse', 'The response is not a Prometheus API envelope', 200),
  internal: new PromApiError('internal', 'internal error', 500),
  gone: new PromApiError('not-found', 'no such dashboard', 404),
  parse: new PromApiError('bad_data', '1:48: parse error: unclosed left parenthesis', 400),
  resolution: new PromApiError('bad_data', 'exceeded maximum resolution of 11000 points per timeseries. Try decreasing the query resolution (?step=XX)', 400),
  unsupported: new PromApiError('unsupported', 'limitk / limit_ratio aggregations', 422),
}
const limit = (name: string) => new PromApiError('execution', `query exceeded limit ${name}: 2 of something, the limit is 1`, 422)

afterEach(() => setRecording(null))

describe('a page that could not be read says what happened, what to do and the button that does it (R4)', () => {
  it('by kind, in the same words on every page', () => {
    expect(said(readFailure(E.network, 'dashboards'))).toEqual(['viz did not answer', 'Check your connection. This page tries again by itself.', 'again'])
    // The banner at the top says it: here only what comes next.
    expect(said(readFailure(E.network, 'dashboards', true))).toEqual(['The dashboards did not load', 'They load by themselves once viz answers.', 'again'])
    expect(said(readFailure(E.network, 'monitor', true))).toEqual(['The monitor did not load', 'It loads by itself once viz answers.', 'again'])
    expect(said(readFailure(E.auth, 'monitors'))).toEqual(['Your key no longer works', 'It was disabled, rotated or deleted, or it has expired. Sign in with another key.', 'sign-in'])
    expect(said(readFailure(E.busy, 'keys'))).toEqual(['viz is busy', 'This page tries again by itself.', 'again'])
    expect(readFailure(E.timeout, 'keys')).toEqual(readFailure(E.busy, 'keys'))
    expect(said(readFailure(E.proxy, 'monitor'))).toEqual(['Something other than viz answered', 'A proxy or a network sign-in page may be in the way. Try again.', 'again'])
    expect(said(readFailure(E.internal, 'dashboards'))).toEqual(['The dashboards did not load', 'Try again. If it keeps failing, tell your viz administrator the time.', 'again'])
    expect(readFailure(new Error('x is not a function'), 'keys').title).toBe('Something other than viz answered')
  })

  it('names the scope that reads what the page shows', () => {
    const scopes: [What, string, string][] = [
      ['metrics', 'metrics', 'read'],
      ['dashboards', 'dashboards', 'dashboards:read'],
      ['dashboard', 'dashboards', 'dashboards:read'],
      ['monitors', 'monitors', 'monitors:read'],
      ['monitor', 'monitors', 'monitors:read'],
      ['keys', 'keys', 'admin'],
    ]
    for (const [what, of, scope] of scopes) expect(said(readFailure(E.scope, what))).toEqual([`Your key cannot read ${of}`, `Sign in with a key that has the ${scope} scope.`, 'sign-in'])
  })

  it('one that does not exist says so, without a button that would only ask again; a list that is not there failed', () => {
    expect(said(readFailure(E.gone, 'dashboard'))).toEqual(['This dashboard does not exist', 'It may have been deleted, or the link belongs to another tenant.', null])
    expect(readFailure(E.gone, 'monitor').title).toBe('This monitor does not exist')
    expect(readFailure(E.gone, 'monitors').title).toBe('The monitors did not load')
  })
})

describe('a query that could not run (R4)', () => {
  it('does not blame the query for a connection, a key, a busy viz or a fault in viz', () => {
    for (const e of [E.network, E.auth, E.scope, E.busy, E.internal, E.proxy]) expect(queryFailure(e).title, e.errorType).not.toMatch(/^The query/)
    expect(said(queryFailure(E.network))).toEqual(['viz did not answer', 'Check your connection, then try again.', 'again'])
    expect(said(queryFailure(E.network, { above: true }))).toEqual(['The query has no answer yet', 'It runs by itself once viz answers.', 'again'])
    expect(said(queryFailure(E.internal))).toEqual(['viz failed to run the query', 'The fault is in viz, not in your query. Try again. If it keeps failing, tell your viz administrator the time.', 'again'])
  })

  it('a refused key and no key at all are two things', () => {
    expect(said(queryFailure(E.auth, { keySet: true }))).toEqual(said(readFailure(E.auth, 'keys')))
    expect(said(queryFailure(E.auth, { keySet: false }))).toEqual(['You are not signed in', 'Sign in with a key that has the read scope.', 'sign-in'])
    expect(queryFailure(E.scope).title).toBe('Your key cannot read metrics')
  })

  it('a busy viz: how often it was asked and for how long, when it was asked more than once', () => {
    expect(said(queryFailure(E.busy, { tries: 4, elapsedMs: 7200 }))).toEqual(['viz is busy', 'It did not answer 4 tries in 8 s. Try again in a moment.', 'again'])
    expect(said(queryFailure(E.busy))).toEqual(['viz is busy', 'Try again in a moment.', 'again'])
    expect(said(queryFailure(E.timeout))).toEqual(['The query took too long', 'Choose a shorter time range, or select fewer series.', 'again'])
  })

  it('says what to change for each limit, and offers no "Try again" that would be refused again', () => {
    const next = (name: string) => said(queryFailure(limit(name)))
    expect(next('max_query_bytes')).toEqual(['The query is too long', 'Shorten it.', null])
    expect(next('max_depth')).toEqual(['The query is nested too deeply', 'Use fewer brackets and operators inside each other.', null])
    expect(next('max_output_points')).toEqual(['The result has too many points', 'Use a larger step or a shorter time range.', null])
    expect(next('max_samples')).toEqual(['The query reads too much data', 'Choose a shorter time range, or select fewer series.', null])
    expect(said(queryFailure(E.unsupported))).toEqual(['viz cannot run this query yet', 'It uses a part of PromQL that viz does not have. Write it another way.', null])
  })

  it('a step too small for the range is about the step, or about the range when viz chose the step', () => {
    expect(said(queryFailure(E.resolution, { autoStep: false }))).toEqual(['The step is too small for this time range', 'viz returns at most 11,000 points per series. Use a larger step.', null])
    expect(said(queryFailure(E.resolution, { autoStep: true }))).toEqual(['The time range is too long for one query', 'viz returns at most 11,000 points per series. Choose a shorter range.', null])
  })

  it('an error in the query says where, and then the server\'s sentence, without its line and column', () => {
    expect(said(queryFailure(E.parse, { character: 48 }))).toEqual(['The query has an error at character 48', 'Parse error: unclosed left parenthesis.', null])
    expect(queryFailure(E.parse).title).toBe('The query has an error')
  })

  it('on a recording, a refusal is not a fault (its limit is shell/Limited.tsx)', () => {
    setRecording({ tenant: 'demo', notice: 'A recording', frozenAt: Date.UTC(2026, 11, 9), expiresAt: Date.UTC(2026, 11, 16), heldFrom: null, landing: null, examples: [] })
    const refused = queryFailure(new PromApiError('not_recorded', 'Not in this recording: /api/v1/x was not recorded.', 404))
    expect(refused).toMatchObject({ title: 'Not in this recording', act: null })
    expect(text(refused.next)).toMatch(/^This demo is a recording of one instant.*Nothing failed\./)
  })
})

describe('what the server said comes last, for whoever is asked for help', () => {
  it('its error type, its status and its words; never the same thing twice', () => {
    expect(serverWords(E.resolution)).toBe('bad_data, HTTP 400: exceeded maximum resolution of 11000 points per timeseries. Try decreasing the query resolution (?step=XX)')
    // The notice has the sentence already.
    expect(serverWords(E.parse, true)).toBe('bad_data, HTTP 400')
    expect(serverWords(new PromApiError('http', 'HTTP 503 Service Unavailable', 503))).toBe('HTTP 503 Service Unavailable')
    expect(serverWords(new PromApiError('http', 'HTTP 404', 404))).toBe('HTTP 404')
    // Nobody answered: these are the browser's words, and they help nobody.
    expect(serverWords(E.network)).toBe('')
    expect(serverWords(new Error('boom'))).toBe('boom')
    expect(serverWords(null)).toBe('')
  })

  it('the notice: what happened, what to do, one button, then the server\'s words', () => {
    const html = (words: FailureWords, server = 'unavailable, HTTP 503') => renderToStaticMarkup(createElement(FailureNotice, { words, server, kind: 'busy', asking: false, onAgain: () => {}, onSignIn: () => {}, testId: 't' }))
    const whole = html(queryFailure(E.busy))
    const order = ['viz is busy', 'Try again in a moment.', 'Try again</button>', 'unavailable, HTTP 503'].map((x) => whole.indexOf(x))
    expect(order.every((at, i) => at > 0 && (i === 0 || at > order[i - 1]!)), whole).toBe(true)
    expect(whole).toContain('role="alert"')
    // Nothing more to say or to press: neither an empty paragraph nor an empty row of buttons.
    const bare = html({ title: 'It is gone', next: null, act: null }, '')
    expect(bare).not.toMatch(/failure-next|vz-controls|server-words/)
  })
})
