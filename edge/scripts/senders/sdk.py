"""One span, one log record and one counter per status, each through an exporter of its own with the SDK's defaults.

    python sdk.py <base url> <status,status,...> <seconds>          (started by statuses.mjs)
"""
import logging
import sys
import threading
import time

from opentelemetry._logs import LogRecord, SeverityNumber
from opentelemetry.exporter.otlp.proto.http._log_exporter import OTLPLogExporter
from opentelemetry.exporter.otlp.proto.http.metric_exporter import OTLPMetricExporter
from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
from opentelemetry.sdk._logs import LoggerProvider
from opentelemetry.sdk._logs.export import BatchLogRecordProcessor
from opentelemetry.sdk.metrics import MeterProvider
from opentelemetry.sdk.metrics.export import PeriodicExportingMetricReader
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import BatchSpanProcessor

# What an application's log shows of it: the SDK's own warnings and errors.
logging.basicConfig(level=logging.WARNING, format="%(levelname)s %(name)s %(message)s")
base, statuses, seconds = sys.argv[1:4]
providers = []
for status in statuses.split(","):
    to = f"{base}/{status}/python-sdk/v1"
    tracers = TracerProvider()
    tracers.add_span_processor(BatchSpanProcessor(OTLPSpanExporter(endpoint=f"{to}/traces")))
    with tracers.get_tracer("t").start_as_current_span("s"):
        pass
    meters = MeterProvider(metric_readers=[PeriodicExportingMetricReader(OTLPMetricExporter(endpoint=f"{to}/metrics"), export_interval_millis=3000)])
    meters.get_meter("t").create_counter("c").add(1)
    loggers = LoggerProvider()
    loggers.add_log_record_processor(BatchLogRecordProcessor(OTLPLogExporter(endpoint=f"{to}/logs")))
    loggers.get_logger("t").emit(LogRecord(timestamp=time.time_ns(), severity_number=SeverityNumber.INFO, severity_text="INFO", body="line"))
    providers += [tracers, meters, loggers]
time.sleep(float(seconds))
ending = [threading.Thread(target=p.shutdown, daemon=True) for p in providers]
for t in ending:
    t.start()
for t in ending:
    t.join(2)
