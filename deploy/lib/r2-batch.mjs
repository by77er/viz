// Deletes many R2 objects with one call. Cloudflare's own API deletes one object a call; R2's S3 API has `DeleteObjects`, up to
// 1,000 keys. It takes an API token as S3 credentials: the access key is the token's id, the secret the SHA-256 of
// the token (https://developers.cloudflare.com/r2/api/tokens/). Neither is printed, stored or sent: a request carries the id and a signature.
// The signature is AWS Signature Version 4, written from its documentation.
import { createHash, createHmac } from 'node:crypto'
import { CfError, cf } from './cf.mjs'

/** The most keys one `DeleteObjects` takes. */
export const BATCH_KEYS = 1000
const TIMEOUT_MS = 60_000
const ATTEMPTS = 4

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const sha256 = (data) => createHash('sha256').update(data).digest('hex')
const hmacOf = (key, data) => createHmac('sha256', key).update(data).digest()
// The signature's own percent-encoding: everything but letters, digits and -._~
const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)

/** The headers of a request with its AWS Signature Version 4. `headers` are signed as well, and come back with the rest. */
export function signed({ method, url, headers = {}, body = '', accessKeyId, secretAccessKey, region = 'auto', service = 's3', at = new Date() }) {
  const u = new URL(url)
  const stamp = at.toISOString().replace(/[-:]|\.\d+/g, '')
  const day = stamp.slice(0, 8)
  const hash = sha256(body)
  const all = Object.fromEntries(Object.entries({ ...headers, host: u.host, 'x-amz-content-sha256': hash, 'x-amz-date': stamp }).map(([k, v]) => [k.toLowerCase(), String(v).trim()]))
  const names = Object.keys(all).sort()
  const query = [...u.searchParams].map(([k, v]) => `${enc(k)}=${enc(v)}`).sort().join('&')
  const request = [method, u.pathname, query, ...names.map((n) => `${n}:${all[n]}`), '', names.join(';'), hash].join('\n')
  const scope = `${day}/${region}/${service}/aws4_request`
  const key = [day, region, service, 'aws4_request'].reduce(hmacOf, `AWS4${secretAccessKey}`)
  const signature = createHmac('sha256', key).update(['AWS4-HMAC-SHA256', stamp, scope, sha256(request)].join('\n')).digest('hex')
  const { host: _, ...sent } = all // fetch sets it, from the same URL
  return { ...sent, authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}` }
}

const ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }
const xml = (s) => s.replace(/[&<>"']/g, (c) => ENTITIES[c])
/** Both kinds of entity in one pass: what one of them gives is not read again. */
const unxml = (s) => s.replace(/&(?:#(x[0-9a-f]+|\d+)|amp|lt|gt|quot|apos);/gi, (e, n) => (n ? String.fromCodePoint(Number(/^x/i.test(n) ? `0${n}` : n)) : (Object.keys(ENTITIES).find((c) => ENTITIES[c] === e) ?? e)))
/** The key an `<Error>` of the answer names. Without one it is not known what is left, and the call has failed. */
const keyOf = (error) => {
  const key = /<Key>([\s\S]+?)<\/Key>/.exec(error)?.[1]
  if (key === undefined) throw new NoKey('the answer names no key for what it did not delete')
  return unxml(key)
}
class NoKey extends Error {}
/** XML 1.0 has no way to write these characters, and a reader may change a line end or drop a space at an end. */
const writable = (key) => key === key.trim() && !/[\u0000-\u001f\u007f-\u009f\ufffe\uffff]/.test(key) && key.isWellFormed()

/** The S3 credentials of the deployment's own API token. A user's token and an account's are asked for at different addresses. */
async function credentials() {
  const token = process.env.CLOUDFLARE_API_TOKEN
  let id
  try {
    id = (await cf('GET', '/tokens/verify')).result?.id
  } catch (e) {
    if (!(e instanceof CfError)) throw e
    const res = await fetch('https://api.cloudflare.com/client/v4/user/tokens/verify', { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(TIMEOUT_MS) })
    id = (await res.json().catch(() => null))?.result?.id
  }
  if (typeof id !== 'string' || !id) throw new Error('the id of the API token cannot be read')
  return { accessKeyId: id, secretAccessKey: sha256(token) }
}

/**
 * What deletes up to `BATCH_KEYS` objects of `bucket` with one call and returns the keys that are NOT deleted. Throws when the whole call fails.
 */
export async function batchRemover(bucket) {
  const who = await credentials()
  const url = `https://${process.env.CLOUDFLARE_ACCOUNT_ID}.r2.cloudflarestorage.com/${enc(bucket)}?delete=`
  return async (keys) => {
    if (keys.length > BATCH_KEYS) throw new Error(`at most ${BATCH_KEYS} keys a call`)
    const inXml = keys.filter(writable)
    const left = keys.filter((k) => !writable(k))
    if (!inXml.length) return left
    const body = `<Delete xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Quiet>true</Quiet>${inXml.map((k) => `<Object><Key>${xml(k)}</Key></Object>`).join('')}</Delete>`
    for (let attempt = 1; ; attempt++) {
      const headers = signed({ method: 'POST', url, body, headers: { 'content-type': 'application/xml', 'content-md5': createHash('md5').update(body).digest('base64') }, ...who })
      let status = 'no answer'
      try {
        const res = await fetch(url, { method: 'POST', headers, body, signal: AbortSignal.timeout(TIMEOUT_MS) })
        const text = await res.text()
        // Quiet: it names only what it did not delete.
        if (res.ok && /<DeleteResult[\s/>]/.test(text)) return [...left, ...[...text.matchAll(/<Error>[\s\S]*?<\/Error>/g)].map(([e]) => keyOf(e))]
        status = `${res.status} ${/<Code>([A-Za-z]+)<\/Code>/.exec(text)?.[1] ?? ''}`.trim()
        if (res.status < 500 && res.status !== 429) attempt = ATTEMPTS
      } catch (e) {
        if (e instanceof NoKey) throw e
        if (attempt >= ATTEMPTS) throw new Error(`no answer (${e.name})`)
      }
      if (attempt >= ATTEMPTS) throw new Error(status)
      await sleep(500 * 2 ** attempt)
    }
  }
}
