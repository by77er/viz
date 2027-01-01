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
// need `contracts/`, `shard/src/` and `ledger/src/`, and for /openapi.json (docs/test/document.mjs)
// `docs/`, `e2e/lib/`, `control/openapi.json` and `ruler/openapi.json`.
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
  ["ack before the appends complete", "src/route.ts", "  const results = await atOnce(slots, (s, i) => appendSlot(env, map, tenant, s, share, bytesPerSecond, tokens[i]!, stored, refused))\n", "  void atOnce(slots, (s, i) => appendSlot(env, map, tenant, s, share, bytesPerSecond, tokens[i]!, stored, refused))\n  const results: SlotResult[] = [{ status: 'settled' }]\n"],
  ["fingerprint not derived from the batch (random)", "src/route.ts", "fingerprint: await sha256Hex(b.bytes), bytes:", "fingerprint: crypto.randomUUID(), bytes:"],
  ["fingerprint constant per request", "src/route.ts", "fingerprint: await sha256Hex(b.bytes), bytes:", "fingerprint: await sha256Hex(new Uint8Array(1)), bytes:"],
  ['wrong routing key (job only)', 'src/batch.ts',
    'this.routes.push(`job=${utf8.decode(buf.subarray(js, je))}\\u0000instance=${utf8.decode(buf.subarray(is, ie))}`)', 'this.routes.push(`job=${utf8.decode(buf.subarray(js, je))}`)'],
  ['routing by series instead of sender', 'src/route.ts',
    'slotOfSeries[i] = slotOfRoute[c.routeOf[i]!]!', 'slotOfSeries[i] = slotFor(map, tenant, c.routes[c.routeOf[i]!]! + i)'],
  ['accept expired timestamps', 'src/batch.ts', 'if (!(ts >= this.minTs)) return', 'if (Number.isNaN(ts)) return'],
  ['accept timestamps far in the future', 'src/batch.ts', 'if (!(ts <= this.maxTs)) return', 'if (Number.isNaN(ts)) return'],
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
    '        h3 = h3 * 435 + (h1 << 8)\n        h2 = h2 * 435 + (h0 << 8)\n        h0 *= 435\n        h1 =', '        if (half === 1) break\n        h3 = h3 * 435 + (h1 << 8)\n        h2 = h2 * 435 + (h0 << 8)\n        h0 *= 435\n        h1 ='],
  ['series id: carry between halves dropped', 'src/batch.ts', '          h2 += h1 >>> 16\n', ''],
  ["exponential histograms silently dropped (OTLP)", "src/otlp.ts", "if (kind === 'exponential histogram') reason = REFUSED.exponential", "if (kind === 'exponential histogram') return false"],
  ['delta sums and histograms stored as if cumulative', 'src/otlp.ts', "(kind === 'sum' || kind === 'histogram') && temporality !== CUMULATIVE", "(kind === 'sum' || kind === 'histogram') && temporality === 0"],
  ['Remote Write 204 despite rejected samples', 'src/index.ts', 'if (c.rejectedTotal > 0) {', 'if (false) {'],
  ['NaN payload lost (value through a JS number)', 'src/batch.ts',
    'for (let i = 0; i < 8; i++) v[p + i] = src[off + i]!',
    'this.valView.setFloat64(p, Number.isNaN(new DataView(src.buffer, src.byteOffset).getFloat64(off, true)) ? NaN : new DataView(src.buffer, src.byteOffset).getFloat64(off, true), true)'],
  ['batches not split under the DO value limit', 'src/batch.ts', 'if (point > from && batchBytes(table, to - from + 1) > maxBatchBytes) {', 'if (false) {'],
  ['decompressed size limit not enforced (snappy)', 'src/snappy.ts', 'if (len > maxLen) throw', 'if (false) throw'],
  ['snappy copy bounds not checked', 'src/snappy.ts', 'if (offset === 0 || offset > op || op + l > len) throw', 'if (false) throw'],
  // contracts v2
  ["labels sorted in JavaScript string order instead of UTF-8 bytes", "src/batch.ts", "const c = same < most ? buf[prev + same]! - buf[at + same]! : prevLen - nameLen", "const sa = utf8.decode(buf.subarray(prev, prev + prevLen)), sb = utf8.decode(buf.subarray(at, at + nameLen))\n        const c = sa < sb ? -1 : sa > sb ? 1 : 0"],
  ['timestamps before 1970 accepted', 'src/batch.ts', 'Math.max(now - limits.acceptBackMs, CONTRACT.minTimestampMs)', 'Math.max(now - limits.acceptBackMs, Number.MIN_SAFE_INTEGER)'],
  ['timestamps after year 9999 accepted', 'src/batch.ts', 'Math.min(now + limits.acceptAheadMs, CONTRACT.maxTimestampMs)', 'Math.min(now + limits.acceptAheadMs, Number.MAX_SAFE_INTEGER)'],
  ['INGEST_LIMITS may loosen the contract label limits', 'src/limits.ts', 'out.maxLabelsPerSeries = Math.min(out.maxLabelsPerSeries, CONTRACT.maxLabelsPerSeries)', ''],
  ['INGEST_LIMITS may raise the batch cap', 'src/limits.ts', 'out.maxBatchBytes = Math.min(out.maxBatchBytes, CONTRACT.maxBatchBytes)', ''],
  ['label set larger than a batch not rejected', 'src/batch.ts', 'if (batchBytes(bytes, 1) > L.maxBatchBytes) return -Reject.SeriesTooLarge', ''],
  ['OTLP point attribute job/instance not renamed', 'src/otlp.ts', "return name === 'job' ? 'exported_job' : name === 'instance' ? 'exported_instance' : name", 'return name'],
  ['too_large from a shard treated as success', 'src/route.ts', "const tooLarge = results.filter((r) => r.status === 'too_large')", 'const tooLarge = [] as typeof results'],
  ["no re-split after too_large", "src/route.ts", "    ;({ results, batches, plan, refused } = await attempt(env, map, tenant, c, make, cap, limit, rate, stored))\n", ""],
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
  ["an overload refusal is not remembered", "src/route.ts", "        if (r.status === 'backpressure' && r.scope === 'overload') noteOverload(map, s.slot, r.retryAfterMs)\n", ""],
  ["a shard status edge does not know counts as stored", "src/route.ts", "        if (!KNOWN.has(r.status)) return await stop({ status: 'error' })\n", "        if (!KNOWN.has(r.status)) break\n"],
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
  ['otel: resource and scope attributes dropped from log metadata', 'src/logs.ts', "  const meta = over ? LogReject.resourceValues : levelOver(res.meta, attrs)\n", "  const meta = over ? LogReject.resourceValues : NOTHING\n"],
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
  ["D61: a stream being registered noted as an overloaded shard", "src/route.ts", "if (r.status === 'backpressure' && r.scope === 'overload') noteOverload(map, s.slot", "if (r.status === 'backpressure' && ['overload', 'registering'].includes(r.scope)) noteOverload(map, s.slot"],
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
  ["atomic (D77): E2 a refusal at reserve still appends", "src/route.ts", "      return { results: refusals as SlotResult[], batches, plan, refused }\n", ""],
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
  ["review (D77): R4 a duplicate counts as stored", "src/route.ts", "if (!r.duplicate) stored.any = true", "stored.any = true"],
  ['review (D77): R5 series rounds exhausted: says that nothing was stored after a stored part', 'src/route.ts', "stored.any ? '' : '; nothing was stored'", "false ? '' : '; nothing was stored'"],
  ['review (D77): R5 series rounds exhausted: does not say that nothing was stored', 'src/route.ts', "stored.any ? '' : '; nothing was stored'", "true ? '' : '; nothing was stored'"],
  ['review (D77): R6 an accepted body is not forgotten', 'src/early.ts', "} else if (key !== null && outcome.status === 'ok') {\n    forget(key)", '} else if (false) {\n    forget(key)'],
  ['review (D77): R7 every body hashed, no suspect gate', 'src/early.ts', '  if (t === undefined) return null\n  if (t <= Date.now()) {', '  if (false) {'],
  ['review (D77): R8 the probe\'s overload answer ignored', 'src/early.ts', "  if (overload > 0) return { status: 'overloaded'", "  if (false) return { status: 'overloaded'"],
  ['review (D77): R9 an early refusal\'s Retry-After fixed at 1 s', 'src/early.ts', "if (now < e.until) return { status: 'backpressure', retryAfterMs: e.until - now,", "if (now < e.until) return { status: 'backpressure', retryAfterMs: 1000,"],
  ["review (D77): F1 a slot that stopped early does not release its grant (M-2)", "src/route.ts", "    if (token !== null && stub !== null) {", "    if (false) {"],
  ['review (D77): F2 the refused-body cache not bounded by bytes (m-5)', 'src/early.ts', 'bodyBytes + cost > MAX_BODY_BYTES)', 'false)'],
  ['review (D77): F3 a plan over a sixteenth of the bound is remembered (m-5)', 'src/early.ts', 'if (cost > MAX_BODY_BYTES / 16) return', 'if (false) return'],
  // histograms and summaries (D108; contracts/BATCH.md "Points of several series"): the values and labels …
  ['points (D108): H1 bucket counts not cumulative', 'src/distribution.ts', '        lo += this.lo[i]!\n        hi += this.hi[i]!', '        lo = this.lo[i]!\n        hi = this.hi[i]!'],
  ['points (D108): H2 no carry between the halves of a cumulative count', 'src/distribution.ts', '          lo -= 4294967296\n          hi++', '          lo -= 4294967296'],
  ['points (D108): H3 counts rounded to doubles before they are added', 'src/distribution.ts', '      let lo = 0\n      let hi = 0\n      for (let i = 0; i < n; i++) {', '      let lo = 0\n      let hi = 0\n      for (let i = 0, t = 0; i < n; i++) {\n        t += this.hi[i]! * 4294967296 + this.lo[i]!\n        this.view.setFloat64(8 * i, t, true)\n        continue'],
  ['points (D108): H4 +Inf is the sum of the buckets, not the count', 'src/distribution.ts', '      this.setCount(n)\n', '      this.view.setFloat64(8 * n, hi * 4294967296 + lo + this.hi[n]! * 4294967296 + this.lo[n]!, true)\n'],
  ['points (D108): H5 a sum of 0 stored for a histogram without one', 'src/distribution.ts', 'this.summed = histogram ? this.hasSum || stale : true', 'this.summed = true'],
  ['points (D108): H6 a summary without a sum gets no _sum', 'src/distribution.ts', 'this.summed = histogram ? this.hasSum || stale : true', 'this.summed = this.hasSum || stale'],
  ['points (D108): H7 a last bound of +Inf stored as a second +Inf bucket', 'src/distribution.ts', 'const n = histogram && this.nAt > 0 && this.at[this.nAt - 1] === Infinity ? this.nAt - 1 : this.nAt', 'const n = this.nAt'],
  ['points (D108): H8 le as JavaScript writes the number', 'src/distribution.ts', '    s = format(v)\n', '    s = String(v)\n'],
  ['points (D108): H9 le has no exponent below 1e21', 'src/distribution.ts', 'size >= 1e6)', 'size >= 1e21)'],
  ['points (D108): H9b le has an exponent of one digit', 'src/distribution.ts', "e.slice(1).padStart(2, '0')", 'e.slice(1)'],
  ['points (D108): H10 the sum of the point before is kept', 'src/distribution.ts', 'this.hasSum = this.over = false', 'this.over = false'],
  ['points (D108): H11 a quantile without a value gets the one of the point before', 'src/distribution.ts', 'this.quantileValues[8 * i + k] = src === null ? 0 : src[off + k]!', 'if (src !== null) this.quantileValues[8 * i + k] = src[off + k]!'],
  ['points (D108): H12 unpacked bucket counts not read', 'src/otlp.ts', '      case 0x31: // one of bucket_counts\n        r.fixed64()\n        d.bucket(r.lo, r.hi)', '      case 0x31: // one of bucket_counts\n        r.fixed64()'],
  ['points (D108): H13 64-bit counts of JSON read as doubles', 'src/otlp.ts', '    if (v.length > 15) {', '    if (false) {'],
  ['points (D108): H14 the unit 1 written as _ratio on a histogram', 'src/otlp.ts', "kind === 'gauge' || (kind === 'sum' && !monotonic))", "!(kind === 'sum' && monotonic))"],
  ['points (D108): H15 a sender\'s own le on the bucket series as well', 'src/otlp.ts', 'if (own >= 0) offs[4 * own + 3] = i < labelled ? offs[4 * own + 2]! : ownEnd', ''],
  ['points (D108): H16 a sender\'s own le lost from the sum and the count', 'src/otlp.ts', 'if (own >= 0) offs[4 * own + 3] = i < labelled ? offs[4 * own + 2]! : ownEnd', 'if (own >= 0) offs[4 * own + 3] = offs[4 * own + 2]!'],
  ['points (D108): H17 a resource\'s own le lost after a refused point', 'src/otlp.ts', '    if (own >= 0) offs[4 * own + 3] = ownEnd\n    return refused', '    if (own >= 0 && refused === 0) offs[4 * own + 3] = ownEnd\n    return refused'],
  // … staleness …
  ['points (D108): S1 a stale point leaves its _sum alone', 'src/distribution.ts', 'this.summed = histogram ? this.hasSum || stale : true', 'this.summed = histogram ? this.hasSum : true'],
  ['points (D108): S2 a stale point needs its counts', 'src/distribution.ts', 'if (!stale && nCounts !== nAt + 1', 'if (nCounts !== nAt + 1'],
  ['points (D108): S3 NO_RECORDED_VALUE ignored on a histogram or summary', 'src/distribution.ts', '    if (stale) {\n', '    if (false) {\n'],
  // … what is refused …
  ['points (D108): R1 bounds out of order accepted', 'src/distribution.ts', 'at[i]! > at[i - 1]!)) return REFUSED.bounds', 'at[i]! === at[i]!)) return REFUSED.bounds'],
  ['points (D108): R2 a bound given twice accepted', 'src/distribution.ts', 'at[i]! > at[i - 1]!)) return REFUSED.bounds', 'at[i]! >= at[i - 1]!)) return REFUSED.bounds'],
  ['points (D108): R3 a first bound of NaN accepted', 'src/distribution.ts', 'i === 0 ? at[0]! === at[0]! :', 'i === 0 ? true :'],
  ['points (D108): R4 counts that do not match the bounds accepted', 'src/distribution.ts', 'if (!stale && nCounts !== nAt + 1 && (nCounts !== 0 || nAt !== 0)) return REFUSED.counts', ''],
  ['points (D108): R5 bounds without any counts accepted', 'src/distribution.ts', '(nCounts !== 0 || nAt !== 0)', '(nCounts !== 0)'],
  ['points (D108): R6 one quantile twice accepted', 'src/distribution.ts', 'if (a === b || (a !== a && b !== b)) return REFUSED.quantiles', ''],
  ['points (D108): R7 a histogram outside the accept window stored', 'src/otlp.ts', '    if (outside !== 0) return this.c.reject(outside, 1)\n    let reason', '    let reason'],
  ["points (D108): R8 the first metric refused for a reason not named", "src/otlp.ts", "  rejectPoint(reason: Refusal): void {\n    this.c.reject(reason, 1, this.is.name)", "  rejectPoint(reason: Refusal): void {\n    this.c.reject(reason, 1)"],
  ['points (D108): R9 more buckets held than a batch can have', 'src/distribution.ts', '    if (this.nCounts > this.most) this.over = true\n', ''],
  // … and whole or not at all.
  ['points (D108): W1 no check for room: a histogram over the limits is a 413', 'src/otlp.ts', '      refused = c.room(rows, this.partBytes)\n', ''],
  ['points (D108): W2 a sender\'s own le not in the room asked for', 'src/otlp.ts', ': ownBytes)', ': 0)'],
  ['points (D108): W3 a point of more than one batch accepted', 'src/batch.ts', '    if (batchBytes(bytes, n) > L.maxBatchBytes) return Reject.PointTooLarge\n', ''],
  ['points (D108): W4 histograms decoded before gauges', 'src/otlp.ts', '  for (const fields of [SINGLE, SEVERAL]) {', '  m.several = true\n  for (const fields of [SEVERAL, SINGLE]) {'],
  ['points (D108): W5 the rows of a point not marked as one', 'src/batch.ts', 'this.push(series[i]!, ts, i === 0 ? 0 : 1)', 'this.push(series[i]!, ts, 0)'],
  ["points (D108): W6 at the series limit only the refused series' rows left out", "src/batch.ts", "      for (let from = 0, to = 0; from < rows.length; from = to) {\n        let whole = true\n        do {\n          if (out(rows[to]!)) whole = false\n          to++\n        } while (to < rows.length && c.rowPart[rows[to]!] === 1)", "      for (let from = 0, to = 0; from < rows.length; from = to) {\n        const whole = !out(rows[to++]!)"],
  ['points (D108): W7 partial_success counts samples, not points, at the series limit', 'src/index.ts', 'c.rejectedTotal + (l?.points ?? 0)', 'c.rejectedTotal + (l?.rows ?? 0)'],
  ["points (D108): W8 a batch is sent once at the series limit", "src/route.ts", "const MAX_SENDS = 5", "const MAX_SENDS = 1"],
  ["points (D108): W9 a batch sent again until it is given up", "src/route.ts", "const MAX_SENDS = 5", "const MAX_SENDS = 50"],
  ["points (D108): W10 the limit is not lowered when others take the room", "src/route.ts", "        if (sends >= 2) limit = Math.min(seriesLimit, r.current)\n", ""],
  ["points (D108): W11 a batch refused for the series limit is dropped whole", "src/route.ts", "        left = rest.batch\n        if (left", "        left = null as PlannedBatch | null\n        if (left"],
  ["points (D108): W12 only the last refusal is reported", "src/route.ts", "        refused.points += rest.points\n", "        refused.points = rest.points\n"],
  ["points (D108): W13 what the attempt before a newer map was refused is reported", "src/route.ts", "    map = fresh\n    ;({ results, batches, plan, refused } = await attempt(", "    map = fresh\n    ;({ results, batches, plan } = await attempt("],
  ["points (D108): W14 the count of the last shard reported, not of the fullest", "src/route.ts", "refused.current = Math.max(refused.current, r.current)", "refused.current = r.current"],
  // … and the scope they were recorded under
  ["points (D108): C1 the scope not on the series of a histogram (protobuf)", "src/otlp.ts", "  m.scope(scope, labelled, labelled && meter.over ?", "  m.scope(scope, false, labelled && meter.over ?"],
  ['points (D108): C2 the scope on gauges and sums as well', 'src/otlp.ts', '    if (labelled) {\n', '    if (true) {\n'],
  ["points (D108): C3 a gauge or sum of two metrics in one series: the sender is not told", "src/otlp.ts", "    if (this.ofAnotherMetric(series)) this.c.note(NOTED, this.is.name)\n    else this.take(series)", "    this.take(series)"],
  ["points (D108): C4 a histogram of another metric written over the first", "src/otlp.ts", "if (this.ofAnotherMetric(this.partSeries[i]!)) reason = REFUSED.twice", ";"],
  ['points (D108): C5 only a histogram\'s first series looked up', 'src/otlp.ts', 'for (let i = 0; i < d.rows && reason === 0; i++)', 'for (let i = 0; i < 1 && reason === 0; i++)'],
  ['points (D108): C6 only a histogram\'s first series taken', 'src/otlp.ts', '    for (let i = 0; i < d.rows; i++) this.take(this.partSeries[i]!)\n', '    this.take(this.partSeries[0]!)\n'],
  ["points (D108): C7 a series goes to each metric that is noted", "src/otlp.ts", "this.c.note(NOTED, this.is.name)\n    else this.take(series)", "this.c.note(NOTED, this.is.name)\n    this.take(series)"],
  ['points (D108): C8 a scope known by its name alone', 'src/otlp.ts', 'hashes([name, version, schemaUrl])', 'hashes([name])'],
  ['points (D108): C9 a scope\'s attributes do not make it another', 'src/otlp.ts', '    a += x\n    b += y\n', '    void (x + y)\n'],
  ['points (D108): C10 the order of its attributes makes a scope another', 'src/otlp.ts', '    a += x\n    b += y\n', '    a = Math.imul(a, 31) + x\n    b = Math.imul(b, 31) + y\n'],
  ['points (D108): C11 the fields of a scope run together', 'src/otlp.ts', '    add(0x10000) // the end of a string: no character\n', ''],
  ['points (D108): C12 an attribute called name in the place of the scope\'s name', 'src/otlp.ts', "m.set('otel_scope_name', scope.name).set(", "m.set('otel_scope_name', m.get('otel_scope_name') ?? scope.name).set("],
  ['points (D108): C13 the same, only of a scope without a name', 'src/otlp.ts', "m.set('otel_scope_name', scope.name).set(", "m.set('otel_scope_name', scope.name || (m.get('otel_scope_name') ?? '')).set("],
  ['points (D108): C14 a field the scope does not have hides the resource\'s label', 'src/otlp.ts', "        if (v === '') continue\n", ''],
  ['points (D108): C15 the resource\'s label wins over the scope\'s', 'src/otlp.ts', 'if (slot !== undefined) this.replace(slot, name, v, this.scopeReplaced)', 'if (slot !== undefined) continue'],
  ['points (D108): C16 the resource\'s label stays replaced under the next scope', 'src/otlp.ts', '    this.restore(this.scopeReplaced)\n', '    this.scopeReplaced.length = 0\n'],
  ['points (D108): C17 the labels of the last scope looked for under the next', 'src/otlp.ts', '    for (const name of this.scopeNames) this.sharedSlot.delete(name)\n', ''],
  ["points (D108): C19 a scope with too many attributes accepted", "src/otlp.ts", "labelled && meter.over ? Reject.SeriesTooLarge : refusal", "refusal"],
  ['points (D108): C20 a scope counted without its resource (protobuf)', 'src/otlp.ts', 'scopeMetrics(r, m, view, meter.reset(used), fields)', 'scopeMetrics(r, m, view, meter.reset(), fields)'],
  ["points (D108): C21 a scope counted without its resource (JSON)", "src/otlp.ts", "jsonScope(sm, scope, meter.reset(used))", "jsonScope(sm, scope, meter.reset())"],
  ['points (D108): C22 the scope\'s fields read only where they stand before the metrics', 'src/otlp.ts', '      metrics++\n      r.pos = r.len()\n', '      metrics++\n      r.pos = end\n'],
  // … its strings, its joined attributes, and what one request may take (contracts/BATCH.md, "Decode limits")
  ["points (D108): N1 the marks of a point's rows lost when the arrays grow", "src/batch.ts", "      g.set(this.rowPart)\n", ""],
  ["points (D108): N2 the metrics of the first series forgotten when the array grows", "src/otlp.ts", "      grown.set(this.metricOf)\n", ""],
  ["points (D108): N19 the stale flag seen only when it is the only one", "src/distribution.ts", "(this.flags & FLAG_NO_RECORDED_VALUE) !== 0", "this.flags === 1"],
  ["points (D108): N21 counts past 2^64 do not wrap", "src/distribution.ts", "(hi >>> 0) * 4294967296 + lo", "hi * 4294967296 + lo"],
  ["points (D108): U4 a JSON field of the wrong type is not reported", "src/otlp.ts", "    if (fault !== 0) m.rejectPoint(fault)\n", ""],
  ["points (D108): U5 a JSON scope that cannot be read refuses the request", "src/otlp.ts", "    if (e instanceof HttpError && e.status === 400) return e.message\n", ""],
  ["points (D108): U6 the flags of a JSON point that are not a number ignored", "src/otlp.ts", "  if (p.flags !== undefined && p.flags !== null) d.flags = jsonUint64(p.flags, 'flags').lo\n", "  if (typeof p.flags === 'number') d.flags = p.flags\n"],
  ["points (D108): J1 attributes of a histogram joined as they arrive", "src/otlp.ts", "this.partsOf(this.layout(attrs.sort(byKey)))", "this.partsOf(this.layout(attrs))"],
  ["points (D108): J2 attributes of a scope joined as they arrive", "src/otlp.ts", "of scope.attrs.sort(byKey))", "of scope.attrs)"],
  ["points (D108): J3 attributes of a gauge's resource joined in the order of their names", "src/otlp.ts", "    if (labelled) attrs.sort(byKey)\n", "    attrs.sort(byKey)\n"],
  ["points (D108): G1 a point's labels taken from a buffer they are no longer in", "src/otlp.ts", "    const n = this.layout(attrs) // before the two are looked at: it may put larger ones in their place\n    const node", "    const old = this.buf\n    const n = this.layout(attrs)\n    this.buf = old\n    const node"],
  ["cost (D108): K1 all batches of a request in memory", "src/route.ts", "if (batches <= AT_ONCE || (", "if (true || ("],
  ["cost (D108): K2 every shard at once", "src/route.ts", "Array.from({ length: Math.min(AT_ONCE, items.length) }, lane)", "Array.from({ length: items.length }, lane)"],
  ["cost (D108): K3 a batch stays in memory after it is sent", "src/route.ts", "        discard(batch)\n", ""],
  ["cost (D108): K4 a batch made for its fingerprint stays in memory", "src/route.ts", "      else discard(b)\n", ""],
  ["cost (D108): K5 the batches of a small request made twice", "src/route.ts", "if (batches <= AT_ONCE || (", "if (("],
  ["cost (D108): K6 the bytes of a request's batches not limited", "src/batch.ts", "  if (total > limits.maxAppendBytes) throw", "  if (false) throw"],
  ["cost (D108): K7 those of spans not counted", "src/spans.ts", "        checkAppendBytes((total += size), this.limits)\n", "        void (total += size)\n"],
  ["cost (D108): K8 those of logs not counted", "src/logs.ts", "        checkAppendBytes((total += size), this.limits)\n", "        void (total += size)\n"],
  ["cost (D108): K9 the points of a series where they arrived", "src/batch.ts", "  if (sorted) return null\n", "  if (sorted || !sorted) return null\n"],
  ["cost (D108): K10 the labels of a point outside the accept window read", "src/otlp.ts", "    if (outside !== 0) return this.c.reject(outside, 1)\n    const series", "    const series"],
  ["cost (D108): K11 the labels of the point before read again", "src/otlp.ts", "if (last !== null && last.length", "if (false && last !== null && last.length"],
  ["cost (D108): K12 a point with another attribute value taken for the one before", "src/otlp.ts", " && sameValue(v, attrs[i]![1])))", "))"],
  ["cost (D108): K13 a point of another metric taken for the one before", "src/otlp.ts", "    this.last = null\n    const several", "    const several"],
  ["cost (D108): K14 label bytes of gauges not limited", "src/otlp.ts", "    if (this.spent) throw", "    if (false) throw"],
  ["cost (D108): K15 label bytes of histograms not limited between points", "src/otlp.ts", "    if (reason === 0 && this.spent) reason = Reject.RequestFull\n", ""],
  ["cost (D108): K16 label bytes of a histogram not limited between its series", "src/otlp.ts", "this.spent ? -Reject.RequestFull : c.addSeries", "c.addSeries"],
  ["cost (D108): K17 labels without a value not counted", "src/batch.ts", "      this.labelBytes++\n", ""],
  ["cost (D108): K18 what is compared in vain not limited", "src/batch.ts", "      if (this.compared > MAX_COMPARED) throw", "      if (false) throw"],
  ["cost (D108): K19 the same places in the series table for every request", "src/batch.ts", "crypto.getRandomValues(new Int32Array(2))", "new Int32Array(2)"],
  ["cost (D108): K20 the series table grows by an entry at the limit", "src/batch.ts", "L.maxDecodedBytes + L.maxBatchBytes), need)", "L.maxDecodedBytes), need)"],
  ["cost (D108): K21 the room of the series table not given back", "src/batch.ts", "    if (this.arena.length - this.arenaLen > 2 << 20)", "    if (false)"],
  ["cost (D108): K22 a metric's name not counted", "src/otlp.ts", "    this.c.labelBytes += this.metricEnd - this.sharedEnd\n", ""],
  ["cost (D108): K23 a metric's name written for each of its data messages", "src/otlp.ts", "    if (this.laid === is) return\n", ""],
  ["cost (D108): K24 a metric named before a point of it is stored", "src/otlp.ts", "    this.is = is\n", "    this.is = is\n    this.layName()\n"],
  ["cost (D108): K25 the name of a metric left where the last scope had it", "src/otlp.ts", "if (this.named.scope !== this.scopeIs || this.named", "if (this.named"],
  ["cost (D108): K26 the comparisons that put labels in order not counted", "src/batch.ts", "        this.labelBytes += same + 1\n", ""],
  // the series of a point is found again by its own attributes (src/seen.ts): -- test/request-cost.test.ts test/histograms-model.test.ts
  ["seen (D108): F1 the bytes of a part not compared", "src/seen.ts", "      if (same === n) return was\n", "      return was\n"],
  ["seen (D108): F2 what a part stands under not compared", "src/seen.ts", "this.nodes[4 * was] === parent && ", ""],
  ["seen (D108): F3 the length of a part not compared", "src/seen.ts", " && this.nodes[4 * was + 2] === n", ""],
  ["seen (D108): F4 no limit on what is remembered", "src/seen.ts", "> MAX_SEEN_BYTES) return -1", "> Infinity) return -1"],
  ["seen (D108): F5 a part under one that has no room taken for one under the root", "src/seen.ts", "    if (parent < 0) return -1\n", "    if (parent < 0) parent = 0\n"],
  ["seen (D108): F6 a node counts for nothing", "src/seen.ts", "const NODE = 64", "const NODE = 0"],
  ["seen (D108): F7 the bytes lost when their array grows", "src/seen.ts", "      grown.set(this.bytes)\n", ""],
  ["seen (D108): F8 the nodes lost when their array grows", "src/seen.ts", "      grown.set(this.nodes)\n", ""],
  ["seen (D108): F9 no mark between a name and its value", "src/otlp.ts", "    this.offs[o + 1] = this.p\n    this.buf[this.p++] = END\n", "    this.offs[o + 1] = this.p\n"],
  ["seen (D108): F10 a label in the place of another without its name", "src/otlp.ts", "    this.write(name)\n    this.buf[this.p++] = END\n", ""],
  ["seen (D108): F11 a histogram without its bounds", "src/otlp.ts", "        this.write(texts[i]!)\n        this.buf[this.p++] = END\n", ""],
  ["seen (D108): F12 a histogram without whether it has a sum", "src/otlp.ts", "      this.write(summed ? 's' : '')\n", ""],
  ["seen (D108): F13 the resource before", "src/otlp.ts", "    this.resourceNode = 0\n", ""],
  ["seen (D108): F14 the scope before", "src/otlp.ts", "    this.sharedNode = 0\n", ""],
  ["seen (D108): F15 the metric before", "src/otlp.ts", "    this.metricNode = 0\n", ""],
  ["seen (D108): F16 a point that is refused read each time", "src/otlp.ts", "if (known === 0) this.seen.set", "if (known === 0 && this.lastSeries >= 0) this.seen.set"],
  ["seen (D108): F17 points looked for from the first", "src/otlp.ts", "return this.c.labelBytes >= this.c.seenFrom", "return true"],
  ["seen (D108): F18 points never looked for", "src/otlp.ts", "return this.c.labelBytes >= this.c.seenFrom", "return false"],
  ["seen (D108): F19 a histogram that is found takes no room", "src/otlp.ts", "      return this.c.room(rows, this.partsSeen[at - 1]!)\n", "      return 0\n"],
  ["seen (D108): F20 the size of a histogram that is found forgotten", "src/otlp.ts", "this.partsSeen.push(this.partBytes)", "this.partsSeen.push(0)"],
  ["seen (D108): F21 the series of a histogram that is found one off", "src/otlp.ts", "this.partsSeen[at + i]!", "this.partsSeen[at + i - 1]!"],
  ["seen (D108): L1 the start of a like series not hashed", "src/batch.ts", "      ;({ k, h0, h1, h2, h3, jobS", "      ;({ k, jobS"],
  ["seen (D108): L2 a like series without its place", "src/batch.ts", "h3, jobS, jobE, instS, instE } = resume", "h3 } = resume"],
  ["seen (D108): L3 a like series that the request had not counted whole", "src/batch.ts", "        if (like) this.labelBytes += resume.length\n", ""],
  ["seen (D108): L4 the labels behind the value of a like series not counted", "src/batch.ts", "      this.labelBytes += bytes - 12 - resume.length\n", ""],
  ["seen (D108): L5 the start of a like series a byte too long", "src/batch.ts", "resume.length = p - start - 12\n", "resume.length = p - start - 11\n"],
  ["seen (D108): L6 a like series as long as the one before", "src/batch.ts", "resume.bytes = bytes - value\n", "resume.bytes = bytes\n"],
  ["seen (D108): L7 the sum taken for a like series", "src/otlp.ts", "i > 0 && i < labelled)", "i > 0)"],
  ["seen (D108): L8 no series like the one before", "src/otlp.ts", "n + 1, i > 0 && i < labelled)", "n + 1)"],
  ["seen (D108): R2 a histogram that is refused remembered like one that is stored", "src/otlp.ts", "    if (refused === 0 && node > 0) {\n", "    if (node > 0) {\n"],
  ["seen (D108): R7 what stands before `le` lost when the table grows after the first bucket", "src/batch.ts", "      this.arena = moved(this.arena, Math", "      this.arena = moved(moved(this.arena, this.arenaLen), Math"],
  ["seen (D108): R8 another reason for a refused point that is found", "src/otlp.ts", "this.lastSeries < 0 ? this.lastSeries :", "this.lastSeries < 0 ? -Reject.SeriesTooLarge :"],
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
  ['deep (D116): off by one, 16 deep is refused (metrics, JSON)', 'src/otlp.ts', '  if (depth > MAX_DEPTH) {\n    meter.exceed()\n    return undefined', '  if (depth >= MAX_DEPTH) {\n    meter.exceed()\n    return undefined'],
  ['utf8 (D116): a byte that is not UTF-8 refuses the request (metrics)', 'src/pb.ts', 'const utf8 = new TextDecoder()', "const utf8 = new TextDecoder('utf-8', { fatal: true })"],
  ['utf8 (D116): a byte that is not UTF-8 refuses the request (traces and logs)', 'src/otel.ts', 'const lossy = new TextDecoder()', "const lossy = new TextDecoder('utf-8', { fatal: true })"],
  // Loki push: what is mended, what is refused, and that nothing is acknowledged and dropped (D116)
  ['push (D116): a metadata name that breaks the rule is stored as it came', 'src/logs.ts', 'NAME.test(name) ? name : labelName(name)', 'name'],
  ['push (D116): an empty metadata name is stored', 'src/logs.ts', "  for (const [n, v] of own) {\n    if (!isName(n)) return LogReject.mdName", "  for (const [n, v] of own) {\n    if (n !== '' && !isName(n)) return LogReject.mdName"],
  ['push (D116): the last of the metadata values that meet under a name is kept, not all', 'src/logs.ts', '`${had};${value}`', 'value'],
  ['push (D116): values that are joined are not measured together', 'src/logs.ts', "  else if (had.length <= LOG.maxValueBytes) m.set(name, `${had};${value}`)", "  else if (had.length + value.length < LOG.maxValueBytes) m.set(name, `${had};${value}`)"],
  ['push (D116): an entry keeps the metadata of the one before it (JSON)', 'src/logs.ts', "      md.clear()\n      if (mdRaw", "      if (mdRaw"],
  ['push (D116): an entry keeps the metadata of the one before it (protobuf)', 'src/logs.ts', "      let line = ''\n      md.clear()\n", "      let line = ''\n"],
  ['push (D116): JSON without streams is acknowledged', 'src/logs.ts', '  if ((streams as unknown[]).length === 0) noStreams()\n', ''],
  ['push (D116): protobuf without streams is acknowledged', 'src/logs.ts', '  if (streams === 0) noStreams()\n', ''],
  ['push (D116): a stream without values is passed over in silence', 'src/logs.ts', '      c.reject(LogReject.noValues)\n', ''],
  ['push (D116): a stream without values refuses the push', 'src/logs.ts', '      c.reject(LogReject.noValues)\n      continue', "      malformed('a stream has no values')"],
  ['push (D116): a stream whose values are null is acknowledged', 'src/logs.ts', 'if (s.values === undefined || s.values === null) {', 'if (s.values === null) s.values = []\n    if (s.values === undefined) {'],
  ['push (D116): the 129th metadata name is left out and nobody told', 'src/logs.ts', "value !== '' && m.size <= LOG.maxMetadata", "value !== '' && m.size < LOG.maxMetadata"],
  // what an OTLP record has beside its attributes (D116)
  ['beside (D116): the scope name is dropped', 'src/logs.ts', "    ['scope_name', scope.name],\n", ''],
  ['beside (D116): the scope version is dropped', 'src/logs.ts', "    ['scope_version', scope.version],\n", ''],
  ['beside (D116): the event name is dropped', 'src/logs.ts', "    ['event_name', eventName],\n", ''],
  ["beside (D116): the record's dropped count is dropped", 'src/logs.ts', "    ['dropped_attributes_count', count(dropped)],\n", ''],
  ["beside (D116): the scope's dropped count is dropped", 'src/logs.ts', "    ['scope_dropped_attributes_count', count(scope.dropped)],\n", ''],
  ['beside (D116): an event name is read from protobuf only', 'src/logs.ts', '        rec.eventName = besideText(x.eventName)\n', ''],
  ['beside (D116): an event name is read from JSON only', 'src/logs.ts', '        x.eventName = pbString(r)\n        break', '        r.skip(2)\n        break'],
  ['beside (D116): a record keeps the event name of the one before it', 'src/logs.ts', "  x.severityText = x.eventName = ''", "  x.severityText = ''"],
  ['beside (D116): a record keeps the dropped count of the one before it', 'src/logs.ts', '  x.severity = x.flags = x.dropped = 0', '  x.severity = x.flags = 0'],
  ['beside (D116): a JSON count of the wrong type refuses the request', 'src/logs.ts', "besideCount(x.droppedAttributesCount)", "jsonU32(x.droppedAttributesCount, 'droppedAttributesCount')"],
  ['beside (D116): the scope wins over an attribute of its name', 'src/logs.ts', ".filter(([n]) => attrs.size(n) === undefined)\n", "\n"],
  ["beside (D116): the event name wins over the record's attribute", 'src/logs.ts', 'to.some(([n]) => n === e[0]) ? to : [...to, e]', 'false ? to : [...to.filter(([n]) => n !== e[0]), e]'],
  ["beside (D116): the event name wins over the scope's or resource's attribute", 'src/logs.ts', '(attrs.size(e[0]) !== undefined || to.some', '(to.some'],
  ['beside (D116): a full row is refused for what stands beside its attributes', 'src/logs.ts', "  if (typeof count === 'number') return { under: full, own: whole, count }\n", "  return typeof count === 'number' ? { under: full, own: whole, count } : count\n"],
  ['beside (D116): what does not fit takes the rest with it', 'src/logs.ts', "  for (const e of beside(scope, eventName, dropped)) {\n", "  for (const e of [] as Pair[]) {\n"],
  ['beside (D116): what does not fit ends the list, though the next entry would', 'src/logs.ts', "    if (typeof k === 'number') [some, n] = [more, k]\n", "    if (typeof k !== 'number') break\n    ;[some, n] = [more, k]\n"],
  ['beside (D116): what stands beside is added in another order', 'src/logs.ts', 'of beside(scope, eventName, dropped)) {', 'of beside(scope, eventName, dropped).reverse()) {'],
  ['beside (D116): a scope name with a NUL byte or too long is stored', 'src/logs.ts', "v !== '' && isValue(v))", "v !== '')"],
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
  // names and values built up to their limits (README, "Names and values up to their limits"): -- test/names.test.ts test/text.test.ts test/logs.test.ts test/decode.test.ts
  ["text: a joined label written at every attribute", 'src/otlp.ts', "        values[k] = join(values[k], v)\n", "        this.write((values[k] = join(values[k], v)))\n"],
  ["text: a value replacing a resource's not restored", 'src/otlp.ts', "    replaced.push(o, this.offs[o + 2]!, this.offs[o + 3]!)\n", ""],
  ["text: a point's attributes read to the end", 'src/otlp.ts', " && ++used > this.c.limits.maxLabelsPerSeries) break", " && ++used > this.c.limits.maxLabelsPerSeries) used = 0"],
  ["text: a joined label counted twice", 'src/otlp.ts', "        if (values[k] !== '') used--\n", ""],
  ["text: a point stops before the labels a series may have", 'src/otlp.ts', "++used > this.c.limits.maxLabelsPerSeries) break", "++used >= this.c.limits.maxLabelsPerSeries - 1) break"],
  ["text: a label's value written whole", 'src/otlp.ts', "    this.write(cut(value, CONTRACT.maxLabelValueBytes))\n    this.offs[o + 3]", "    this.write(value)\n    this.offs[o + 3]"],
  ["text: a value over a resource's written whole", 'src/otlp.ts', "    this.offs[o + 2] = this.p\n    this.write(cut(value, CONTRACT.maxLabelValueBytes))\n", "    this.offs[o + 2] = this.p\n    this.write(value)\n"],
  ["text: cut at the limit, not one over", 'src/text.ts', "s.length > max + 1 ? s.slice(0, max + 1) : s", "s.length > max ? s.slice(0, max) : s"],
  ["text: a long key remembered", 'src/otlp.ts', "if (key.length <= MAX_KEY) {", "if (true) {"],
  ["text: metric label names built whole", 'src/otlp.ts', "i < s.length && out.length <= max; ) {", "i < s.length; ) {"],
  ["text: a run of other characters over the end of a piece kept twice", 'src/otlp.ts', "piece.startsWith('_') && out.endsWith('_') ? piece.slice(1) : piece", "piece"],
  ["text: a metric name built up to the limit of a value, without room for what it loses", 'src/otlp.ts', "const MAX_METRIC = CONTRACT.maxLabelValueBytes + 16", "const MAX_METRIC = CONTRACT.maxLabelValueBytes - 2000"],
  ["text: a resource read to its end", 'src/otlp.ts', "if (size > this.c.limits.maxBatchBytes) {", "if (false) {"],
  ["text: a resource's joined values counted each time", 'src/otlp.ts', " - Math.min((had ?? '').length, CONTRACT.maxLabelValueBytes + 1)\n", "\n"],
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
  ["text: a metric's name kept for one of another unit", 'src/otlp.ts', " || this.named.unit !== unit) this.named", ") this.named"],
  ["text: a metric's name kept for one of another kind", 'src/otlp.ts', "monotonic ? `${kind}, monotonic` : kind", "kind"],
  ["text: a metric's name kept for one of another name", 'src/otlp.ts', " || this.named.name !== name ||", " ||"],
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
  ["levels: a name that breaks the rule is kept", 'src/logs.ts', "  for (const [n, v] of m) {\n    if (!isName(n)) return LogReject.mdName\n", "  for (const [n, v] of m) {\n"],
  ["levels: a scope's attributes in the order they came", 'src/logs.ts', "own.sort((a, b) => cmpUtf8(a[0], b[0]))", "own"],
  ["levels: a metric without points is refused", 'src/otlp.ts', "    if (points === 0) return false\n", ""],
  // ── /openapi.json says something else than the service does (docs/test/document.mjs, D124) ──
  ['document (D124): 429 is for nobody', '../docs/lib/routes.mjs', '...(rated ? { 429: ', '...(false ? { 429: '],
  ['document (D124): the answers of OTLP are JSON only', '../docs/lib/routes.mjs', "content: { 'application/json': { schema: ref(otlp) }, [PROTOBUF]: { schema: BINARY } }", "content: { 'application/json': { schema: ref(otlp) } }"],
  ['document (D124): Remote Write is answered 200', '../docs/lib/routes.mjs', "{ 204: empty('Stored.') }", "{ 200: empty('Stored.') }"],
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
  // A run that died, or in which tests failed only by running out of time, or in a file after one that did,
  // says nothing about the mutant: run it again.
  const slow = new Set()
  const caught = (out ?? '').split(/^ FAIL  /m).slice(1).some((s) => {
    const file = s.split(' > ')[0]
    if (/^(TestTimeoutError|Error: Test timed out)/m.test(s)) slow.add(file)
    return !slow.has(file)
  })
  const verdict = out === null ? 'SURVIVED ' : caught ? 'KILLED   ' : 'NO RESULT'
  if (verdict !== 'KILLED   ') survived++
  const detail = failed.slice(0, 3).join(' | ') || (out?.match(/Error: .*/)?.[0] ?? '')
  console.log(`${verdict} ${name}${detail ? `  ← ${detail}` : ''}`)
}
console.log(survived === 0 ? 'all mutants killed' : `${survived} mutant(s) survived or not applied`)
process.exit(survived === 0 ? 0 : 1)
