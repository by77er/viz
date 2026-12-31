/**
 * How every service reads a request body it bounds: from the stream, no further than the bound, so
 * that the limit holds for what is kept in memory too. The caller answers 413 (or 400) to a null.
 */

/**
 * The body, or null when it is larger than `max` bytes. A length declared above `max` is refused
 * without reading; a body that declares none (chunked), or less than it sends, is let go at the
 * first chunk past `max`. No body is no bytes.
 */
export async function readCapped(req: { body: ReadableStream<Uint8Array> | null; headers?: Pick<Headers, 'get'> }, max: number): Promise<Uint8Array | null> {
  if (Number(req.headers?.get('Content-Length') ?? '0') > max) return null
  if (!req.body) return new Uint8Array(0)
  const reader = req.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > max) {
      await reader.cancel().catch(() => {})
      return null
    }
    chunks.push(value)
  }
  if (chunks.length === 1) return chunks[0]!
  const out = new Uint8Array(size)
  let at = 0
  for (const c of chunks) {
    out.set(c, at)
    at += c.byteLength
  }
  return out
}
