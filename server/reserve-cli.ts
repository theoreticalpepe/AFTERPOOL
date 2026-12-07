import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { getBudgetConfiguration, maximumPlannedRequests, reserveMonthlyBudget } from './budget.js';
import { estimateLogicalCalls, type CollectionMode } from './collection-modes.js';
import { GitDataPublisher } from './publication.js';
import { persistCollectionRun } from './storage/integration.js';
import { readPoolAddresses } from './storage/pools.js';
import type { CollectionRunSummary } from './collector.js';

async function main(): Promise<void> {
  const mode = parseMode(process.argv[2] ?? 'discovery');
  const dataRoot = path.resolve(process.env.AFTERPOOL_DATA_DIR ?? '.afterpool-data');
  await fs.mkdir(dataRoot, { recursive: true });
  if ((await fs.readdir(dataRoot)).length > 0) {
    throw new Error('The request-budget staging directory must be empty before branch hydration.');
  }
  const publisher = new GitDataPublisher({
    repositoryDir: process.cwd(),
    candidateDataDir: dataRoot,
    token: process.env.GH_TOKEN,
  });
  const branch = await publisher.hydrate(dataRoot);
  const budget = getBudgetConfiguration(process.env);
  const pools = mode === 'discovery' ? [] : await readPoolAddresses(dataRoot);
  const logicalCalls = estimateLogicalCalls(
    mode,
    pools.length,
    budget.poolRefreshCap,
    budget.ohlcvMaxPools,
    budget.discoveryMaxPages,
  );
  const plannedRequests = maximumPlannedRequests(logicalCalls, budget.maxRetries);
  const runId = randomUUID();
  const now = new Date();
  const month = now.toISOString().slice(0, 7);
  const reservation = await reserveMonthlyBudget(
    dataRoot,
    runId,
    month,
    plannedRequests,
    budget,
    !branch.branchExists,
    now.toISOString(),
  );

  if (reservation.status === 'skipped_due_to_budget') {
    const summary: CollectionRunSummary = {
      network: 'solana',
      scheduledFor: now.toISOString(),
      startedAt: now.toISOString(),
      completedAt: now.toISOString(),
      status: 'skipped_due_to_budget',
      refreshCap: budget.poolRefreshCap,
      discoveryPagesRequested: budget.discoveryMaxPages,
      discoveries: [],
      snapshots: [],
      ohlcv: [],
      apiRequestCount: 0,
      errors: [],
    };
    await persistCollectionRun(dataRoot, runId, summary, {
      configuredMonthlyLimit: budget.monthlyLimit,
      requestsUsedBeforeRun: reservation.usage.requestsUsed,
    });
    await reportOutputs('skipped_due_to_budget', runId, reservation.usage.requestsUsed);
  } else {
    await reportOutputs('reserved', runId, reservation.usage.requestsUsed);
  }

  const publication = await publisher.publish(
    reservation.status === 'reserved'
      ? 'AFTERPOOL: reserve monthly collection request budget'
      : 'AFTERPOOL: record collection skipped by monthly request budget',
  );
  if (publication.status !== 'published' && publication.status !== 'no_changes') {
    throw new Error(publication.status === 'conflict'
      ? `Budget state remains unpublished at ${dataRoot}.`
      : `Unable to publish the budget state: ${publication.reason}`);
  }
  console.log(JSON.stringify({ status: reservation.status, runId, plannedRequests }));
}

async function reportOutputs(status: string, runId: string, requestsUsedBeforeRun: number): Promise<void> {
  const outputPath = process.env.GITHUB_OUTPUT;
  if (outputPath) {
    await fs.appendFile(
      outputPath,
      `status=${status}\nrun_id=${runId}\nrequests_used_before_run=${requestsUsedBeforeRun}\n`,
    );
  }
}

function parseMode(mode: string): CollectionMode {
  if (mode === 'discovery' || mode === 'snapshots' || mode === 'ohlcv'
    || mode === 'full' || mode === 'discovery_snapshots') return mode;
  throw new Error('Mode must be discovery, snapshots, ohlcv, or full.');
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : 'AFTERPOOL budget reservation failed.';
  let safe = message;
  const token = process.env.GH_TOKEN;
  if (token) safe = safe.split(token).join('[REDACTED]');
  console.error(safe.replace(/(?:gh[pousr]_[A-Za-z0-9_]{20,}|Bearer\s+\S+)/gi, '[REDACTED]'));
  process.exitCode = 1;
});
