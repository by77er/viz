// The reader that holds the control plane's answers against the OpenAPI document (lib/control.mjs),
// with no deployment: a reader that finds nothing would let every answer pass, so each rule it knows
// is shown an answer that breaks it.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { contractProblems, isDateTime, operationOf, schemaErrors, undescribed } from '../lib/control.mjs'

const doc = {
  components: { schemas: { Id: { type: 'string', description: 'an id' }, Thing: { type: 'object', properties: { id: { $ref: '#/components/schemas/Id' }, at: { type: 'string', format: 'date-time' } }, required: ['id'] } } },
  paths: {
    '/api/v1/control/things': {
      get: { responses: { 200: { content: { 'application/json': { schema: { type: 'object', properties: { items: { type: 'array', items: { $ref: '#/components/schemas/Thing' } } }, required: ['items'] } } } } }, parameters: [{ name: 'limit', in: 'query' }] },
      post: { requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] } } } }, responses: { 201: { content: { 'application/json': { schema: { $ref: '#/components/schemas/Thing' } } } } } },
    },
    '/api/v1/control/things/{thing}': { get: { responses: {} } },
    '/api/v1/control/things/mine': { get: { responses: {} } },
  },
}
const errors = (schema, value) => schemaErrors(doc, schema, value)

test('each keyword accepts what it allows and names the place of what it does not', () => {
  for (const [schema, good, bad, says] of [
    [{ type: 'integer' }, 5, 5.5, '/: not integer'],
    [{ type: ['string', 'null'] }, null, 5, '/: not string or null'],
    [{ type: 'object' }, {}, [], '/: not object'],
    [{ enum: ['a', 'b'] }, 'a', 'c', '/: not one of a, b'],
    [{ const: 1 }, 1, 2, '/: not 1'],
    [{ type: 'string', format: 'date-time' }, '2026-12-24T00:00:00Z', '2026-12-24', '/: not a date-time'],
    [{ $ref: '#/components/schemas/Thing' }, { id: 'x' }, {}, '/: no "id"'],
    [{ $ref: '#/components/schemas/Thing' }, { id: 'x' }, { id: 1 }, '/id: not string'],
    [{ type: 'array', items: { $ref: '#/components/schemas/Thing' } }, [{ id: 'x' }], [{ id: 'x' }, { id: 'y', at: 'now' }], '/1/at: not a date-time'],
    [{ allOf: [{ required: ['a'] }, { required: ['b'] }] }, { a: 1, b: 1 }, { a: 1 }, '/: no "b"'],
    [{ properties: { a: {} }, additionalProperties: false }, { a: 1 }, { a: 1, b: 2 }, '/b: not a field of this object'],
    [{ additionalProperties: { type: 'string' } }, { a: 'x' }, { a: 1 }, '/a: not string'],
  ]) {
    assert.deepEqual(errors(schema, good), [], JSON.stringify(schema))
    assert.deepEqual(errors(schema, bad), [says], JSON.stringify(schema))
  }
  assert.deepEqual(errors({ anyOf: [{ type: 'string' }, { type: 'null' }] }, null), [])
  assert.match(errors({ anyOf: [{ type: 'string' }, { type: 'null' }] }, 5)[0], /fits none of 2/)
  assert.match(errors({ oneOf: [{ type: 'number' }, { type: 'integer' }] }, 5)[0], /fits 2 alternatives/)
})

test('a member of a list with fixed places is held to the schema of its place, and one past them to that of the rest', () => {
  const pair = { type: 'array', prefixItems: [{ type: 'number' }, { $ref: '#/components/schemas/Thing' }], minItems: 2 }
  assert.deepEqual(errors(pair, [1, { id: 'x' }]), [])
  assert.deepEqual(errors(pair, ['1', { id: 5 }]), ['/0: not number', '/1/id: not string'])
  assert.deepEqual(errors(pair, [1]), ['/: against minItems 2'])
  const more = { ...pair, items: { type: 'string' } }
  assert.deepEqual([errors(more, [1, { id: 'x' }, 'a']), errors(more, [1, { id: 'x' }, 2])], [[], ['/2: not string']])
  assert.deepEqual(undescribed(doc, pair, [1, { id: 'x', extra: 1 }]), ['/[]/extra'])
  assert.deepEqual(undescribed(doc, more, [1, { id: 'x' }, 'a']), [])
  const told = { oneOf: [{ properties: { kind: { const: 'a' } } }, { properties: { kind: { const: 'b' } } }], discriminator: { propertyName: 'kind' } }
  assert.deepEqual(errors(told, { kind: 'b' }), [], 'a discriminator is for generators: the alternatives decide')
})

test('a keyword or a format it does not know is an error, not a pass', () => {
  assert.throws(() => errors({ type: 'number', multipleOf: 3 }, 4), /does not know: multipleOf/)
  assert.throws(() => errors({ type: 'string', format: 'ipv4' }, 'x'), /does not know: ipv4/)
})

test('a size, a form and a name that a rule does not allow are found, and a rule speaks of its own type only', () => {
  const cases = [
    [{ maxLength: 3 }, 'abcd', 'abc'], [{ minLength: 1 }, '', 'a'], [{ pattern: '^[a-z]+$' }, 'A', 'a'], [{ minimum: 1 }, 0, 1], [{ maximum: 9 }, 10, 9], [{ exclusiveMinimum: 0 }, 0, 1], [{ exclusiveMaximum: 1 }, 1, 0],
    [{ minItems: 1 }, [], [1]], [{ maxItems: 1 }, [1, 2], [1]], [{ uniqueItems: true }, [{ a: 1 }, { a: 1 }], [{ a: 1 }, { a: 2 }]], [{ maxProperties: 1 }, { a: 1, b: 1 }, { a: 1 }],
    [{ propertyNames: { pattern: '^[a-z]$' } }, { A: 1 }, { a: 1 }],
  ]
  for (const [rule, bad, good] of cases) {
    assert.equal(errors(rule, bad).length, 1, JSON.stringify(rule))
    assert.deepEqual([errors(rule, good), errors(rule, null)], [[], []], JSON.stringify(rule))
  }
})

test('a field no schema describes is found, in lists and through $ref, allOf and anyOf; a bare object describes nothing', () => {
  const thing = { $ref: '#/components/schemas/Thing' }
  assert.deepEqual(undescribed(doc, thing, { id: 'x', extra: 1 }), ['/extra'])
  assert.deepEqual(undescribed(doc, { type: 'array', items: thing }, [{ id: 'x' }, { id: 'y', extra: 1 }]), ['/[]/extra'])
  assert.deepEqual(undescribed(doc, { allOf: [thing, { properties: { more: {} } }] }, { id: 'x', more: 1, extra: 1 }), ['/extra'])
  assert.deepEqual(undescribed(doc, { anyOf: [{ type: 'null' }, thing] }, { id: 'x', extra: 1 }), ['/extra'])
  assert.deepEqual(undescribed(doc, { type: 'object' }, { anything: { at: 'all' } }), [])
  assert.deepEqual(undescribed(doc, { properties: { a: {} }, additionalProperties: true }, { a: 1, b: 1 }), [])
})

test('a date-time is RFC 3339 with a zone', () => {
  for (const good of ['2026-12-24T00:00:00Z', '2026-12-24T00:00:00.123+02:00']) assert.equal(isDateTime(good), true, good)
  for (const bad of ['2028', 'Jan 5 2028', '2028-01-05', '2028-01-05T00:00:00', '2028-13-05T00:00:00Z', 5, null]) assert.equal(isDateTime(bad), false, `${bad}`)
})

test('a path finds its operation: a fixed segment before a parameter, and nothing for one that is not there', () => {
  assert.equal(operationOf(doc, 'GET', '/api/v1/control/things/x').name, 'GET /things/{thing}')
  assert.equal(operationOf(doc, 'GET', '/api/v1/control/things/mine?a=b').name, 'GET /things/mine')
  for (const [method, path] of [['DELETE', '/api/v1/control/things'], ['GET', '/api/v1/control/things/x/y'], ['GET', '/api/v1/control/things/']]) assert.equal(operationOf(doc, method, path), null, `${method} ${path}`)
})

test('an exchange is held against the document: status, media type, body, and the request that was accepted', () => {
  const answer = (status, json, type = 'application/json; charset=utf-8') => ({ status, json, headers: new Headers({ 'content-type': type }) })
  const get = (sent, res) => contractProblems(doc, 'GET', '/api/v1/control/things', sent, res)
  const post = (sent, res) => contractProblems(doc, 'POST', '/api/v1/control/things', sent, res)
  assert.deepEqual(get({ query: { limit: 5 } }, answer(200, { items: [{ id: 'x' }] })), [])
  assert.deepEqual(get({}, answer(404, {})), ['404 is not listed'])
  assert.deepEqual(get({}, answer(200, { items: [] }, 'text/plain')), ['200: no text/plain listed'])
  assert.deepEqual(get({}, answer(200, { items: [{}], next: null })), ['200: /items/0: no "id"', '200: /next is not described'])
  assert.deepEqual(get({ query: { nope: 1 } }, answer(200, { items: [] })), ['query parameter nope is not listed'])
  assert.deepEqual(post({ json: { name: 'x' } }, answer(201, { id: 'x' })), [])
  assert.deepEqual(post({ json: { name: 5, more: 1 } }, answer(201, { id: 'x' })), ['the request that was accepted: /name: not string', 'the request that was accepted: /more is not described'])
  assert.deepEqual(post({}, answer(201, { id: 'x' })), ['a request without a body was accepted; the document requires one'])
  assert.deepEqual(post({ json: { name: 5 } }, answer(422, {})), ['422 is not listed'], 'a refused request may be anything')
  const bare = { paths: { '/x': { post: { responses: { 204: { description: 'Taken.' } } } } } }
  const taken = (json, type) => contractProblems(bare, 'POST', '/x', {}, answer(204, json, type))
  assert.deepEqual([taken(undefined), taken(''), taken({ id: 'x' }), taken('text', 'text/plain')], [[], [], ['204: a body, and none is listed'], ['204: a body, and none is listed']])
})
