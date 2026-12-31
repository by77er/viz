// Mutation check: break one behaviour at a time, run the suite, expect it to FAIL, restore.
//   node scripts/mutants.mjs [substring of a mutant name] [-- test/a.test.ts …]   (from edge/, in a COPY)
//   node scripts/mutants.mjs --check                            only check that every pattern applies
//
// Test files after `--`: run only those (a mutant has to fail them).
//
// The suite must first pass without a mutant: any failure below counts as a kill, so a copy whose
// tests cannot start would kill every mutant. When it does not pass, the script exits with 2.
//
// AGENTS.md (Evidence): mutants are applied to a COPY in a scratch area, never in place in the
// shared checkout. The script refuses to run inside a git checkout: copy the repository without
// `.git` elsewhere, with a link to `edge/node_modules`, and run it there. Of the others, the tests
// need `contracts/`, `shard/src/` and `ledger/src/`.
import { execSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const check = process.argv[2] === '--check'
if (!check && existsSync(`${ROOT}.git`)) {
  console.error(`mutants: ${ROOT} is a git checkout. Run this on a copy in a scratch directory (AGENTS.md, Evidence).`)
  process.exit(2)
}
process.chdir(`${ROOT}edge`)

const ST = 'src/streams.ts'
const mutants = [
  // ── a tenant's streams registered ahead of its senders (D111): -- test/streams.test.ts ──
  ['streams (D111): asked for metrics only', ST, 'const maps = [map, ...DERIVED_SIGNALS.map((s) => signalPool(map, s)).filter((m) => m !== null)]', 'const maps = [map]'],
  ["streams (D111): asked for the tenant's first slot only", ST, 'const slots = tenantSlots(map, tenant)\n  return', 'const slots = tenantSlots(map, tenant).slice(0, 1)\n  return'],
  ["streams (D111): asked for every slot of the pool, not the tenant's", ST, 'const slots = tenantSlots(map, tenant)\n  return', 'const slots = Array.from({ length: map.slots }, (_, i) => i)\n  return'],
  ['streams (D111): a shard that answers "not registered" is taken as done', ST, 'r?.registered === true', "typeof r?.registered === 'boolean'"],
  ['streams (D111): a shard that fails is taken as done', ST, '.catch(() => false), late])', '.catch(() => true), late])'],
  ['streams (D111): asked once, never again', ST, 'if (Date.now() + pause >= deadline) return', 'if (Date.now() + pause >= 0) return'],
  ['streams (D111): a shard that hangs is waited for without end', ST, 'setTimeout(() => r(false), Math.max(0, ms))', 'setTimeout(() => r(false), 2 ** 30)'],
  ['streams (D111): a shard whose stream is registered is asked again', ST, '    waiting = left\n', '    waiting = shards\n'],
  ['streams (D111): a shard there was no time to ask is taken as done', ST, 'if (ms <= 0 || !(await registeredWithin(ask(shard), ms))) left.push(shard)', 'if (ms > 0 && !(await registeredWithin(ask(shard), ms))) left.push(shard)'],
  ['streams (D111): more than six calls at once', ST, 'const IN_FLIGHT = 6\n', 'const IN_FLIGHT = 60\n'],
  ['streams (D111): the caller is not checked', ST, "if (typeof caller !== 'string' || !TENANT_STREAMS_CALLERS.includes(caller)) return", 'if (false) return'],
  ['streams (D111): the tenant id is not checked', ST, "if (typeof tenant !== 'string' || !TENANT_ID.test(tenant)) return", "if (typeof tenant !== 'string') return"],
  ['streams (D111): a map edge would not route with is used', ST, 'pool === null ? defaultMap(env) : mapOf(pool)', 'pool === null ? defaultMap(env) : (pool as PoolMap)'],
  ['streams (D111): no limit on the slots', ST, 'if (tenantSlots(map, tenant).length > TENANT_STREAMS_MAX_SLOTS) return', 'if (false) return'],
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
  ['a secret\'s end is ignored', 'src/auth.ts', 'if (record.expiresAt !== undefined && now >= record.expiresAt)', 'if (false)'],
  ['a secret works at the moment it ends', 'src/auth.ts', 'now >= record.expiresAt', 'now > record.expiresAt'],
  ['an end that cannot be read counts as none', 'src/auth.ts', '  if (r.expiresAt !== undefined && !Number.isSafeInteger(r.expiresAt)) return null\n', ''],
  ['a changed key is taken as it was for a minute by the isolate', 'src/auth.ts', 'const HIT_TTL_MS = 20_000', 'const HIT_TTL_MS = 60_000'],
  ['a changed key is taken as it was for a minute by KV\'s cache', 'src/auth.ts', 'const KV_CACHE_TTL_S = 30', 'const KV_CACHE_TTL_S = 60'],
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
  ['otel: resource and scope attributes dropped from log metadata', 'src/logs.ts', '    metadata: rec.over ? [] : [...own],\n    under,\n', '    metadata: rec.over ? [] : [...own],\n    under: NOTHING,\n'],
  ['otel: the first of a repeated attribute key kept, not the last', 'src/otel.ts', '    m.delete(k)\n    m.set(k, v)', '    if (!m.has(k)) m.set(k, v)'],
  ['otel: end before start stored as is', 'src/spans.ts', "    if (endHi < s.startHi || (endHi === s.startHi && endLo < s.startLo)) {", '    if (false) {'],
  ['otel: span accept window not applied', 'src/spans.ts', '    if (startMs < this.minMs) return no(SpanReject.tooOld)', ''],
  ['otel: an attribute with an empty key accepted', 'src/otel.ts', "    if (k === '') return fail(ATTR_REASONS.emptyKey)\n", ''],
  ['otel: OTLP log stream labels from every resource attribute', 'src/logs.ts', '    if (STREAM_LABEL_KEYS.has(k)) m.set(labelName(k), plainText(v, LOG.maxValueBytes))', '    m.set(labelName(k), plainText(v, LOG.maxValueBytes))'],
  ['otel: log record without a timestamp stored at 0', 'src/logs.ts', '    if (x.ts === null) return this.reject(LogReject.noTime)', '    if (x.ts === null) x.ts = [0, 0]'],
  ['otel: spans appended to the metrics pool', 'src/route.ts', '  const derived = signalPool(map, signal)\n', '  const derived: PoolMap | null = map\n'],
  ['otel: routes served without INGEST_SIGNALS', 'src/index.ts', 'if (signal !== null && signalEnabled(env, signal)) {', 'if (signal !== null) {'],
  ['D61: a registration under way is called an overload', 'src/route.ts', "...(busy ? {} : { registering: true as const })", '', 'test/overload.test.ts'],
  ['D61: an overload beside a registration is called a registration', 'src/route.ts', "    if (scope !== 'registering') busy = true\n", '', 'test/overload.test.ts'],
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
    "  const end = r.len()\n  let value: AnyV = NONE\n  while (r.pos < end) {\n    const tag = r.uint32()\n    const keep = !m.over",
    "  const end = r.len()\n  if (m.over) {\n    r.pos = end\n    return NONE\n  }\n  let value: AnyV = NONE\n  while (r.pos < end) {\n    const tag = r.uint32()\n    const keep = !m.over"],
  ['decode: invalid UTF-8 in a key not built goes unchecked (metrics)', 'src/otlp.ts',
    '      if (keep) key = utf8String(r.buf, r.pos, e)\n      else checkUtf8(r.buf, r.pos, e)', '      if (keep) key = utf8String(r.buf, r.pos, e)'],
  ['decode: overlong three-byte UTF-8 accepted', 'src/pb.ts', 'if (c === 0xe0) lo = 0xa0', 'if (c === 0xe0) lo = 0x80'],
  ['decode: off by one, links past the 128th built (a span of 128 links loses one)', 'src/spans.ts', 'const keep = ++s.nLinks <= SPAN.maxLinks && !m.over', 'const keep = ++s.nLinks < SPAN.maxLinks && !m.over'],
  ['decode: UTF-8 surrogates accepted', 'src/pb.ts', '      else if (c === 0xed) hi = 0x9f\n', ''],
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
  ['review (D77): R5 series rounds exhausted: says that nothing was stored after a stored part', 'src/route.ts', "stored.any ? '' : '; nothing was stored'", "false ? '' : '; nothing was stored'"],
  ['review (D77): R5 series rounds exhausted: does not say that nothing was stored', 'src/route.ts', "stored.any ? '' : '; nothing was stored'", "true ? '' : '; nothing was stored'"],
  ['review (D77): R6 an accepted body is not forgotten', 'src/early.ts', "} else if (key !== null && outcome.status === 'ok') {\n    forget(key)", '} else if (false) {\n    forget(key)'],
  ['review (D77): R7 every body hashed, no suspect gate', 'src/early.ts', '  if (t === undefined) return null\n  if (t <= Date.now()) {', '  if (false) {'],
  ['review (D77): R8 the probe\'s overload answer ignored', 'src/early.ts', "  if (overload > 0) return { status: 'overloaded'", "  if (false) return { status: 'overloaded'"],
  ['review (D77): R9 an early refusal\'s Retry-After fixed at 1 s', 'src/early.ts', "if (now < e.until) return { status: 'backpressure', retryAfterMs: e.until - now,", "if (now < e.until) return { status: 'backpressure', retryAfterMs: 1000,"],
  ['review (D77): F1 a slot that stopped early does not release its grant (M-2)', 'src/route.ts', 'if (token !== null && stub !== null && sent < batches.length) {', 'if (false) {'],
  ['review (D77): F2 the refused-body cache not bounded by bytes (m-5)', 'src/early.ts', 'bodyBytes + cost > MAX_BODY_BYTES)', 'false)'],
  ['review (D77): F3 a plan over a sixteenth of the bound is remembered (m-5)', 'src/early.ts', 'if (cost > MAX_BODY_BYTES / 16) return', 'if (false) return'],
  // the status decides whether the data survives (D116; README "What senders do with each status")
  ['status (D116): a full buffer answered 429, which Prometheus drops', 'src/index.ts', "return render(503, 'ingest buffer is full;", "return render(429, 'ingest buffer is full;"],
  ['status (D116): an unforeseen error answered 500, which OpenTelemetry senders drop', 'src/index.ts', "return render(503, 'ingest failed;", "return render(500, 'ingest failed;"],
  ['status (D116): an unforeseen error without Retry-After', 'src/index.ts', "'ingest failed; retry the whole request', { 'Retry-After': '1' })", "'ingest failed; retry the whole request', {})"],
  ['status (D116): an unforeseen error is echoed to the sender', 'src/index.ts', "return render(503, 'ingest failed; retry the whole request'", "return render(503, `ingest failed; retry the whole request (${e})`"],
  ['status (D116): INGEST_LIMITS that is not JSON answered 500', 'src/limits.ts', "throw new HttpError(503, 'INGEST_LIMITS is not valid JSON'", "throw new HttpError(500, 'INGEST_LIMITS is not valid JSON'"],
  ['status (D116): an unforeseen error on /v1/metrics answered in plain text, not as a Status', 'src/index.ts', "    return failure(e, fail)\n  }\n}\n\n// ─────────────────────── OTLP/HTTP traces and logs", "    return failure(e, text)\n  }\n}\n\n// ─────────────────────── OTLP/HTTP traces and logs"],
  // names and values built up to their limits (README, "Names and values up to their limits"): -- test/names.test.ts test/text.test.ts test/logs.test.ts test/decode.test.ts
  ["text: a joined label written at every attribute", 'src/otlp.ts', "        values[k] = join(values[k], v)\n", "        this.write((values[k] = join(values[k], v)))\n"],
  ["text: a value replacing a resource's not restored", 'src/otlp.ts', "        saved.push(rs, this.offs[o + 2]!, this.offs[o + 3]!)\n", ""],
  ["text: a point's attributes read to the end", 'src/otlp.ts', " && ++used > this.c.limits.maxLabelsPerSeries) break", " && ++used > this.c.limits.maxLabelsPerSeries) used = 0"],
  ["text: a joined label counted twice", 'src/otlp.ts', "        if (values[k] !== '') used--\n", ""],
  ["text: a point stops before the labels a series may have", 'src/otlp.ts', "++used > this.c.limits.maxLabelsPerSeries) break", "++used >= this.c.limits.maxLabelsPerSeries - 1) break"],
  ["text: a label's value written whole", 'src/otlp.ts', "    this.write(cut(value, CONTRACT.maxLabelValueBytes))\n    this.offs[o + 3]", "    this.write(value)\n    this.offs[o + 3]"],
  ["text: a value over a resource's written whole", 'src/otlp.ts', "this.write(cut(v, CONTRACT.maxLabelValueBytes))", "this.write(v)"],
  ["text: cut at the limit, not one over", 'src/text.ts', "s.length > max + 1 ? s.slice(0, max + 1) : s", "s.length > max ? s.slice(0, max) : s"],
  ["text: a long key remembered", 'src/otlp.ts', "if (key.length <= MAX_KEY) {", "if (true) {"],
  ["text: metric label names built whole", 'src/otlp.ts', "i < s.length && out.length <= max; ) {", "i < s.length; ) {"],
  ["text: a run of other characters over the end of a piece kept twice", 'src/otlp.ts', "piece.startsWith('_') && out.endsWith('_') ? piece.slice(1) : piece", "piece"],
  ["text: a metric name built up to the limit of a value, without room for what it loses", 'src/otlp.ts', "const MAX_METRIC = CONTRACT.maxLabelValueBytes + 16", "const MAX_METRIC = CONTRACT.maxLabelValueBytes - 2000"],
  ["text: a resource read to its end", 'src/otlp.ts', "if (size > this.c.limits.maxBatchBytes) {", "if (false) {"],
  ["text: a resource's joined values counted each time", 'src/otlp.ts', "        size -= had ? Math.min(had.length, CONTRACT.maxLabelValueBytes + 1) : -name.length\n", "        size += had ? 0 : name.length\n"],
  ["text: a nested value's JSON written whole (metrics)", 'src/otlp.ts', "jsonText(v, CONTRACT.maxLabelValueBytes)", "jsonText(v, 1 / 0)"],
  ["text: a unit's annotations searched from every opening brace", 'src/otlp.ts', "const end = unit.lastIndexOf('}') + 1", "const end = unit.length"],
  ["text: JSON of a long string without its limit", 'src/text.ts', "for (let i = 0; i < x.length && !this.over; ) {", "for (let i = 0; i < x.length; ) {"],
  ["text: a piece ends inside a surrogate pair", 'src/text.ts', "last >= 0xd800 && last <= 0xdbff ? end - 1 : end", "false ? end - 1 : end"],
  ["text: base64 in pieces that are not whole groups", 'src/text.ts', "i += 3 * PIECE) this.s += btoa(String.fromCharCode(...b.subarray(i, i + 3 * PIECE)))", "i += PIECE) this.s += btoa(String.fromCharCode(...b.subarray(i, i + PIECE)))"],
  ["text: log label and metadata names built whole", 'src/logs.ts', "i < s.length && out.length <= LOG.maxNameBytes; ) {", "i < s.length; ) {"],
  ["text: a metadata name carried whole into every leaf", 'src/logs.ts', "put(name.length > LOG.maxNameBytes ? name : `${name}_${nameChars(k)}`, x)", "put(`${name}_${k}`, x)"],
  ["text: metadata past the most a record may have collected", 'src/logs.ts', "    if (m.size > LOG.maxMetadata) return\n", ""],
  ["text: metadata collected up to the most a record may have", 'src/logs.ts', "    if (m.size > LOG.maxMetadata) return\n", "    if (m.size >= LOG.maxMetadata) return\n"],
  ["text: a metadata value joined without its limit", 'src/logs.ts', "else if (had.length <= LOG.maxValueBytes) m.set", "else m.set"],
  ["text: a metadata value's JSON written whole", 'src/logs.ts', "    const value = plainText(v, LOG.maxValueBytes)\n", "    const value = plainText(v)\n"],
  ["text: a log line's JSON written whole", 'src/logs.ts', "plainText(rec.body, LOG.maxLine)", "plainText(rec.body)"],
  ["text: a stream label's JSON written whole", 'src/logs.ts', "m.set(labelName(k), plainText(v, LOG.maxValueBytes))", "m.set(labelName(k), plainText(v))"],
  ["text: a value of a label string kept whole", 'src/logs.ts', "      if (v.length <= LOG.maxValueBytes) v += x.slice(0, LOG.maxValueBytes + 1 - v.length)\n", "      v += x\n"],
  ["text: a run of a label string's value kept whole", 'src/logs.ts', "v += x.slice(0, LOG.maxValueBytes + 1 - v.length)", "v += x"],
  ["text: an error carries a label's whole name", 'src/logs.ts', "JSON.stringify(name.length > 200 ? `${name.slice(0, 200)}...` : name)", "JSON.stringify(name)"],
  ["text: a routing value's JSON written whole", 'src/otel.ts', "plainText(v, LIMITS.maxValueBytes))", "plainText(v))"],
  ["text: an attribute's typed JSON written whole", 'src/otel.ts', "        const c = canonAny(v, LIMITS.maxValueBytes)\n", "        const c = canonAny(v)\n"],
  ["text: a listed attribute's typed JSON written whole", 'src/otel.ts', "longer(v.k === 's' ? v.v : canonAny(v, LIMITS.maxValueBytes), LIMITS.maxValueBytes)", "longer(v.k === 's' ? v.v : canonAny(v), LIMITS.maxValueBytes)"],
  ["text: a string of three bytes a character measured by its characters", 'src/otel.ts', "s.length > max || (3 * s.length > max && utf8(s).length > max)", "s.length > max"],
  ["text: a resource stops at half a batch", 'src/otlp.ts', "if (size > this.c.limits.maxBatchBytes) {", "if (size > this.c.limits.maxBatchBytes / 2) {"],
  ["text: a label without a value counted", 'src/otlp.ts', "if (values[k ?? names.length - 1] !== '' && ++used > this.c.limits.maxLabelsPerSeries) break", "if (++used > this.c.limits.maxLabelsPerSeries) break"],
  ["text: a metric's name kept for one of another unit", 'src/otlp.ts', "last.name !== name || last.unit !== unit || last.counter !== counter", "last.name !== name || last.counter !== counter"],
  ["text: a metric's name kept for one of another kind", 'src/otlp.ts', "last.name !== name || last.unit !== unit || last.counter !== counter", "last.name !== name || last.unit !== unit"],
  ["text: a metric's name kept for one of another name", 'src/otlp.ts', "last.name !== name || last.unit !== unit || last.counter !== counter", "last.unit !== unit || last.counter !== counter"],
  ["text: remembered keys without a most", 'src/otlp.ts', "      if (labelNames.size >= MAX_KEYS) labelNames.clear()\n", ""],
  ["text: bytes cut before the limit of a value", 'src/otlp.ts', "Math.min(e, r.pos + CONTRACT.maxLabelValueBytes)", "Math.min(e, r.pos + CONTRACT.maxLabelNameBytes)"],
  ["text: an event's attributes built up to the limit of one value", 'src/spans.ts', "checkedList(e.attrs, maxVar)", "checkedList(e.attrs, 65_536)"],
  ["text: a link's attributes built up to the limit of one value", 'src/spans.ts', "checkedList(l.attrs, maxVar)", "checkedList(l.attrs, 65_536)"],
  ["text: a scope's attributes built up to the limit of one value", 'src/spans.ts', "checkedList(scopeAttrs, SPAN.maxEntryBytes)", "checkedList(scopeAttrs, 65_536)"],
  ["text: UTF-8 checked by decoding", 'src/batch.ts', "!validUtf8(", "!((b: Uint8Array, s: number, e: number) => (new TextDecoder().decode(b.subarray(s, e)), validUtf8(b, s, e)))("],
  // the metadata of a resource and a scope, once for all their records (README, "Metadata of a resource and a scope, once"): -- test/levels.test.ts
  ["levels: a scope does not see its resource", 'src/logs.ts', "    return this.own.get(name) ?? this.under?.size(name)\n", "    return this.own.get(name)\n"],
  ["levels: a scope's value counted beside the one it replaces", 'src/logs.ts', "      else if (had === 0) bad--\n      else text -= had\n      const bytes", "      else if (had === 0) bad--\n      const bytes"],
  ["levels: a scope's value does not make up for the resource's", 'src/logs.ts', "      else if (had === 0) bad--\n      else text -= had\n      const bytes", "      else text -= had\n      const bytes"],
  ["levels: a value over the limit is not remembered", 'src/logs.ts', "      if (bytes === 0) bad++\n", ""],
  ["levels: a record under a value over the limit is stored", 'src/logs.ts', "  if (bad > 0) return LogReject.mdValue\n", ""],
  ["levels: a record's value does not make up for the one above", 'src/logs.ts', "    else if (had === 0) bad--\n    else text -= had\n    text += n.length", "    else text -= had\n    text += n.length"],
  ["levels: a record's value counted beside the one it replaces", 'src/logs.ts', "    else if (had === 0) bad--\n    else text -= had\n    text += n.length", "    else if (had === 0) bad--\n    text += n.length"],
  ["levels: a name given twice counted twice", 'src/logs.ts', "    if (had === undefined) count++\n    else if (had === 0) bad--\n    else text -= had\n    text", "    count++\n    if (had === 0) bad--\n    else if (had !== undefined) text -= had\n    text"],
  ["levels: one entry more than allowed", 'src/logs.ts', "  if (count > LOG.maxMetadata) return LogReject.mdTooMany\n", "  if (count > LOG.maxMetadata + 1) return LogReject.mdTooMany\n"],
  ["levels: one byte less than allowed", 'src/logs.ts', "    if (text > LOG.maxMetadataBytes) return LogReject.mdTooLarge\n", "    if (text >= LOG.maxMetadataBytes) return LogReject.mdTooLarge\n"],
  ["levels: values counted as characters", 'src/logs.ts', "  if (text + more > LOG.maxMetadataBytes) {", "  if (text > LOG.maxMetadataBytes) {"],
  ["levels: values that count as characters refused for what they could be", 'src/logs.ts', "    if (text > LOG.maxMetadataBytes) return LogReject.mdTooLarge\n", "    return LogReject.mdTooLarge\n"],
  ["levels: a replaced value is written too", 'src/logs.ts', "    if (base.names[i] === n) i++\n", ""],
  ["levels: a name in the wrong place", 'src/logs.ts', "      if (base.names[mid]! < n) lo = mid + 1\n", "      if (base.names[mid]! <= n) lo = mid + 1\n"],
  ["levels: an entry's place off by the ones before it", 'src/logs.ts', "      const by = h.n - start - base.at[i]!\n", "      const by = h.n - start\n"],
  ["levels: written again for every record", 'src/logs.ts', "    if (this.all === null) {\n", "    {\n"],
  ["levels: a scope without attributes writes the resource's again", 'src/logs.ts', "  if (m.size === 0) return under\n", ""],
  ["levels: a name that breaks the rule is kept", 'src/logs.ts', "    if (!isName(n)) return LogReject.mdName\n", ""],
  ["levels: a scope's attributes in the order they came", 'src/logs.ts', "own.sort((a, b) => cmpUtf8(a[0], b[0]))", "own"],
  ["levels: a data message without points names its metric", 'src/otlp.ts', "  if (points === 0) return\n", ""],
]
if (check) (await import('../../deploy/ci/mutants-check.cjs')).default(`${ROOT}edge`, mutants.map(([name, file, from, to]) => ({ name, edits: [[file, from, to]] })), { first: true })

// No module cache: it may serve the previous mutant's code (AGENTS.md, Shared machine).
const rest = process.argv.slice(2)
const files = rest.includes('--') ? rest.splice(rest.indexOf('--')).slice(1) : []
const SUITE = ['npx vitest run --maxWorkers=2 --no-fsModuleCache', ...files].join(' ')
/** The suite's output if it failed, or null. */
const failure = () => {
  try {
    execSync(SUITE, { stdio: 'pipe', env: { ...process.env, NO_COLOR: '1' } })
    return null
  } catch (e) {
    return String(e.stdout) + String(e.stderr)
  }
}

const only = rest[0]
const chosen = mutants.filter(([name]) => !only || name.includes(only))
if (chosen.length === 0) {
  console.error(`no mutant is chosen by ${JSON.stringify(process.argv.slice(2))}`)
  process.exit(2)
}
const out = failure()
if (out !== null) {
  console.error(`the unmutated tests fail (${SUITE}):\n${out.split('\n').filter((l) => /FAIL|×|[Ee]rror|not found/.test(l)).slice(0, 8).join('\n') || out.slice(0, 800)}`)
  process.exit(2)
}
let survived = 0
for (const [name, file, from, to] of chosen) {
  const original = readFileSync(file, 'utf8')
  if (!original.includes(from)) {
    console.log(`NOT APPLIED  ${name} (pattern not found in ${file})`)
    survived++
    continue
  }
  writeFileSync(file, original.replace(from, () => to))
  let out
  try {
    out = failure()
  } finally {
    writeFileSync(file, original)
  }
  const failed = [...(out ?? '').matchAll(/^\s+× (.+?)(?: \d+ms)?$/gm)].map((m) => m[1])
  // A run that died, or whose failed tests only ran out of time, says nothing about the mutant: run it again.
  const verdict = out === null ? 'SURVIVED ' : failed.length > (out.match(/^TestTimeoutError: /gm) ?? []).length ? 'KILLED   ' : 'NO RESULT'
  if (verdict !== 'KILLED   ') survived++
  const detail = failed.slice(0, 3).join(' | ') || (out?.match(/Error: .*/)?.[0] ?? '')
  console.log(`${verdict} ${name}${detail ? `  ← ${detail}` : ''}`)
}
console.log(survived === 0 ? 'all mutants killed' : `${survived} mutant(s) survived or not applied`)
process.exit(survived === 0 ? 0 : 1)
