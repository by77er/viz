import { describe, expect, it } from 'vitest'
import { webAddress } from './webAddress'

describe('text is a link only when it is a web address', () => {
  it('an absolute http or https address is one', () => {
    for (const a of ['https://runbooks.example.com/checkout/5xx', 'http://wiki.example.com:8080/page?id=7#memory', 'HTTPS://RUNBOOKS.EXAMPLE.COM/A']) expect(webAddress(a), a).toBe(a)
    expect(webAddress('  https://runbooks.example.com/a \n')).toBe('https://runbooks.example.com/a')
  })
  it('anything else is not: a word, a path, another scheme, an address without a host', () => {
    for (const a of ['', 'Runbooks, page 12', 'runbooks/memory.md', '/runbooks/memory', '//runbooks.example.com/a', 'runbooks.example.com/a', 'mailto:oncall@example.com', 'ftp://files.example.com/a', 'data:,memory', 'https:', 'https://', 'see https://runbooks.example.com/a'])
      expect(webAddress(a), a).toBeNull()
  })
})
