import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it } from 'vitest'
import { PromApiError } from '../api/client'
import { errorAdvice, errorKind, shouldRetry } from '../api/errors'
import type { PublicSession } from '../api/public'
import { afterRecording, shiftedRange } from '../explore/TimeRangeField'
import { Age } from '../explore/waiting'
import { fixedZone } from '../lib/timeInput'
import { isFrozen, now, setFrozenNow } from '../lib/clock'
import { noticeText } from './AppShell'
import { RECORDING_SCOPES, publicView, recordingIdentity } from './session'

const T = Date.parse('2026-12-09T20:28:00Z')
const mode: PublicSession = { readOnly: true, tenant: 'demo', expiresAt: '2026-12-16T00:00:00.000Z', notice: 'A recording of the demo shop', frozenAt: '2026-12-09T20:28:00Z', landing: '/dashboards?id=shop_overview' }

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
    expect(noticeText(mode)).toMatch(/^A recording of the demo shop as of \d{1,2} Dec \d\d:\d\d UTC([+−]\d+(:\d\d)?)?\.$/)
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
    expect(errorAdvice(notRecorded, 1, 10, 'Ctrl')).toMatch(/^This demo is a recording of one instant.*Nothing failed/)
    expect(errorAdvice(ended, 1, 10, 'Ctrl')).toMatch(/has ended/)
    expect(errorAdvice(readOnly, 1, 10, 'Ctrl')).toMatch(/nothing in it can be changed/)
    // A plain 404 from a live API is still a fault.
    expect(errorKind(new PromApiError('not_found', 'not found', 404))).not.toBe('recording')
  })
})
