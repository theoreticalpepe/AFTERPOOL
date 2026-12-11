import type { CollectionRunSummary } from '../collector.js';
import { promises as fs } from 'node:fs';
import pathModule from 'node:path';
import {
  monthlyPartition,
  partitionPath,
  readJsonl,
  sha256,
} from './jsonl.js';
import { generateManifest, writeManifest } from './manifest.js';
import { stageAndPromoteJsonl } from './staging.js';
import type {
  CollectionGapRecord,
  CollectionRunRecord,
  DiscoveryObservationRecord,
  JsonlRecord,
  LiquidityObservationRecord,
  MarketSnapshotRecord,
  OhlcvCandleRevisionRecord,
  PoolRecord,
} from './types.js';

export type IntegrationResult = {
  partitions: Array<{ kind: string; path: string; rowCount: number; sha256: string }>;
  recordsWritten: number;
  runId: string;
};

export type BudgetState = {
  configuredMonthlyLimit: number;
  requestsUsedBeforeRun: number;
};

export async function persistCollectionRun(
  dataRoot: string,
  runId: string,
  summary: CollectionRunSummary,
  _budget: BudgetState,
): Promise<IntegrationResult> {
  const month = monthlyPartition(summary.completedAt);
  const existingSnapshots = await readLatestSnapshots(dataRoot);
  const existingOhlcv = await readLatestCandles(dataRoot);
  const existingPoolAddresses = await readExistingPoolAddresses(dataRoot);
  const recordsByKind = new Map<string, JsonlRecord[]>();
  const add = (kind: string, record: JsonlRecord) => {
    const records = recordsByKind.get(kind) ?? [];
    records.push(record);
    recordsByKind.set(kind, records);
  };

  const snapshotKeys = new Map<string, Set<string>>();
  for (const discovery of summary.discoveries) {
    const address = discovery.poolIdentity.poolAddress;
    const poolRecord: PoolRecord = {
      recordType: 'pool',
      network: 'solana',
      poolAddress: address,
      providerPoolId: discovery.market.id === address ? null : discovery.market.id,
      providerPoolCreatedAt: discovery.providerPoolCreatedAt,
      requestedPoolAddress: address,
      providerReturnedAddress: discovery.market.poolAddress,
      firstSeenAt: discovery.collectedAt,
      firstSeenCollectionRunId: runId,
      recordedAt: discovery.collectedAt,
    };
    if (!existingPoolAddresses.has(address)) {
      add('pools', poolRecord);
      existingPoolAddresses.add(address);
    }

    const discoveryRecord: DiscoveryObservationRecord = {
      recordType: 'discovery_observation',
      network: 'solana',
      poolAddress: address,
      collectionRunId: runId,
      providerFeedPage: discovery.providerPage,
      providerPoolCreatedAt: discovery.providerPoolCreatedAt,
      discoveredAt: discovery.collectedAt,
      collectedAt: discovery.collectedAt,
    };
    add('discovery-observations', discoveryRecord);
  }

  let snapshotsInserted = 0;
  let snapshotsSkipped = 0;
  for (const snapshot of summary.snapshots) {
    const address = snapshot.poolIdentity.poolAddress;
    const payload = canonicalSnapshotPayload(snapshot.market);
    const payloadHash = sha256(JSON.stringify(payload));
    const key = JSON.stringify(['solana', address, 'snapshot']);
    const hashesInRun = snapshotKeys.get(key) ?? new Set<string>();
    const existingForPool = existingSnapshots.get(snapshot.poolIdentity.poolAddress);
    const identicalToPreviousRun = existingForPool?.payloadHash === payloadHash;
    if (hashesInRun.has(payloadHash)) {
      snapshotsSkipped += 1;
      continue;
    }
    hashesInRun.add(payloadHash);
    snapshotKeys.set(key, hashesInRun);

    const record: MarketSnapshotRecord = {
      recordType: 'market_snapshot',
      network: 'solana',
      poolAddress: address,
      collectionRunId: runId,
      collectedAt: snapshot.collectedAt,
      providerUpdatedAt: null,
      priceUsd: snapshot.market.priceUsd,
      volumeM5Usd: null,
      volumeM15Usd: null,
      volumeM30Usd: null,
      volumeH1Usd: null,
      volumeH6Usd: null,
      volumeH24Usd: snapshot.market.volume24hUsd,
      reserveUsd: snapshot.market.reserveUsd,
      buysM5: null,
      sellsM5: null,
      buysM15: null,
      sellsM15: null,
      buysH24: snapshot.market.buys24h,
      sellsH24: snapshot.market.sells24h,
      snapshotStatus: 'success',
      identicalToPreviousRun,
      payloadHash,
      poolName: snapshot.market.poolName,
      tokenName: snapshot.market.tokenName,
      symbol: snapshot.market.symbol,
      tokenAddress: snapshot.market.tokenAddress,
      quoteSymbol: snapshot.market.quoteSymbol,
      quoteTokenAddress: snapshot.market.quoteTokenAddress,
      dex: snapshot.market.dex,
    };
    add('market-observations', record);
    const liquidityRecord: LiquidityObservationRecord = {
      recordType: 'liquidity_observation',
      network: 'solana',
      poolAddress: address,
      collectionRunId: runId,
      collectedAt: snapshot.collectedAt,
      providerUpdatedAt: null,
      observationType: 'provider_current_snapshot',
      reserveUsd: snapshot.market.reserveUsd,
      baseTokenLiquidityUsd: null,
      quoteTokenLiquidityUsd: null,
      lockedLiquidityPercentage: null,
    };
    add('liquidity-observations', liquidityRecord);
    snapshotsInserted += 1;
  }

  let ohlcvInserted = 0;
  let ohlcvDuplicates = 0;
  const ohlcvKeysInRun = new Map<string, Set<string>>();
  for (const result of summary.ohlcv) {
    for (const candle of result.candles) {
      const key = JSON.stringify([
        'solana',
        result.poolIdentity.poolAddress,
        'day',
        1,
        'usd',
        candle.providerTimestampSeconds,
      ]);
      const payloadHash = sha256(JSON.stringify({
        open: candle.open,
        high: candle.high,
        low: candle.low,
        close: candle.close,
        volumeUsd: candle.volumeUsd,
      }));
      const hashesInRun = ohlcvKeysInRun.get(key) ?? new Set<string>();
      if (hashesInRun.has(payloadHash)) {
        ohlcvDuplicates += 1;
        continue;
      }
      hashesInRun.add(payloadHash);
      ohlcvKeysInRun.set(key, hashesInRun);
      const candleIdentity = ohlcvIdentity(
        result.poolIdentity.poolAddress,
        candle.providerTimestampSeconds,
      );
      const existingForCandle = existingOhlcv.get(candleIdentity);
      const existingHash = existingForCandle
        ? sha256(JSON.stringify({
            open: existingForCandle.open,
            high: existingForCandle.high,
            low: existingForCandle.low,
            close: existingForCandle.close,
            volumeUsd: existingForCandle.volumeUsd,
          }))
        : null;
      const revisionReason =
        existingHash === payloadHash
          ? 'unchanged_observation'
          : existingForCandle?.recordType === 'ohlcv_candle_revision'
          && existingForCandle.volumeUsd !== candle.volumeUsd
          && existingForCandle.open === candle.open
          && existingForCandle.high === candle.high
          && existingForCandle.low === candle.low
          && existingForCandle.close === candle.close
          ? 'provider_volume_changed'
          : existingForCandle
            ? 'provider_value_changed'
            : 'first_observation';
      const record: OhlcvCandleRevisionRecord = {
        recordType: 'ohlcv_candle_revision',
        network: 'solana',
        poolAddress: result.poolIdentity.poolAddress,
        collectionRunId: runId,
        timeframe: 'day',
        aggregate: 1,
        currency: 'usd',
        providerTimestampSeconds: candle.providerTimestampSeconds,
        candleIntervalStart: candle.candleIntervalStart,
        candleIntervalEnd: candle.candleIntervalEnd,
        open: candle.open,
        high: candle.high,
        low: candle.low,
        close: candle.close,
        volumeUsd: candle.volumeUsd,
        collectedAt: candle.collectedAt,
        revisionReason,
        previousRevisionHash: existingHash,
      };
      add('ohlcv-candles', record);
      existingOhlcv.set(candleIdentity, record);
      ohlcvInserted += 1;
    }
  }

  const runRecord: CollectionRunRecord = {
    recordType: 'collection_run',
    network: 'solana',
    runId,
    scheduledFor: summary.scheduledFor,
    startedAt: summary.startedAt,
    completedAt: summary.completedAt,
    status: summary.status,
    apiRequestCount: summary.apiRequestCount,
    discoveriesCount: summary.discoveries.length,
    snapshotsInserted,
    snapshotsSkippedDuplicatesInRun: snapshotsSkipped,
    ohlcvRevisionsInserted: ohlcvInserted,
    ohlcvDuplicatesInRun: ohlcvDuplicates,
    errors: summary.errors.map((error) => ({ ...error, message: redactProviderError(error.message) })),
  };
  add('collection-runs', runRecord);

  for (const error of summary.errors) {
    const gap: CollectionGapRecord = {
      recordType: 'collection_gap',
      network: 'solana',
      poolAddress: error.poolAddress ?? null,
      gapType: 'provider_request_failed',
      gapStart: summary.startedAt,
      gapEnd: summary.completedAt,
      detectedAt: summary.completedAt,
      collectionRunId: runId,
      evidenceStatus: 'provider_evidence',
      reason: redactProviderError(error.message),
    };
    add('collection-gaps', gap);
  }

  const partitions: IntegrationResult['partitions'] = [];
  let recordsWritten = 0;
  for (const [kind, records] of recordsByKind) {
    const finalPath = partitionPath(dataRoot, kind as Parameters<typeof partitionPath>[1], month);
    const existing = await readJsonl(finalPath);
    const result = await stageAndPromoteJsonl(
      dataRoot,
      kind as Parameters<typeof partitionPath>[1],
      month,
      existing,
      records,
    );
    partitions.push({
      kind,
      path: result.partitionPath,
      rowCount: result.rowCount,
      sha256: result.sha256,
    });
    recordsWritten += records.length;
  }

  const manifestPartitions = await listDataPartitions(dataRoot);
  if (manifestPartitions.length > 0) {
    const manifest = await generateManifest(
      dataRoot,
      manifestPartitions,
      summary.completedAt,
      null,
    );
    await writeManifest(dataRoot, month, manifest);
  }

  return { partitions, recordsWritten, runId };
}

async function readExistingPoolAddresses(dataRoot: string): Promise<Set<string>> {
  const directory = pathModule.join(dataRoot, 'pools');
  let names: string[];
  try {
    names = await fs.readdir(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return new Set();
    throw error;
  }
  const addresses = new Set<string>();
  for (const name of names) {
    if (!/^\d{4}-(0[1-9]|1[0-2])\.jsonl$/.test(name)) {
      throw new Error(`Unexpected pool partition filename: ${name}`);
    }
    for (const record of await readJsonl(pathModule.join(directory, name))) {
      if (record.recordType === 'pool') addresses.add(record.poolAddress);
    }
  }
  return addresses;
}

async function readLatestSnapshots(dataRoot: string): Promise<Map<string, MarketSnapshotRecord>> {
  const records = new Map<string, MarketSnapshotRecord>();
  await forEachPartition(dataRoot, 'market-observations', async (partitionRecords) => {
    for (const record of partitionRecords) {
      if (record.recordType === 'market_snapshot') records.set(record.poolAddress, record);
    }
  });
  return records;
}

async function readLatestCandles(dataRoot: string): Promise<Map<string, OhlcvCandleRevisionRecord>> {
  const records = new Map<string, OhlcvCandleRevisionRecord>();
  await forEachPartition(dataRoot, 'ohlcv-candles', async (partitionRecords) => {
    for (const record of partitionRecords) {
      if (record.recordType === 'ohlcv_candle_revision') {
        records.set(ohlcvIdentity(record.poolAddress, record.providerTimestampSeconds), record);
      }
    }
  });
  return records;
}

function ohlcvIdentity(poolAddress: string, timestampSeconds: number): string {
  return JSON.stringify(['solana', poolAddress, 'day', 1, 'usd', timestampSeconds]);
}

async function forEachPartition(
  dataRoot: string,
  kind: string,
  callback: (records: JsonlRecord[]) => Promise<void>,
): Promise<void> {
  const directory = pathModule.join(dataRoot, kind);
  let names: string[];
  try {
    names = (await fs.readdir(directory)).sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  for (const name of names) {
    if (!/^\d{4}-(0[1-9]|1[0-2])\.jsonl$/.test(name)) {
      throw new Error(`Unexpected ${kind} partition filename: ${name}`);
    }
    await callback(await readJsonl(pathModule.join(directory, name)));
  }
}

async function listDataPartitions(
  dataRoot: string,
): Promise<Array<{ relativePath: string; absolutePath: string }>> {
  const kinds = [
    'pools',
    'discovery-observations',
    'market-observations',
    'ohlcv-candles',
    'liquidity-observations',
    'collection-runs',
    'collection-gaps',
    'request-budget',
  ];
  const result: Array<{ relativePath: string; absolutePath: string }> = [];
  for (const kind of kinds) {
    const directory = pathModule.join(dataRoot, kind);
    let names: string[];
    try {
      names = await fs.readdir(directory);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw error;
    }
    for (const name of names) {
      if (!/^\d{4}-(0[1-9]|1[0-2])\.jsonl$/.test(name)) {
        throw new Error(`Unexpected data partition filename in ${kind}: ${name}`);
      }
      result.push({
        relativePath: `${kind}/${name}`,
        absolutePath: pathModule.join(directory, name),
      });
    }
  }
  return result;
}

function canonicalSnapshotPayload(market: CollectionRunSummary['snapshots'][number]['market']) {
  return {
    priceUsd: market.priceUsd,
    volume24hUsd: market.volume24hUsd,
    reserveUsd: market.reserveUsd,
    buys24h: market.buys24h,
    sells24h: market.sells24h,
    poolName: market.poolName,
    tokenName: market.tokenName,
    symbol: market.symbol,
    tokenAddress: market.tokenAddress,
    quoteSymbol: market.quoteSymbol,
    quoteTokenAddress: market.quoteTokenAddress,
    dex: market.dex,
  };
}

function redactProviderError(message: string): string {
  let redacted = message;
  for (const name of ['COINGECKO_API_KEY', 'CG_DEMO_API_KEY', 'CG_PRO_API_KEY', 'GH_TOKEN']) {
    const secret = process.env[name];
    if (secret) redacted = redacted.split(secret).join('[REDACTED]');
  }
  return redacted
    .replace(/(?:gh[pousr]_[A-Za-z0-9_]{20,}|Bearer\s+\S+)/gi, '[REDACTED]')
    .replace(/https:\/\/[^/@\s]+:[^/@\s]+@/gi, 'https://[REDACTED]@');
}
