// node --test deploy/test/: deleting many R2 objects with one call (lib/r2-batch.mjs) and what emptyBucket does with it (OPS-F16).
// Nothing reaches Cloudflare: fetch is a fake bucket that checks the signature with what it knows of the token.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { afterEach, beforeEach, test } from 'node:test'
import { batchRemover, signed } from '../lib/r2-batch.mjs'
import { emptyBucket } from '../resources.mjs'

const TOKEN = 'a-token-of-the-test'
const ACCOUNT = 'acc0'
const saved = { fetch: globalThis.fetch, token: process.env.CLOUDFLARE_API_TOKEN, account: process.env.CLOUDFLARE_ACCOUNT_ID }
const sha256 = (s) => createHash('sha256').update(s).digest('hex')
let bucket, calls, refuse, userToken, keep, fail, lose, errors
const answer = (status, body) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })

beforeEach(() => {
  Object.assign(process.env, { CLOUDFLARE_API_TOKEN: TOKEN, CLOUDFLARE_ACCOUNT_ID: ACCOUNT })
  ;[bucket, calls, refuse, userToken, keep, fail, lose, errors] = [new Set(), [], null, false, new Set(), 0, false, null]
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(url)
    calls.push(`${init.method ?? 'GET'} ${u.host}${u.pathname}`)
    if (u.pathname.endsWith('/tokens/verify')) {
      assert.equal(init.headers.Authorization, `Bearer ${TOKEN}`)
      return u.pathname.includes('/user/') !== userToken ? answer(401, { success: false, errors: [{ code: 1000, message: 'Invalid API Token' }] }) : answer(200, { success: true, result: { id: 'token-id', status: 'active' } })
    }
    if (init.method === 'DELETE') {
      if (!bucket.delete(decodeURIComponent(u.pathname.split('/objects/')[1]))) return answer(404, { success: false, errors: [{ code: 10007, message: 'The specified key does not exist.' }] })
      return answer(200, { success: true, result: {} })
    }
    assert.equal(u.href, `https://${ACCOUNT}.r2.cloudflarestorage.com/viz-x-lake?delete=`)
    assert.ok(!JSON.stringify([url, init]).includes(TOKEN) && !JSON.stringify(init).includes(sha256(TOKEN)), 'neither the token nor the secret made of it is sent')
    if (fail-- > 0) return answer(503, '<Error><Code>SlowDown</Code></Error>')
    if (refuse) return answer(refuse, '<Error><Code>AccessDenied</Code></Error>')
    const { authorization, 'x-amz-date': at, 'x-amz-content-sha256': hash, ...headers } = init.headers
    const when = new Date(at.replace(/(....)(..)(..T..)(..)(..Z)/, '$1-$2-$3:$4:$5'))
    assert.ok(Math.abs(Date.now() - when) < 60_000)
    assert.equal(hash, sha256(init.body))
    assert.equal(headers['content-md5'], createHash('md5').update(init.body).digest('base64'))
    assert.equal(authorization, signed({ method: 'POST', url, headers, body: init.body, accessKeyId: 'token-id', secretAccessKey: sha256(TOKEN), at: when }).authorization)
    const keys = [...init.body.matchAll(/<Object><Key>([^<]*)<\/Key><\/Object>/g)].map((m) => m[1].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&'))
    assert.ok(keys.length <= 1000)
    const not = keys.filter((k) => keep.has(k))
    for (const k of keys) if (!keep.has(k)) bucket.delete(k)
    if (lose) return answer(400, '')
    if (errors) return answer(200, `<DeleteResult>${errors}</DeleteResult>`)
    return answer(200, `<?xml version="1.0"?><DeleteResult>${not.map((k) => `<Error><Key>${k.replace(/&/g, '&#38;').replace(/</g, '&lt;')}</Key><Code>InternalError</Code></Error>`).join('')}</DeleteResult>`)
  }
})
afterEach(() => {
  globalThis.fetch = saved.fetch
  for (const [k, v] of [['CLOUDFLARE_API_TOKEN', saved.token], ['CLOUDFLARE_ACCOUNT_ID', saved.account]]) v === undefined ? delete process.env[k] : (process.env[k] = v)
})
const posts = () => calls.filter((c) => c.startsWith('POST')).length
const singles = () => calls.filter((c) => c.startsWith('DELETE')).length
const filled = (n, more = []) => [...Array.from({ length: n }, (_, i) => `v1/tenant=a/${i}.parquet`), ...more].map((k) => (bucket.add(k), k))

test('the signature is that of AWS Signature Version 4: the example of its documentation, "GET Object"', () => {
  const h = signed({
    method: 'GET', url: 'https://examplebucket.s3.amazonaws.com/test.txt', headers: { Range: 'bytes=0-9' }, region: 'us-east-1', at: new Date('2013-05-24T00:00:00Z'),
    accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
  })
  assert.match(h.authorization, /SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41$/)
})

test('a bucket is emptied 1,000 objects a call, whatever its keys hold', async () => {
  const odd = ['a&b<c>"d\'e', 'größe 1%2F', ' begins with a space', 'line\nend', 'x\u0001y']
  const said = []
  const keys = filled(2400, odd)
  await emptyBucket('viz-x-lake', keys, { say: (l) => said.push(l) })
  assert.deepEqual([...bucket], [])
  assert.equal(posts(), 3)
  assert.equal(singles(), 3, 'the three that XML cannot hold as they are')
  assert.deepEqual(said, ['viz-x-lake: 2405 objects to delete, 1000 at a time'])
})

test('what a call names as not deleted is deleted by itself', async () => {
  keep = new Set(['a&b', 'v1/tenant=a/7.parquet'])
  await emptyBucket('viz-x-lake', filled(150, ['a&b']), { say: () => {} })
  assert.deepEqual([...bucket], [])
  assert.equal(singles(), 2)
})

test('refused, it says so once and deletes one at a time; an account\'s token and a user\'s are both asked for', async () => {
  refuse = 403
  const said = []
  await emptyBucket('viz-x-lake', filled(1200), { say: (l) => said.push(l) })
  assert.deepEqual([[...bucket], posts(), singles()], [[], 1, 1200])
  assert.deepEqual(said, ['viz-x-lake: 1200 objects to delete, 1000 at a time', 'viz-x-lake: cannot delete many at once (403 AccessDenied)', 'viz-x-lake: 1200 objects to delete, one at a time'])
  refuse = null
  userToken = true
  await emptyBucket('viz-x-lake', filled(150), { say: () => {} })
  assert.deepEqual([[...bucket], posts(), singles()], [[], 2, 1200])
})

test('a call that R2 cannot take now is sent again; a few objects need none', async () => {
  fail = 1
  const many = await batchRemover('viz-x-lake')
  assert.deepEqual(await many(filled(10)), [])
  assert.deepEqual([[...bucket], posts()], [[], 2])
  await emptyBucket('viz-x-lake', filled(100), { say: () => assert.fail('nothing to say of a few') })
  assert.deepEqual([[...bucket], posts(), singles()], [[], 2, 100])
})

test('objects that were deleted though the call seems to have failed are gone, and that is what was asked', async () => {
  lose = true
  await emptyBucket('viz-x-lake', filled(150), { say: () => {} })
  assert.deepEqual([[...bucket], posts(), singles()], [[], 1, 150])
})

test('an answer that does not name what it left fails the call, at once; a key is decoded once, whichever way it is written', async () => {
  const many = await batchRemover('viz-x-lake')
  for (const nameless of ['<Error><Code>InternalError</Code></Error>', '<Error><Key></Key><Code>InternalError</Code></Error>']) {
    errors = nameless
    await assert.rejects(many(filled(3)), /names no key/)
  }
  assert.equal(posts(), 2)
  errors = ['a&#38;lt;b', 'a&#x26;amp;b', 'a&amp;#38;b', 'a&lt;&#98;&apos;'].map((k) => `<Error><Key>${k}</Key></Error>`).join('')
  assert.deepEqual(await many(filled(3)), ['a&lt;b', 'a&amp;b', 'a&#38;b', "a<b'"])
})
