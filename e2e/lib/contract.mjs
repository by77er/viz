// An OpenAPI document as a contract: what it does not say, or says otherwise, about one request and its answer.
// Nothing here knows how the exchange was made: the suites hold a deployment to its document with it, and
// control's own tests (control/test/helpers.ts) every answer they get.

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const TYPES = {
  object: isObject,
  array: Array.isArray,
  string: (v) => typeof v === 'string',
  number: (v) => typeof v === 'number',
  integer: (v) => Number.isInteger(v),
  boolean: (v) => typeof v === 'boolean',
  null: (v) => v === null,
}
/** RFC 3339 with a zone; `Date.parse` alone would take "2028" and "Jan 5 2028". */
export const isDateTime = (v) => typeof v === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d:\d\d)$/i.test(v) && !Number.isNaN(Date.parse(v))
const FORMATS = { 'date-time': isDateTime, uri: (v) => URL.canParse(v), binary: () => true }
const count = (v) => [...v].length
/** Rules about a size or a form. Each speaks only of the type it is for, as in JSON Schema. */
const BOUNDS = {
  minLength: (v, n) => typeof v !== 'string' || count(v) >= n,
  maxLength: (v, n) => typeof v !== 'string' || count(v) <= n,
  pattern: (v, re) => typeof v !== 'string' || new RegExp(re, 'u').test(v),
  minimum: (v, n) => typeof v !== 'number' || v >= n,
  maximum: (v, n) => typeof v !== 'number' || v <= n,
  exclusiveMinimum: (v, n) => typeof v !== 'number' || v > n,
  exclusiveMaximum: (v, n) => typeof v !== 'number' || v < n,
  minItems: (v, n) => !Array.isArray(v) || v.length >= n,
  maxItems: (v, n) => !Array.isArray(v) || v.length <= n,
  uniqueItems: (v, on) => !on || !Array.isArray(v) || new Set(v.map((x) => JSON.stringify(x))).size === v.length,
  maxProperties: (v, n) => !isObject(v) || Object.keys(v).length <= n,
}
const SAYS_NOTHING = new Set(['readOnly', 'writeOnly', 'description', 'title', 'default', 'example', 'examples', 'deprecated', '$comment', 'discriminator'])

/** The schema a `$ref` stands for; any other schema as it is. */
export const deref = (doc, schema) => {
  let s = schema
  while (s?.$ref) s = s.$ref.replace(/^#\//, '').split('/').reduce((o, k) => o[k], doc)
  return s
}

/**
 * What is wrong with `value` by a JSON Schema of `doc`: `['/items/0/at: not a date-time']`, or `[]`.
 * It knows the keywords the document uses today and throws on any other, so a rule the document
 * gains later is never passed over in silence.
 */
export function schemaErrors(doc, schema, value, at = '') {
  const s = deref(doc, schema)
  const out = []
  const here = at || '/'
  for (const [k, rule] of Object.entries(s)) {
    if (SAYS_NOTHING.has(k)) continue
    if (k === 'type') {
      const types = Array.isArray(rule) ? rule : [rule]
      if (!types.some((t) => TYPES[t](value))) out.push(`${here}: not ${types.join(' or ')}`)
    } else if (k === 'enum') {
      if (!rule.includes(value)) out.push(`${here}: not one of ${rule.join(', ')}`)
    } else if (k === 'const') {
      if (rule !== value) out.push(`${here}: not ${JSON.stringify(rule)}`)
    } else if (k === 'format') {
      if (!FORMATS[rule]) throw new Error(`the OpenAPI document uses a format this reader does not know: ${rule}`)
      if (typeof value === 'string' && !FORMATS[rule](value)) out.push(`${here}: not a ${rule}`)
    } else if (k === 'required') {
      if (isObject(value)) for (const f of rule) if (!Object.hasOwn(value, f)) out.push(`${here}: no "${f}"`)
    } else if (k === 'properties') {
      if (isObject(value)) for (const [f, sub] of Object.entries(rule)) if (Object.hasOwn(value, f)) out.push(...schemaErrors(doc, sub, value[f], `${at}/${f}`))
    } else if (k === 'additionalProperties') {
      if (!isObject(value) || rule === true) continue
      for (const f of Object.keys(value)) {
        if (Object.hasOwn(s.properties ?? {}, f)) continue
        if (rule === false) out.push(`${at}/${f}: not a field of this object`)
        else out.push(...schemaErrors(doc, rule, value[f], `${at}/${f}`))
      }
    } else if (k in BOUNDS) {
      if (!BOUNDS[k](value, rule)) out.push(`${here}: against ${k} ${rule}`)
    } else if (k === 'propertyNames') {
      if (isObject(value)) for (const f of Object.keys(value)) out.push(...schemaErrors(doc, rule, f, `${at}/${f}`).map((e) => `${e} (the name)`))
    } else if (k === 'items') {
      // After `prefixItems` it speaks of the members past those.
      if (Array.isArray(value)) value.forEach((v, i) => i >= (s.prefixItems?.length ?? 0) && out.push(...schemaErrors(doc, rule, v, `${at}/${i}`)))
    } else if (k === 'prefixItems') {
      if (Array.isArray(value)) rule.forEach((sub, i) => i < value.length && out.push(...schemaErrors(doc, sub, value[i], `${at}/${i}`)))
    } else if (k === 'allOf') {
      for (const sub of rule) out.push(...schemaErrors(doc, sub, value, at))
    } else if (k === 'anyOf' || k === 'oneOf') {
      const tries = rule.map((sub) => schemaErrors(doc, sub, value, at))
      const fits = tries.filter((e) => e.length === 0).length
      if (fits === 0) out.push(`${here}: fits none of ${rule.length} alternatives (${tries.sort((a, b) => a.length - b.length)[0].slice(0, 2).join('; ')})`)
      else if (k === 'oneOf' && fits > 1) out.push(`${here}: fits ${fits} alternatives, not one`)
    } else {
      throw new Error(`the OpenAPI document uses a keyword this reader does not know: ${k} (at ${here})`)
    }
  }
  return out
}

/**
 * The fields of `value` that the schema says nothing about, as `/items/[]/usage`, wherever the schema
 * does describe the object they are in (an object given only as `type: object` describes nothing, so
 * nothing in it is reported).
 */
export function undescribed(doc, schema, value, at = '') {
  /** Every schema that applies to the value: through `$ref`, `allOf`, and the alternative that fits. */
  const applying = (one) => {
    const s = deref(doc, one)
    const fit = (s.anyOf ?? s.oneOf)?.find((sub) => schemaErrors(doc, sub, value).length === 0)
    return [s, ...(s.allOf ?? []).flatMap(applying), ...(fit ? applying(fit) : [])]
  }
  const shapes = applying(schema)
  if (Array.isArray(value)) return shapes.flatMap((s) => value.flatMap((v, i) => (s.prefixItems?.[i] ?? s.items ? undescribed(doc, s.prefixItems?.[i] ?? s.items, v, `${at}/[]`) : [])))
  if (!isObject(value) || !shapes.some((s) => s.properties) || shapes.some((s) => s.additionalProperties)) return []
  return Object.entries(value).flatMap(([k, v]) => {
    const subs = shapes.map((s) => s.properties?.[k]).filter(Boolean)
    return subs.length ? subs.flatMap((sub) => undescribed(doc, sub, v, `${at}/${k}`)) : [`${at}/${k}`]
  })
}

/** The document's operation for a method and a path: `{ name, op }`, or null. Fixed segments win over `{parameters}`. */
export function operationOf(doc, method, path) {
  const want = path.split('?')[0].split('/')
  let best = null
  for (const [template, item] of Object.entries(doc.paths)) {
    const op = item[method.toLowerCase()]
    const parts = template.split('/')
    if (!op || parts.length !== want.length) continue
    if (!parts.every((p, i) => p === want[i] || (/^\{[^}]+\}$/.test(p) && want[i] !== ''))) continue
    const fixed = parts.filter((p) => !p.startsWith('{')).length
    if (!best || fixed > best.fixed) best = { fixed, op, name: `${method} ${template.replace('/api/v1/control', '')}` }
  }
  return best
}

const mediaType = (res) => (res.headers.get('content-type') ?? '').split(';')[0].trim()

/** What the document does not say, or says otherwise, about one exchange: a list of sentences, `[]` when it agrees. */
export function contractProblems(doc, method, path, sent, res) {
  const found = operationOf(doc, method, path)
  if (!found) return []
  const { op } = found
  const out = []
  const listed = deref(doc, op.responses[String(res.status)])
  if (!listed) out.push(`${res.status} is not listed`)
  else if (!listed.content) {
    if (res.json !== undefined && res.json !== null && res.json !== '') out.push(`${res.status}: a body, and none is listed`)
  } else {
    const body = listed.content?.[mediaType(res)]
    if (!body) out.push(`${res.status}: no ${mediaType(res) || 'empty body'} listed`)
    else {
      for (const e of schemaErrors(doc, body.schema, res.json)) out.push(`${res.status}: ${e}`)
      for (const f of new Set(undescribed(doc, body.schema, res.json))) out.push(`${res.status}: ${f} is not described`)
    }
  }
  // A request that was accepted must be one the document allows, too.
  if (res.status < 300) {
    const request = deref(doc, op.requestBody)
    const schema = request?.content?.['application/json']?.schema
    if (sent.json !== undefined && !schema) out.push('a request body was accepted; none is listed')
    else if (sent.json !== undefined) {
      for (const e of schemaErrors(doc, schema, sent.json)) out.push(`the request that was accepted: ${e}`)
      for (const f of new Set(undescribed(doc, schema, sent.json))) out.push(`the request that was accepted: ${f} is not described`)
    } else if (request?.required && sent.body === undefined) out.push('a request without a body was accepted; the document requires one')
    const parameters = (op.parameters ?? []).map((p) => deref(doc, p))
    for (const q of Object.keys(sent.query ?? {})) {
      if (!parameters.some((p) => p.in === 'query' && (p.name === q || (p.name === 'var.{name}' && q.startsWith('var.'))))) out.push(`query parameter ${q} is not listed`)
    }
  }
  return out
}
