import { afterEach, describe, expect, it } from 'vitest'
import { isFrozen, now, readerNow, recordingStart } from './clock'
import { parseRecording, recording, setRecording } from './recording'

const descriptor = {
  readOnly: true,
  tenant: 'demo',
  notice: 'A made-up shop in a payments outage',
  frozenAt: '2026-12-09T20:28:00Z',
  expiresAt: '2026-12-16T00:00:00Z',
  heldFrom: '2026-12-08T19:28:00Z',
  landing: '/dashboards?id=shop_overview',
  examples: [{ title: 'Targets up', query: 'sum(up)' }],
}
const read = (over: Record<string, unknown> = {}) => parseRecording(JSON.stringify({ ...descriptor, ...over }))

describe('what a recording says it is (recording.ts)', () => {
  it('is read from the descriptor, its instants as Unix ms', () => {
    expect(read()).toEqual({
      tenant: 'demo',
      notice: 'A made-up shop in a payments outage',
      frozenAt: Date.UTC(2026, 11, 9, 20, 28),
      expiresAt: Date.UTC(2026, 11, 16),
      heldFrom: Date.UTC(2026, 11, 8, 19, 28),
      landing: '/dashboards?id=shop_overview',
      examples: [{ title: 'Targets up', q: 'sum(up)' }],
    })
    // What it may leave out.
    expect(read({ heldFrom: undefined, landing: undefined, examples: undefined })).toMatchObject({ heldFrom: null, landing: null, examples: [] })
  })

  it('is nothing at all when it is not whole: the app is then live', () => {
    for (const json of [null, undefined, '', 'null', '"demo"', '{', '[]', '{}']) expect(parseRecording(json), String(json)).toBeNull()
    for (const over of [{ readOnly: false }, { readOnly: 'true' }, { tenant: '' }, { tenant: 7 }, { notice: undefined }, { frozenAt: undefined }, { frozenAt: 'yesterday' }, { frozenAt: 1796850480000 }, { expiresAt: undefined }, { expiresAt: 'never' }]) {
      expect(read(over), JSON.stringify(over)).toBeNull()
    }
  })

  it('opens only a page of this app, and holds nothing after its instant', () => {
    for (const landing of ['//elsewhere.example/', 'https://elsewhere.example/', 'javascript:alert(1)', '/\\elsewhere.example', 'dashboards', '/a b', 7]) expect(read({ landing })?.landing, String(landing)).toBeNull()
    expect(read({ landing: '/monitors' })?.landing).toBe('/monitors')
    expect(read({ heldFrom: '2026-12-10T00:00:00Z' })?.heldFrom).toBeNull()
    expect(read({ heldFrom: 'long ago' })?.heldFrom).toBeNull()
    expect(read({ notice: 'x'.repeat(1000) })?.notice).toHaveLength(200)
  })

  it('offers only examples that are whole, and not a page of them', () => {
    expect(read({ examples: 'sum(up)' })?.examples).toEqual([])
    expect(read({ examples: [null, 'up', { title: 'No query' }, { title: '', query: 'up' }, { title: 'Up', query: 7 }, { title: 'Up', query: 'up' }] })?.examples).toEqual([{ title: 'Up', q: 'up' }])
    expect(read({ examples: Array.from({ length: 30 }, () => ({ title: 'Up', query: 'up' })) })?.examples).toHaveLength(8)
  })
})

describe('the app\'s clock (clock.ts)', () => {
  afterEach(() => setRecording(null))

  it('is the wall clock on a live deployment, which is what the app is without a descriptor', () => {
    expect(recording()).toBeNull()
    expect(isFrozen()).toBe(false)
    expect(Math.abs(now() - Date.now())).toBeLessThan(1000)
    expect(recordingStart()).toBeNull()
  })

  it('stands at a recording\'s instant', async () => {
    setRecording(read())
    expect(isFrozen()).toBe(true)
    expect(now()).toBe(Date.UTC(2026, 11, 9, 20, 28))
    await new Promise((r) => setTimeout(r, 5))
    expect(now()).toBe(Date.UTC(2026, 11, 9, 20, 28))
    expect(recordingStart()).toBe(Date.UTC(2026, 11, 8, 19, 28))
    // The reader is in another day than the recording: what a chart needs to know to write its dates.
    expect(Math.abs(readerNow() - Date.now())).toBeLessThan(1000)
  })
})
