import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SolanaCollector, type CollectionRunSummary } from './collector.js';
import {
  getBudgetConfiguration,
  maximumPlannedRequests,
  readMonthlyRequestUsage,
  reserveMonthlyBudget,
  settleMonthlyBudget,
  verifyMonthlyReservation,
} from './budget.js';
import {
  collectionExitCode,
  estimateLogicalCalls,
  getCollectorOptionsForMode,
  type CollectionMode,
} from './collection-modes.js';
import { persistCollectionRun } from './storage/integration.js';
import { readPoolAddresses } from './storage/pools.js';

async function main(): Promise<void> {
  const mode = parseMode(process.argv[2] ?? 'discovery');
  const configuration = getBudgetConfiguration(process.env);
  const dataRoot = process.env.AFTERPOOL_DATA_DIR
    ? path.resolve(process.env.AFTERPOOL_DATA_DIR)
    : await fs.mkdtemp(path.join(os.tmpdir(), 'afterpool-data-'));
  await fs.mkdir(dataRoot, { recursive: true });
  const poolAddresses = mode === 'discovery' ? [] : await readPoolAddresses(dataRoot);
  const collectorOptions = getCollectorOptionsForMode(mode, poolAddresses, configuration);
  const logicalCalls = estimateLogicalCalls(
    mode,
    poolAddresses.length,
    configuration.poolRefreshCap,
    configuration.ohlcvMaxPools,
    configuration.discoveryMaxPages,
  );
  const plannedRequests = maximumPlannedRequests(logicalCalls, configuration.maxRetries);
  const runId = process.env.AFTERPOOL_BUDGET_RESERVATION_ID ?? randomUUID();
  const month = new Date().toISOString().slice(0, 7);
  const reservationId = process.env.AFTERPOOL_BUDGET_RESERVATION_ID;
  let requestsUsedBeforeRun: number;

  if (reservationId) {
    const reservation = await verifyMonthlyReservation(
      dataRoot,
      month,
      reservationId,
      plannedRequests,
      configuration,
    );
    const recordedUsage = process.env.AFTERPOOL_REQUESTS_USED_BEFORE_RUN;
    requestsUsedBeforeRun = Number(recordedUsage);
    if (recordedUsage === undefined || !Number.isSafeInteger(requestsUsedBeforeRun)
      || requestsUsedBeforeRun < 0
      || requestsUsedBeforeRun + reservation.reservedRequests
        > configuration.monthlyLimit - configuration.safetyBuffer) {
      throw new Error('The recorded pre-run request usage is invalid or inconsistent with the reservation.');
    }
    const currentReservedUsage = await readMonthlyRequestUsage(dataRoot, month, false);
    if (currentReservedUsage !== requestsUsedBeforeRun + reservation.reservedRequests) {
      throw new Error('Monthly request-budget usage changed after reservation; refusing collection.');
    }
  } else {
    const reservation = await reserveMonthlyBudget(
      dataRoot,
      runId,
      month,
      plannedRequests,
      configuration,
      false,
    );
    requestsUsedBeforeRun = reservation.usage.requestsUsed;
    if (reservation.status === 'skipped_due_to_budget') {
      await reportStatus('skipped_due_to_budget');
      console.log(JSON.stringify({
        status: 'skipped_due_to_budget',
        reason: 'Configured monthly request safety limit reached.',
        remainingBeforeRun: reservation.usage.remainingBeforeRun,
      }));
      process.exitCode = 2;
      return;
    }
  }

  const scheduledFor = new Date();
  let collector: SolanaCollector | undefined;
  let summary: CollectionRunSummary;
  try {
    collector = SolanaCollector.fromEnvironment(process.env, {
      retryCount: configuration.maxRetries,
    });
    summary = await collector.collect({
      ...collectorOptions,
      now: () => scheduledFor,
    });
  } catch (error) {
    summary = {
      network: 'solana',
      scheduledFor: scheduledFor.toISOString(),
      startedAt: scheduledFor.toISOString(),
      completedAt: new Date().toISOString(),
      status: 'failed',
      refreshCap: configuration.poolRefreshCap,
      discoveryPagesRequested: configuration.discoveryMaxPages,
      discoveries: [],
      snapshots: [],
      ohlcv: [],
      apiRequestCount: collector?.client.apiRequestCount ?? 0,
      errors: [],
    };
    await persistCollectionRun(dataRoot, runId, summary, {
      configuredMonthlyLimit: configuration.monthlyLimit,
      requestsUsedBeforeRun,
    });
    await settleMonthlyBudget(dataRoot, runId, month, summary.apiRequestCount, summary.completedAt);
    await reportStatus('failed');
    console.error(redact(error instanceof Error ? error.message : 'AFTERPOOL collection failed.'));
    process.exitCode = 1;
    return;
  }
  await persistCollectionRun(dataRoot, runId, summary, {
    configuredMonthlyLimit: configuration.monthlyLimit,
    requestsUsedBeforeRun,
  });
  await settleMonthlyBudget(
    dataRoot,
    runId,
    month,
    summary.apiRequestCount,
    summary.completedAt,
  );
  await reportStatus(summary.status);

  console.log(JSON.stringify({
    status: summary.status,
    runId,
    dataRoot: process.env.AFTERPOOL_DATA_DIR ? dataRoot : '[temporary]',
    apiRequestCount: summary.apiRequestCount,
    discoveries: summary.discoveries.length,
    snapshots: summary.snapshots.length,
    ohlcvPools: summary.ohlcv.length,
    errors: summary.errors.length,
  }));
  process.exitCode = collectionExitCode(summary.status);
}

function parseMode(mode: string): CollectionMode {
  if (mode === 'discovery' || mode === 'snapshots' || mode === 'ohlcv'
    || mode === 'full' || mode === 'discovery_snapshots') return mode;
  throw new Error('Mode must be discovery, snapshots, ohlcv, or full.');
}

async function reportStatus(status: string): Promise<void> {
  const outputPath = process.env.GITHUB_OUTPUT;
  if (outputPath) await fs.appendFile(outputPath, `status=${status}\n`);
}

main().catch(async (error: unknown) => {
  await reportStatus('failed').catch(() => undefined);
  const message = error instanceof Error ? error.message : 'AFTERPOOL collection failed.';
  console.error(redact(message));
  process.exitCode = 1;
});

function redact(message: string): string {
  let safe = message;
  for (const name of ['COINGECKO_API_KEY', 'CG_DEMO_API_KEY', 'CG_PRO_API_KEY', 'GH_TOKEN']) {
    const secret = process.env[name];
    if (secret) safe = safe.split(secret).join('[REDACTED]');
  }
  return safe.replace(/(?:gh[pousr]_[A-Za-z0-9_]{20,}|Bearer\s+\S+)/gi, '[REDACTED]');
}
