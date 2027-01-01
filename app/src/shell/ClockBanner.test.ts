import { expect, it } from 'vitest'
import { wrongWords } from './ClockBanner'

it('says how far a device\'s clock is from viz\'s, from 30 s on', () => {
  expect(wrongWords(0)).toBeNull()
  expect(wrongWords(-29_900)).toBeNull()
  expect(wrongWords(-30_400)).toBe('30 s ahead')
  expect(wrongWords(59_800)).toBe('1 min behind')
  expect(wrongWords(-60_175)).toBe('1 min ahead')
  expect(wrongWords(-7_205_000)).toBe('2 h ahead')
  expect(wrongWords(3 * 86_400_000 + 200_000)).toBe('3 d behind')
})
