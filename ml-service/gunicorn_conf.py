"""
StockSense AI — Production Gunicorn Configuration for ML Microservice
Orchestrates multi-worker Uvicorn ASGI processes based on CPU availability,
with graceful teardown, request jitter to prevent memory leaks, and pre-fork optimization.
"""

import multiprocessing
import os

# Cap OpenMP / BLAS thread pools per worker before worker processes spawn to prevent
# CPU thrashing across multi-worker inference containers.
os.environ.setdefault("OMP_NUM_THREADS", "1")
os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")
os.environ.setdefault("MKL_NUM_THREADS", "1")

# Server socket
host = os.getenv("HOST", "0.0.0.0")
port = os.getenv("PORT", "8000")
bind = f"{host}:{port}"

# Worker processes
# Measured live staging RSS is ~270 MiB/worker (~540 MiB for 2 workers) due to ML imports.
# Cap default workers at 2 (overridable via WEB_CONCURRENCY / ML_MAX_DEFAULT_WORKERS) so a
# 1536M container retains ~1 GiB headroom for request payloads and feature frames.
cpu_cores = multiprocessing.cpu_count()
max_default_workers = max(1, int(os.getenv("ML_MAX_DEFAULT_WORKERS", "2")))
default_workers = max(1, min(cpu_cores, max_default_workers))
workers = max(1, int(os.getenv("WEB_CONCURRENCY", str(default_workers))))
worker_class = "uvicorn.workers.UvicornWorker"

# Worker lifecycle & timeouts
timeout = int(os.getenv("WORKER_TIMEOUT", "60"))
graceful_timeout = int(os.getenv("GRACEFUL_TIMEOUT", "30"))
keepalive = int(os.getenv("KEEP_ALIVE", "5"))

# Memory recycling: restart workers periodically after max_requests to combat memory fragmentation
max_requests = int(os.getenv("MAX_REQUESTS", "2000"))
max_requests_jitter = int(os.getenv("MAX_REQUESTS_JITTER", "100"))

# Preload app remains disabled by default because libgomp1/XGBoost OpenMP pools are not
# fork-safe across all platforms without dedicated runtime validation.
preload_app = os.getenv("PRELOAD_APP", "false").lower() in ("true", "1", "yes")

# Logging
loglevel = os.getenv("LOG_LEVEL", "info").lower()
accesslog = "-" if os.getenv("ACCESS_LOG", "false").lower() in ("true", "1") else None
errorlog = "-"


def on_starting(server):
    server.log.info(
        f"[Gunicorn] Initializing StockSense ML Service with {workers} Uvicorn worker(s) "
        f"(CPU cores detected: {cpu_cores}, preload_app={preload_app})"
    )


def worker_exit(server, worker):
    server.log.info(f"[Gunicorn] Worker {worker.pid} exited cleanly.")
