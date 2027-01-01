"""An application that knows only the OpenTelemetry API: so many orders, each a span, a log line and a count.

    opentelemetry-instrument python app.py <orders> <milliseconds between two>          (started by trial.mjs)
"""
import logging
import sys
import time

from opentelemetry import metrics, trace

count, every = int(sys.argv[1]), int(sys.argv[2]) / 1000
log = logging.getLogger("shop")
log.setLevel(logging.INFO)
orders = metrics.get_meter("shop", "1.0").create_counter("shop.orders", unit="{order}")
tracer = trace.get_tracer("shop", "1.0")
for i in range(count):
    with tracer.start_as_current_span(f"order {i}"):
        log.info("order %d", i)
    orders.add(1)
    time.sleep(every)
time.sleep(12)  # past the bad time, so that the last export at the end has a way through
