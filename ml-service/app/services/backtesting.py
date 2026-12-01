"""
StockSense AI — Causal Walk-Forward Strategy Backtesting Engine (Phase 2 Milestone 3)

Strictly enforces zero look-ahead bias:
- Indicators at bar t depend ONLY on bars [0..t] (causal rolling windows).
- Signal computed after bar t close executes at bar t+1 OPEN (or SL/TP intrabar on t).
- Quarantine partition observations [2026-07-14 .. 2026-11-09] are strictly rejected.
"""

from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Tuple
import math
import numpy as np
import pandas as pd

from app.schemas.backtesting import (
    BacktestMetrics,
    BacktestRunRequest,
    BacktestRunResponse,
    EquityCurvePoint,
    StrategyType,
    TradeRecord,
)
from app.services.indicators import (
    calculate_bollinger_bands,
    calculate_macd,
    calculate_rsi,
    calculate_sma,
    normalize_candles_timestamps,
)

QUARANTINE_START_UTC = datetime(2026, 7, 14, 0, 0, 0, tzinfo=timezone.utc)
QUARANTINE_END_UTC = datetime(2026, 11, 9, 23, 59, 59, 999999, tzinfo=timezone.utc)


class QuarantineViolationError(ValueError):
    """Raised when candle timestamps fall inside quarantined Phase 5C.3 partition."""


def _assert_no_quarantined_bars(timestamps: List[str]) -> None:
    if not timestamps:
        return
    parsed = pd.to_datetime(timestamps, utc=True, format="mixed")
    in_quarantine = (parsed >= QUARANTINE_START_UTC) & (parsed <= QUARANTINE_END_UTC)
    if bool(in_quarantine.any()):
        raise QuarantineViolationError(
            "Backtest rejected: input bars intersect quarantined Phase 5C.3 date range (2026-07-14 to 2026-11-09)."
        )
    if parsed.min() < QUARANTINE_START_UTC and parsed.max() > QUARANTINE_END_UTC:
        raise QuarantineViolationError(
            "Backtest rejected: candle span crosses quarantined Phase 5C.3 partition (2026-07-14 to 2026-11-09); cannot stitch disconnected periods."
        )


def _compute_signals(
    strategy: StrategyType,
    closes: np.ndarray,
    params: Dict[str, Any],
) -> Tuple[np.ndarray, np.ndarray, int]:
    """
    Computes strictly causal boolean arrays (enter_signal[t], exit_signal[t])
    and the minimum warmup index before trading is permitted.
    """
    n = len(closes)
    enter = np.zeros(n, dtype=bool)
    exit_sig = np.zeros(n, dtype=bool)

    if strategy == StrategyType.SMA_CROSSOVER:
        fast_p = int(params.get("fast_period", 20))
        slow_p = int(params.get("slow_period", 50))
        if fast_p <= 0 or slow_p <= fast_p:
            raise ValueError("SMA_CROSSOVER requires 0 < fast_period < slow_period.")
        sma_fast = calculate_sma(closes, fast_p)
        sma_slow = calculate_sma(closes, slow_p)
        warmup = slow_p
        for t in range(warmup, n):
            if np.isfinite(sma_fast[t]) and np.isfinite(sma_slow[t]) and np.isfinite(sma_fast[t - 1]) and np.isfinite(sma_slow[t - 1]):
                if sma_fast[t] > sma_slow[t] and sma_fast[t - 1] <= sma_slow[t - 1]:
                    enter[t] = True
                elif sma_fast[t] < sma_slow[t]:
                    exit_sig[t] = True
        return enter, exit_sig, warmup

    if strategy == StrategyType.RSI_MEAN_REVERSION:
        period = int(params.get("rsi_period", 14))
        oversold = float(params.get("oversold", 35.0))
        overbought = float(params.get("overbought", 65.0))
        if not (0 < oversold < overbought < 100):
            raise ValueError("RSI_MEAN_REVERSION requires 0 < oversold < overbought < 100.")
        rsi = calculate_rsi(closes, period=period)
        warmup = period + 1
        for t in range(warmup, n):
            if np.isfinite(rsi[t]):
                if rsi[t] < oversold:
                    enter[t] = True
                elif rsi[t] > overbought:
                    exit_sig[t] = True
        return enter, exit_sig, warmup

    if strategy == StrategyType.MACD_MOMENTUM:
        fast_p = int(params.get("macd_fast", 12))
        slow_p = int(params.get("macd_slow", 26))
        sig_p = int(params.get("macd_signal", 9))
        _, _, hist = calculate_macd(closes, fast=fast_p, slow=slow_p, signal=sig_p)
        warmup = slow_p + sig_p
        for t in range(warmup, n):
            if np.isfinite(hist[t]) and np.isfinite(hist[t - 1]):
                if hist[t] > 0 and hist[t - 1] <= 0:
                    enter[t] = True
                elif hist[t] < 0:
                    exit_sig[t] = True
        return enter, exit_sig, warmup

    if strategy == StrategyType.BOLLINGER_BREAKOUT:
        period = int(params.get("bb_period", 20))
        num_std = float(params.get("bb_std", 2.0))
        upper, middle, _, _, _ = calculate_bollinger_bands(closes, period=period, num_std=num_std)
        warmup = period
        for t in range(warmup, n):
            if np.isfinite(upper[t]) and np.isfinite(middle[t]):
                if closes[t] > upper[t]:
                    enter[t] = True
                elif closes[t] < middle[t]:
                    exit_sig[t] = True
        return enter, exit_sig, warmup

    raise ValueError(f"Unsupported strategy type: {strategy}")


def run_causal_backtest(req: BacktestRunRequest) -> BacktestRunResponse:
    """
    Executes a deterministic causal long-only walk-forward backtest with
    slippage, Indian brokerage + STT cost accounting, and optional benchmark comparison.
    """
    raw_df = pd.DataFrame([c.model_dump() for c in req.candles])
    df = normalize_candles_timestamps(raw_df)
    _assert_no_quarantined_bars(df["timestamp"].tolist())

    n = len(df)
    if n < 60:
        raise ValueError("At least 60 chronological candles are required for strategy backtesting.")

    opens = df["open"].to_numpy(dtype=float)
    highs = df["high"].to_numpy(dtype=float)
    lows = df["low"].to_numpy(dtype=float)
    closes = df["close"].to_numpy(dtype=float)
    timestamps = df["timestamp"].tolist()

    enter_sig, exit_sig, warmup = _compute_signals(req.strategy, closes, req.params)
    if n <= warmup + 2:
        raise ValueError(f"Strategy warmup ({warmup}) leaves insufficient bars ({n}) for simulation.")

    # Align optional benchmark closes by UTC date (YYYY-MM-DD) without forward leak
    bench_map: Dict[str, float] = {}
    if req.benchmark_candles and len(req.benchmark_candles) > 0:
        b_df = normalize_candles_timestamps(pd.DataFrame([c.model_dump() for c in req.benchmark_candles]))
        _assert_no_quarantined_bars(b_df["timestamp"].tolist())
        b_dates = pd.to_datetime(b_df["timestamp"], utc=True, format="mixed").dt.strftime("%Y-%m-%d").tolist()
        for d_str, b_close in zip(b_dates, b_df["close"].tolist()):
            bench_map[d_str] = float(b_close)

    candle_dates = pd.to_datetime(timestamps, utc=True, format="mixed").strftime("%Y-%m-%d").tolist()

    slippage_rate = req.slippage_bps / 10000.0
    buy_fee_rate = req.brokerage_bps / 10000.0
    sell_fee_rate = (req.brokerage_bps + req.stt_bps) / 10000.0
    pos_frac = req.position_size_pct / 100.0

    cash = float(req.initial_capital)
    shares = 0
    entry_price = 0.0
    entry_ts = ""
    entry_cost_paid = 0.0
    pending_action: Optional[str] = None  # "BUY" or "SELL" scheduled from bar t-1 -> executes at open[t]

    trades: List[TradeRecord] = []
    equity_series: List[float] = []
    drawdown_series: List[float] = []
    peak_equity = float(req.initial_capital)
    total_costs = 0.0

    for t in range(n):
        # 1. Execute scheduled T+1 OPEN order decided at bar t-1 close
        if pending_action == "BUY" and shares == 0:
            raw_exec = opens[t]
            exec_price = raw_exec * (1.0 + slippage_rate)
            alloc_cash = cash * pos_frac
            per_share_cash_needed = exec_price * (1.0 + buy_fee_rate)
            qty = int(math.floor(alloc_cash / per_share_cash_needed)) if per_share_cash_needed > 0 else 0
            if qty > 0:
                notional = qty * exec_price
                fee = notional * buy_fee_rate
                slip_cost = qty * (exec_price - raw_exec)
                cash -= (notional + fee)
                shares = qty
                entry_price = exec_price
                entry_ts = timestamps[t]
                entry_cost_paid = fee + slip_cost
                total_costs += (fee + slip_cost)
            pending_action = None

        elif pending_action == "SELL" and shares > 0:
            raw_exec = opens[t]
            exec_price = raw_exec * (1.0 - slippage_rate)
            notional = shares * exec_price
            fee = notional * sell_fee_rate
            slip_cost = shares * (raw_exec - exec_price)
            cash += (notional - fee)

            gross_pnl = (exec_price - entry_price) * shares
            trade_costs = entry_cost_paid + fee + slip_cost
            # Note: gross_pnl already used slipped entry/exit prices; record explicit fee/slippage clearly
            pure_gross = (raw_exec - (entry_price / (1.0 + slippage_rate))) * shares if (1.0 + slippage_rate) > 0 else gross_pnl
            net_pnl = pure_gross - trade_costs
            ret_pct = ((exec_price - entry_price) / entry_price) * 100.0 if entry_price > 0 else 0.0

            total_costs += (fee + slip_cost)
            trades.append(
                TradeRecord(
                    trade_number=len(trades) + 1,
                    entry_timestamp=entry_ts,
                    exit_timestamp=timestamps[t],
                    entry_price=round(entry_price, 4),
                    exit_price=round(exec_price, 4),
                    quantity=shares,
                    gross_pnl=round(pure_gross, 2),
                    transaction_costs=round(trade_costs, 2),
                    net_pnl=round(net_pnl, 2),
                    return_pct=round(ret_pct, 4),
                    exit_reason="SIGNAL_EXIT",
                )
            )
            shares = 0
            entry_price = 0.0
            entry_ts = ""
            entry_cost_paid = 0.0
            pending_action = None

        # 2. Evaluate conservative intrabar Stop-Loss / Take-Profit while holding on bar t
        if shares > 0:
            sl_price = entry_price * (1.0 - req.stop_loss_pct / 100.0) if req.stop_loss_pct else None
            tp_price = entry_price * (1.0 + req.take_profit_pct / 100.0) if req.take_profit_pct else None

            triggered_reason: Optional[str] = None
            raw_exit: Optional[float] = None

            if sl_price is not None and lows[t] <= sl_price:
                triggered_reason = "STOP_LOSS"
                raw_exit = min(opens[t], sl_price) if opens[t] < sl_price else sl_price
            elif tp_price is not None and highs[t] >= tp_price:
                triggered_reason = "TAKE_PROFIT"
                raw_exit = max(opens[t], tp_price) if opens[t] > tp_price else tp_price

            if triggered_reason and raw_exit is not None:
                exec_price = raw_exit * (1.0 - slippage_rate)
                notional = shares * exec_price
                fee = notional * sell_fee_rate
                slip_cost = shares * (raw_exit - exec_price)
                cash += (notional - fee)

                pure_gross = (raw_exit - (entry_price / (1.0 + slippage_rate))) * shares
                trade_costs = entry_cost_paid + fee + slip_cost
                net_pnl = pure_gross - trade_costs
                ret_pct = ((exec_price - entry_price) / entry_price) * 100.0 if entry_price > 0 else 0.0

                total_costs += (fee + slip_cost)
                trades.append(
                    TradeRecord(
                        trade_number=len(trades) + 1,
                        entry_timestamp=entry_ts,
                        exit_timestamp=timestamps[t],
                        entry_price=round(entry_price, 4),
                        exit_price=round(exec_price, 4),
                        quantity=shares,
                        gross_pnl=round(pure_gross, 2),
                        transaction_costs=round(trade_costs, 2),
                        net_pnl=round(net_pnl, 2),
                        return_pct=round(ret_pct, 4),
                        exit_reason=triggered_reason,
                    )
                )
                shares = 0
                entry_price = 0.0
                entry_ts = ""
                entry_cost_paid = 0.0
                pending_action = None

        # 3. Mark-to-market equity at bar t close
        mtm_equity = cash + shares * closes[t]
        peak_equity = max(peak_equity, mtm_equity)
        dd_pct = ((mtm_equity - peak_equity) / peak_equity) * 100.0 if peak_equity > 0 else 0.0
        equity_series.append(mtm_equity)
        drawdown_series.append(dd_pct)

        # 4. Schedule next-bar order from strictly causal bar t close signal
        if t < n - 1:
            if shares == 0 and enter_sig[t]:
                pending_action = "BUY"
            elif shares > 0 and exit_sig[t]:
                pending_action = "SELL"

    # Close open position cleanly at final bar close for accounting completeness if still held
    if shares > 0:
        raw_exec = closes[-1]
        exec_price = raw_exec * (1.0 - slippage_rate)
        notional = shares * exec_price
        fee = notional * sell_fee_rate
        slip_cost = shares * (raw_exec - exec_price)
        cash += (notional - fee)

        pure_gross = (raw_exec - (entry_price / (1.0 + slippage_rate))) * shares
        trade_costs = entry_cost_paid + fee + slip_cost
        net_pnl = pure_gross - trade_costs
        ret_pct = ((exec_price - entry_price) / entry_price) * 100.0 if entry_price > 0 else 0.0
        total_costs += (fee + slip_cost)
        trades.append(
            TradeRecord(
                trade_number=len(trades) + 1,
                entry_timestamp=entry_ts,
                exit_timestamp=timestamps[-1],
                entry_price=round(entry_price, 4),
                exit_price=round(exec_price, 4),
                quantity=shares,
                gross_pnl=round(pure_gross, 2),
                transaction_costs=round(trade_costs, 2),
                net_pnl=round(net_pnl, 2),
                return_pct=round(ret_pct, 4),
                exit_reason="END_OF_WINDOW",
            )
        )
        shares = 0
        equity_series[-1] = cash
        peak_equity = max(peak_equity, cash)
        drawdown_series[-1] = ((cash - peak_equity) / peak_equity) * 100.0 if peak_equity > 0 else 0.0

    final_equity = float(equity_series[-1])
    total_return_pct = ((final_equity - req.initial_capital) / req.initial_capital) * 100.0
    years = max(1.0 / 252.0, n / 252.0)
    cagr_pct = (((final_equity / req.initial_capital) ** (1.0 / years)) - 1.0) * 100.0 if final_equity > 0 else -100.0
    max_drawdown_pct = abs(min(drawdown_series)) if drawdown_series else 0.0

    eq_arr = np.asarray(equity_series, dtype=float)
    daily_rets = np.diff(eq_arr) / np.where(eq_arr[:-1] > 0, eq_arr[:-1], 1.0)
    ret_std = float(np.std(daily_rets, ddof=1)) if len(daily_rets) > 1 else 0.0
    sharpe_ratio = (float(np.mean(daily_rets)) / ret_std) * math.sqrt(252.0) if ret_std > 1e-12 else 0.0

    total_trades = len(trades)
    wins = [tr for tr in trades if tr.net_pnl > 0]
    losses = [tr for tr in trades if tr.net_pnl <= 0]
    win_rate_pct = (len(wins) / total_trades) * 100.0 if total_trades > 0 else 0.0

    gross_profit = sum(tr.net_pnl for tr in wins)
    gross_loss = abs(sum(tr.net_pnl for tr in losses))
    if total_trades == 0:
        profit_factor = None
        profit_factor_status = "NO_TRADES"
    elif gross_loss <= 1e-9:
        profit_factor = None
        profit_factor_status = "UNDEFINED_NO_LOSSES"
    else:
        profit_factor = round(gross_profit / gross_loss, 4)
        profit_factor_status = "COMPUTED"

    # Compute exact overlapping date interval for benchmark alignment (zero synthetic fill)
    matched_indices = [
        idx for idx, d_str in enumerate(candle_dates)
        if d_str in bench_map and bench_map[d_str] > 0
    ]
    bench_equities: List[Optional[float]] = [None] * n
    benchmark_return_pct: Optional[float] = None
    alpha_pct: Optional[float] = None
    benchmark_status = "UNAVAILABLE"

    if len(matched_indices) >= 2:
        i0 = matched_indices[0]
        i1 = matched_indices[-1]
        base_bench = bench_map[candle_dates[i0]]
        end_bench = bench_map[candle_dates[i1]]
        base_strat_eq = float(equity_series[i0])

        for idx in matched_indices:
            bench_equities[idx] = round(base_strat_eq * (bench_map[candle_dates[idx]] / base_bench), 2)

        benchmark_return_pct = round(((end_bench - base_bench) / base_bench) * 100.0, 4)
        strat_overlap_ret = (
            ((float(equity_series[i1]) - base_strat_eq) / base_strat_eq) * 100.0
            if base_strat_eq > 0
            else 0.0
        )
        alpha_pct = round(strat_overlap_ret - benchmark_return_pct, 4)
        benchmark_status = "FULL_OVERLAP" if len(matched_indices) == n else "PARTIAL_OVERLAP"

    curve = [
        EquityCurvePoint(
            timestamp=timestamps[i],
            equity=round(equity_series[i], 2),
            benchmark_equity=bench_equities[i],
            drawdown_pct=round(abs(drawdown_series[i]), 4),
        )
        for i in range(n)
    ]

    metrics = BacktestMetrics(
        initial_capital=round(req.initial_capital, 2),
        final_equity=round(final_equity, 2),
        total_return_pct=round(total_return_pct, 4),
        cagr_pct=round(cagr_pct, 4),
        max_drawdown_pct=round(max_drawdown_pct, 4),
        sharpe_ratio=round(sharpe_ratio, 4),
        win_rate_pct=round(win_rate_pct, 4),
        profit_factor=profit_factor,
        profit_factor_status=profit_factor_status,
        total_trades=total_trades,
        winning_trades=len(wins),
        losing_trades=len(losses),
        total_transaction_costs=round(total_costs, 2),
        benchmark_symbol=req.benchmark_symbol,
        benchmark_status=benchmark_status,
        benchmark_return_pct=benchmark_return_pct,
        alpha_pct=alpha_pct,
    )

    return BacktestRunResponse(
        symbol=req.symbol.upper().strip(),
        strategy=req.strategy,
        bars_analyzed=n,
        warmup_bars=warmup,
        metrics=metrics,
        trades=trades,
        equity_curve=curve,
    )
