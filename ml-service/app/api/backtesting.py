"""
StockSense AI — Causal Strategy Backtesting API Endpoints (Phase 2 Milestone 3)
"""

from fastapi import APIRouter, HTTPException, status

from app.schemas.backtesting import BacktestRunRequest, BacktestRunResponse
from app.services.backtesting import QuarantineViolationError, run_causal_backtest

router = APIRouter(prefix="/api/backtesting", tags=["Causal Strategy Backtesting"])


@router.post(
    "/run",
    response_model=BacktestRunResponse,
    status_code=status.HTTP_200_OK,
    summary="Execute Walk-Forward Causal Equity Strategy Backtest",
)
async def execute_backtest_endpoint(payload: BacktestRunRequest) -> BacktestRunResponse:
    """
    Executes a strictly causal walk-forward strategy simulation (T+1 Open execution)
    with NSE/BSE brokerage, STT, slippage, SL/TP, and optional benchmark comparison.
    """
    try:
        return run_causal_backtest(payload)
    except QuarantineViolationError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=str(exc),
        )
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
        )
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Backtest execution failed: {str(exc)}",
        )
