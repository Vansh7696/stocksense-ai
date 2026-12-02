/**
 * StockSense AI — Phase 3 Milestone 3: AI Research Assistant Controller
 */

import assistantService from '../services/assistant/assistant.service.js';

export async function createConversationHandler(req, res, next) {
  try {
    const { title, stockId, symbol, exchange, metadata } = req.body || {};
    const conversation = await assistantService.createConversation({
      userId: req.user.id,
      title,
      stockIdentifier: stockId || symbol || null,
      exchange: exchange || null,
      metadata,
    });

    return res.status(201).json({
      success: true,
      data: { conversation },
      meta: {
        correlationId: req.correlationId,
        timestamp: new Date().toISOString(),
      },
    });
  } catch (err) {
    return next(err);
  }
}

export async function listConversationsHandler(req, res, next) {
  try {
    const { search, limit, offset } = req.query;
    const result = await assistantService.listConversations({
      userId: req.user.id,
      search,
      limit,
      offset,
    });

    return res.status(200).json({
      success: true,
      data: result,
      meta: {
        correlationId: req.correlationId,
        timestamp: new Date().toISOString(),
      },
    });
  } catch (err) {
    return next(err);
  }
}

export async function getConversationByIdHandler(req, res, next) {
  try {
    const { id } = req.params;
    const { limit } = req.query;
    const conversation = await assistantService.getConversationById({
      userId: req.user.id,
      conversationId: id,
      messageLimit: limit,
    });

    return res.status(200).json({
      success: true,
      data: { conversation },
      meta: {
        correlationId: req.correlationId,
        timestamp: new Date().toISOString(),
      },
    });
  } catch (err) {
    return next(err);
  }
}

export async function updateConversationHandler(req, res, next) {
  try {
    const { id } = req.params;
    const { title, stockId, symbol, exchange } = req.body || {};
    const hasStockField = Object.prototype.hasOwnProperty.call(req.body || {}, 'stockId')
      || Object.prototype.hasOwnProperty.call(req.body || {}, 'symbol');

    const conversation = await assistantService.updateConversation({
      userId: req.user.id,
      conversationId: id,
      title,
      stockIdentifier: hasStockField ? (stockId ?? symbol ?? null) : undefined,
      exchange,
    });

    return res.status(200).json({
      success: true,
      data: { conversation },
      meta: {
        correlationId: req.correlationId,
        timestamp: new Date().toISOString(),
      },
    });
  } catch (err) {
    return next(err);
  }
}

export async function deleteConversationHandler(req, res, next) {
  try {
    const { id } = req.params;
    const result = await assistantService.deleteConversation({
      userId: req.user.id,
      conversationId: id,
    });

    return res.status(200).json({
      success: true,
      data: result,
      meta: {
        correlationId: req.correlationId,
        timestamp: new Date().toISOString(),
      },
    });
  } catch (err) {
    return next(err);
  }
}

export async function sendConversationMessageHandler(req, res, next) {
  try {
    const { id } = req.params;
    const { content, message, stockId, symbol, exchange } = req.body || {};
    const text = content !== undefined ? content : message;

    const result = await assistantService.sendConversationMessage({
      userId: req.user.id,
      conversationId: id,
      content: text,
      stockIdentifier: stockId || symbol || null,
      exchange: exchange || null,
      correlationId: req.correlationId,
    });

    return res.status(201).json({
      success: true,
      data: result,
      meta: {
        correlationId: req.correlationId,
        timestamp: new Date().toISOString(),
      },
    });
  } catch (err) {
    return next(err);
  }
}

export default {
  createConversationHandler,
  listConversationsHandler,
  getConversationByIdHandler,
  updateConversationHandler,
  deleteConversationHandler,
  sendConversationMessageHandler,
};
