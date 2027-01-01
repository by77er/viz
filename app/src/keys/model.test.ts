import { describe, expect, it } from 'vitest'
import type { ApiKey } from '../api/keys'
import { fixedZone } from '../lib/timeInput'
import { ago, canWords, DEFAULT_OVERLAP, FIRST_ROWS, rowsInWindow, isLastAdmin, isThisTab, kvRefusedWords, lastAdminRule, lastAdminWords, listText, masked, mayManage, mayRotate, noStandingAdminWords, OVERLAP, overlapChoices, SCOPE_INFO, stateWords, usedWords, when } from './model'

const NOW = Date.UTC(2026, 11, 4, 14, 10)
const UTC = fixedZone(0)
const key = (over: Partial<ApiKey> = {}): ApiKey => ({
  id: 'k_a',
  name: 'owner',
  kind: 'key',
  scopes: ['admin', 'read'],
  prefix: 'viz_AAAAAAAAAAAAAAAA',
  createdAt: Date.UTC(2026, 11, 1, 9, 0),
  createdBy: { subject: 'key:k_first', kind: 'key', name: 'first admin key' },
  expiresAt: null,
  expired: false,
  disabled: false,
  rotatedAt: null,
  previousSecretValidUntil: null,
  lastUsedAt: null,
  samples24h: null,
  ...over,
})

describe('the last admin key (control guardLastAdmin, D84)', () => {
  it('is the one enabled, unexpired admin key; another live admin key frees it', () => {
    const a = key()
    const reader = key({ id: 'k_r', name: 'grafana', scopes: ['read'] })
    expect(isLastAdmin(a, [a, reader], NOW)).toBe(true)
    expect(isLastAdmin(reader, [a, reader], NOW)).toBe(false)
    const b = key({ id: 'k_b', name: 'second admin' })
    expect(isLastAdmin(a, [a, b], NOW)).toBe(false)
  })
  it('a disabled, expired, or soon-expiring second admin key does not count; a disabled or expired key is never the last', () => {
    const a = key()
    expect(isLastAdmin(a, [a, key({ id: 'k_b', disabled: true })], NOW)).toBe(true)
    expect(isLastAdmin(a, [a, key({ id: 'k_b', expiresAt: NOW - 1 })], NOW)).toBe(true)
    // An admin key that expires never stands in for the last one with no expiry, however long it lasts (review d83-keys-r2, N-1).
    for (const ms of [6 * 60_000, 2 * 3_600_000, 90 * 86_400_000, 365 * 86_400_000]) {
      const b = key({ id: 'k_b', name: 'expiring admin', expiresAt: NOW + ms })
      expect(lastAdminRule(a, [a, b], NOW), String(ms)).toBe('standing')
      // ...and the expiring key itself may go.
      expect(isLastAdmin(b, [a, b], NOW)).toBe(false)
    }
    expect(lastAdminWords(a, [a, key({ id: 'k_b', name: 'expiring admin', expiresAt: NOW + 3 * 3_600_000 })], NOW)).toMatch(/last admin key with no expiry.*“expiring admin” expires \(\d\d:\d\d\), so it does not count\./)
    // A tenant with no standing admin key keeps the hour rule: within the hour it does not count (d83-keys, m-3); after it, it does.
    const a2 = key({ expiresAt: NOW + 86_400_000 })
    const brief = key({ id: 'k_b', name: 'brief', expiresAt: NOW + 6 * 60_000 })
    expect(lastAdminRule(a2, [a2, brief], NOW)).toBe('usable')
    expect(lastAdminWords(a2, [a2, brief], NOW)).toContain('“brief” expires within the hour, so it does not count.')
    expect(isLastAdmin(a2, [a2, key({ id: 'k_b', expiresAt: NOW + 3_600_001 })], NOW)).toBe(false)
    expect(isLastAdmin(a2, [a2, key({ id: 'k_b', expiresAt: NOW + 3_600_000 })], NOW)).toBe(true)
    expect(isLastAdmin(key({ disabled: true }), [key({ disabled: true })], NOW)).toBe(false)
    expect(isLastAdmin(key({ expiresAt: NOW - 1, expired: true }), [key({ expiresAt: NOW - 1, expired: true })], NOW)).toBe(false)
  })
  it('an admin key whose secret this page knows it never received does not count (review d83-keys-r2, N-4)', () => {
    const a = key()
    const lost = key({ id: 'k_lost', name: 'made, answer lost' })
    expect(isLastAdmin(a, [a, lost], NOW)).toBe(false)
    expect(isLastAdmin(a, [a, lost], NOW, ['k_lost'])).toBe(true)
    expect(lastAdminWords(a, [a, lost], NOW, ['k_lost'])).toContain('“made, answer lost” does not count either: this page knows its secret never reached it or was not confirmed saved.')
    // The unsaved key itself is still guarded by the other: the mark only stops it standing in for another.
    expect(isLastAdmin(lost, [a, lost], NOW, ['k_lost'])).toBe(false)
  })
  it('a tenant with no admin key without an expiry is warned, naming the admin key that lasts longest (review d83-keys-r3, N3-2)', () => {
    const standing = key()
    const year = key({ id: 'k_y', name: 'year admin', expiresAt: NOW + 365 * 86_400_000 })
    const brief = key({ id: 'k_b', name: 'brief admin', expiresAt: NOW + 2 * 3_600_000 })
    const reader = key({ id: 'k_r', name: 'grafana', scopes: ['read'] })
    expect(noStandingAdminWords([standing, year, brief], NOW, [], UTC)).toBeNull()
    expect(noStandingAdminWords([year, brief, reader], NOW, [], UTC)).toBe('Every admin key of this tenant expires. Once the last of its 2 admin keys, “year admin”, expires (4 Dec 2027 14:10), nobody will be able to manage it. Make an admin key with no expiry now; the tenant then keeps one.')
    expect(noStandingAdminWords([brief, reader], NOW, [], UTC)).toContain('Once the only admin key, “brief admin”, expires (16:10)')
    // A disabled standing key, or one whose secret the page never received, does not count.
    expect(noStandingAdminWords([key({ disabled: true }), brief], NOW, [], UTC)).toContain('“brief admin”')
    expect(noStandingAdminWords([standing, brief], NOW, ['k_a'], UTC)).toContain('“brief admin”')
    // No usable admin key: nothing to warn about here.
    expect(noStandingAdminWords([reader], NOW, [], UTC)).toBeNull()
  })
  it('kv "refused" is said as not working, with what to do, never as a delay (review d83-keys-r4, N4-1)', () => {
    expect(kvRefusedWords('create', 'ingest', null, NOW, UTC)).toBe('“ingest” was made, but it cannot be used: viz could not pass it on to the services that check keys. Delete it and make another. If this happens again, tell whoever runs viz for you (its operator, or your administrator), with the time; viz records it in its audit log as “kv.refused”.')
    // In the person's terms, and names whom to tell (design review r5, m-r5-2).
    for (const w of ['create', 'rotate', 'enable'] as const) {
      const t = kvRefusedWords(w, 'x', null, NOW, UTC)
      expect(t).not.toMatch(/control|data path|report it/i)
      expect(t).toMatch(/its operator, or your administrator/)
    }
    expect(kvRefusedWords('rotate', 'owner', NOW + 3_600_000, NOW, UTC)).toContain('The old secret works until 15:10; rotate again before then.')
    expect(kvRefusedWords('rotate', 'owner', null, NOW, UTC)).toContain('Rotate again.')
    expect(kvRefusedWords('enable', 'grafana', null, NOW, UTC)).toMatch(/^“grafana” is enabled, but it cannot be used/)
    for (const w of ['create', 'rotate', 'enable'] as const) expect(kvRefusedWords(w, 'x', null, NOW, UTC)).not.toMatch(/wait/i)
  })
  it('the text form counts unsaved keys as the screen does (design review r4, m-r4-3)', () => {
    const owner = key({ expiresAt: NOW + 86_400_000 })
    const fresh = key({ id: 'k_new', name: 'new standing admin' })
    const t = (unsaved: string[]) => listText([owner, fresh], 'acme', NOW, () => false, () => false, UTC, unsaved)
    expect(t([])).not.toContain('Every admin key of this tenant expires.')
    expect(t(['k_new'])).toContain('Every admin key of this tenant expires.')
    expect(noStandingAdminWords([owner, fresh], NOW, ['k_new'], UTC)).not.toBeNull()
  })
  it('rotation: a day by default; never "end it now" for a guarded key; not offered for an expired key', () => {
    expect(DEFAULT_OVERLAP).toBe('24h')
    expect(OVERLAP.find((x) => x.id === DEFAULT_OVERLAP)!.seconds).toBe(86_400)
    expect(overlapChoices(true).map((x) => x.id)).toEqual(['1h', '24h', '7d'])
    expect(overlapChoices(true).every((x) => x.seconds >= 3600)).toBe(true)
    expect(overlapChoices(false).map((x) => x.id)).toEqual(['1h', '24h', '7d', 'now'])
    expect(mayRotate(key(), NOW)).toBe(true)
    expect(mayRotate(key({ disabled: true }), NOW)).toBe(true)
    expect(mayRotate(key({ expiresAt: NOW - 1 }), NOW)).toBe(false)
    expect(mayRotate(key({ expired: true }), NOW)).toBe(false)
  })
})

describe('words', () => {
  it('state: enabled, until, the old secret, disabled, expired', () => {
    expect(stateWords(key(), NOW, UTC).words).toBe('Enabled')
    expect(stateWords(key({ expiresAt: Date.UTC(2027, 2, 4, 14, 10) }), NOW, UTC).words).toBe('Enabled until 4 Mar 2027 14:10')
    expect(stateWords(key({ previousSecretValidUntil: NOW + 3_600_000 }), NOW, UTC).words).toBe('Enabled. The old secret works until 15:10')
    expect(stateWords(key({ disabled: true, expiresAt: NOW - 1 }), NOW, UTC)).toEqual({ state: 'disabled', words: 'Disabled' })
    expect(stateWords(key({ expiresAt: Date.UTC(2026, 11, 3, 8, 0), expired: true }), NOW, UTC)).toEqual({ state: 'expired', words: 'Expired 3 Dec 08:00' })
  })
  it('ages as the system writes them; a use that is not known is "Unknown", never "Never" (design review B1)', () => {
    expect(ago(NOW - 2000, NOW)).toBe('just now')
    expect(ago(NOW - 12_000, NOW)).toBe('12 s ago')
    expect(ago(NOW - 14 * 60_000, NOW)).toBe('14 min ago')
    expect(ago(NOW - 3 * 3_600_000, NOW)).toBe('3 h ago')
    expect(ago(Date.UTC(2026, 10, 17, 9, 30), NOW, UTC)).toBe('17 Nov 09:30')
    expect(usedWords(key(), NOW)).toBe('Unknown')
    expect(usedWords(key({ lastUsedAt: NOW - 60_000 }), NOW)).toBe('1 min ago')
    expect(when(Date.UTC(2025, 10, 17, 9, 30), NOW, UTC)).toBe('17 Nov 2025 09:30')
  })
  it('a secret is masked to "viz_" and its last four characters', () => {
    const secret = 'viz_AbCdEfGhIjKlMnOp_0123456789abcdefghij0123456789ABCDEFGH4f2a'
    expect(masked(secret)).toBe('viz_••••4f2a')
    expect(masked(secret)).not.toContain('AbCd')
  })
  it('what a key can do, in words (design review M1)', () => {
    expect(canWords(['read', 'admin'])).toBe('Read your metrics, logs and traces; Manage this tenant')
    expect(canWords(['dashboards:apply', 'write'])).toBe('Send data; Change dashboards by itself, without asking')
    expect(canWords(['future:scope'])).toBe('future:scope')
    expect(canWords([])).toBe('Nothing')
  })
  it('every scope control knows has words', () => {
    expect(SCOPE_INFO.map((s) => s.scope).sort()).toEqual(['admin', 'dashboards:apply', 'dashboards:read', 'dashboards:write', 'monitors:ack', 'monitors:read', 'monitors:write', 'read', 'write'])
  })
})

describe('who', () => {
  it('this tab\'s key is found by its public part, or by whoami\'s subject', () => {
    const k = key()
    expect(isThisTab(k, 'viz_AAAAAAAAAAAAAAAA_…', null)).toBe(true)
    expect(isThisTab(k, 'viz_AAAAAAAAAAAAAAAB_…', null)).toBe(false)
    expect(isThisTab(k, '', { tenant: 't', subject: 'key:k_a', kind: 'key', name: 'owner', scopes: [] })).toBe(true)
  })
  it('only a key with admin may manage keys; an unknown identity is not a no', () => {
    expect(mayManage(null)).toBeNull()
    expect(mayManage({ tenant: 't', subject: 's', kind: 'key', name: null, scopes: ['read', 'dashboards:apply'] })).toBe(false)
    expect(mayManage({ tenant: 't', subject: 's', kind: 'key', name: null, scopes: ['admin'] })).toBe(true)
  })
})

describe('the text form', () => {
  it('says what the table says, and which key is the last admin key', () => {
    const a = key()
    const r = key({ id: 'k_r', name: 'grafana', scopes: ['read'], prefix: 'viz_R', disabled: true, createdBy: { subject: 'key:k_a', kind: 'key', name: 'owner' } })
    const t = listText([a, r], 'acme', NOW, (k) => k.id === 'k_a', (s) => s === 'key:k_a', UTC)
    expect(t.split('\n')[0]).toBe('2 keys in acme, oldest first. viz does not record yet when a key was last used.')
    expect(t).toContain("owner (viz_AAAAAAAAAAAAAAAA, this tab's key): a key. Can: manage this tenant (admin), read your metrics, logs and traces (read). Enabled. Created 1 Dec 09:00 by first admin key. It is the last admin key")
    // As the table says it (design review m7): made by this tab's key.
    expect(t).toContain("grafana (viz_R): a key. Can: read your metrics, logs and traces (read). Disabled. Created 1 Dec 09:00 by this tab's key.")
  })
  it('says when each key was last used once control knows it of any (APP-F23)', () => {
    const t = listText([key(), key({ id: 'k_r', name: 'ingest', lastUsedAt: NOW - 3 * 3_600_000 })], 'acme', NOW, () => false, () => false, UTC)
    expect(t.split('\n')[0]).toBe('2 keys in acme, oldest first. Last used is updated every hour and does not count Settings.')
    expect(t).toContain('Last used: Unknown.')
    expect(t).toContain('Last used: 3 h ago.')
  })
})

describe('the first frame of the list (design review r4 R4-B1; round 6)', () => {
  it('holds the rows the window can show below the keys region: at least one, at most FIRST_ROWS', () => {
    expect(rowsInWindow(1050, 800, 368)).toBe(1) // a phone: the region starts below the window
    expect(rowsInWindow(500, 800, 368)).toBe(4) // folded rows: 300 px of room, rows of at least 96 px
    expect(rowsInWindow(745, 900, 1392)).toBe(5) // wide rows of at least 32 px in 155 px
    expect(rowsInWindow(0, 900, 1392)).toBe(FIRST_ROWS)
    expect(rowsInWindow(-400, 800, 368)).toBe(FIRST_ROWS) // scrolled past the region's top: the whole window is room
  })
})
