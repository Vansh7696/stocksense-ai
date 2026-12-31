#!/usr/bin/env node
/**
 * StockSense AI — Manual Incremental Market Sync Trigger
 *
 * Enqueues an immediate incremental historical OHLCV sync job via BullMQ
 * (consumed by `npm run worker`), or runs directly when `--direct` is passed.
 *
 * Usage:
 *   npm run sync:market
 *   npm run sync:market -- --symbols=HDFCBANK,RELIANCE
 *   npm run sync:market -- --direct
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../.env') });

import historicalIngestionService, { INITIAL_NSE_EQUITIES } from '../src/services/historical/historicalIngestion.service.js';
import { triggerManualMarketSync, closeMarketDataQueue } from '../src/queues/marketData.queue.js';
import { parseCanonicalIntervalList } from '../src/utils/intervals.js';
import prisma from '../src/config/prisma.js';
import redisClient from '../src/config/redis.js';

const args = process.argv.slice(2);
const isDirect = args.includes('--direct');
const isAllTimeframes = args.includes('--all-timeframes');
const symbolsArg = args.find((a) => a.startsWith('--symbols='));
const exchangeArg = args.find((a) => a.startsWith('--exchange='));
const intervalArg = args.find((a) => a.startsWith('--interval='));
const intervalsArg = args.find((a) => a.startsWith('--intervals='));

const symbols = symbolsArg
  ? symbolsArg.split('=')[1].split(',').map((s) => s.trim().toUpperCase()).filter(Boolean)
  : undefined;
const targetSymbols = symbols || INITIAL_NSE_EQUITIES;
const exchange = exchangeArg ? exchangeArg.split('=')[1].trim().toUpperCase() : 'NSE';
const rawIntervalsInput = intervalsArg
  ? intervalsArg.split('=')[1].trim()
  : (intervalArg ? intervalArg.split('=')[1].trim() : undefined);
const targetIntervals = parseCanonicalIntervalList(rawIntervalsInput, {
  allTimeframes: isAllTimeframes,
});

async function main() {
  try {
    if (isDirect) {
      const summaries = [];
      let anyFailed = false;
      for (const interval of targetIntervals) {
        const summary = await historicalIngestionService.ingest({
          symbols: targetSymbols,
          all: !symbols,
          exchange,
          interval,
          incremental: true,
        });
        if (summary.status === 'FAILED') anyFailed = true;
        summaries.push(summary);
      }
      console.log(JSON.stringify({ mode: 'DIRECT', intervals: targetIntervals, summaries }, null, 2));
      process.exit(anyFailed ? 1 : 0);
    }

    const jobs = [];
    for (const interval of targetIntervals) {
      const job = await triggerManualMarketSync({ symbols, exchange, interval });
      jobs.push({ jobId: job.id, interval });
    }
    console.log(JSON.stringify({
      mode: 'QUEUED',
      queue: 'stocksense-market-data-ingestion',
      jobs,
      symbols: targetSymbols,
      exchange,
      intervals: targetIntervals,
      note: 'Run "npm run worker" to consume queued jobs if worker process is not already running.',
    }, null, 2));
    process.exit(0);
  } catch (err) {
    console.error('Manual sync trigger failed:', err.message);
    process.exit(1);
  } finally {
    await closeMarketDataQueue().catch(() => {});
    if (redisClient && typeof redisClient.quit === 'function') {
      await redisClient.quit().catch(() => {});
    }
    await prisma.$disconnect().catch(() => {});
  }
}

main();
