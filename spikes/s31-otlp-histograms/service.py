# The same idea in Python, run by `opentelemetry-instrument python service.py`: Flask serving, requests calling.
# It calls itself for RUN_SECONDS and ends.
import os
import random
import threading
import time

import requests
from flask import Flask, jsonify
from werkzeug.serving import make_server

app = Flask(__name__)


def work(seconds):
    time.sleep(seconds * (0.5 + random.random()) * (10 if random.random() < 0.05 else 1))


@app.get("/products/<int:product>")
def product(product):
    work(0.004)
    return jsonify(id=product)


@app.post("/checkout")
def checkout():
    work(0.025)
    if random.random() < 0.1:
        return jsonify(error="the payment provider did not answer"), 502
    return "", 201


server = make_server("127.0.0.1", int(os.environ.get("PORT", "0")), app, threaded=True)
threading.Thread(target=server.serve_forever, daemon=True).start()
base = f"http://127.0.0.1:{server.server_port}"
until = time.time() + float(os.environ.get("RUN_SECONDS", "60"))
while time.time() < until:
    requests.get(f"{base}/products/{random.randrange(1000)}", timeout=10)
    requests.post(f"{base}/checkout", timeout=10)
    time.sleep(0.05)
server.shutdown()
