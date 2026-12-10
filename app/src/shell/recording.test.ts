import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it } from 'vitest'
import { PromApiError } from '../api/client'
import { errorAdvice, errorKind, shouldRetry } from '../api/errors'
import type { PublicSession } from '../api/public'
import { afterRecording, beforeRecording, PRESETS, presetsFor, shiftedRange } from '../explore/TimeRangeField'
import { Age } from '../explore/waiting'
import { fixedZone, readRange } from '../lib/timeInput'
import { isFrozen, now, recordingStart, setFrozenNow } from '../lib/clock'
import { LimitedBanner, LoadSummaryText } from '../dashboards/LoadSummary'
import { agoWords } from '../monitors/Status'
import { noticeText } from './AppShell'
import { RecordingRefusal, refusalWords } from './RecordingRefusal'
import { firstQuestions, RECORDING_SCOPES, publicView, recordingIdentity } from './session'

const T = Date.parse('2026-12-09T20:28:00Z')
const FROM = T - 86_400_000
const mode: PublicSession = { readOnly: true, tenant: 'demo', expiresAt: '2026-12-16T00:00:00.000Z', notice: 'A recording of the synthetic demo shop', frozenAt: '2026-12-09T20:28:00Z', heldFrom: '2026-12-08T20:28:00Z', landing: '/dashboards?id=shop_overview' }
const UTC = fixedZone(0)

describe('a recording (D97)', () => {
  afterEach(() => setFrozenNow(null))

  it('stands the clock at the recording\'s instant, and only then', () => {
    expect(isFrozen()).toBe(false)
    expect(Math.abs(now() - Date.now())).toBeLessThan(1000)
    setFrozenNow(T)
    expect(isFrozen()).toBe(true)
    expect(now()).toBe(T)
    setFrozenNow(Number.NaN)
    expect(isFrozen()).toBe(false)
    // Where its metrics begin: only on a recording, and only before its instant.
    setFrozenNow(T, FROM)
    expect(recordingStart()).toBe(FROM)
    setFrozenNow(T, T + 1)
    expect(recordingStart()).toBeNull()
    setFrozenNow(null, FROM)
    expect(recordingStart()).toBeNull()
  })

  it('never says a recorded result was updated just now', () => {
    expect(renderToStaticMarkup(createElement(Age, { at: Date.now() }))).toContain('updated just now')
    setFrozenNow(T)
    const said = renderToStaticMarkup(createElement(Age, { at: T }))
    expect(said).toContain('as recorded')
    expect(said).not.toContain('updated')
  })

  it('ends every time range at the recording\'s instant', () => {
    // Show later from a range that ends at now: nothing is later. Live, it moves on as before.
    expect(shiftedRange('now-3h', 'now', 1, T, true)).toBeNull()
    expect(shiftedRange('now-3h', 'now', 1, T, false)).toEqual([String(T - 1.5 * 3600_000), String(T + 1.5 * 3600_000)])
    // A range that ends an hour before: moved later by half (1.5 h) it would pass the instant, so it stops there.
    expect(shiftedRange(String(T - 4 * 3600_000), String(T - 3600_000), 1, T, true)).toEqual([String(T - 3 * 3600_000), 'now'])
    // Earlier is never held.
    expect(shiftedRange('now-3h', 'now', -1, T, true)).toEqual([String(T - 4.5 * 3600_000), String(T - 1.5 * 3600_000)])
    // A To typed after the instant is refused, saying when the recording ends; at or before it, it is taken.
    expect(afterRecording(String(T + 60_000), T, true, fixedZone(0))).toBe('This recording ends at 9 Dec 20:28. Set To at or before it, or "now".')
    expect(afterRecording('now', T, true, fixedZone(0))).toBeNull()
    expect(afterRecording(String(T - 60_000), T, true, fixedZone(0))).toBeNull()
    expect(afterRecording(String(T + 60_000), T, false, fixedZone(0))).toBeNull()
  })

  it('lets every tab in as its tenant, read-only, with no key', () => {
    const who = recordingIdentity(mode)
    expect(who).toEqual({ tenant: 'demo', subject: '', kind: 'recording', name: null, scopes: RECORDING_SCOPES })
    expect(who.scopes).not.toContain('monitors:ack')
    expect(who.scopes).not.toContain('admin')
    expect(publicView(false, { status: 'in', identity: who }, mode)).toEqual(mode)
  })

  it('says what it is and as of when, in the app\'s date style and the reader\'s zone', () => {
    // The time and its zone held together by a no-break space, so "UTC" never sits alone on a line (review 2 n1); synthetic, as the descriptor says (n2).
    expect(noticeText(mode)).toMatch(/^A recording of the synthetic demo shop as of \d{1,2} Dec \d\d:\d\d\u00a0UTC([+−]\d+(:\d\d)?)?\.$/)
    // Public read mode (D93) shows its notice as it is.
    expect(noticeText({ ...mode, frozenAt: undefined, notice: 'This is a public demo.' })).toBe('This is a public demo.')
  })

  it('reads its refusals as what they are: not a fault, and never asked again', () => {
    const notRecorded = new PromApiError('not_recorded', 'Not in this recording: /api/v1/x was not recorded.', 404)
    const ended = new PromApiError('recording_ended', 'This recording ended on 2026-12-16T00:00:00.000Z.', 410)
    const readOnly = new PromApiError('read_only', 'This demo is a recording: nothing can be changed.', 405)
    for (const e of [notRecorded, ended, readOnly]) {
      expect(errorKind(e)).toBe('recording')
      expect(shouldRetry(e, 0, 0, 60_000)).toBe(false)
      expect(errorAdvice(e, 1, 10, 'Ctrl')).not.toMatch(/report it|failed on its side|busy/)
    }
    // Where a page would show an error: no mark, no path, no type, no status; what is so, and in the reader's terms (review 2 M1).
    for (const what of ['monitor', 'dashboard', 'monitors', 'dashboards', 'panel'] as const) {
      const html = renderToStaticMarkup(createElement(RecordingRefusal, { error: notRecorded, what, testId: 'r' }))
      expect(html, what).not.toContain('vz-mark')
      expect(html, what).not.toMatch(/\/api\/|not_recorded|HTTP|could not|failed/)
      expect(html, what).toContain('Not in this recording')
    }
    expect(refusalWords(notRecorded, 'monitor', 5).text).toBe('This demo recorded five monitors; this link names another.')
    expect(refusalWords(notRecorded, 'dashboard', 3).text).toBe('This recording has three dashboards; this link names another.')
    expect(refusalWords(notRecorded, 'dashboard', null).text).not.toMatch(/deleted|another tenant/)
    expect(refusalWords(ended, 'monitor').title).toBe('This recording has ended')
    expect(refusalWords(readOnly, 'dashboard').title).toBe('Nothing can be changed here')
    expect(errorAdvice(notRecorded, 1, 10, 'Ctrl')).toMatch(/^This demo is a recording of one instant.*Nothing failed/)
    expect(errorAdvice(ended, 1, 10, 'Ctrl')).toMatch(/has ended/)
    expect(errorAdvice(readOnly, 1, 10, 'Ctrl')).toMatch(/nothing in it can be changed/)
    // A plain 404 from a live API is still a fault.
    expect(errorKind(new PromApiError('not_found', 'not found', 404))).not.toBe('recording')
  })

  it('holds a range to what it recorded: presets, Show earlier, and the words for a range before it (review 2 M2)', () => {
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

  it('reads nothing as live: "now" is the recording\'s end, and ages count back from it (review 2 m1)', () => {
    expect(readRange('now-3h', 'now', T, UTC).text).toBe('9 Dec, 17:28 to 20:28 (now), 3 h, UTC')
    setFrozenNow(T, FROM)
    expect(readRange('now-3h', 'now', T, UTC).text).toBe('9 Dec, 17:28 to 20:28 (the recording\'s end), 3 h, UTC')
    expect(agoWords(51, T / 1000 - 51, T, true)).toEqual({ n: '51 s', rest: ' before the recording' })
    expect(agoWords(51, T / 1000 - 51, T, false)).toEqual({ n: '51 s', rest: ' ago' })
    expect(agoWords(1, T / 1000 - 1, T, true).rest).not.toMatch(/just now/)
  })

  it('asks no whoami of a recording: the descriptor first, then whoami only elsewhere (review 2 m4)', async () => {
    const asked: string[] = []
    const ask = (pub: PublicSession | null) => firstQuestions(async () => (asked.push('public'), pub), async () => (asked.push('whoami'), 'who'))
    expect(await ask(mode)).toEqual({ pub: mode, outcome: null })
    expect(asked).toEqual(['public'])
    asked.length = 0
    const live = { ...mode, frozenAt: undefined, heldFrom: undefined }
    expect(await ask(live)).toEqual({ pub: live, outcome: 'who' })
    expect(asked).toEqual(['public', 'whoami'])
    asked.length = 0
    expect(await ask(null)).toEqual({ pub: null, outcome: 'who' })
    expect(asked).toEqual(['public', 'whoami'])
  })

  it('gives a limit its own wait, not "busy" (review 2 m3)', () => {
    const limited = new PromApiError('rate_limited', 'Too many queries from this address: the demo answers 120 a minute to each.', 429, 60_000)
    expect(errorAdvice(limited, 1, 10, 'Ctrl')).toBe('Run the query again in 60 s.')
    expect(errorAdvice(new PromApiError('unavailable', 'busy', 503), 1, 10, 'Ctrl')).toMatch(/busy/)
  })

  it('says a range before the recording once, for the page, and a limit in a banner (review 3 N3-1, N3-4)', () => {
    const summary = { total: 10, answered: 10, failed: 0, waiting: 0, limited: null }
    const words = (before: boolean, s = summary) => renderToStaticMarkup(createElement(LoadSummaryText, { summary: s, before })).replace(/<[^>]+>/g, '')
    expect(words(false)).toBe('10 panels, all answered.')
    expect(words(true)).toBe('10 panels; the range is before the recording.')
    expect(words(true, { ...summary, answered: 4, waiting: 6 })).toBe('10 panels, 4 answered so far.')
    // The panels themselves say only that nothing matched (PanelView's Empty): no copy of the range's sentence.
    const error = new PromApiError('rate_limited', 'Too many queries from this address: the demo answers 120 a minute to each.', 429, 60_000)
    const banner = renderToStaticMarkup(createElement(LimitedBanner, { limited: { error, panels: 9, retryAt: performance.now() + 57_000 } }))
    expect(banner).toMatch(/^<div class="vz-banner"/)
    expect(banner).not.toMatch(/vz-mark/)
    expect(banner.replace(/<[^>]+>/g, '')).toBe('Too many queries from this address: the demo answers 120 a minute to each. The 9 panels it refused are asked again in 57 s.')
  })
})
