import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clockOf } from '../../../design-system/dist/viz-chart.mjs'
import { PromApiError, PromClient } from '../api/client'
import { errorAdvice, errorKind, shouldRetry } from '../api/errors'
import { listMonitors } from '../api/monitors'
import { LimitedBanner, LoadSummaryText } from '../dashboards/LoadSummary'
import { afterRecording, beforeRecording, PRESETS, presetsFor, shiftedRange } from '../explore/TimeRangeField'
import { Age } from '../explore/waiting'
import { setRecording, type Recording } from '../lib/recording'
import { fixedZone, momentText, parseTime, rangeWords, readRange, timeText } from '../lib/timeInput'
import { agoWords } from '../monitors/Status'
import { askAgainLater, LimitedState } from './Limited'
import { instantText, noticeText, RecordingBanner } from './RecordingBanner'
import { RecordingRefusal, refusalWords } from './RecordingRefusal'
import { recordingIdentity, SessionProvider, useSession } from './session'

const T = Date.parse('2026-12-09T20:28:00Z')
const FROM = T - 86_400_000
const REC: Recording = { tenant: 'demo', notice: 'A made-up shop in a payments outage', frozenAt: T, expiresAt: T + 7 * 86_400_000, heldFrom: FROM, landing: '/dashboards?id=shop_overview', examples: [] }
const UTC = fixedZone(0)
/** What a refused request comes to, through the app's own client. */
const refusal = async (status: number, body: unknown, ask: (c: PromClient) => Promise<unknown>) =>
  ask(new PromClient({ fetch: async () => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }) })).then(
    () => null,
    (e: unknown) => e as PromApiError,
  )

describe('a recording', () => {
  // The reader's own clock, a day after the instant: whether a date carries its year depends on it.
  beforeEach(() => {
    setRecording(REC)
    vi.setSystemTime(T + 86_400_000)
  })
  afterEach(() => {
    setRecording(null)
    vi.useRealTimers()
  })

  it('says what was recorded, when, and that it is neither live nor to be changed, in the app\'s date style and the reader\'s zone', () => {
    // The instant is held together by no-break spaces, so neither its day nor its zone is left alone on a line.
    expect(noticeText(REC, T)).toMatch(/^A made-up shop in a payments outage, recorded \d{1,2}\u00a0Dec\u00a0\d\d:\d\d\u00a0UTC([+−]\d+(:\d\d)?)?\. Not live, read-only\.$/)
    // Read in another year, the instant carries its own.
    expect(instantText(T, Date.UTC(2027, 1, 3))).toMatch(/^\d{1,2}\u00a0Dec\u00a02026\u00a0\d\d:\d\d\u00a0UTC/)
    // A note, not a state that needs attention: no mark, no alert.
    const html = renderToStaticMarkup(createElement(RecordingBanner, { recorded: REC }))
    expect(html).toMatch(/^<div role="note"/)
    expect(html).not.toContain('vz-mark')
  })

  it('lets every tab in as its tenant, read-only and without a key, before anything is asked; a key the tab held is forgotten', () => {
    const who = recordingIdentity(REC)
    expect(who).toEqual({ tenant: 'demo', subject: '', kind: 'recording', name: null, scopes: ['read', 'dashboards:read', 'monitors:read'] })
    const held = new Map([['viz.key', 'viz_0123456789abcdef_secret'], ['viz.identity', '{"tenant":"other","scopes":["admin"]}']])
    vi.stubGlobal('sessionStorage', { getItem: (k: string) => held.get(k) ?? null, setItem: (k: string, v: string) => void held.set(k, v), removeItem: (k: string) => void held.delete(k) })
    try {
      const Probe = () => {
        const s = useSession()
        return createElement('p', null, JSON.stringify({ session: s.session, hasKey: s.hasKey, key: s.keyLabel }))
      }
      const first = () => JSON.parse(renderToStaticMarkup(createElement(SessionProvider, { children: createElement(Probe) })).replace(/<\/?p>/g, '').replaceAll('&quot;', '"')) as unknown
      expect(first()).toEqual({ session: { status: 'in', identity: who }, hasKey: false, key: '' })
      expect([...held.keys()]).toEqual([])
      // The same tab on a live deployment: its key, and the API asked whose it is.
      setRecording(null)
      held.set('viz.key', 'viz_0123456789abcdef_secret')
      expect(first()).toEqual({ session: { status: 'in', identity: null, unchecked: 'asking' }, hasKey: true, key: 'viz_0123456789abcdef_…' })
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('opens on the page it names; live, on Explore', async () => {
    // The pages draw with the design system's chart, which needs a browser; where "/" leads does not.
    vi.doMock('../explore/ExplorePage', () => ({ ExplorePage: () => null }))
    vi.doMock('../dashboards/DashboardsPage', () => ({ DashboardsPage: () => null }))
    const { router } = await import('../router')
    const goes = () => {
      try {
        void (router.routesByPath['/'].options.beforeLoad as unknown as () => void)()
      } catch (r) {
        const { to, search } = (r as { options: { to: string; search?: unknown } }).options
        return { to, search }
      }
      return null
    }
    expect(goes()).toEqual({ to: '/dashboards', search: { id: 'shop_overview' } })
    setRecording({ ...REC, landing: null })
    expect(goes()).toEqual({ to: '/explore', search: undefined })
    setRecording(null)
    expect(goes()).toEqual({ to: '/explore', search: undefined })
  })

  it('never says a recorded result was updated just now', () => {
    const said = renderToStaticMarkup(createElement(Age, { at: T }))
    expect(said).toContain('as recorded')
    expect(said).not.toContain('updated')
    setRecording(null)
    expect(renderToStaticMarkup(createElement(Age, { at: Date.now() }))).toContain('updated just now')
  })

  it('ends every time range at its instant', () => {
    // Show later from a range that ends at now: nothing is later. Live, it moves on.
    expect(shiftedRange('now-3h', 'now', 1, T, true)).toBeNull()
    expect(shiftedRange('now-3h', 'now', 1, T, false)).toEqual([String(T - 1.5 * 3600_000), String(T + 1.5 * 3600_000)])
    // A range that ends an hour before: moved later by half (1.5 h) it would pass the instant, so it stops there.
    expect(shiftedRange(String(T - 4 * 3600_000), String(T - 3600_000), 1, T, true)).toEqual([String(T - 3 * 3600_000), 'now'])
    // Earlier is not held when it does not say where it begins.
    expect(shiftedRange('now-3h', 'now', -1, T, true)).toEqual([String(T - 4.5 * 3600_000), String(T - 1.5 * 3600_000)])
    // A To typed after the instant is refused, saying when the recording ends; at or before it, it is taken.
    expect(afterRecording(String(T + 60_000), T, true, UTC)).toBe('This recording ends at 9 Dec 20:28. Set To at or before it, or "now".')
    expect(afterRecording('now', T, true, UTC)).toBeNull()
    expect(afterRecording(String(T - 60_000), T, true, UTC)).toBeNull()
    expect(afterRecording(String(T + 60_000), T, false, UTC)).toBeNull()
  })

  it('holds a range to what it recorded: presets, Show earlier, and the words for a range before it', () => {
    // No preset longer than the recording; live, all of them.
    expect(presetsFor(T, FROM)).toEqual(['15m', '1h', '6h', '24h'])
    expect(presetsFor(T, null)).toEqual([...PRESETS])
    // Show earlier stops where the metrics begin, as Show later stops at the instant.
    expect(shiftedRange('now-24h', 'now', -1, T, true, FROM)).toBeNull()
    expect(shiftedRange(String(FROM + 3600_000), String(FROM + 3 * 3600_000), -1, T, true, FROM)).toEqual([String(FROM), String(FROM + 2 * 3600_000)])
    // A step that would cross the start is held there, the range's length kept (half of 4 h is more than the 1 h left).
    expect(shiftedRange(String(FROM + 3600_000), String(FROM + 5 * 3600_000), -1, T, true, FROM)).toEqual([String(FROM), String(FROM + 4 * 3600_000)])
    expect(shiftedRange('now-3h', 'now', -1, T, true, FROM)).toEqual([String(T - 4.5 * 3600_000), String(T - 1.5 * 3600_000)])
    // Live it moves on, whatever it is given.
    expect(shiftedRange('now-24h', 'now', -1, T, false, FROM)).toEqual([String(T - 36 * 3600_000), String(T - 12 * 3600_000)])
    // A range that reaches before it says the earlier part is empty; one wholly before says so, with where it starts.
    expect(beforeRecording((T - 7 * 86_400_000) / 1000, T / 1000, T, FROM, UTC)).toBe('The recording holds 8 Dec 20:28 to 9 Dec 20:28; earlier is empty.')
    expect(beforeRecording((T - 30 * 86_400_000) / 1000, (T - 20 * 86_400_000) / 1000, T, FROM, UTC)).toBe('This range is before the recording, which starts 8 Dec 20:28.')
    expect(beforeRecording((T - 3600_000) / 1000, T / 1000, T, FROM, UTC)).toBeNull()
    expect(beforeRecording((T - 7 * 86_400_000) / 1000, T / 1000, T, null, UTC)).toBeNull()
  })

  it('reads nothing as live: "now" is its end, and ages count back from it', () => {
    expect(readRange('now-3h', 'now', T, UTC).text).toBe('9 Dec 17:28 to 20:28 (the recording\'s end), 3 h, UTC')
    expect(agoWords(51, T / 1000 - 51, T, true)).toEqual({ n: '51 s', rest: ' before the recording' })
    expect(agoWords(1, T / 1000 - 1, T, true).rest).not.toMatch(/just now/)
    setRecording(null)
    expect(readRange('now-3h', 'now', T, UTC).text).toBe('9 Dec 17:28 to 20:28 (now), 3 h, UTC')
    expect(agoWords(51, T / 1000 - 51, T, false)).toEqual({ n: '51 s', rest: ' ago' })
  })

  it('reads its refusals as what they are, from every API: not a fault, and never asked again', async () => {
    const body = (errorType: string) => ({ status: 'error', errorType, error: 'a sentence' })
    for (const [status, type] of [[404, 'not_recorded'], [405, 'read_only'], [410, 'recording_ended']] as const) {
      // The query API, control's dashboards and the ruler's monitors each have an error body of their own; a recording has one.
      for (const ask of [(c: PromClient) => c.queryRangeMatrix('up', 0, 60, 60), (c: PromClient) => c.dashboards({}), (c: PromClient) => listMonitors(c, 'all')]) {
        const e = await refusal(status, body(type), ask)
        expect(e, type).toMatchObject({ errorType: type, status })
        expect(errorKind(e)).toBe('recording')
        expect(shouldRetry(e, 0, 0, 60_000)).toBe(false)
        expect(errorAdvice(e, 1, 10, 'Ctrl')).not.toMatch(/report it|failed on its side|busy/)
      }
    }
    // Any other error in the same envelope is what it was: only a recording's three are its own.
    for (const ask of [(c: PromClient) => c.dashboards({}), (c: PromClient) => listMonitors(c, 'all')]) {
      expect(await refusal(404, body('not_found'), ask)).toMatchObject({ errorType: 'http', message: 'HTTP 404' })
    }
  })

  it('refuses in the reader\'s terms where a page would show an error', () => {
    const notRecorded = new PromApiError('not_recorded', 'Not in this recording: /api/v1/x was not recorded.', 404)
    const ended = new PromApiError('recording_ended', 'This recording ended on 2026-12-16T00:00:00.000Z.', 410)
    const readOnly = new PromApiError('read_only', 'This demo is a recording: nothing can be changed.', 405)
    // No mark, no path, no type, no status.
    for (const what of ['monitor', 'dashboard', 'monitors', 'dashboards', 'panel'] as const) {
      const html = renderToStaticMarkup(createElement(RecordingRefusal, { error: notRecorded, what, testId: 'r' }))
      expect(html, what).not.toContain('vz-mark')
      expect(html, what).not.toMatch(/\/api\/|not_recorded|HTTP|could not|failed/)
      expect(html, what).toContain('Not in this recording')
    }
    expect(refusalWords(notRecorded, 'monitor', 5).text).toBe('This recording has five monitors; this link names another.')
    expect(refusalWords(notRecorded, 'dashboard', 3).text).toBe('This recording has three dashboards; this link names another.')
    // One form of words for both, with the count and without it.
    for (const n of [5, null]) expect(refusalWords(notRecorded, 'monitor', n).text.replace(' as they stood', '').replaceAll('monitor', 'dashboard')).toBe(refusalWords(notRecorded, 'dashboard', n).text)
    expect(refusalWords(notRecorded, 'dashboard', null).text).not.toMatch(/deleted|another tenant/)
    expect(refusalWords(ended, 'monitor').title).toBe('This recording has ended')
    expect(refusalWords(readOnly, 'dashboard').title).toBe('Nothing can be changed here')
    // Explore's advice: what it can answer, and from when.
    expect(errorAdvice(notRecorded, 1, 10, 'Ctrl')).toMatch(/^This demo is a recording of one instant.*Nothing failed\. It answers any metric query from \d{1,2} Dec \d\d:\d\d on,/)
    expect(errorAdvice(ended, 1, 10, 'Ctrl')).toMatch(/has ended/)
    expect(errorAdvice(readOnly, 1, 10, 'Ctrl')).toMatch(/nothing in it can be changed/)
  })

  it('takes its limit for what it is: the query waits and is asked again once by itself, when the API said to; a live 429 is an error', () => {
    const limited = new PromApiError('rate_limited', 'Too many queries from this address: the demo answers 120 a minute to each.', 429, 60_000)
    // One way, however short the wait: the line of a busy API, with its retries that end, is a live deployment's.
    const soon = new PromApiError('rate_limited', limited.message, 429, 6_000)
    expect(shouldRetry(soon, 0, 0, 60_000)).toBe(false)
    setRecording(null)
    expect(shouldRetry(soon, 0, 0, 60_000)).toBe(true)
    setRecording(REC)
    vi.useFakeTimers()
    let asked = 0
    const plan = askAgainLater(limited, () => void asked++)!
    expect(plan.retryAt - performance.now()).toBe(60_000)
    vi.advanceTimersByTime(59_900)
    expect(asked).toBe(0)
    vi.advanceTimersByTime(200)
    expect(asked).toBe(1)
    vi.advanceTimersByTime(300_000)
    expect(asked).toBe(1)
    // Left before then, or another query in its place: not asked.
    askAgainLater(limited, () => void asked++)!.cancel()
    vi.advanceTimersByTime(300_000)
    expect(asked).toBe(1)
    // Said in the API's words, with when, and without a mark: there is nothing for the reader to do.
    const html = renderToStaticMarkup(createElement(LimitedState, { error: limited, retryAt: performance.now() + 56_000 }))
    expect(html).not.toContain('vz-mark')
    expect(html.replace(/<[^>]+>/g, '')).toBe('Waiting to ask againToo many queries from this address: the demo answers 120 a minute to each. Asked again in about a minute.56 s left')
    // Nothing else is asked again, on a recording or live.
    expect(askAgainLater(new PromApiError('unavailable', 'busy', 503), () => void asked++)).toBeNull()
    setRecording(null)
    expect(askAgainLater(limited, () => void asked++)).toBeNull()
    expect(errorAdvice(limited, 1, 10, 'Ctrl')).toBe('The API was busy. Run the query again in a moment.')
  })

  it('announces the limit once: the words of the status region stand still while the seconds run', () => {
    const error = new PromApiError('rate_limited', 'Too many queries from this address: the demo answers 120 a minute to each.', 429, 60_000)
    vi.useFakeTimers()
    const retryAt = performance.now() + 60_000
    const regions = new Set<string>()
    const seconds = new Set<string>()
    for (let s = 0; s <= 61; s++) {
      const html = renderToStaticMarkup(createElement(LimitedState, { error, retryAt }))
      const live = [...html.matchAll(/<(\w+)[^>]* (?:role="(?:status|alert)"|aria-live="[^"]*")[^>]*>(.*?)<\/\1>/g)]
      expect(live).toHaveLength(1)
      regions.add(live[0]![2]!)
      seconds.add(/<p aria-hidden="true"[^>]*>(.*?)<\/p>/.exec(html)![1]!.replace(/<[^>]+>/g, ''))
      vi.advanceTimersByTime(1000)
    }
    expect([...regions]).toEqual(['Too many queries from this address: the demo answers 120 a minute to each. Asked again in about a minute.'])
    expect([...seconds].slice(0, 2)).toEqual(['60 s left', '59 s left'])
    expect([...seconds].at(-1)).toBe('Asking now')
    expect(seconds.size).toBe(61)
  })

  it('writes the year of a date that a reader could take for another year\'s; live, as ever', () => {
    const jan2 = Date.UTC(2026, 0, 2)
    // "2 Jan" is read in the recording's year, and says which that is, in the field and in the sentence under it.
    expect(parseTime('2 Jan', T, UTC)).toBe(String(jan2))
    expect(timeText(String(jan2), T, UTC)).toBe('2 Jan 2026 00:00')
    expect(readRange(String(jan2), String(jan2 + 3600_000), T, UTC).text).toBe('2 Jan 2026 00:00 to 01:00, 1 h, UTC')
    expect(rangeWords(jan2 / 1000, jan2 / 1000 + 3600, T, UTC)).toBe('2 Jan 2026 00:00 to 01:00')
    // Close to the instant, and read in its year: without.
    expect(momentText(FROM / 1000, T, UTC)).toBe('8 Dec 20:28')
    // Read in another year: every date with its own.
    vi.setSystemTime(Date.UTC(2027, 1, 3))
    expect(beforeRecording(jan2 / 1000, jan2 / 1000 + 3600, T, FROM, UTC)).toBe('This range is before the recording, which starts 8 Dec 2026 20:28.')
    expect(readRange('now-3h', 'now', T, UTC).text).toBe('9 Dec 2026 17:28 to 20:28 (the recording\'s end), 3 h, UTC')
    // A head has one form whether the chart writes it or the page does, with the day also of the recording's last hours.
    const last = [T / 1000 - 3 * 3600, T / 1000] as const
    expect(rangeWords(...last, T, UTC)).toBe('9 Dec 2026 17:28 to 20:28')
    for (const [from, to] of [last, [FROM / 1000, T / 1000], [jan2 / 1000, jan2 / 1000 + 3600]] as const)
      expect(clockOf('UTC', () => Date.now()).range(from * 1000, to * 1000)).toBe(rangeWords(from, to, T, UTC))
    // What a field shows is read back as the same time.
    expect(parseTime(timeText(String(FROM), T, UTC), T, UTC)).toBe(String(FROM))
    setRecording(null)
    expect(timeText(String(jan2), T, UTC)).toBe('2 Jan 00:00')
    expect(momentText(FROM / 1000, T, UTC)).toBe('8 Dec 20:28')
  })

  it('says a range before it once for the page, and its limit in a banner without a mark', () => {
    const summary = { total: 10, answered: 10, failed: 0, waiting: 0 }
    const words = (before: boolean, s = summary) => renderToStaticMarkup(createElement(LoadSummaryText, { summary: s, before })).replace(/<[^>]+>/g, '')
    expect(words(false)).toBe('10 panels, all answered.')
    expect(words(true)).toBe('10 panels; the range is before the recording.')
    expect(words(true, { ...summary, answered: 4, waiting: 6 })).toBe('10 panels, 4 answered so far.')
    const error = new PromApiError('rate_limited', 'Too many queries from this address: the demo answers 120 a minute to each.', 429, 60_000)
    const banner = renderToStaticMarkup(createElement(LimitedBanner, { limited: { error, panels: 9, retryAt: performance.now() + 57_000 } }))
    expect(banner).toMatch(/^<div class="vz-banner"/)
    expect(banner).not.toMatch(/vz-mark/)
    expect(banner.replace(/<[^>]+>/g, '')).toBe('Too many queries from this address: the demo answers 120 a minute to each. The 9 panels it refused are asked again in 57 s.')
  })

})
