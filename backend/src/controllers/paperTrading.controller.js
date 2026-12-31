import * as paperTradingService from '../services/paperTrading.service.js';

export async function executePaperOrderHandler(req, res, next) {
  try {
    const headerIdempotencyKey = req.get('Idempotency-Key') || req.get('X-Idempotency-Key') || null;
    const body = req.body || {};
    const result = await paperTradingService.executePaperOrder(req.user.id, {
      ...body,
      idempotencyKey: body.idempotencyKey || headerIdempotencyKey || null,
    });

    return res.status(result.idempotentReplay ? 200 : 201).json({
      success: true,
      data: {
        idempotentReplay: result.idempotentReplay,
        order: result.order,
        portfolio: result.portfolio,
      },
      message: result.idempotentReplay
        ? 'Idempotent replay: returning existing simulated paper order.'
        : 'Simulated paper order executed successfully.',
    });
  } catch (err) {
    next(err);
  }
}

export async function listPaperOrdersHandler(req, res, next) {
  try {
    const data = await paperTradingService.listPaperOrders(req.user.id, {
      portfolioId: req.query?.portfolioId || null,
      symbol: req.query?.symbol || null,
      side: req.query?.side || null,
      status: req.query?.status || null,
      page: req.query?.page,
      limit: req.query?.limit,
    });

    return res.json({
      success: true,
      data: {
        ...data,
        disclosure: paperTradingService.PAPER_ORDER_DISCLOSURE,
      },
    });
  } catch (err) {
    next(err);
  }
}

export async function listVirtualCashLedgerHandler(req, res, next) {
  try {
    const data = await paperTradingService.listVirtualCashLedger(req.user.id, {
      portfolioId: req.query?.portfolioId || null,
      entryType: req.query?.entryType || null,
      page: req.query?.page,
      limit: req.query?.limit,
    });

    return res.json({
      success: true,
      data,
    });
  } catch (err) {
    next(err);
  }
}
