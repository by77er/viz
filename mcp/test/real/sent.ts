import type { Incident } from '../incident'

/**
 * What an incident sent, counted from its export requests: the expected values of these tests come from
 * here and never from an answer.
 */

export interface SentSpan {
  service: string
  name: string
  kind: number
  traceId: string
  spanId: string
  parentId: string | null
  startNs: bigint
  ms: number
  failed: boolean
}
export interface SentLine {
  service: string
  level: string
  line: string
  ns: bigint
  traceId: string | null
}

const attr = (list: any[], key: string): string => {
  const v = list.find((x) => x.key === key)?.value
  return v ? String(v.stringValue ?? v.intValue ?? v.doubleValue ?? v.boolValue) : ''
}

export const spansOf = (requests: object[]): SentSpan[] =>
  (requests as any[]).flatMap((r) =>
    r.resourceSpans.flatMap((rs: any) =>
      rs.scopeSpans.flatMap((ss: any) =>
        ss.spans.map((x: any) => ({
          service: attr(rs.resource.attributes, 'service.name'),
          name: x.name,
          kind: x.kind,
          traceId: x.traceId,
          spanId: x.spanId,
          parentId: x.parentSpanId ?? null,
          startNs: BigInt(x.startTimeUnixNano),
          ms: Number(BigInt(x.endTimeUnixNano) - BigInt(x.startTimeUnixNano)) / 1e6,
          failed: x.status.code === 2,
        })),
      ),
    ),
  )

export const linesOf = (requests: object[]): SentLine[] =>
  (requests as any[]).flatMap((r) =>
    r.resourceLogs.flatMap((rl: any) =>
      rl.scopeLogs.flatMap((sl: any) =>
        sl.logRecords.map((x: any) => ({ service: attr(rl.resource.attributes, 'service.name'), level: String(x.severityText).toLowerCase(), line: x.body.stringValue, ns: BigInt(x.timeUnixNano), traceId: x.traceId ?? null })),
      ),
    ),
  )

export const accessLinesOf = (inc: Incident): { ns: bigint; line: string }[] => inc.push.flatMap((p) => p.values.map(([ts, line]) => ({ ns: BigInt(ts), line })))

/** How many there are of each key. */
export function tally<T>(list: T[], key: (x: T) => string): Record<string, number> {
  const out: Record<string, number> = {}
  for (const x of list) out[key(x)] = (out[key(x)] ?? 0) + 1
  return out
}
