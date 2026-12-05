import { describe, expect, it } from 'vitest'
import { isReleased, RELEASED_VIEWS } from './released'

// The release switch (D78): every view is listed since the fifth design re-review, in the navigation's order.
describe('released views', () => {
  it('lists Explore, Dashboards, Monitors, Help and Settings, in that order', () => {
    expect(RELEASED_VIEWS).toEqual(['explore', 'dashboards', 'monitors', 'help', 'settings'])
  })
  it('says each of them is released', () => {
    for (const v of ['explore', 'dashboards', 'monitors', 'help', 'settings'] as const) expect(isReleased(v)).toBe(true)
  })
})
