"""Tests for production Gunicorn worker & memory configuration bounds."""

import importlib
import sys
from pathlib import Path

ML_ROOT = Path(__file__).resolve().parents[1]
if str(ML_ROOT) not in sys.path:
    sys.path.insert(0, str(ML_ROOT))


def _reload_gunicorn_conf(monkeypatch, env_overrides=None, cpu_count=8):
    for key in (
        "WEB_CONCURRENCY",
        "ML_MAX_DEFAULT_WORKERS",
        "PRELOAD_APP",
        "OMP_NUM_THREADS",
        "OPENBLAS_NUM_THREADS",
        "MKL_NUM_THREADS",
    ):
        monkeypatch.delenv(key, raising=False)
    for key, value in (env_overrides or {}).items():
        monkeypatch.setenv(key, value)

    import multiprocessing
    monkeypatch.setattr(multiprocessing, "cpu_count", lambda: cpu_count)

    import gunicorn_conf
    return importlib.reload(gunicorn_conf)


def test_default_workers_capped_at_two_and_preload_disabled(monkeypatch):
    conf = _reload_gunicorn_conf(monkeypatch, cpu_count=16)
    assert conf.workers == 2
    assert conf.preload_app is False
    assert conf.max_requests == 2000
    assert conf.max_requests_jitter == 100


def test_thread_pools_default_to_single_thread_per_worker(monkeypatch):
    import os
    _reload_gunicorn_conf(monkeypatch)
    assert os.environ["OMP_NUM_THREADS"] == "1"
    assert os.environ["OPENBLAS_NUM_THREADS"] == "1"
    assert os.environ["MKL_NUM_THREADS"] == "1"


def test_web_concurrency_override_respected_and_bounded_above_zero(monkeypatch):
    conf = _reload_gunicorn_conf(monkeypatch, env_overrides={"WEB_CONCURRENCY": "3"}, cpu_count=8)
    assert conf.workers == 3

    conf_zero = _reload_gunicorn_conf(monkeypatch, env_overrides={"WEB_CONCURRENCY": "0"}, cpu_count=8)
    assert conf_zero.workers == 1
