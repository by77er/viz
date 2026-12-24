// Mutation check: break one behaviour at a time, run the suite, expect it to FAIL, restore.
//   node scripts/mutants.mjs [substring of a mutant name] [-- test/a.test.ts …]   (from edge/, in a COPY)
//   node scripts/mutants.mjs --check                            only check that every pattern applies
//
// Test files after `--`: run only those (a mutant has to fail them). Each run has a module cache of
// its own, or it may be served the code of the mutant before it (AGENTS.md, Shared machine).
//
// AGENTS.md (Evidence): mutants are applied to a COPY in a scratch area, never in place in the
// shared checkout. The script refuses to run inside a git checkout: copy `contracts/`,
// `shard/` and `edge/` (with links to their node_modules) elsewhere and run it there.
import { execSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const check = process.argv[2] === '--check'
if (!check && existsSync(`${ROOT}.git`)) {
  console.error(`mutants: ${ROOT} is a git checkout. Run this on a copy in a scratch directory (AGENTS.md, Evidence).`)
  process.exit(2)
}
process.chdir(`${ROOT}edge`)

const mutants = [
  ['tenant taken from a header', 'src/index.ts',
    "const { tenant } = await authenticate(req, env.CONFIG, 'write')\n\n  const contentType",
    "const tenant = req.headers.get('X-Scope-OrgID') ?? (await authenticate(req, env.CONFIG, 'write')).tenant\n\n  const contentType"],
  ['ack before the appends complete', 'src/route.ts',
    'return { results: await Promise.all(pending), batches, plan }',
    "void Promise.all(pending)\n  return { results: [{ status: 'ok', incarnation: 0, seq: 0, duplicate: false }], batches, plan }"],
  ['fingerprint not derived from the batch (random)', 'src/route.ts',
    'fingerprints: await Promise.all(list.map((b) => sha256Hex(b.bytes)))', 'fingerprints: list.map(() => crypto.randomUUID())'],
  ['fingerprint constant per request', 'src/route.ts',
    'fingerprints: await Promise.all(list.map((b) => sha256Hex(b.bytes)))', 'fingerprints: await Promise.all(list.map(() => sha256Hex(new Uint8Array(1))))'],
  ['wrong routing key (job only)', 'src/batch.ts',
    'this.routes.push(`job=${utf8.decode(buf.subarray(js, je))}\\u0000instance=${utf8.decode(buf.subarray(is, ie))}`)', 'this.routes.push(`job=${utf8.decode(buf.subarray(js, je))}`)'],
  ['routing by series instead of sender', 'src/route.ts',
    'slotOfSeries[i] = slotOfRoute[c.routeOf[i]!]!', 'slotOfSeries[i] = slotFor(map, tenant, c.routes[c.routeOf[i]!]! + i)'],
  ['accept expired timestamps', 'src/batch.ts', 'if (!(ts >= this.minTs)) {', 'if (Number.isNaN(ts)) {'],
  ['accept timestamps far in the future', 'src/batch.ts', 'if (!(ts <= this.maxTs)) {', 'if (Number.isNaN(ts)) {'],
  ['2xx on backpressure', 'src/route.ts',
    "    return { status: 'backpressure', retryAfterMs, plan }\n", ''],
  ['2xx on shard error', 'src/route.ts',
    "if (results.some((r) => r.status === 'error')) return { status: 'unavailable', reason: 'shard unavailable' }", ''],
  ['no map refetch on stale_epoch', 'src/route.ts',
    'const fresh = signalMap(await poolMap(env, tenant, true), signal)', 'const fresh = signalMap(await poolMap(env, tenant, false), signal)'],
  ['stale_epoch ignored (2xx)', 'src/route.ts', "const stale = results.find((r) => r.status === 'stale_epoch')", 'const stale = undefined'],
  ['secret not checked', 'src/auth.ts', 'if (!record || !match || record.disabled)', 'if (!record || record.disabled)'],
  ['disabled keys accepted', 'src/auth.ts', 'if (!record || !match || record.disabled)', 'if (!record || !match)'],
  ['scope not checked', 'src/auth.ts', 'if (!record.scopes.includes(scope))', 'if (false)'],
  ['labels not sorted', 'src/batch.ts', 'if (c < 0) break\n        order[j] = order[j - 1]!\n        j--', 'break'],
  ['empty-valued labels kept', 'src/batch.ts', 'if (valueLen === 0) continue\n      if (nameLen === 0)', 'if (nameLen === 0)'],
  ['series id: missing separator after value', 'src/batch.ts',
    "      {\n        hi = (Math.imul(hi, 435) + (lo << 8) + (((lo >>> 16) * 435 + (((lo & 0xffff) * 435) >>> 16)) >>> 16)) | 0\n        lo = Math.imul(lo, 435)\n      }\n      const nameLen = ne - ns",
    '      const nameLen = ne - ns'],
  ['series id: carry between halves dropped', 'src/batch.ts',
    "hi = (Math.imul(hi, 435) + (lo << 8) + (((lo >>> 16) * 435 + (((lo & 0xffff) * 435) >>> 16)) >>> 16)) | 0\n        lo = Math.imul(lo, 435)\n      }\n      out[p] = (ve - vs) & 255",
    "hi = (Math.imul(hi, 435) + (lo << 8)) | 0\n        lo = Math.imul(lo, 435)\n      }\n      out[p] = (ve - vs) & 255"],
  ['histograms silently dropped (OTLP)', 'src/otlp.ts',
    "if (field === 9) m.rejectPoints('histograms are not supported', points)", 'if (field === 9) {}'],
  ['delta sums stored as if cumulative', 'src/otlp.ts', 'if (sum && temporality !== CUMULATIVE) {', 'if (sum && temporality === 0) {'],
  ['Remote Write 204 despite rejected samples', 'src/index.ts', 'if (c.rejectedTotal > 0) {', 'if (false) {'],
  ['NaN payload lost (value through a JS number)', 'src/batch.ts',
    'for (let i = 0; i < 8; i++) v[p + i] = src[off + i]!',
    'this.valView.setFloat64(p, Number.isNaN(new DataView(src.buffer, src.byteOffset).getFloat64(off, true)) ? NaN : new DataView(src.buffer, src.byteOffset).getFloat64(off, true), true)'],
  ['batches not split under the DO value limit', 'src/batch.ts', 'if (n > 1 && pad8(16 + table) + pad8(4 * n) + 16 * n > maxBatchBytes) break', ''],
  ['decompressed size limit not enforced (snappy)', 'src/snappy.ts', 'if (len > maxLen) throw', 'if (false) throw'],
  ['snappy copy bounds not checked', 'src/snappy.ts', 'if (offset === 0 || offset > op || op + l > len) throw', 'if (false) throw'],
  // contracts v2
  ['labels sorted in JavaScript string order instead of UTF-8 bytes', 'src/batch.ts',
    'const c = cmpBytes(buf, offs[p]!, offs[p + 1]!, offs[o]!, offs[o + 1]!)',
    'const sa = utf8.decode(buf.subarray(offs[p]!, offs[p + 1]!)), sb = utf8.decode(buf.subarray(offs[o]!, offs[o + 1]!))\n        const c = sa < sb ? -1 : sa > sb ? 1 : 0'],
  ['timestamps before 1970 accepted', 'src/batch.ts', 'Math.max(now - limits.acceptBackMs, CONTRACT.minTimestampMs)', 'Math.max(now - limits.acceptBackMs, Number.MIN_SAFE_INTEGER)'],
  ['timestamps after year 9999 accepted', 'src/batch.ts', 'Math.min(now + limits.acceptAheadMs, CONTRACT.maxTimestampMs)', 'Math.min(now + limits.acceptAheadMs, Number.MAX_SAFE_INTEGER)'],
  ['INGEST_LIMITS may loosen the contract label limits', 'src/limits.ts', 'out.maxLabelsPerSeries = Math.min(out.maxLabelsPerSeries, CONTRACT.maxLabelsPerSeries)', ''],
  ['INGEST_LIMITS may raise the batch cap', 'src/limits.ts', 'out.maxBatchBytes = Math.min(out.maxBatchBytes, CONTRACT.maxBatchBytes)', ''],
  ['label set larger than a batch not rejected', 'src/batch.ts', 'if (pad8(16 + bytes) + 8 + 16 > L.maxBatchBytes) return -Reject.SeriesTooLarge', ''],
  ['OTLP point attribute job/instance not renamed', 'src/otlp.ts', "return name === 'job' ? 'exported_job' : name === 'instance' ? 'exported_instance' : name", 'return name'],
  ['too_large from a shard treated as success', 'src/route.ts', "const tooLarge = results.filter((r) => r.status === 'too_large')", 'const tooLarge = [] as typeof results'],
  ['no re-split after too_large', 'src/route.ts', ';({ results, batches, plan } = await attempt(env, map, tenant, c, make, cap, limit, rate, stored))\n', ''],
  // review fixes, early refusal, compatibility, names (2026-11-19)
  ['R-4: Remote Write answers 429 for new series over the limit', 'src/index.ts',
    "    return text(400, `${limitMessage(outcome.limited)}; ${outcome.rows} samples written${also}`, written)",
    "    return text(429, `${limitMessage(outcome.limited)}; ${outcome.rows} samples written${also}`, { ...written, 'Retry-After': '60' })"],
  ['R-9: a key record with a tenant id outside TENANT_ID authenticates', 'src/auth.ts',
    "  if (typeof r.tenant !== 'string' || !TENANT_ID.test(r.tenant)) return null", "  if (typeof r.tenant !== 'string' || r.tenant === '') return null"],
  ['an overloaded shard is answered 429 (which senders may not retry) instead of 503', 'src/index.ts',
    "    return render(503, 'ingest shard is overloaded; retry the whole request'", "    return render(429, 'ingest shard is overloaded; retry the whole request'"],
  ['an overload refusal does not carry the shard\'s Retry-After', 'src/index.ts',
    "    return render(503, 'ingest shard is overloaded; retry the whole request', { 'Retry-After': retryAfter(outcome.retryAfterMs) })",
    "    return render(503, 'ingest shard is overloaded; retry the whole request', { 'Retry-After': '1' })"],
  ['no early refusal before decoding', 'src/route.ts', '  if (hot.size === 0) return null\n', '  return null\n'],
  ['an overload refusal is not remembered', 'src/route.ts',
    "      if (last.status === 'backpressure' && (last as { scope: string }).scope === 'overload') noteOverload(map, slot, last.retryAfterMs)\n", ''],
  ['a shard status edge does not know counts as stored', 'src/route.ts', "      if (!KNOWN.has(last.status)) return await done({ status: 'error' })\n", ''],
  ['names: a pool map whose pool is outside POOL_NAME is used', '../shard/src/pool.ts',
    'validPoolName(pool) && !DERIVED_SIGNALS', "typeof pool === 'string' && pool !== '' && !DERIVED_SIGNALS"],
  // stage 3 of traces and logs: no base pool ending in a derived pool's suffix (contracts/BATCH.md "Streams per signal")
  ['names: a base pool ending in /logs is accepted', '../shard/src/pool.ts',
    '!DERIVED_SIGNALS.some((s) => pool.endsWith(`/${s}`))', "!pool.endsWith('/traces')"],
  ['names: a base pool ending in /traces or /logs is accepted', '../shard/src/pool.ts',
    '&& !DERIVED_SIGNALS.some((s) => pool.endsWith(`/${s}`))', ''],
  // the recorded-samples entrypoint (contracts/ingest.ts, D41)
  ['recorded: any service binding may write (caller not checked)', 'src/recorded.ts',
    "  if (typeof caller !== 'string' || !RECORDED_SAMPLES_CALLERS.includes(caller)) refuse(", '  if (false) refuse('],
  ['recorded: the tenant argument is not validated', 'src/recorded.ts',
    "  if (typeof tenant !== 'string' || !TENANT_ID.test(tenant)) refuse(", "  if (typeof tenant !== 'string') refuse("],
  ['recorded: batches of another tenant are accepted', 'src/recorded.ts',
    "if (typeof b.id !== 'string' || !b.id.startsWith(prefix)) return", "if (typeof b.id !== 'string') return"],
  ['recorded: invalid samples are dropped and the rest written', 'src/recorded.ts',
    '  if (c.rejectedTotal > 0) refuse(', '  if (false) refuse('],
  ['recorded: a full buffer resolves (acknowledged, not written)', 'src/recorded.ts',
    "  if (outcome.status === 'backpressure') refuse(", "  if (outcome.status === 'backpressure') return\n  if (false) refuse("],
  ['recorded: new series over the limit resolve', 'src/recorded.ts', '  if (ok.limited) {', '  if (false) {'],
  ['recorded: values parsed with Number() (hex, empty accepted)', 'src/recorded.ts', '  if (!DECIMAL.test(text)) return null\n', ''],
  // review of D52, m-8: every error the entrypoint sees carries a refusal word
  ['recorded: an error the entrypoint sees is rethrown without a refusal word', 'src/recorded.ts', '    throw asRefusal(e)', '    throw e'],
  ['recorded: only HTTP errors get a refusal word (KV and unexpected errors pass bare)', 'src/recorded.ts',
    "  return new RecordedSamplesError('unavailable', messageOf(e))", "  if (!(e instanceof HttpError)) throw e\n  return new RecordedSamplesError('unavailable', messageOf(e))"],
  ['recorded: a request over the limits (413) is unavailable, not too_large', 'src/recorded.ts',
    "  if (e instanceof HttpError && e.status === 413) return new RecordedSamplesError('too_large', e.message)\n", ''],
  // traces and logs, stage 1 (contracts/BATCH.md signals 2 and 3; contracts/LOGS.md §1)
  ['otel: tenant from the body (OTLP traces: a resource attribute named tenant)', 'src/index.ts',
    "    const { tenant } = await authenticate(req, env.CONFIG, 'write')\n    if (!json && contentType !== 'application/x-protobuf') {\n      return text(415, 'unsupported content type; expected application/x-protobuf or application/json')\n    }\n    const encoding = (req.headers.get('Content-Encoding') ?? 'identity').toLowerCase()\n    if (encoding !== 'identity' && encoding !== 'gzip') return fail(415, 'unsupported content encoding; expected gzip or none', { 'Accept-Encoding': 'gzip' })\n    const early = await refuseEarly(env, tenant, Date.now(), signal)",
    "    const tenant = (await req.clone().text()).match(/\"key\":\"tenant\",\"value\":\\{\"stringValue\":\"([^\"]+)\"/)?.[1] ?? (await authenticate(req, env.CONFIG, 'write')).tenant\n    if (!json && contentType !== 'application/x-protobuf') {\n      return text(415, 'unsupported content type; expected application/x-protobuf or application/json')\n    }\n    const encoding = (req.headers.get('Content-Encoding') ?? 'identity').toLowerCase()\n    if (encoding !== 'identity' && encoding !== 'gzip') return fail(415, 'unsupported content encoding; expected gzip or none', { 'Accept-Encoding': 'gzip' })\n    const early = await refuseEarly(env, tenant, Date.now(), signal)"],
  ['otel: tenant from the body (Loki push: a stream label named tenant)', 'src/index.ts',
    "  // Tenant from the credential only: Loki's X-Scope-OrgID header is never read.\n  const { tenant } = await authenticate(req, env.CONFIG, 'write')",
    "  const tenant = (await req.clone().text()).match(/\"tenant\":\"([^\"]+)\"/)?.[1] ?? (await authenticate(req, env.CONFIG, 'write')).tenant"],
  ['otel: tenant from the X-Scope-OrgID header (Loki push)', 'src/index.ts',
    "  // Tenant from the credential only: Loki's X-Scope-OrgID header is never read.\n  const { tenant } = await authenticate(req, env.CONFIG, 'write')",
    "  const tenant = req.headers.get('X-Scope-OrgID') ?? (await authenticate(req, env.CONFIG, 'write')).tenant"],
  ['otel: partial success counts a refused resource once, not each of its spans', 'src/spans.ts',
    "      c.reject(entry, spans)\n      continue\n    }\n    r.pos = sstart", "      c.reject(entry, 1)\n      continue\n    }\n    r.pos = sstart"],
  ['otel: partial success reports whether anything was refused, not how many', 'src/index.ts',
    'signalResponse(json, c.rejectedTotal, c.rejectionSummary(), field)', 'signalResponse(json, c.rejectedTotal > 0 ? 1 : 0, c.rejectionSummary(), field)'],
  ['otel: partial success omitted (200 with nothing refused said)', 'src/index.ts',
    'signalResponse(json, c.rejectedTotal, c.rejectionSummary(), field)', "signalResponse(json, 0, '', field)"],
  ['otel: Loki push 204 despite refused entries', 'src/index.ts', '  if (c.rejectedTotal > 0) return text(400, `rejected ${c.rejectedTotal}', '  if (false) return text(400, `rejected ${c.rejectedTotal}'],
  ['otel: stream_id without the separator after each value', 'src/logs.ts', '      idInput.bytes(vb)\n      idInput.u8(0)\n', '      idInput.bytes(vb)\n'],
  ['otel: stream_id over values only (names left out)', 'src/logs.ts', '      idInput.bytes(nb)\n      idInput.u8(0)\n', ''],
  ['otel: span attributes after the third dropped', 'src/spans.ts', '        const kv = pbKeyValue(r, m)\n        if (kv) s.attrs.push(kv)', '        const kv = pbKeyValue(r, m)\n        if (kv && s.attrs.length < 3) s.attrs.push(kv)'],
  ['otel: resource and scope attributes dropped from log metadata', 'src/logs.ts', '    metadata: rec.over ? [] : mergeLevels(...base.levels, own),', '    metadata: rec.over ? [] : mergeLevels(own),'],
  ['otel: the first of a repeated attribute key kept, not the last', 'src/otel.ts', '    m.delete(k)\n    m.set(k, v)', '    if (!m.has(k)) m.set(k, v)'],
  ['otel: end before start stored as is', 'src/spans.ts', "    if (endHi < s.startHi || (endHi === s.startHi && endLo < s.startLo)) {", '    if (false) {'],
  ['otel: span accept window not applied', 'src/spans.ts', '    if (startMs < this.minMs) return no(SpanReject.tooOld)', ''],
  ['otel: an attribute with an empty key accepted', 'src/otel.ts', "    if (k === '') return fail(ATTR_REASONS.emptyKey)\n", ''],
  ['otel: OTLP log stream labels from every resource attribute', 'src/logs.ts', '    if (STREAM_LABEL_KEYS.has(k)) m.set(labelName(k), plainText(v))', '    m.set(labelName(k), plainText(v))'],
  ['otel: log record without a timestamp stored at 0', 'src/logs.ts', '    if (x.ts === null) return this.reject(LogReject.noTime)', '    if (x.ts === null) x.ts = [0, 0]'],
  ['otel: spans appended to the metrics pool', 'src/route.ts', '  const derived = signalPool(map, signal)\n', '  const derived: PoolMap | null = map\n'],
  ['otel: routes served without INGEST_SIGNALS', 'src/index.ts', 'if (signal !== null && signalEnabled(env, signal)) {', 'if (signal !== null) {'],
  ['D61: a stream being registered answered 429', 'src/route.ts', "if (scope === 'overload' || scope === 'registering') overloadMs", "if (scope === 'overload') overloadMs"],
  ['D61: a stream being registered noted as an overloaded shard', 'src/route.ts', "if (last.status === 'backpressure' && (last as { scope: string }).scope === 'overload') noteOverload", "if (last.status === 'backpressure' && ['overload', 'registering'].includes((last as { scope: string }).scope)) noteOverload"],
  // decode limits (review M-3; contracts/BATCH.md "Decode limits"): counted before building, refused at the limit
  ['decode: span attributes built without the meter and counted afterwards', 'src/spans.ts',
    '        const kv = pbKeyValue(r, m)\n        if (kv) s.attrs.push(kv)',
    '        const kv = pbKeyValue(r)\n        if (kv) s.attrs.push(kv)\n        if (s.attrs.length > m.cap) m.used = m.cap + 1'],
  ['decode: log record attributes built without the meter and counted afterwards', 'src/logs.ts',
    '        const kv = pbKeyValue(r, m)\n        if (kv) x.attrs.push(kv)',
    '        const kv = pbKeyValue(r)\n        if (kv) x.attrs.push(kv)\n        if (x.attrs.length > m.cap) m.used = m.cap + 1'],
  ['decode: data point attributes built without the meter and counted afterwards (metrics)', 'src/otlp.ts',
    '        const kv = keyValue(r, view, meter)\n        if (kv) attrs.push(kv)\n        break',
    '        const kv = keyValue(r, view, FREE)\n        if (kv) attrs.push(kv)\n        if (attrs.length > meter.cap) meter.used = meter.cap + 1\n        break'],
  ['decode: array elements built past the limit (the check after the build)', 'src/otel.ts',
    '            const item = pbAnyValue(r, depth + 1, m)\n            if (ok && !m.over) {',
    '            const item = pbAnyValue(r, depth + 1, m)\n            if (items) {'],
  ['decode: the meter is not incremented', 'src/meter.ts', 'return ++this.used <= this.cap', 'return this.used <= this.cap'],
  ['decode: key-value list entries not counted', 'src/otel.ts', "            const ok = m.take()\n            let k = ''", "            const ok = !m.over\n            let k = ''"],
  ['decode: array elements not counted (metrics)', 'src/otlp.ts', '            const ok = meter.take()\n            const item = anyValue(', '            const ok = !meter.over\n            const item = anyValue('],
  ['decode: Loki structured metadata not counted', 'src/logs.ts', "          const ok = m.take()\n          let n = ''", "          const ok = !m.over\n          let n = ''"],
  ['decode: the span meter not reset per span', 'src/spans.ts', '  m.reset()\n  clearSpan(s)', '  clearSpan(s)'],
  ['decode: a scope counted without its resource', 'src/spans.ts', '    const sm = c.entryMeter.reset(used)\n    let name', '    const sm = c.entryMeter.reset()\n    let name'],
  ['decode: off by one, an item of exactly the limit refused', 'src/meter.ts', 'return ++this.used <= this.cap', 'return ++this.used < this.cap'],
  ['decode: off by one, an item one over the limit accepted', 'src/meter.ts', 'return this.used > this.cap', 'return this.used > this.cap + 1'],
  ['decode: off by one, a Loki label set of exactly the limit refused', 'src/logs.ts', 'if (out.length >= max) return TOO_MANY_PAIRS', 'if (out.length >= max - 1) return TOO_MANY_PAIRS'],
  ['decode: off by one, events past the 128th built (a span of 128 events loses one)', 'src/spans.ts', 'const keep = ++s.nEvents <= SPAN.maxEvents && !m.over', 'const keep = ++s.nEvents < SPAN.maxEvents && !m.over'],
  ['decode: a value past the limit not read (a malformed body accepted)', 'src/otel.ts',
    "  let value: AnyV = NONE\n  if (depth > LIMITS.maxDepth) {", "  let value: AnyV = NONE\n  if (m.over) {\n    r.pos = end\n    return NONE\n  }\n  if (depth > LIMITS.maxDepth) {"],
  ['decode: off by one, links past the 128th built (a span of 128 links loses one)', 'src/spans.ts', 'const keep = ++s.nLinks <= SPAN.maxLinks && !m.over', 'const keep = ++s.nLinks < SPAN.maxLinks && !m.over'],
  ['decode: JSON tokens off by one (a body of exactly the limit refused)', 'src/meter.ts', 'if (++n > max) throw', 'if (++n >= max) throw'],
  ['decode: JSON structure inside strings counted', 'src/meter.ts', '    if (c === 0x22) {\n      // Skip the string', '    if (false) {\n      // Skip the string'],
  ['decode: series labels past maxDecodedBytes accepted (metrics)', 'src/batch.ts',
    '    if (start + bytes > L.maxDecodedBytes) throw', '    if (false) throw'],
  ['decode: span entries not charged to maxDecodedBytes', 'src/spans.ts', '    this.charge(bytes.length + key.length + res.route.length)\n', ''],
  ['decode: log rows not charged to maxDecodedBytes', 'src/logs.ts', '    this.charge(size)\n    h.setU32(at + F.lens, lineLen)', '    h.setU32(at + F.lens, lineLen)'],
  ['decode: off by one, a request of exactly maxDecodedBytes refused', 'src/spans.ts', 'if (this.decoded + bytes > this.limits.maxDecodedBytes) {', 'if (this.decoded + bytes >= this.limits.maxDecodedBytes) {'],
  ['decode: span entries found again by scope alone (resource ignored)', 'src/spans.ts', 'const key = `${res.id}:${latin1(scopeBytes)}`', 'const key = latin1(scopeBytes)'],
  ['decode: a span row read from the wrong place (parent from span_id)', 'src/spans.ts', '    fixed(F.parent, 8)', '    fixed(F.spanId, 8)'],
  ['decode: a log row read from the wrong place (observed from ts)', 'src/logs.ts', '    fixed(F.observed, 8)', '    fixed(F.ts, 8)'],
  ['decode: JSON tokens counted after parsing (same answer, the body built first)', 'src/spans.ts',
    "  checkJsonTokens(body, c.limits.maxJsonTokens)\n  const root = parseJson(body, 'OTLP JSON')\n  const s = newSpanIn()",
    "  const root = parseJson(body, 'OTLP JSON')\n  checkJsonTokens(body, c.limits.maxJsonTokens)\n  const s = newSpanIn()"],
  // a 429 stores nothing, and a known refusal is refused before decoding (D77, 2026-11-28)
  ['atomic (D77): E1 no reserve phase', 'src/route.ts', '  if (batches > 1) {\n    const granted', '  if (batches > 1e9) {\n    const granted'],
  ['atomic (D77): E2 a refusal at reserve still appends', 'src/route.ts', '      return { results: refused as SlotResult[], batches, plan }\n', ''],
  ['atomic (D77): E3 other grants not released', 'src/route.ts', '          await env.SHARD.get(env.SHARD.idFromName(shardName(map, slots[i]!.slot))).release(tenant, r.token)', '          void r.token'],
  ['atomic (D77): E4 a refusal after a stored part says that nothing was stored', 'src/route.ts', "    if (stored.any) return { status: 'unavailable', reason: 'ingest buffer filled while the request was being appended', retryAfterMs }\n", ''],
  ['atomic (D77): E5 grants not passed to the appends', 'src/route.ts', 'if (r?.status === \'ok\') tokens[i] = r.token', 'void r'],
  ['atomic (D77): E6 early refusal outlives the Retry-After', 'src/early.ts', '  if (now < e.until) return', '  if (now < e.until + 60_000) return'],
  ['atomic (D77): E7 the probe holds room', 'src/route.ts', 'reserveSlot(env, map, tenant, slot, batches, false, share)', 'reserveSlot(env, map, tenant, slot, batches, true, share)'],
  ['atomic (D77): E8 every body of a suspect tenant refused early', 'src/early.ts', '  const e = bodies.get(key)\n  if (!e) return null', "  const e = bodies.get(key) ?? [...bodies.entries()].find(([k]) => k.startsWith(key.slice(0, key.lastIndexOf('\\u0000'))))?.[1] ?? [...bodies.values()][0]\n  if (!e) return null"],
  ['atomic (D77): E9 no refusal before decoding', 'src/early.ts', '  if (key === null) return null\n  const e', '  if (key === null || true) return null\n  const e'],
  ['atomic (D77): E10 the probe ignored: refused bodies always refused until forgotten', 'src/early.ts', '  if (full === 0) return null\n', "  if (full === 0) return { status: 'backpressure', retryAfterMs: 1000 }\n"],  // the review of D77 (design/reviews/d77-ingest-reservations.md, m-4: R1-R9 are its M1-M9), and the fixes' own (F1-F3)
  ['review (D77): R1 an append that throws does not mark the request stored', 'src/route.ts', '    // and it may have been stored.\n    stored.any = true\n', '    // and it may have been stored.\n'],
  ['review (D77): R2 the probe ignores a changed pool or epoch', 'src/early.ts', '  if (map.pool !== e.plan.pool || map.epoch !== e.plan.epoch) {', '  if (false) {'],
  ['review (D77): R3 the body key without path, content type and encoding', 'src/early.ts', "return `${sk}\\u0000${parts.join('\\u0000')}\\u0000${hex}`", 'return `${sk}\\u0000${hex}`'],
  ['review (D77): R4 a duplicate counts as stored', 'src/route.ts', 'if (!last.duplicate) stored.any = true', 'stored.any = true'],
  ['review (D77): R5 series rounds exhausted: 429 even after a stored part', 'src/route.ts', 'if (round >= 3) return stored.any ?', 'if (round >= 3) return false ?'],
  ['review (D77): R6 an accepted body is not forgotten', 'src/early.ts', "} else if (key !== null && outcome.status === 'ok') {\n    forget(key)", '} else if (false) {\n    forget(key)'],
  ['review (D77): R7 every body hashed, no suspect gate', 'src/early.ts', '  if (t === undefined) return null\n  if (t <= Date.now()) {', '  if (false) {'],
  ['review (D77): R8 the probe\'s overload answer ignored', 'src/early.ts', "  if (overload > 0) return { status: 'overloaded'", "  if (false) return { status: 'overloaded'"],
  ['review (D77): R9 an early refusal\'s Retry-After fixed at 1 s', 'src/early.ts', "if (now < e.until) return { status: 'backpressure', retryAfterMs: e.until - now,", "if (now < e.until) return { status: 'backpressure', retryAfterMs: 1000,"],
  ['review (D77): F1 a slot that stopped early does not release its grant (M-2)', 'src/route.ts', 'if (token !== null && stub !== null && sent < batches.length) {', 'if (false) {'],
  ['review (D77): F2 the refused-body cache not bounded by bytes (m-5)', 'src/early.ts', 'bodyBytes + cost > MAX_BODY_BYTES)', 'false)'],
  ['review (D77): F3 a plan over a sixteenth of the bound is remembered (m-5)', 'src/early.ts', 'if (cost > MAX_BODY_BYTES / 16) return', 'if (false) return'],
  // long metadata values, only where the deployment says so (D116; BATCH.md "Longer metadata values")
  ['value (D116): a metadata value over 8,192 bytes is stored although no deployment asked for it', 'src/limits.ts', "raw === '') return METADATA_VALUE_BYTES.min", "raw === '') return METADATA_VALUE_BYTES.max"],
  ['value (D116): OTLP logs ignore INGEST_LOG_VALUE_BYTES', 'src/index.ts', 'new LogCollector(limits, now, metadataValueBytes(env.INGEST_LOG_VALUE_BYTES))', 'new LogCollector(limits, now)'],
  ['value (D116): Loki push ignores INGEST_LOG_VALUE_BYTES', 'src/index.ts', 'new LogCollector(limits, Date.now(), metadataValueBytes(env.INGEST_LOG_VALUE_BYTES))', 'new LogCollector(limits, Date.now())'],
  ['value (D116): a setting past the format is taken at its word', 'src/limits.ts', 'n > METADATA_VALUE_BYTES.max) throw', 'n > 1e9) throw'],
  ['value (D116): a setting under 8,192 is taken: values every release stores are refused', 'src/limits.ts', 'if (n < METADATA_VALUE_BYTES.min || ', 'if (n < 1 || '],
  ['value (D116): a stream label may be as long as a metadata value', 'src/logs.ts', 'if (badValue(v, LOG.maxValueBytes)) return LogReject.labelValue', 'if (badValue(v, METADATA_VALUE_BYTES.max)) return LogReject.labelValue'],
  ['value (D116): the refusal names 8,192 bytes whatever the deployment allows', 'src/logs.ts', 'this.mdValueReason = metadataValueReason(maxMetadataValueBytes)', 'this.mdValueReason = LogReject.mdValue'],
  ['value (D116): a record is written whole before its metadata is found too large', 'src/logs.ts', "      if (total > LOG.maxMetadataBytes) return undo(LogReject.mdTooLarge)\n    }\n", "    }\n    if (total > LOG.maxMetadataBytes) return undo(LogReject.mdTooLarge)\n"],
  // one item refused and not the request, for a value nested too deep or a byte that is not UTF-8 (D116)
  ['deep (D116): a value nested too deep refuses the request (traces and logs, protobuf)', 'src/otel.ts', '    m.exceed()\n    r.pos = end\n    return value', "    throw badRequest('malformed OTLP: attribute value nested too deeply')"],
  ['deep (D116): a value nested too deep refuses the request (traces and logs, JSON)', 'src/otel.ts', '    m.exceed()\n    return NONE', "    bad('attribute value nested too deeply')"],
  ['deep (D116): a value nested too deep refuses the request (metrics, protobuf)', 'src/otlp.ts', '    meter.exceed()\n    r.pos = end\n    return value', "    throw badRequest('malformed OTLP: attribute value nested too deeply')"],
  ['deep (D116): a value nested too deep refuses the request (metrics, JSON)', 'src/otlp.ts', '    meter.exceed()\n    return undefined', "    bad('attribute value nested too deeply')"],
  ['deep (D116): a value nested too deep is stored without what it holds, and nobody told (traces and logs, protobuf)', 'src/otel.ts', '    m.exceed()\n    r.pos = end', '    r.pos = end'],
  ['deep (D116): a value nested too deep is stored without what it holds, and nobody told (traces and logs, JSON)', 'src/otel.ts', '    m.exceed()\n    return NONE', '    return NONE'],
  ['deep (D116): a value nested too deep is stored without what it holds, and nobody told (metrics, protobuf)', 'src/otlp.ts', '    meter.exceed()\n    r.pos = end', '    r.pos = end'],
  ['deep (D116): a value nested too deep is stored without what it holds, and nobody told (metrics, JSON)', 'src/otlp.ts', '    meter.exceed()\n    return undefined', '    return undefined'],
  ['deep (D116): off by one, 16 deep is refused (traces and logs, protobuf)', 'src/otel.ts', '  if (depth > LIMITS.maxDepth) {\n    m.exceed()\n    r.pos = end', '  if (depth >= LIMITS.maxDepth) {\n    m.exceed()\n    r.pos = end'],
  ['deep (D116): off by one, 16 deep is refused (metrics, JSON)', 'src/otlp.ts', '  if (depth > LIMITS.maxDepth) {\n    meter.exceed()\n    return undefined', '  if (depth >= LIMITS.maxDepth) {\n    meter.exceed()\n    return undefined'],
  ['utf8 (D116): a byte that is not UTF-8 refuses the request (metrics)', 'src/pb.ts', 'const utf8 = new TextDecoder()', "const utf8 = new TextDecoder('utf-8', { fatal: true })"],
  ['utf8 (D116): a byte that is not UTF-8 refuses the request (traces and logs)', 'src/otel.ts', 'const lossy = new TextDecoder()', "const lossy = new TextDecoder('utf-8', { fatal: true })"],
  // Loki push: what is mended, what is refused, and that nothing is acknowledged and dropped (D116)
  ['push (D116): a metadata name that breaks the rule refuses its entry', 'src/logs.ts', "    if (n === '' || n.length > LOG.maxNameBytes) return LogReject.mdName", "    if (n !== name || n === '' || n.length > LOG.maxNameBytes) return LogReject.mdName"],
  ['push (D116): a metadata name that breaks the rule is stored as it came', 'src/logs.ts', 'const n = NAME.test(name) ? name : labelName(name)', 'const n = name'],
  ['push (D116): an empty metadata name is stored', 'src/logs.ts', "    if (n === '' || n.length > LOG.maxNameBytes) return LogReject.mdName", '    if (n.length > LOG.maxNameBytes) return LogReject.mdName'],
  ['push (D116): the last of the metadata values that meet under a name is kept, not all', 'src/logs.ts', 'out[names - 1]![1] += `;${p[1]}`', 'out[names - 1]![1] = p[1]'],
  ['push (D116): metadata values are measured before they are joined', 'src/logs.ts', "    out.push([n, v])\n  }\n  out.sort((a, b) => cmpUtf8(a[0], b[0]))\n  let names = 0", "    if (badValue(v, maxValueBytes)) return valueReason\n    out.push([n, v])\n  }\n  maxValueBytes = 1 << 30\n  out.sort((a, b) => cmpUtf8(a[0], b[0]))\n  let names = 0"],
  ['push (D116): JSON without streams is acknowledged', 'src/logs.ts', '  if ((streams as unknown[]).length === 0) noStreams()\n', ''],
  ['push (D116): protobuf without streams is acknowledged', 'src/logs.ts', '  if (streams === 0) noStreams()\n', ''],
  ['push (D116): a stream without values is passed over in silence', 'src/logs.ts', '      c.reject(LogReject.noValues)\n', ''],
  ['push (D116): a stream without values refuses the push', 'src/logs.ts', '      c.reject(LogReject.noValues)\n      continue', "      malformed('a stream has no values')"],
  // what an OTLP record has beside its attributes (D116)
  ['beside (D116): the scope name is dropped', 'src/logs.ts', "    ['scope_name', scope.name],\n", ''],
  ['beside (D116): the scope version is dropped', 'src/logs.ts', "    ['scope_version', scope.version],\n", ''],
  ['beside (D116): the event name is dropped', 'src/logs.ts', "    ['event_name', eventName],\n", ''],
  ["beside (D116): the record's dropped count is dropped", 'src/logs.ts', "    ['dropped_attributes_count', count(droppedAttrs)],\n", ''],
  ["beside (D116): the scope's dropped count is dropped", 'src/logs.ts', "    ['scope_dropped_attributes_count', count(scope.droppedAttrs)],\n", ''],
  ['beside (D116): an event name is read from protobuf only', 'src/logs.ts', "        rec.eventName = text(x.eventName, 'eventName')\n", ''],
  ['beside (D116): an event name is read from JSON only', 'src/logs.ts', '        x.eventName = pbString(r)\n        break', '        r.skip(2)\n        break'],
  ['beside (D116): a record keeps the event name of the one before it', 'src/logs.ts', "  x.severityText = x.eventName = ''", "  x.severityText = ''"],
  ['beside (D116): the scope wins over an attribute of its name', 'src/logs.ts', '    if (at >= 0 && md[at]![0] === e[0]) continue\n', '    if (at >= 0 && md[at]![0] === e[0]) md.splice(at, 1)\n'],
  ['beside (D116): a 129th entry is added', 'src/logs.ts', '    if (md.length >= LOG.maxMetadata) return\n', ''],
  ['beside (D116): a full row is refused for what stands beside its attributes', 'src/logs.ts', 'if (need > room || badValue(e[1], maxValueBytes)) continue', 'if (badValue(e[1], maxValueBytes)) continue'],
  ['beside (D116): what does not fit ends the list, though the next entry would', 'src/logs.ts', 'if (need > room || badValue(e[1], maxValueBytes)) continue', 'if (need > room || badValue(e[1], maxValueBytes)) return'],
  ['beside (D116): room is counted in characters, not bytes', 'src/logs.ts', 'const bytes = (s: string): number => utf8(s).length', 'const bytes = (s: string): number => s.length'],
  ['beside (D116): the short way to see that a row has room takes a character for a byte', 'src/logs.ts', 'size(md, (s) => 3 * s.length) + size(extra, (s) => 3 * s.length)', 'size(md, (s) => s.length) + size(extra, (s) => s.length)'],
  ['beside (D116): room is not used up by what was added', 'src/logs.ts', '    room -= need\n', ''],
  ['beside (D116): a scope name with a NUL byte or too long is stored', 'src/logs.ts', 'if (need > room || badValue(e[1], maxValueBytes)) continue', 'if (need > room) continue'],
  // where a pushed stream goes that names no sender (D116)
  ['route (D116): Loki streams with neither job nor instance all go to one shard', 'src/logs.ts', "(job === '' && instance === '' ? `stream=${id}` : ", '(false ? `stream=${id}` : '],
  ['route (D116): a stream with an instance and no job is routed by itself', 'src/logs.ts', "(job === '' && instance === '' ? `stream=${id}` : ", "(job === '' ? `stream=${id}` : "],
  ['route (D116): a stream without a sender is routed by its place in the push', 'src/logs.ts', "(job === '' && instance === '' ? `stream=${id}` : ", "(job === '' && instance === '' ? `stream=${this.streamBytes.length}` : "],
  // Remote Write at the path of Mimir and Cortex (D116)
  ['push (D116): /api/v1/push is not served', 'src/index.ts', "new Set(['/api/v1/write', '/api/v1/push'])", "new Set(['/api/v1/write'])"],
  ['push (D116): /api/v1/push is taken for OTLP', 'src/index.ts', "path === '/v1/metrics' ? otlpMetrics(req, env)", "path !== '/api/v1/write' ? otlpMetrics(req, env)"],
  // the status decides whether the data survives (D116; README "What senders do with each status")
  ['status (D116): a full buffer answered 429, which Prometheus drops', 'src/index.ts', "return render(503, 'ingest buffer is full;", "return render(429, 'ingest buffer is full;"],
  ['status (D116): an unforeseen error answered 500, which OpenTelemetry senders drop', 'src/index.ts', "return render(503, 'ingest failed;", "return render(500, 'ingest failed;"],
  ['status (D116): an unforeseen error without Retry-After', 'src/index.ts', "'ingest failed; retry the whole request', { 'Retry-After': '1' })", "'ingest failed; retry the whole request', {})"],
  ['status (D116): an unforeseen error is echoed to the sender', 'src/index.ts', "return render(503, 'ingest failed; retry the whole request'", "return render(503, `ingest failed; retry the whole request (${e})`"],
  ['status (D116): INGEST_LIMITS that is not JSON answered 500', 'src/limits.ts', "throw new HttpError(503, 'INGEST_LIMITS is not valid JSON'", "throw new HttpError(500, 'INGEST_LIMITS is not valid JSON'"],
  ['status (D116): an unforeseen error on /v1/metrics answered in plain text, not as a Status', 'src/index.ts', "    return failure(e, fail)\n  }\n}\n\n// ─────────────────────── OTLP/HTTP traces and logs", "    return failure(e, text)\n  }\n}\n\n// ─────────────────────── OTLP/HTTP traces and logs"],
]

const rest = process.argv.slice(2)
const files = rest.includes('--') ? rest.splice(rest.indexOf('--')).slice(1) : []
const only = check ? undefined : rest[0]
let survived = 0
for (const [name, file, from, to] of mutants) {
  if (only && !name.includes(only)) continue
  const original = readFileSync(file, 'utf8')
  if (!original.includes(from)) {
    console.log(`NOT APPLIED  ${name} (pattern not found in ${file})`)
    survived++
    continue
  }
  if (check) continue
  writeFileSync(file, original.replace(from, to))
  let verdict = 'SURVIVED '
  let detail = ''
  const cache = mkdtempSync(join(tmpdir(), 'viz-edge-mutant-'))
  try {
    execSync(`npx vitest run --maxWorkers=2 --fsModuleCachePath ${cache} ${files.join(' ')}`, { stdio: 'pipe', env: { ...process.env, NO_COLOR: '1' } })
  } catch (e) {
    const out = String(e.stdout) + String(e.stderr)
    const failed = [...out.matchAll(/^\s+× (.+?)(?: \d+ms)?$/gm)].map((m) => m[1])
    // A run that died, or whose failed tests only ran out of time, says nothing about the mutant: run it again.
    verdict = failed.length > (out.match(/^TestTimeoutError: /gm) ?? []).length ? 'KILLED   ' : 'NO RESULT'
    detail = failed.slice(0, 3).join(' | ') || (out.match(/Error: .*/)?.[0] ?? '')
  } finally {
    writeFileSync(file, original)
    rmSync(cache, { recursive: true, force: true })
  }
  if (verdict !== 'KILLED   ') survived++
  console.log(`${verdict} ${name}${detail ? `  ← ${detail}` : ''}`)
}
if (check) console.log(survived === 0 ? `all ${mutants.length} patterns apply` : `${survived} pattern(s) do not apply`)
else console.log(survived === 0 ? 'all mutants killed' : `${survived} mutant(s) survived, not applied or without a result`)
process.exit(survived === 0 ? 0 : 1)
