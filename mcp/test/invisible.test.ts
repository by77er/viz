/**
 * What shows as nothing is replaced, so that an agent sees that something was there. The characters are those of contracts/text.ts, which control
 * takes out of an application's name too; here they are written by their numbers, so that a change of that set cannot lose one unnoticed.
 */
import { describe, expect, it } from 'vitest'
import { clean } from '../src/untrusted'

const range = (from: number, to = from) => Array.from({ length: to - from + 1 }, (_, i) => from + i)
const HIDDEN = [
  ...range(0x00, 0x08), 0x0b, 0x0c, ...range(0x0e, 0x1f), ...range(0x7f, 0x84), ...range(0x86, 0x9f), 0xad, 0x34f, 0x61c, 0x115f, 0x1160, 0x17b4, 0x17b5, ...range(0x180b, 0x180f), ...range(0x200b, 0x200f),
  ...range(0x202a, 0x202e), ...range(0x2060, 0x206f), 0x3164, ...range(0xfe00, 0xfe0f), 0xfeff, 0xffa0, ...range(0xfff9, 0xfffb), ...range(0x1d173, 0x1d17a), ...range(0xe0000, 0xe01ef),
]

describe('characters that show as nothing', () => {
  it('each becomes one U+FFFD', () => {
    const wrong = HIDDEN.filter((c) => clean(`a${String.fromCodePoint(c)}b`) !== 'a\ufffdb')
    expect(wrong.map((c) => c.toString(16))).toEqual([])
  })

  it('a line break is a sign, a tab is a space, and other scripts and signs stay', () => {
    expect(clean('a\nb\r\nc\u2028d\u0085e\tf')).toBe('a ⏎ b ⏎ c ⏎ d ⏎ e f')
    for (const s of ['Агент', '監視エージェント', 'مراقب', 'निगरानी', '🤖 bot', '⠋ building']) expect(clean(s)).toBe(s)
  })
})
