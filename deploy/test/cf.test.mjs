// node --test deploy/test/: the calls to Cloudflare's API (lib/cf.mjs) against a stub fetch. Nothing is reached.
import assert from 'node:assert/strict'
import { after, beforeEach, test } from 'node:test'

const saved = { fetch: globalThis.fetch, token: process.env.CLOUDFLARE_API_TOKEN, id: process.env.CLOUDFLARE_ACCOUNT_ID }
const TOKEN = 'the-token-of-this-test'
process.env.CLOUDFLARE_API_TOKEN = TOKEN
process.env.CLOUDFLARE_ACCOUNT_ID = 'acct'
after(() => {
  globalThis.fetch = saved.fetch
  for (const [name, value] of [['CLOUDFLARE_API_TOKEN', saved.token], ['CLOUDFLARE_ACCOUNT_ID', saved.id]]) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
})
const { CfError, TOKEN_WORDS, cf, getObject, putObject } = await import('../lib/cf.mjs')

let calls
let answer
beforeEach(() => {
  calls = []
  answer = () => Response.json({ success: true, result: { id: 'r' } })
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url).replace('https://api.cloudflare.com/client/v4/accounts/acct', ''), method: init.method, type: init.headers['Content-Type'], body: init.body, auth: init.headers.Authorization })
    return answer()
  }
})
const errors = (status, ...codes) => () => Response.json({ success: false, errors: codes.map(([code, message]) => ({ code, message })) }, { status })

test('a value goes out as JSON, text as it is, and the answer comes back whatever was sent', async () => {
  assert.deepEqual((await cf('GET', '/a')).result, { id: 'r' })
  assert.deepEqual((await cf('POST', '/a', { b: 1 })).result, { id: 'r' })
  assert.deepEqual((await cf('PUT', '/a', '{"b":2}', { text: true })).result, { id: 'r' })
  assert.deepEqual((await cf('PUT', '/a', 'b=3', { text: 'text/plain' })).result, { id: 'r' })
  assert.deepEqual(calls.map((c) => [c.method, c.type, c.body]), [['GET', undefined, undefined], ['POST', 'application/json', '{"b":1}'], ['PUT', 'application/json', '{"b":2}'], ['PUT', 'text/plain', 'b=3']])
  assert.ok(calls.every((c) => c.auth === `Bearer ${TOKEN}`))
})

test('an object is written as the text given and read back as it is; a missing one is null; its key is one path segment', async () => {
  await putObject('viz-lake', 'deploy/last-good.json', '{"v":1}')
  assert.deepEqual(calls.at(-1), { url: '/r2/buckets/viz-lake/objects/deploy%2Flast-good.json', method: 'PUT', type: 'application/json', body: '{"v":1}', auth: `Bearer ${TOKEN}` })
  answer = () => new Response('{"v":1}')
  assert.equal(await getObject('viz-lake', 'deploy/last-good.json'), '{"v":1}')
  answer = errors(404, [10007, 'The specified key does not exist.'])
  assert.equal(await getObject('viz-lake', 'deploy/last-good.json'), null)
})

test('an answer that is no success is an error with Cloudflare\'s codes and words, and without the token', async () => {
  answer = errors(400, [10021, 'Script startup exceeded CPU time limit'])
  await assert.rejects(cf('GET', '/workers/scripts'), (e) => {
    assert.ok(e instanceof CfError)
    assert.equal(e.message, 'Cloudflare API 400 on /workers/scripts: 10021 Script startup exceeded CPU time limit')
    assert.deepEqual([e.status, e.token, e.errors[0].code], [400, false, 10021])
    return true
  })
  answer = () => new Response('<html>', { status: 404 })
  await assert.rejects(cf('GET', '/a'), { message: 'Cloudflare API 404 on /a: no detail' })
  // 10007 is "no such Worker", not a refusal of the token.
  answer = errors(404, [10007, 'This Worker does not exist on your account.'])
  await assert.rejects(cf('GET', '/a'), (e) => e.token === false && !e.message.includes('CLOUDFLARE_API_TOKEN'))
})

test('a token Cloudflare does not take is named as that, with where it is kept and where to read how to replace it', async () => {
  for (const [status, ...codes] of [
    // As a deploy with an expired token saw it on a stage in December 2026: the first call of resources.mjs.
    [400, [9106, 'Authentication failed (status: 400)']],
    [403, [9109, 'Invalid access token']],
    [403, [10000, 'Authentication error']],
    [400, [6003, 'Invalid request headers']],
    [401],
  ]) {
    answer = errors(status, ...codes)
    await assert.rejects(cf('GET', '/r2/buckets?per_page=1000'), (e) => {
      assert.equal(e.token, true, `${status} ${codes}`)
      assert.ok(e.message.startsWith(`Cloudflare API ${status} on /r2/buckets?per_page=1000: `), 'what Cloudflare said comes first')
      assert.ok(e.message.endsWith(TOKEN_WORDS))
      assert.ok(!e.message.includes(TOKEN))
      return true
    })
  }
  assert.match(TOKEN_WORDS, /expired, was revoked, or may not do this/)
  assert.match(TOKEN_WORDS, /CLOUDFLARE_API_TOKEN of the GitHub environment "production"/)
  assert.match(TOKEN_WORDS, /deploy\/RUNNING\.md/)
})
