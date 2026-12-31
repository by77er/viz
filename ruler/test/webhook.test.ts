/**
 * contracts/webhook.ts: where a webhook may point. The rule itself, as the two components that use
 * it see it; what the notifier does with an address it refuses is in `destinations.test.ts`.
 */
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { SHORTENED, webhookUrlProblem, WEBHOOK_URL_MAX } from '../../contracts/webhook'

const kindOf = (url: unknown) => webhookUrlProblem(url)?.kind ?? null

describe('where a webhook may point', () => {
  it('an https URL at a public host name, with any path, query and port', () => {
    for (const url of [
      'https://hooks.slack.com/services/T000/B000/XXXXXXXXXXXXXXXXXXXXXXXX', 'https://discord.com/api/webhooks/1/token', 'https://example.com', 'https://example.com:8443/a?b=c', 'https://example.com/a%23b?c=%23d',
      'https://viz-sink.team.workers.dev/hook', 'HTTPS://Hooks.Example.COM/x', 'https://bücher.example.com/x', 'https://a_b.example.com/x', 'https://example.com./x', 'https://xn--p1ai.xn--p1ai/',
      'https://127.0.0.1.nip.example.com/', 'https://10.example.com/', 'https://localhost.example.com/', `https://example.com/${'x'.repeat(WEBHOOK_URL_MAX - 20)}`,
    ]) expect(webhookUrlProblem(url), url).toBeNull()
  })

  it('no IP address, however it is written', () => {
    for (const host of [
      '127.0.0.1', '10.0.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '203.0.113.7', '127.0.0.1.', '127.1', '2130706433', '0x7f000001', '0x7f.0.0.1', '0177.0.0.1',
      '%31%32%37.0.0.1', '１２７.0.0.1', '127。0。0。1', '[::1]', '[::]', '[fe80::1]', '[fd00::1]', '[::ffff:127.0.0.1]', '[2001:db8::1]',
    ]) expect(webhookUrlProblem(`https://${host}/hook`), host).toMatchObject({ kind: 'unreachable', message: 'must name a public host, not an IP address' })
  })

  it('no IPv4 address in any mix of notations', () => {
    const part = (n: number, base: number) => (base === 16 ? `0x${n.toString(16)}` : base === 8 ? `0${n.toString(8)}` : String(n))
    const notation = fc.constantFrom(8, 10, 16)
    fc.assert(
      fc.property(fc.tuple(fc.nat(255), fc.nat(255), fc.nat(255), fc.nat(255)), fc.tuple(notation, notation, notation, notation), fc.integer({ min: 1, max: 4 }), fc.boolean(), ([a, b, c, d], bases, parts, dot) => {
        const last = [((a * 256 + b) * 256 + c) * 256 + d, (b * 256 + c) * 256 + d, c * 256 + d, d][parts - 1]!
        const host = [...[a, b, c].slice(0, parts - 1), last].map((n, i) => part(n, bases[i]!)).join('.') + (dot ? '.' : '')
        expect(webhookUrlProblem(`https://${host}/`), host).toMatchObject({ message: 'must name a public host, not an IP address' })
      }),
      { numRuns: 300 },
    )
  })

  it('no name that exists only inside a network, on this machine, or by convention', () => {
    for (const host of [
      'localhost', 'localhost.', 'LOCALHOST', 'app.localhost', 'intranet', 'hooks', 'com', 'printer.local', 'db.internal', 'metadata.google.internal', 'nas.lan', 'router.home', 'x.home.arpa', 'wiki.corp',
      'a.intranet', 'a.private', 'a.localdomain', 'hooks.test', 'hooks.invalid', 'hooks.example', 'abc.onion', 'abc.alt', 'a..example.com', '-.example.com', 'example.com..', `${'a'.repeat(64)}.example.com`,
      `${'a.'.repeat(130)}com`,
    ]) expect(kindOf(`https://${host}/hook`), host).toBe('unreachable')
  })

  it('no http, and no user name or password: these may work, so they are told apart from what cannot', () => {
    for (const url of ['http://hooks.example.com/x', 'http://hooks.example.com:9093/x', 'https://user@hooks.example.com/x', 'https://user:pass@hooks.example.com/x', 'https://:pass@hooks.example.com/x', 'https://hooks.slack.com@evil.example.com/x', `https://example.com/${'x'.repeat(WEBHOOK_URL_MAX)}`]) {
      expect(kindOf(url), url.slice(0, 80)).toBe('unsafe')
    }
    // What cannot be reached is that first of all.
    expect(kindOf('http://127.0.0.1/')).toBe('unreachable')
    expect(kindOf('https://user:pass@localhost/')).toBe('unreachable')
  })

  it('no fragment: it would never be sent', () => {
    for (const url of ['https://hooks.example.com/x#y', 'https://hooks.example.com/x#', 'https://hooks.example.com#y', 'https://hooks.example.com/?a=b#c']) {
      expect(webhookUrlProblem(url), url).toMatchObject({ kind: 'unsafe', message: 'must not have a fragment ("#" and what follows): it is never sent' })
    }
    expect(kindOf('https://127.0.0.1/#x')).toBe('unreachable')
  })

  it('not the shortened form viz shows, whatever a tool has made of it on its way back', () => {
    const shown = `https://hooks.example.com/${SHORTENED}#7f3a9c21${SHORTENED}`
    const [marked, unmarked] = [new URL(shown).href, `https://hooks.example.com/${SHORTENED}`]
    expect(marked).toBe('https://hooks.example.com/%E2%80%A6#7f3a9c21%E2%80%A6')
    const damaged = [
      shown, unmarked, marked, marked.toLowerCase(), new URL(unmarked).href, encodeURI(shown), `${shown} `, shown.replace(/#.*/, ''), new URL(shown.replace(/#.*/, '')).href, SHORTENED,
      // Sent as Latin-1, read as Latin-1 or CP1252, folded to ASCII, or left out.
      ...['?', '\u00e2\u0080\u00a6', '\u00e2\u20ac\u00a6', '...', ''].map((x) => shown.replaceAll(SHORTENED, x)),
    ]
    for (const url of damaged) expect(webhookUrlProblem(url), url).not.toBeNull()
    expect(damaged.slice(0, 10).map((url) => webhookUrlProblem(url)!.message)).toEqual(Array(10).fill('is the shortened form viz shows, not the address itself'))
  })

  it('nothing that is not a web address', () => {
    for (const v of [undefined, null, 7, {}, ['https://example.com'], '', 'hooks.example.com/x', '//hooks.example.com/x', 'https://', 'https://exa mple.com/', 'ftp://example.com/', 'file:///etc/passwd', 'javascript:alert(1)', 'data:text/plain,x', 'wss://example.com/']) {
      expect(kindOf(v), String(v)).toBe('invalid')
    }
  })

  it('an answer never quotes the address, says what is wrong after the field\'s name, and ends with what to do', () => {
    for (const url of ['http://hooks.example.com/T0K3N', 'https://T0K3N:T0K3N@hooks.example.com/T0K3N', 'https://T0K3N/T0K3N', 'https://10.0.0.1/T0K3N', 'T0K3N', 'https://T0K3N.internal/', `https://example.com/T0K3N${'x'.repeat(WEBHOOK_URL_MAX)}`, `https://example.com/T0K3N${SHORTENED}`, 'https://example.com/T0K3N#T0K3N']) {
      const p = webhookUrlProblem(url)!
      expect(`${p.message} ${p.fix} ${p.shown}`.toLowerCase(), url.slice(0, 60)).not.toContain('t0k3n')
      expect(p.message, url.slice(0, 60)).toMatch(/^(must|is) /)
      for (const says of [p.fix, p.shown ?? p.fix]) expect(says, 'one sentence').toMatch(/^[A-Z](?!.*\. ).*\.$/)
    }
  })
})
