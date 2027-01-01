import { beforeEach, expect, it, vi } from 'vitest'
import { forgetDraft, keepDraft, readDraft } from './draft'

const store = new Map<string, string>()
beforeEach(() => {
  store.clear()
  vi.stubGlobal('sessionStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) })
})

it('keeps what is typed over a query, for that query only', () => {
  keepDraft('up', 'rate(up[5m])')
  expect(readDraft('up')).toEqual({ of: 'up', text: 'rate(up[5m])' })
  expect(readDraft('down')).toBeNull()
  forgetDraft()
  expect(readDraft('up')).toBeNull()
})
it('keeps nothing when the query is as it was', () => {
  keepDraft('up', 'rate(up[5m])')
  keepDraft('up', 'up')
  expect(store.size).toBe(0)
})
