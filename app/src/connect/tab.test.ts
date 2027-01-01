import { beforeEach, describe, expect, it, vi } from 'vitest'
import { KEY_STORE } from '../shell/session'
import { dropSent, dropShown, keepSent, keepShown, tabKey, wasSent } from './tab'

const ONE = '?client_id=one&state=a'
const OTHER = '?client_id=two&state=b'
let kept: Map<string, string>
beforeEach(() => {
  kept = new Map()
  vi.stubGlobal('sessionStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) })
  vi.stubGlobal('window', { opener: null })
})

describe('an approval that was sent from this tab and has no answer', () => {
  it('is known to the page that is loaded again with the same request, and to no other request', async () => {
    expect(await wasSent(ONE)).toBe(false)
    await keepSent(ONE)
    expect([await wasSent(ONE), await wasSent(OTHER)]).toEqual([true, false])
    dropSent()
    expect(await wasSent(ONE)).toBe(false)
  })

  it('is kept as a hash, with nothing of the request in it', async () => {
    await keepSent(ONE)
    expect([...kept.values()].join()).toMatch(/^[0-9a-f]{64}$/)
  })

  it('says nothing about the key: a tab where one was sent is still asked for its key, or not, by the same rule', async () => {
    kept.set(KEY_STORE, 'viz_key')
    await keepShown(ONE)
    await keepSent(ONE)
    expect(await tabKey(ONE)).toEqual({ key: 'viz_key', changed: false })
    expect(await tabKey(OTHER)).toEqual({ key: '', changed: true })
    dropSent()
    expect(await tabKey(OTHER)).toEqual({ key: '', changed: true })
    dropShown()
    expect(await tabKey(OTHER)).toEqual({ key: 'viz_key', changed: false })
  })

  it('a tab without storage has none, and the page goes on', async () => {
    const refuse = () => {
      throw new Error('denied')
    }
    vi.stubGlobal('sessionStorage', { getItem: refuse, setItem: refuse, removeItem: refuse })
    await keepSent(ONE)
    dropSent()
    expect(await wasSent(ONE)).toBe(false)
  })
})
