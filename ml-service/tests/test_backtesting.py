"""
Phase 2 Milestone 3 Unit & Causality Tests for Walk-Forward Backtesting Engine.
Uses synthetic pre-quarantine OHLCV data (2024-2025) only; never touches quarantined dates.
"""

from datetime import datetime, timedelta, timezone
import copy
import math
import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.schemas.backtesting import BacktestRunRequest, CandleInput, StrategyType
from app.services.backtesting import QuarantineViolationError, run_causal_backtest

client = TestClient(app)


def _generate_wave_candles(count: int = 160, start_year: int = 2024) -> list[dict]:
    """Deterministic pre-quarantine oscillatory + trending candle sequence."""
    base = datetime(start_year, 1, 2, 3, 45, tzinfo=timezone.utc)
    candles = []
    for i in range(count):
        ts = (base + timedelta(days=i)).isoformat()
        close = 1000.0 + i * 1.8 + 45.0 * math.sin(i / 7.5)
        open_p = close - 2.0 * math.cos(i / 5.0)
        high_p = max(open_p, close) + 8.0
        low_p = min(open_p, close) - 8.0
        candles.append(
            {
                "timestamp": ts,
                "open": round(open_p, 2),
                "high": round(high_p, 2),
                "low": round(low_p, 2),
                "close": round(close, 2),
                "volume": 500000 + i * 1000,
            }
        )
    return candles


def test_sma_crossover_executes_trades_with_costs_and_benchmark():
    candles = _generate_wave_candles(180)
    bench = [
        {
            "timestamp": c["timestamp"],
            "open": c["open"] * 20.0,
            "high": c["high"] * 20.0,
            "low": c["low"] * 20.0,
            "close": 22000.0 + idx * 10.0,
            "volume": 1000000,
        }
        for idx, c in enumerate(candles)
    ]

    req = BacktestRunRequest(
        symbol="RELIANCE",
        strategy=StrategyType.SMA_CROSSOVER,
        candles=[CandleInput(**c) for c in candles],
        benchmark_candles=[CandleInput(**b) for b in bench],
        initial_capital=100000.0,
        slippage_bps=5.0,
        brokerage_bps=5.0,
        stt_bps=10.0,
    )
    result = run_causal_backtest(req)

    assert result.symbol == "RELIANCE"
    assert result.causality_mode == "STRICT_T_PLUS_1_OPEN"
    assert result.bars_analyzed == 180
    assert result.metrics.total_trades >= 1
    assert result.metrics.total_transaction_costs > 0
    assert result.metrics.benchmark_return_pct is not None
    assert result.metrics.alpha_pct is not None
    assert len(result.equity_curve) == 180
    assert result.equity_curve[-1].benchmark_equity is not None


def test_no_lookahead_future_perturbation_invariance():
    """
    Strictly proves zero look-ahead bias:
    Altering all future bars t > k must leave equity curve points [0..k]
    and every completed trade up to bar k bit-identical.
    """
    candles_orig = _generate_wave_candles(160)
    candles_perturbed = copy.deepcopy(candles_orig)

    cutoff = 110
    for idx in range(cutoff + 1, len(candles_perturbed)):
        candles_perturbed[idx]["open"] *= 3.5
        candles_perturbed[idx]["high"] *= 3.8
        candles_perturbed[idx]["low"] *= 0.4
        candles_perturbed[idx]["close"] *= 3.2

    res_orig = run_causal_backtest(
        BacktestRunRequest(
            symbol="TCS",
            strategy=StrategyType.RSI_MEAN_REVERSION,
            candles=[CandleInput(**c) for c in candles_orig],
        )
    )
    res_pert = run_causal_backtest(
        BacktestRunRequest(
            symbol="TCS",
            strategy=StrategyType.RSI_MEAN_REVERSION,
            candles=[CandleInput(**c) for c in candles_perturbed],
        )
    )

    for i in range(cutoff + 1):
        assert res_orig.equity_curve[i].equity == res_pert.equity_curve[i].equity
        assert res_orig.equity_curve[i].drawdown_pct == res_pert.equity_curve[i].drawdown_pct

    cutoff_ts = candles_orig[cutoff]["timestamp"]
    trades_orig_prefix = [t for t in res_orig.trades if t.exit_timestamp <= cutoff_ts]
    trades_pert_prefix = [t for t in res_pert.trades if t.exit_timestamp <= cutoff_ts]
    assert trades_orig_prefix == trades_pert_prefix


def test_quarantine_partition_candles_strictly_rejected():
    candles = _generate_wave_candles(80, start_year=2026)
    # _generate_wave_candles starting 2026-01-02 reaches 2026-03-22 -> inject one quarantined date 2026-08-01
    candles[-1]["timestamp"] = "2026-08-01T09:15:00Z"

    with pytest.raises(QuarantineViolationError):
        run_causal_backtest(
            BacktestRunRequest(
                symbol="INFY",
                strategy=StrategyType.MACD_MOMENTUM,
                candles=[CandleInput(**c) for c in candles],
            )
        )

    res = client.post(
        "/api/backtesting/run",
        json={
            "symbol": "INFY",
            "strategy": "MACD_MOMENTUM",
            "candles": candles,
        },
    )
    assert res.status_code == 422


def test_api_backtesting_run_endpoint_macd_and_bollinger():
    candles = _generate_wave_candles(140)
    res = client.post(
        "/api/backtesting/run",
        json={
            "symbol": "HDFCBANK",
            "strategy": "BOLLINGER_BREAKOUT",
            "candles": candles,
            "initial_capital": 250000,
            "stop_loss_pct": 4.0,
            "take_profit_pct": 10.0,
        },
    )
    assert res.status_code == 200, res.text
    data = res.json()
    assert data["symbol"] == "HDFCBANK"
    assert data["strategy"] == "BOLLINGER_BREAKOUT"
    assert data["metrics"]["initial_capital"] == 250000.0
    assert "sharpe_ratio" in data["metrics"]


def test_profit_factor_zero_losses_returns_none_with_status():
    """Zero losing trades must report profit_factor=None and UNDEFINED_NO_LOSSES (never rupee profit)."""
    base = datetime(2024, 1, 2, 3, 45, tzinfo=timezone.utc)
    # 70-bar flat base then sharp rising trend so SMA 20/50 enters and ends profitable without a loss
    candles = []
    for i in range(110):
        price = 1000.0 if i < 55 else 1000.0 + (i - 54) * 15.0
        candles.append(
            CandleInput(
                timestamp=(base + timedelta(days=i)).isoformat(),
                open=price,
                high=price + 2.0,
                low=price - 2.0,
                close=price + 1.0,
                volume=100000,
            )
        )

    res = run_causal_backtest(
        BacktestRunRequest(
            symbol="WINONLY",
            strategy=StrategyType.SMA_CROSSOVER,
            candles=candles,
            stop_loss_pct=20.0,
            take_profit_pct=200.0,
        )
    )
    assert res.metrics.total_trades >= 1
    assert res.metrics.losing_trades == 0
    assert res.metrics.profit_factor is None
    assert res.metrics.profit_factor_status == "UNDEFINED_NO_LOSSES"


def test_profit_factor_zero_winning_trades_returns_zero():
    """All losing trades (zero winning trades) must compute profit_factor == 0.0."""
    base = datetime(2024, 1, 2, 3, 45, tzinfo=timezone.utc)
    candles = []
    # Trigger entry around bar 55 then drop sharply so stop-loss realizes a single losing trade
    for i in range(95):
        if i < 52:
            p = 1000.0
        elif i < 58:
            p = 1000.0 + (i - 51) * 12.0
        else:
            p = max(400.0, 1072.0 - (i - 57) * 35.0)
        candles.append(
            CandleInput(
                timestamp=(base + timedelta(days=i)).isoformat(),
                open=p,
                high=p + 1.0,
                low=p - 1.0,
                close=p,
                volume=100000,
            )
        )

    res = run_causal_backtest(
        BacktestRunRequest(
            symbol="LOSEONLY",
            strategy=StrategyType.SMA_CROSSOVER,
            candles=candles,
            stop_loss_pct=5.0,
            take_profit_pct=80.0,
        )
    )
    assert res.metrics.total_trades >= 1
    assert res.metrics.winning_trades == 0
    assert res.metrics.losing_trades >= 1
    assert res.metrics.profit_factor == 0.0
    assert res.metrics.profit_factor_status == "COMPUTED"


def test_benchmark_partial_and_empty_overlap_alignment():
    """Partial benchmark overlap uses exact same endpoints; empty overlap reports UNAVAILABLE."""
    candles = _generate_wave_candles(120, start_year=2024)
    # Partial benchmark covering only bars 30..90
    partial_bench = [
        {
            "timestamp": candles[i]["timestamp"],
            "open": 20000.0 + (i - 30) * 50.0,
            "high": 20050.0 + (i - 30) * 50.0,
            "low": 19950.0 + (i - 30) * 50.0,
            "close": 20000.0 + (i - 30) * 50.0,
            "volume": 100000,
        }
        for i in range(30, 91)
    ]

    res_partial = run_causal_backtest(
        BacktestRunRequest(
            symbol="TCS",
            strategy=StrategyType.SMA_CROSSOVER,
            candles=[CandleInput(**c) for c in candles],
            benchmark_candles=[CandleInput(**b) for b in partial_bench],
        )
    )
    assert res_partial.metrics.benchmark_status == "PARTIAL_OVERLAP"
    assert res_partial.equity_curve[0].benchmark_equity is None
    assert res_partial.equity_curve[30].benchmark_equity is not None
    assert res_partial.equity_curve[-1].benchmark_equity is None

    expected_bench_ret = round(((23000.0 - 20000.0) / 20000.0) * 100.0, 4)
    assert res_partial.metrics.benchmark_return_pct == expected_bench_ret
    eq_start = res_partial.equity_curve[30].equity
    eq_end = res_partial.equity_curve[90].equity
    expected_alpha = round(((eq_end - eq_start) / eq_start) * 100.0 - expected_bench_ret, 4)
    assert res_partial.metrics.alpha_pct == expected_alpha

    # Empty date overlap -> benchmark UNAVAILABLE
    disjoint_bench = [
        {
            "timestamp": (datetime(2023, 1, 2, tzinfo=timezone.utc) + timedelta(days=i)).isoformat(),
            "open": 18000.0,
            "high": 18050.0,
            "low": 17950.0,
            "close": 18010.0,
            "volume": 100000,
        }
        for i in range(10)
    ]
    res_empty = run_causal_backtest(
        BacktestRunRequest(
            symbol="TCS",
            strategy=StrategyType.SMA_CROSSOVER,
            candles=[CandleInput(**c) for c in candles],
            benchmark_candles=[CandleInput(**b) for b in disjoint_bench],
        )
    )
    assert res_empty.metrics.benchmark_status == "UNAVAILABLE"
    assert res_empty.metrics.benchmark_return_pct is None
    assert res_empty.metrics.alpha_pct is None


def test_quarantine_boundary_crossing_without_in_range_timestamps_rejected():
    """Candles straddling pre- and post-quarantine dates must NOT stitch across the quarantine gap."""
    pre = _generate_wave_candles(40, start_year=2025)
    base_post = datetime(2026, 11, 15, 3, 45, tzinfo=timezone.utc)
    post = [
        {
            "timestamp": (base_post + timedelta(days=i)).isoformat(),
            "open": 1300.0,
            "high": 1310.0,
            "low": 1290.0,
            "close": 1305.0,
            "volume": 500000,
        }
        for i in range(40)
    ]
    stitched = pre + post

    with pytest.raises(QuarantineViolationError):
        run_causal_backtest(
            BacktestRunRequest(
                symbol="INFY",
                strategy=StrategyType.SMA_CROSSOVER,
                candles=[CandleInput(**c) for c in stitched],
            )
        )

    res = client.post(
        "/api/backtesting/run",
        json={"symbol": "INFY", "strategy": "SMA_CROSSOVER", "candles": stitched},
    )
    assert res.status_code == 422
