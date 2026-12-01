"""
StockSense AI — Pydantic Schemas for Causal Strategy Backtesting Engine (Phase 2 Milestone 3)
"""

from enum import Enum
from typing import Any, Dict, List, Optional
from pydantic import BaseModel, ConfigDict, Field


class StrategyType(str, Enum):
    SMA_CROSSOVER = "SMA_CROSSOVER"
    RSI_MEAN_REVERSION = "RSI_MEAN_REVERSION"
    MACD_MOMENTUM = "MACD_MOMENTUM"
    BOLLINGER_BREAKOUT = "BOLLINGER_BREAKOUT"


class CandleInput(BaseModel):
    timestamp: str
    open: float = Field(..., gt=0)
    high: float = Field(..., gt=0)
    low: float = Field(..., gt=0)
    close: float = Field(..., gt=0)
    volume: float = Field(..., ge=0)


class BacktestRunRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    symbol: str = Field(..., min_length=1, max_length=32)
    strategy: StrategyType = Field(default=StrategyType.SMA_CROSSOVER)
    candles: List[CandleInput] = Field(..., min_length=60)
    benchmark_candles: Optional[List[CandleInput]] = Field(default=None)
    benchmark_symbol: str = Field(default="NIFTY 50")
    initial_capital: float = Field(default=100000.0, gt=0, le=1000000000.0)
    position_size_pct: float = Field(default=95.0, gt=0, le=100.0)
    slippage_bps: float = Field(default=5.0, ge=0.0, le=200.0)
    brokerage_bps: float = Field(default=5.0, ge=0.0, le=200.0)
    stt_bps: float = Field(default=10.0, ge=0.0, le=200.0)
    stop_loss_pct: Optional[float] = Field(default=5.0, gt=0.0, le=50.0)
    take_profit_pct: Optional[float] = Field(default=12.0, gt=0.0, le=200.0)
    params: Dict[str, Any] = Field(default_factory=dict)


class TradeRecord(BaseModel):
    trade_number: int
    side: str = "LONG"
    entry_timestamp: str
    exit_timestamp: str
    entry_price: float
    exit_price: float
    quantity: int
    gross_pnl: float
    transaction_costs: float
    net_pnl: float
    return_pct: float
    exit_reason: str


class EquityCurvePoint(BaseModel):
    timestamp: str
    equity: float
    benchmark_equity: Optional[float] = None
    drawdown_pct: float


class BacktestMetrics(BaseModel):
    initial_capital: float
    final_equity: float
    total_return_pct: float
    cagr_pct: float
    max_drawdown_pct: float
    sharpe_ratio: float
    win_rate_pct: float
    profit_factor: Optional[float] = None
    profit_factor_status: str = "NO_TRADES"
    total_trades: int
    winning_trades: int
    losing_trades: int
    total_transaction_costs: float
    benchmark_symbol: str
    benchmark_status: str = "UNAVAILABLE"
    benchmark_return_pct: Optional[float] = None
    alpha_pct: Optional[float] = None


class BacktestRunResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    symbol: str
    strategy: StrategyType
    causality_mode: str = "STRICT_T_PLUS_1_OPEN"
    bars_analyzed: int
    warmup_bars: int
    metrics: BacktestMetrics
    trades: List[TradeRecord]
    equity_curve: List[EquityCurvePoint]
