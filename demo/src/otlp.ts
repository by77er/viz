/**
 * OTLP/HTTP JSON bodies (opentelemetry.io/docs/specs/otlp/, "JSON Protobuf Encoding": ids as
 * hex, 64-bit integers as decimal strings, enums as their numbers) for the spans and log
 * records of a minute. Log records carry the trace and span id of the request they are about,
 * so a log line leads to its trace and back.
 */
import { u01 } from './rng.ts'
import { backlog, DB_INSTANCE, PODS, SERVICES, shopMinute } from './shop.ts'
import { MINUTE, severity } from './schedule.ts'
import { PROVIDER_TIMEOUT_TEXT, visitsForMinute, type Span, type Visit } from './visits.ts'

type AnyValue = { stringValue: string } | { intValue: string } | { doubleValue: number }
interface KeyValue {
  key: string
  value: AnyValue
}

const attr = (key: string, v: string | number): KeyValue => ({ key, value: typeof v === 'string' ? { stringValue: v } : Number.isInteger(v) ? { intValue: String(v) } : { doubleValue: v } })
const nanos = (ms: number) => `${BigInt(Math.round(ms * 1000)) * 1000n}`

function resource(service: string, pod: string): { attributes: KeyValue[] } {
  return {
    attributes: [
      attr('service.name', service),
      attr('service.namespace', 'shop'),
      attr('service.instance.id', pod),
      attr('deployment.environment.name', 'demo'),
      attr('k8s.pod.name', pod),
      attr('telemetry.sdk.language', service === 'postgres' ? 'c' : service === 'frontend' ? 'nodejs' : service === 'payments' ? 'go' : 'java'),
    ],
  }
}

const SCOPE = { name: 'viz-demo', version: '1' }

function groupBy<T>(items: T[], key: (t: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>()
  for (const it of items) {
    const k = key(it)
    const list = out.get(k)
    if (list) list.push(it)
    else out.set(k, [it])
  }
  return out
}

/** The ExportTraceServiceRequest for the visits of a minute. */
export function tracesBody(visits: Visit[]): unknown {
  const spans = visits.flatMap((v) => v.spans)
  const byResource = groupBy(spans, (s) => `${s.service}\u0000${s.pod}`)
  return {
    resourceSpans: [...byResource.values()].map((list) => ({
      resource: resource(list[0]!.service, list[0]!.pod),
      scopeSpans: [{ scope: SCOPE, spans: list.map(otlpSpan) }],
    })),
  }
}

function otlpSpan(s: Span) {
  return {
    traceId: s.traceId,
    spanId: s.spanId,
    ...(s.parentSpanId ? { parentSpanId: s.parentSpanId } : {}),
    name: s.name,
    kind: s.kind,
    startTimeUnixNano: nanos(s.start),
    endTimeUnixNano: nanos(s.start + s.ms),
    attributes: Object.entries(s.attributes).map(([k, v]) => attr(k, v)),
    status: s.error ? { code: 2, message: s.error } : { code: 0 },
  }
}

export interface LogLine {
  service: string
  pod: string
  t: number
  severity: 'DEBUG' | 'INFO' | 'WARN' | 'ERROR'
  body: string
  traceId?: string
  spanId?: string
  attributes?: Record<string, string | number>
}

const SEVERITY_NUMBER = { DEBUG: 5, INFO: 9, WARN: 13, ERROR: 17 } as const

/** The log lines of a minute: one access line per sampled request, the errors behind failures, and each pod's background lines. */
export function logLines(seed: number, minute: number, visits: Visit[]): LogLine[] {
  const lines: LogLine[] = []
  for (const v of visits) {
    for (const s of v.spans) {
      if (s.kind !== 2) continue
      const status = Number(s.attributes['http.response.status_code'] ?? 0)
      lines.push({
        service: s.service,
        pod: s.pod,
        t: s.start + s.ms,
        severity: status >= 500 ? 'ERROR' : status >= 400 ? 'WARN' : 'INFO',
        // The path as the customer asked for it; the span's name has the route.
        body: `${s.name.replace('{id}', v.subject)} ${status} ${Math.round(s.ms)}ms`,
        traceId: s.traceId,
        spanId: s.spanId,
        attributes: { 'http.route': String(s.attributes['http.route'] ?? ''), 'http.response.status_code': status, 'duration_ms': Math.round(s.ms) },
      })
      if (s.service === 'payments' && s.error) {
        const timedOut = v.error?.endsWith('timeout') ?? false
        lines.push({ service: 'payments', pod: s.pod, t: s.start + s.ms - 1, severity: 'ERROR', body: `charge failed for order ${v.subject}: ${timedOut ? PROVIDER_TIMEOUT_TEXT : 'card provider answered 503'}`, traceId: s.traceId, spanId: s.spanId, attributes: { 'error.type': timedOut ? 'timeout' : '503', 'peer.service': 'card-provider' } })
      }
      if (s.service === 'checkout' && s.name.startsWith('POST') && s.error) {
        lines.push({ service: 'checkout', pod: s.pod, t: s.start + s.ms - 0.5, severity: 'ERROR', body: `order ${v.subject} not paid: payments answered 500; kept in the queue to be charged again`, traceId: s.traceId, spanId: s.spanId, attributes: { 'shop.order.id': v.subject } })
      }
      if (s.service === 'inventory' && s.ms > 250) {
        lines.push({ service: 'inventory', pod: s.pod, t: s.start + s.ms - 0.5, severity: 'WARN', body: `slow query on shop.stock took ${Math.round(s.ms)}ms (threshold 250ms)`, traceId: s.traceId, spanId: s.spanId, attributes: { 'db.system': 'postgresql' } })
      }
    }
  }
  const m = minute / MINUTE
  // Background lines per pod: a health check every 30 s, and now and then something else.
  for (const service of SERVICES) {
    for (const pod of PODS[service]) {
      for (const at of [0, 30_000]) lines.push({ service, pod, t: minute + at + 250 + Math.floor(u01(seed, m, pod.length, at) * 500), severity: 'DEBUG', body: 'GET /healthz 200 1ms' })
      if (u01(seed, m, pod.length, 7) < 0.1) lines.push({ service, pod, t: minute + 41_000, severity: 'INFO', body: `gc: paused ${(2 + u01(seed, m, pod.length, 8) * 9).toFixed(1)}ms, heap ${Math.round(180 + u01(seed, m, pod.length, 9) * 120)}MiB` })
    }
  }
  const { charge, stock } = shopMinute(seed, minute)
  const waiting = Math.round(backlog(seed, minute + 20_000))
  if (waiting >= 20) lines.push({ service: 'checkout', pod: PODS.checkout[0]!, t: minute + 20_000, severity: 'WARN', body: `${waiting} orders waiting to be charged again`, attributes: { queue: 'orders' } })
  if (charge.timeoutShare > 0.02) {
    lines.push({ service: 'payments', pod: PODS.payments[1]!, t: minute + 45_000, severity: 'WARN', body: `circuit breaker for card-provider half-open: ${Math.round(100 * charge.timeoutShare)}% of calls timed out in the last 60s`, attributes: { 'peer.service': 'card-provider' } })
  }
  const db = severity('database', minute + MINUTE / 2)
  if (db > 0.2) {
    for (const at of [5_000, 25_000, 45_000]) lines.push({ service: 'postgres', pod: DB_INSTANCE, t: minute + at, severity: 'WARN', body: `process ${4100 + Math.floor(u01(seed, m, at, 3) * 400)} still waiting for ShareLock on transaction ${880_000 + m % 100_000} after 1000.0 ms` })
    if (db > 0.6) lines.push({ service: 'postgres', pod: DB_INSTANCE, t: minute + 50_000, severity: 'ERROR', body: 'FATAL:  remaining connection slots are reserved for roles with the SUPERUSER attribute' })
    lines.push({ service: 'inventory', pod: PODS.inventory[0]!, t: minute + 30_000, severity: 'WARN', body: `connection pool exhausted: waited ${Math.round(400 + stock.median * 1000)}ms for a connection` })
  } else if (u01(seed, m, 3, 3) < 0.2) {
    lines.push({ service: 'postgres', pod: DB_INSTANCE, t: minute + 12_000, severity: 'INFO', body: `checkpoint complete: wrote ${Math.round(200 + u01(seed, m, 4, 4) * 900)} buffers` })
  }
  return lines.sort((a, b) => a.t - b.t)
}

/** The ExportLogsServiceRequest for a minute's lines. */
export function logsBody(lines: LogLine[]): unknown {
  const byResource = groupBy(lines, (l) => `${l.service}\u0000${l.pod}`)
  return {
    resourceLogs: [...byResource.values()].map((list) => ({
      resource: resource(list[0]!.service, list[0]!.pod),
      scopeLogs: [
        {
          scope: SCOPE,
          logRecords: list.map((l) => ({
            timeUnixNano: nanos(l.t),
            severityNumber: SEVERITY_NUMBER[l.severity],
            severityText: l.severity,
            body: { stringValue: l.body },
            attributes: Object.entries(l.attributes ?? {}).map(([k, v]) => attr(k, v)),
            ...(l.traceId ? { traceId: l.traceId, spanId: l.spanId } : {}),
          })),
        },
      ],
    })),
  }
}

/** Everything the feeder sends for one minute, before encoding. */
export function minuteSignals(seed: number, minute: number) {
  const visits = visitsForMinute(seed, minute)
  const lines = logLines(seed, minute, visits)
  return { visits, lines, traces: tracesBody(visits), logs: logsBody(lines) }
}
