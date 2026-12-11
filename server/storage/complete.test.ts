import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  calculateReservedUsage,
  canMakeRequests,
  createBudgetUsage,
  getBudgetConfiguration,
  maximumPlannedRequests,
  readMonthlyRequestUsage,
  reserveMonthlyBudget,
  settleMonthlyBudget,
} from '../budget.js';
import type { CollectionRunSummary } from '../collector.js';
import { GitDataPublisher, type CommandRunner } from '../publication.js';
import { PersistedResearchReader } from '../research-reader.js';
import { persistCollectionRun } from './integration.js';
import { readJsonl } from './jsonl.js';
import type { MarketSnapshotRecord } from './types.js';

function summary(overrides: Partial<CollectionRunSummary> = {}): CollectionRunSummary {
  return {
    network: 'solana',
    scheduledFor: '2026-12-06T00:17:00Z',
    startedAt: '2026-12-06T00:17:10Z',
    completedAt: '2026-12-06T00:18:00Z',
    status: 'success',
    refreshCap: 25,
    discoveryPagesRequested: 10,
    discoveries: [{
      poolIdentity: { network: 'solana', poolAddress: 'POOL1' },
      market: {
        id: 'POOL1',
        network: 'solana',
        poolAddress: 'POOL1',
        poolName: 'TEST / SOL',
        tokenName: 'Test',
        symbol: 'TEST',
        tokenAddress: 'TOKEN1',
        quoteSymbol: 'SOL',
        quoteTokenAddress: 'SOL_ADDRESS',
        dex: 'Test DEX',
        poolCreatedAt: '2026-12-01T12:00:00Z',
        priceUsd: 1,
        volume24hUsd: 100,
        reserveUsd: 500,
        buys24h: 4,
        sells24h: 3,
        source: 'CoinGecko GeckoTerminal',
      },
      providerPoolCreatedAt: '2026-12-01T12:00:00Z',
      collectedAt: '2026-12-06T00:17:20Z',
      providerPage: 1,
    }],
    snapshots: [{
      poolIdentity: { network: 'solana', poolAddress: 'POOL1' },
      providerReturnedAddress: 'POOL1',
      market: {
        id: 'POOL1',
        network: 'solana',
        poolAddress: 'POOL1',
        poolName: 'TEST / SOL',
        tokenName: 'Test',
        symbol: 'TEST',
        tokenAddress: 'TOKEN1',
        quoteSymbol: 'SOL',
        quoteTokenAddress: 'SOL_ADDRESS',
        dex: 'Test DEX',
        poolCreatedAt: '2026-12-01T12:00:00Z',
        priceUsd: 1,
        volume24hUsd: 100,
        reserveUsd: 500,
        buys24h: 4,
        sells24h: 3,
        source: 'CoinGecko GeckoTerminal',
      },
      collectedAt: '2026-12-06T00:17:30Z',
    }],
    ohlcv: [{
      poolIdentity: { network: 'solana', poolAddress: 'POOL1' },
      timeframe: 'day',
      aggregate: 1,
      currency: 'usd',
      source: 'CoinGecko GeckoTerminal',
      candles: [{
        providerTimestampSeconds: 1_800_000_000,
        candleIntervalStart: '2026-12-05T00:00:00Z',
        candleIntervalEnd: '2026-12-06T00:00:00Z',
        open: 1,
        high: 2,
        low: 0.5,
        close: 1.5,
        volumeUsd: 100,
        collectedAt: '2026-12-06T00:17:40Z',
      }],
    }],
    apiRequestCount: 12,
    errors: [],
    ...overrides,
  };
}

test('persistent integration preserves separate-run snapshots and collection-run records', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'afterpool-integration-'));
  try {
    const budget = { configuredMonthlyLimit: 10_000, requestsUsedBeforeRun: 100 };
    await persistCollectionRun(root, 'run-1', summary(), budget);
    await persistCollectionRun(root, 'run-2', summary({
      scheduledFor: '2026-12-06T06:17:00Z',
      startedAt: '2026-12-06T06:17:10Z',
      completedAt: '2026-12-06T06:18:00Z',
    }), budget);

    const snapshots = await readJsonl(path.join(root, 'market-observations', '2026-12.jsonl'));
    const snapshotRecords = snapshots.filter((record): record is MarketSnapshotRecord =>
      record.recordType === 'market_snapshot');
    assert.equal(snapshotRecords.length, 2);
    assert.equal(snapshotRecords[0]?.identicalToPreviousRun, false);
    assert.equal(snapshotRecords[1]?.identicalToPreviousRun, true);
    assert.equal(snapshotRecords[0]?.payloadHash, snapshotRecords[1]?.payloadHash);
    assert.equal(snapshotRecords[0]?.tokenName, 'Test');
    assert.equal(snapshotRecords[0]?.symbol, 'TEST');
    assert.equal(snapshotRecords[0]?.tokenAddress, 'TOKEN1');
    assert.equal(snapshotRecords[0]?.dex, 'Test DEX');

    const runs = await readJsonl(path.join(root, 'collection-runs', '2026-12.jsonl'));
    assert.equal(runs.length, 2);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('identical OHLCV observations from separate runs remain append-only', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'afterpool-integration-ohlcv-'));
  try {
    const first = summary();
    const second = summary({
      scheduledFor: '2026-12-07T00:17:00Z',
      startedAt: '2026-12-07T00:17:10Z',
      completedAt: '2026-12-07T00:18:00Z',
    });
    await persistCollectionRun(root, 'run-candle-1', first, {
      configuredMonthlyLimit: 10_000,
      requestsUsedBeforeRun: 0,
    });
    await persistCollectionRun(root, 'run-candle-2', second, {
      configuredMonthlyLimit: 10_000,
      requestsUsedBeforeRun: 0,
    });
    const candles = await readJsonl(path.join(root, 'ohlcv-candles', '2026-12.jsonl'));
    assert.equal(candles.length, 2);
    if (candles[1]?.recordType === 'ohlcv_candle_revision') {
      assert.equal(candles[1].revisionReason, 'unchanged_observation');
      assert.ok(candles[1].previousRevisionHash);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('persistent integration records partial failures and gaps', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'afterpool-integration-'));
  try {
    await persistCollectionRun(root, 'run-partial', summary({
      status: 'partial',
      discoveries: [],
      snapshots: [],
      ohlcv: [],
      errors: [{ operation: 'discovery', message: 'CoinGecko request failed.' }],
    }), { configuredMonthlyLimit: 10_000, requestsUsedBeforeRun: 100 });

    const gaps = await readJsonl(path.join(root, 'collection-gaps', '2026-12.jsonl'));
    assert.equal(gaps.length, 1);
    assert.equal(gaps[0]?.recordType, 'collection_gap');
    if (gaps[0]?.recordType === 'collection_gap') {
      assert.equal(gaps[0].gapType, 'provider_request_failed');
      assert.equal(gaps[0].evidenceStatus, 'provider_evidence');
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('provider errors are redacted before JSONL persistence', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'afterpool-redaction-'));
  const previous = process.env.CG_DEMO_API_KEY;
  const testSecret = 'test-secret-value-not-for-storage';
  process.env.CG_DEMO_API_KEY = testSecret;
  try {
    await persistCollectionRun(root, 'redaction-run', summary({
      status: 'partial',
      discoveries: [],
      snapshots: [],
      ohlcv: [],
      errors: [{
        operation: 'discovery',
        message: `Provider failure mentioned ${testSecret}`,
      }],
    }), { configuredMonthlyLimit: 10_000, requestsUsedBeforeRun: 0 });
    const runText = await readFile(path.join(root, 'collection-runs', '2026-12.jsonl'), 'utf8');
    const gapText = await readFile(path.join(root, 'collection-gaps', '2026-12.jsonl'), 'utf8');
    assert.doesNotMatch(runText, new RegExp(testSecret));
    assert.doesNotMatch(gapText, new RegExp(testSecret));
  } finally {
    if (previous === undefined) delete process.env.CG_DEMO_API_KEY;
    else process.env.CG_DEMO_API_KEY = previous;
    await rm(root, { recursive: true, force: true });
  }
});

test('budget guards expose safety buffer and enforce request caps', () => {
  const configuration = getBudgetConfiguration({
    AFTERPOOL_MONTHLY_REQUEST_LIMIT: '10000',
    AFTERPOOL_REQUEST_SAFETY_BUFFER: '4000',
    AFTERPOOL_DISCOVERY_MAX_PAGES: '10',
    AFTERPOOL_POOL_REFRESH_CAP: '25',
    AFTERPOOL_OHLCV_MAX_POOLS: '25',
  });
  const usage = createBudgetUsage(configuration, 5900);
  assert.equal(usage.hardStopAt, 6000);
  assert.equal(canMakeRequests(usage, 101), false);
  assert.equal(canMakeRequests(usage, 100), true);
});

test('monthly budget reserves cumulatively and settles to actual retry-inclusive attempts', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'afterpool-budget-'));
  try {
    const configuration = getBudgetConfiguration({
      AFTERPOOL_MONTHLY_REQUEST_LIMIT: '100',
      AFTERPOOL_REQUEST_SAFETY_BUFFER: '10',
      AFTERPOOL_MAX_RETRIES: '2',
    });
    const planned = maximumPlannedRequests(5, configuration.maxRetries);
    assert.equal(planned, 15);
    assert.equal((await reserveMonthlyBudget(root, 'run-1', '2026-12', planned, configuration, true)).status, 'reserved');
    await settleMonthlyBudget(root, 'run-1', '2026-12', 8, '2026-12-06T01:00:00.000Z');
    assert.equal(await readMonthlyRequestUsage(root, '2026-12', false), 8);
    const next = await reserveMonthlyBudget(root, 'run-2', '2026-12', 80, configuration, false);
    assert.equal(next.status, 'reserved');
    assert.equal(next.usage.requestsUsed, 8);
    assert.equal(await readMonthlyRequestUsage(root, '2026-12', false), 88);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('monthly budget rolls over by UTC month and stops before the configured hard limit', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'afterpool-budget-'));
  try {
    const configuration = getBudgetConfiguration({
      AFTERPOOL_MONTHLY_REQUEST_LIMIT: '100',
      AFTERPOOL_REQUEST_SAFETY_BUFFER: '10',
    });
    assert.equal((await reserveMonthlyBudget(root, 'dec-run', '2026-12', 80, configuration, true)).status, 'reserved');
    const exhausted = await reserveMonthlyBudget(root, 'too-large', '2026-12', 11, configuration, false);
    assert.equal(exhausted.status, 'skipped_due_to_budget');
    await assert.rejects(readMonthlyRequestUsage(root, '2027-01', false), /refusing to assume zero usage/);
    assert.equal(maximumPlannedRequests(10, 2), 30);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('invalid request-budget ledger and uninitialized historical usage fail closed', async () => {
  const invalidSettlement = {
    recordType: 'request_budget',
    month: '2026-12',
    reservationId: 'missing-reservation',
    state: 'settled',
    reservedRequests: 10,
    actualRequests: 5,
    monthlyLimit: 100,
    safetyBuffer: 10,
    createdAt: '2026-12-06T00:00:00.000Z',
    settledAt: '2026-12-06T00:01:00.000Z',
  } as const;
  assert.throws(() => calculateReservedUsage([invalidSettlement], '2026-12'), /no reservation/);
  const root = await mkdtemp(path.join(os.tmpdir(), 'afterpool-budget-'));
  try {
    await mkdir(path.join(root, 'collection-runs'), { recursive: true });
    await writeFile(path.join(root, 'collection-runs', '2026-12.jsonl'), '{}\n');
    await assert.rejects(readMonthlyRequestUsage(root, '2026-12', false), /refusing to assume zero/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('publication reports no changes, conflicts, and successful commit summaries', async () => {
  const repository = await mkdtemp(path.join(os.tmpdir(), 'afterpool-publication-repo-'));
  const candidate = await mkdtemp(path.join(os.tmpdir(), 'afterpool-publication-data-'));
  try {
    await writeFile(path.join(candidate, 'marker.txt'), 'data');
    const runner: CommandRunner = async (_file, args) => {
      if (args[0] === 'remote' && args[1] === 'get-url') return { stdout: 'https://example.invalid/repo.git\n', stderr: '' };
      if (args[0] === 'ls-remote') return { stdout: 'abc refs/heads/data\n', stderr: '' };
      if (args[0] === 'clone') return { stdout: '', stderr: '' };
      if (args[0] === 'status') return { stdout: ' M data/marker.txt\n', stderr: '' };
      if (args[0] === 'diff') return { stdout: 'data/marker.txt\n', stderr: '' };
      if (args[0] === 'rev-parse') return { stdout: 'abc123\n', stderr: '' };
      return { stdout: '', stderr: '' };
    };
    const publisher = new GitDataPublisher({
      repositoryDir: repository,
      candidateDataDir: candidate,
      runner,
    });
    const result = await publisher.publish('Test publication');
    assert.equal(result.status, 'published');
    if (result.status === 'published') assert.equal(result.commitSha, 'abc123');

    const conflictRunner: CommandRunner = async (_file, args) => {
      if (args[0] === 'remote' && args[1] === 'get-url') return { stdout: 'https://example.invalid/repo.git\n', stderr: '' };
      if (args[0] === 'ls-remote') return { stdout: '', stderr: '' };
      if (args[0] === 'status') return { stdout: ' M data/marker.txt\n', stderr: '' };
      if (args[0] === 'diff') return { stdout: 'data/marker.txt\n', stderr: '' };
      if (args[0] === 'rev-parse') return { stdout: 'def456\n', stderr: '' };
      if (args[0] === 'push') throw new Error('rejected');
      return { stdout: '', stderr: '' };
    };
    const conflict = await new GitDataPublisher({
      repositoryDir: repository,
      candidateDataDir: candidate,
      runner: conflictRunner,
    }).publish('Conflict test');
    assert.equal(conflict.status, 'conflict');
  } finally {
    await rm(repository, { recursive: true, force: true });
    await rm(candidate, { recursive: true, force: true });
  }
});

test('read-only research reader exposes unavailable and persisted states', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'afterpool-reader-'));
  try {
    const reader = new PersistedResearchReader(root);
    assert.equal((await reader.getOverview()).available, false);
    await mkdir(path.join(root, 'collection-runs'), { recursive: true });
    await writeFile(path.join(root, 'collection-runs', '2026-12.jsonl'), JSON.stringify({
      recordType: 'collection_run',
      network: 'solana',
      runId: 'run-1',
      scheduledFor: '2026-12-06T00:17:00Z',
      startedAt: '2026-12-06T00:17:10Z',
      completedAt: '2026-12-06T00:18:00Z',
      status: 'success',
      apiRequestCount: 12,
      discoveriesCount: 1,
      snapshotsInserted: 1,
      snapshotsSkippedDuplicatesInRun: 0,
      ohlcvRevisionsInserted: 1,
      ohlcvDuplicatesInRun: 0,
      errors: [],
    }) + '\n');
    const overview = await reader.getOverview();
    assert.equal(overview.available, true);
    assert.equal(overview.runCount, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
