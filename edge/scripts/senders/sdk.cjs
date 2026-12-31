// As sdk.py, with the Node SDK's exporters (protobuf over HTTP, their defaults).
//   NODE_PATH=<node_modules> node sdk.cjs <base url> <status,status,…> <seconds>          (started by statuses.mjs)
const { diag, DiagConsoleLogger, DiagLogLevel } = require('@opentelemetry/api')
const { OTLPLogExporter } = require('@opentelemetry/exporter-logs-otlp-proto')
const { OTLPMetricExporter } = require('@opentelemetry/exporter-metrics-otlp-proto')
const { OTLPTraceExporter } = require('@opentelemetry/exporter-trace-otlp-proto')
const { BatchLogRecordProcessor, LoggerProvider } = require('@opentelemetry/sdk-logs')
const { MeterProvider, PeriodicExportingMetricReader } = require('@opentelemetry/sdk-metrics')
const { BatchSpanProcessor, TracerProvider } = require('@opentelemetry/sdk-trace')

const [base, statuses, seconds] = process.argv.slice(2)
// INFO, not the default (nothing): what the SDK would say if the application asked it to.
diag.setLogger(new DiagConsoleLogger(), DiagLogLevel.INFO)
const keep = []
for (const status of statuses.split(',')) {
  const to = `${base}/${status}/node-sdk/v1`
  const tracers = new TracerProvider({ spanProcessors: [new BatchSpanProcessor({ exporter: new OTLPTraceExporter({ url: `${to}/traces` }) })] })
  tracers.getTracer('t').startSpan('s').end()
  // A reader gives up on an export after `exportTimeoutMillis`, which must leave the exporter's own 10 s room.
  const reader = new PeriodicExportingMetricReader({ exporter: new OTLPMetricExporter({ url: `${to}/metrics` }), exportIntervalMillis: 15_000, exportTimeoutMillis: 15_000 })
  const meters = new MeterProvider({ readers: [reader] })
  meters.getMeter('t').createCounter('c').add(1)
  const loggers = new LoggerProvider({ processors: [new BatchLogRecordProcessor({ exporter: new OTLPLogExporter({ url: `${to}/logs` }) })] })
  loggers.getLogger('t').emit({ body: 'line', severityNumber: 9, severityText: 'INFO' })
  keep.push(tracers, meters, loggers)
}
setTimeout(() => process.exit(0), Number(seconds) * 1000)
