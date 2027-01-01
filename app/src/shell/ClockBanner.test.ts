import { expect, it } from 'vitest'
import { wrongWords } from './ClockBanner'

it('says how far a device\'s clock is from viz\'s, from 30 s on', () => {
  expect(wrongWords(0)).toBeNull()
  expect(wrongWords(-29_900)).toBeNull()
  expect(wrongWords(-30_400)).toEqual({ by: '30 s', way: 'ahead' })
  expect(wrongWords(59_800)).toEqual({ by: '1 min', way: 'behind' })
  expect(wrongWords(-60_175)).toEqual({ by: '1 min', way: 'ahead' })
  expect(wrongWords(-7_205_000)).toEqual({ by: '2 h', way: 'ahead' })
  expect(wrongWords(3 * 86_400_000 + 200_000)).toEqual({ by: '3 d', way: 'behind' })
})
