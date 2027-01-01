// One metric with very many series, on a deployed stage: what queries over all of them answer, and what they hold (D138).
//
//   node spikes/s35-notify-stage/many.mjs send <series> --url-file FILE --key-file FILE --state FILE
//   node spikes/s35-notify-stage/many.mjs ask --url-file FILE --key-file FILE --state FILE [--times 3]
//
// `send` writes one sample a series, labels of about 680 bytes (23 labels, as an OpenTelemetry SDK behind a Collector makes them), in requests of
// 1,000 series, and notes the instant in the state file. `ask` puts each question a few times and prints the status, the time, what the answer says
// it held (`X-Viz-Wasm-Memory-Bytes`) and the answer or the refusal. Wait two or three minutes between the two, so that the series are in files.
import { readFileSync, writeFileSync } from 'node:fs'
import { snappy, timeSeries, pb } from '../../e2e/lib/ingest.mjs'

const [what, ...rest] = process.argv.slice(2)
const opt = (name, otherwise) => (rest.includes(`--${name}`) ? rest[rest.indexOf(`--${name}`) + 1] : otherwise)
const base = readFileSync(opt('url-file'), 'utf8').trim(), key = readFileSync(opt('key-file'), 'utf8').trim(), state = opt('state')
const auth = { Authorization: `Bearer ${key}` }, sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const mib = (b) => ((Number(b) || 0) / 1048576).toFixed(0)
const mix = (x) => { x = Math.imul(x ^ (x >>> 16), 0x45d9f3b); x = Math.imul(x ^ (x >>> 16), 0x45d9f3b); return (x ^ (x >>> 16)) >>> 0 }
const hex = (x) => mix(x).toString(16)
const LE = ['0.005', '0.01', '0.025', '0.05', '0.075', '0.1', '0.25', '0.5', '0.75', '1', '2.5', '5', '7.5', '10', '+Inf']
const NAME = 'many_request_duration_seconds_bucket'
const labels = (i) => {
  const c = Math.floor(i / 15), svc = c % 40, pod = c % 400
  return {
    __name__: NAME, cloud_availability_zone: `europe-west1-${'bcd'[pod % 3]}`, cloud_provider: 'gcp', cloud_region: 'europe-west1', deployment_environment_name: 'production', host_name: `gke-prod-pool-${hex(pod)}`,
    http_request_method: ['GET', 'POST', 'PUT', 'DELETE'][c % 4], http_response_status_code: ['200', '201', '204', '400', '404', '500'][c % 6], http_route: `/api/v1/resource-${Math.floor(c / 24) % 400}/{id}`,
    instance: `${hex(pod + 7)}-${hex(pod + 11)}-${hex(pod + 13)}`, job: `prod/svc-${svc}`, k8s_deployment_name: `svc-${svc}`, k8s_namespace_name: 'prod', k8s_node_name: `gke-prod-pool-${hex(pod % 60)}`,
    k8s_pod_name: `svc-${svc}-${hex(pod)}-${hex(pod + 1).slice(0, 5)}`, le: LE[i % 15], network_protocol_version: '1.1', otel_scope_name: 'io.opentelemetry.http-server', process_runtime_name: 'nodejs', series: `c${c}`,
    service_version: '1.42.7', telemetry_sdk_language: 'nodejs', url_scheme: 'https',
  }
}

if (what === 'send') {
  const n = Number(rest[0]), at = Date.now(), per = 1000
  let next = 0, sent = 0, again = 0
  const worker = async () => {
    while (next < n) {
      const from = next; next += per
      const body = snappy(pb.join(Array.from({ length: Math.min(per, n - from) }, (_, k) => timeSeries({ labels: labels(from + k), samples: [[at, from + k]] }))))
      for (;;) {
        const r = await fetch(`${base}/api/v1/write`, { method: 'POST', body, headers: { ...auth, 'Content-Type': 'application/x-protobuf', 'Content-Encoding': 'snappy', 'X-Prometheus-Remote-Write-Version': '0.1.0' } })
        const text = await r.text()
        if (r.ok) { sent += Math.min(per, n - from); break }
        if (r.status !== 503 && r.status !== 429) throw new Error(`${r.status} ${text.slice(0, 300)}`)
        again++; await sleep(1000 * Number(r.headers.get('retry-after') ?? 2))
      }
    }
  }
  await Promise.all(Array.from({ length: 4 }, worker))
  writeFileSync(state, JSON.stringify({ at, n }))
  console.log(`${sent} series sent in ${((Date.now() - at) / 1000).toFixed(0)} s, ${again} requests sent again`)
} else {
  const { at, n } = JSON.parse(readFileSync(state, 'utf8')), t = at / 1000
  const range = { start: t - 60, end: t + 60, step: 15 }
  const asks = [
    ['every series, by two matchers', 'query', { query: `count(${NAME}{job=~"prod/.*"})`, time: t }],
    ['every series, by name', 'query', { query: `count(${NAME})`, time: t }],
    ['one of 15, by two matchers', 'query', { query: `sum by (job) (${NAME}{le="+Inf"})`, time: t }],
    ['every series, nine steps', 'query_range', { query: `sum by (le) (${NAME}{job=~"prod/.*"})`, ...range }],
    ['the plan of the first', 'plan', { query: `count(${NAME}{job=~"prod/.*"})`, time: t }],
    ['one series', 'query', { query: `${NAME}{series="c77", le="1"}`, time: t }],
  ]
  console.log(`${n} series at ${new Date(at).toISOString()}, asked at ${new Date().toISOString()}`)
  for (const [name, path, q] of asks)
    for (let i = 0; i < Number(opt('times', 3)); i++) {
      const t0 = performance.now()
      let line
      try {
        const r = await fetch(`${base}/api/v1/${path}?${new URLSearchParams(Object.entries(q).map(([k, v]) => [k, String(v)]))}`, { headers: auth, signal: AbortSignal.timeout(90_000) })
        const text = await r.text(), ms = performance.now() - t0, h = (k) => r.headers.get(`x-viz-${k}`)
        let said; try { const j = JSON.parse(text), d = j.data; said = j.error ?? (d?.result ? `${d.result.length} result(s), first ${d.result[0]?.value?.[1] ?? d.result[0]?.values?.at(-1)?.[1]}` : JSON.stringify({ execution: d.execution, leaves: d.leaves, seriesEstimate: d.seriesEstimate, refusal: d.refusal, warnings: d.warnings })) } catch { said = text }
        line = `${r.status} ${ms.toFixed(0).padStart(6)} ms  held ${mib(h('wasm-memory-bytes'))} MiB, a leaf ${mib(h('leaf-peak-wasm-bytes'))}  ${h('execution') ?? '-'} ${h('split-leaves') ?? ''} calls ${h('leaf-calls') ?? '-'} series ${h('series-loaded') ?? '-'} read ${mib(h('bytes-read'))} MiB  ${String(said).slice(0, 260)}`
      } catch (e) { line = `no answer after ${(performance.now() - t0).toFixed(0)} ms: ${e.message}` }
      console.log(`${i === 0 ? name.padEnd(32) : ' '.repeat(32)} ${line}`)
    }
}
