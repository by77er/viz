export declare const LIMIT_FIELDS: readonly string[]
export declare const INGEST_RATE_FIELDS: readonly ['trace_ingest_bytes_per_second', 'log_ingest_bytes_per_second']
export declare const MIN_INGEST_RATE: number
export declare function parseLimitCeilings(text: string | undefined | null): { ok: true; ceilings: Record<string, number> } | { ok: false; error: string }
