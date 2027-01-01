/**
 * A request's parameters (`params.ts`), read through `readCapped` (contracts/body.ts): a body past
 * the limit is let go when it passes it, whether its length was declared, understated or not sent.
 */
import { describe, expect, it } from 'vitest'
import { readCapped } from '../../contracts/body'
import { readParams } from '../src/params'

const CHUNK = 4096

/** A form body that never ends, and how much of it was asked for. */
function endless(): { body: ReadableStream<Uint8Array>; asked: () => number; cancelled: () => boolean } {
  let bytes = 0
  let cancelled = false
  const chunk = new TextEncoder().encode('q'.repeat(CHUNK))
  return {
    body: new ReadableStream<Uint8Array>({
      pull(ctl) {
        // A reader that does not stop ends here, and fails the test on what it asked for.
        if (bytes > 64 << 20) return ctl.close()
        bytes += CHUNK
        ctl.enqueue(chunk)
      },
      cancel() {
        cancelled = true
      },
    }),
    asked: () => bytes,
    cancelled: () => cancelled,
  }
}

const post = (body: BodyInit, headers: Record<string, string> = {}): Request =>
  new Request('https://q.example/api/v1/query?time=1', { method: 'POST', body, headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers } })

describe('request bodies', () => {
  it('merges the URL and a form body, up to the limit to the byte', async () => {
    const p = await readParams(post('query=up&time=2'))
    expect([p.get('query'), p.getAll('time')]).toEqual(['up', ['1', '2']])
    const form = `query=${'x'.repeat(94)}`
    expect((await readParams(post(form), 100)).get('query')).toHaveLength(94)
    await expect(readParams(post(`${form}x`), 100)).rejects.toMatchObject({ errorType: 'bad_data', message: 'request body exceeds 100 bytes' })
    // Bytes, not characters: 40 of three bytes each.
    await expect(readParams(post(`query=${'€'.repeat(40)}`), 100)).rejects.toMatchObject({ message: 'request body exceeds 100 bytes' })
    expect((await readParams(new Request('https://q.example/?query=1', { method: 'POST' }))).get('query')).toBe('1')
  })

  it('stops reading at the limit', async () => {
    const e = endless()
    await expect(readParams(post(e.body), 10 * CHUNK)).rejects.toMatchObject({ message: `request body exceeds ${10 * CHUNK} bytes` })
    expect(e.asked()).toBeLessThanOrEqual(13 * CHUNK)
    expect(e.cancelled()).toBe(true)
  })

  it('does not read a body that declares more than the limit, and does not trust one that declares less', async () => {
    const more = endless()
    expect(await readCapped({ body: more.body, headers: new Headers({ 'Content-Length': String(10 * CHUNK + 1) }) }, 10 * CHUNK)).toBeNull()
    expect(more.asked()).toBeLessThanOrEqual(CHUNK)
    const less = endless()
    expect(await readCapped({ body: less.body, headers: new Headers({ 'Content-Length': '1' }) }, 10 * CHUNK)).toBeNull()
    expect(less.asked()).toBeLessThanOrEqual(12 * CHUNK)
    expect(await readCapped({ body: null }, 1)).toHaveLength(0)
  })
})
