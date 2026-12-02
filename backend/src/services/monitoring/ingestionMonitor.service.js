/**
 * StockSense AI — Phase 3 Milestone 1: Ingestion & Queue Telemetry Service
 * Aggregates PostgreSQL DataSourceLog history and live failed BullMQ jobs across workers.
 */

import defaultPrisma from '../../config/prisma.js';
import { getMarketDataQueue } from '../../queues/marketData.queue.js';
import { getAlertQueue } from '../../queues/alert.queue.js';
import fundamentalsService from '../fundamentals.service.js';
import newsService from '../news.service.js';

export async function getIngestionHistoryAndFailedJobs({
  operation = null,
  status = null,
  limit = 50,
  prismaClient = defaultPrisma,
  marketQueue = null,
  alertQueue = null,
} = {}) {
  const safeLimit = Math.max(1, Math.min(200, Number(limit) || 50));
  const where = {};
  if (operation) where.operation = String(operation).trim().toUpperCase();
  if (status) where.status = String(status).trim().toUpperCase();

  const [logs, failedMarketJobs, failedAlertJobs, fundamentalsFreshness, newsFreshness] =
    await Promise.all([
      prismaClient.dataSourceLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: safeLimit,
      }),
      (async () => {
        try {
          const q = marketQueue || getMarketDataQueue();
          if (typeof q?.getFailed !== 'function') return [];
          const failed = await q.getFailed(0, 25);
          return failed.map((j) => ({
            queue: 'marketData',
            jobId: j.id,
            name: j.name,
            data: j.data,
            attemptsMade: j.attemptsMade,
            failedReason: j.failedReason,
            timestamp: j.timestamp ? new Date(j.timestamp).toISOString() : null,
            finishedOn: j.finishedOn ? new Date(j.finishedOn).toISOString() : null,
          }));
        } catch {
          return [];
        }
      })(),
      (async () => {
        try {
          const q = alertQueue || getAlertQueue();
          if (typeof q?.getFailed !== 'function') return [];
          const failed = await q.getFailed(0, 25);
          return failed.map((j) => ({
            queue: 'alert',
            jobId: j.id,
            name: j.name,
            data: j.data,
            attemptsMade: j.attemptsMade,
            failedReason: j.failedReason,
            timestamp: j.timestamp ? new Date(j.timestamp).toISOString() : null,
            finishedOn: j.finishedOn ? new Date(j.finishedOn).toISOString() : null,
          }));
        } catch {
          return [];
        }
      })(),
      fundamentalsService.getFundamentalsFreshnessSummary().catch(() => null),
      newsService.getNewsFreshnessSummary().catch(() => null),
    ]);

  return {
    totalLogsReturned: logs.length,
    ingestionLogs: logs.map((l) => ({
      id: l.id,
      provider: l.provider,
      operation: l.operation,
      status: l.status,
      recordsProcessed: l.recordsProcessed,
      errorMessage: l.errorMessage,
      executionTimeMs: l.executionTimeMs,
      createdAt: l.createdAt instanceof Date ? l.createdAt.toISOString() : String(l.createdAt),
    })),
    failedJobsCount: failedMarketJobs.length + failedAlertJobs.length,
    failedJobs: [...failedMarketJobs, ...failedAlertJobs],
    freshness: {
      fundamentals: fundamentalsFreshness,
      news: newsFreshness,
    },
  };
}

export default {
  getIngestionHistoryAndFailedJobs,
};
