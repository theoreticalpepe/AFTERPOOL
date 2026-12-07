import { promises as fs } from 'node:fs';
import path from 'node:path';
import { parseJsonl, readJsonl, sha256 } from './storage/jsonl.js';
import type { JsonlRecord, RequestBudgetLedgerRecord } from './storage/types.js';
import { calculateBudgetBreakdown } from './budget.js';

export type DatasetOverview = {
  source: 'persisted';
  dataRoot: string;
  available: boolean;
  partitions: Record<string, { count: number; sha256: string }>;
  poolCount: number;
  discoveryCount: number;
  snapshotCount: number;
  ohlcvCount: number;
  liquidityCount: number;
  runCount: number;
  gapCount: number;
  latestRunAt: string | null;
  latestCollectionAt: string | null;
};

export class PersistedResearchReader {
  constructor(private readonly dataRoot: string) {}

  async getOverview(): Promise<DatasetOverview> {
    const kinds = [
      'pools',
      'discovery-observations',
      'market-observations',
      'ohlcv-candles',
      'liquidity-observations',
      'collection-runs',
      'collection-gaps',
    ];
    const partitions: DatasetOverview['partitions'] = {};
    const records: JsonlRecord[] = [];
    let available = false;

    for (const kind of kinds) {
      const directory = path.join(this.dataRoot, kind);
      let files: string[] = [];
      try {
        files = (await fs.readdir(directory)).filter((file) => /^\d{4}-\d{2}\.jsonl$/.test(file)).sort();
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      for (const file of files) {
        const filePath = path.join(directory, file);
        const text = await fs.readFile(filePath, 'utf8');
        parseJsonl(text);
        const key = `${kind}/${file}`;
        partitions[key] = { count: parseJsonl(text).length, sha256: sha256(text) };
        records.push(...parseJsonl(text));
        available = true;
      }
    }

    const byType = (recordType: JsonlRecord['recordType']) =>
      records.filter((record) => record.recordType === recordType);
    const poolRecords = byType('pool');
    const pools = new Set(
      poolRecords.flatMap((record) => record.recordType === 'pool' ? [`${record.network}:${record.poolAddress}`] : []),
    );
    const runs = byType('collection_run');
    const timestamps = runs
      .flatMap((record) => record.recordType === 'collection_run'
        ? [record.completedAt, record.startedAt].filter((value): value is string => Boolean(value))
        : []);
    const latestRunAt = timestamps.length ? timestamps.sort().at(-1) ?? null : null;
    const snapshotRecords = byType('market_snapshot');
    const latestCollectionAt = snapshotRecords
      .flatMap((record) => record.recordType === 'market_snapshot' ? [record.collectedAt] : [])
      .sort()
      .at(-1) ?? null;

    return {
      source: 'persisted',
      dataRoot: '[configured data directory]',
      available,
      partitions,
      poolCount: pools.size,
      discoveryCount: byType('discovery_observation').length,
      snapshotCount: snapshotRecords.length,
      ohlcvCount: byType('ohlcv_candle_revision').length,
      liquidityCount: byType('liquidity_observation').length,
      runCount: runs.length,
      gapCount: byType('collection_gap').length,
      latestRunAt,
      latestCollectionAt,
    };
  }

  async getPoolHistory(network: 'solana', poolAddress: string, limit = 100) {
    const safeLimit = Math.min(Math.max(1, Math.trunc(limit)), 500);
    const kinds = ['market-observations', 'ohlcv-candles', 'liquidity-observations', 'collection-gaps'];
    const records: JsonlRecord[] = [];
    for (const kind of kinds) {
      const directory = path.join(this.dataRoot, kind);
      let files: string[] = [];
      try {
        files = (await fs.readdir(directory)).filter((file) => /^\d{4}-\d{2}\.jsonl$/.test(file)).sort();
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      for (const file of files) {
        const fileRecords = await readJsonl(path.join(directory, file));
        for (const record of fileRecords) {
          if ('network' in record && 'poolAddress' in record
            && record.network === network && record.poolAddress === poolAddress) {
            records.push(record);
          }
        }
      }
    }
    records.sort((a, b) => {
      const aTime = 'collectedAt' in a ? a.collectedAt : 'detectedAt' in a ? a.detectedAt : '';
      const bTime = 'collectedAt' in b ? b.collectedAt : 'detectedAt' in b ? b.detectedAt : '';
      return bTime.localeCompare(aTime);
    });
    return { available: records.length > 0, records: records.slice(0, safeLimit) };
  }

  async getCollectionRuns(limit = 100) {
    const safeLimit = Math.min(Math.max(1, Math.trunc(limit)), 500);
    const directory = path.join(this.dataRoot, 'collection-runs');
    let files: string[] = [];
    try {
      files = (await fs.readdir(directory)).filter((file) => /^\d{4}-\d{2}\.jsonl$/.test(file)).sort();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    const records: JsonlRecord[] = [];
    for (const file of files) records.push(...await readJsonl(path.join(directory, file)));
    records.sort((a, b) => {
      const aTime = a.recordType === 'collection_run' ? a.completedAt : '';
      const bTime = b.recordType === 'collection_run' ? b.completedAt : '';
      return bTime.localeCompare(aTime);
    });
    return { available: records.length > 0, records: records.slice(0, safeLimit) };
  }

  async getBudgetStatus() {
    const month = new Date().toISOString().slice(0, 7);
    const directory = path.join(this.dataRoot, 'request-budget');
    let files: string[] = [];
    try {
      files = (await fs.readdir(directory)).filter((file) => /^\d{4}-\d{2}\.jsonl$/.test(file)).sort();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    if (files.length === 0) {
      return {
        available: false,
        month,
        valid: false,
        reason: 'No request-budget ledger is available.',
        requestsUsed: null,
        confirmedBillableCredits: null,
        estimatedHttpAttempts: null,
        unsettledReservedRequests: null,
        remainingConfiguredBudget: null,
      };
    }
    let currentBreakdown: ReturnType<typeof calculateBudgetBreakdown> | undefined;
    for (const file of files) {
      const fileMonth = file.slice(0, 7);
      const records = await readJsonl(path.join(directory, file));
      if (records.length === 0 || records.some((record) =>
        record.recordType !== 'request_budget' && record.recordType !== 'request_budget_bootstrap')) {
        throw new Error(`Invalid request-budget ledger partition: ${file}`);
      }
      const breakdown = calculateBudgetBreakdown(
        records.filter(
          (record): record is RequestBudgetLedgerRecord =>
            record.recordType === 'request_budget' || record.recordType === 'request_budget_bootstrap',
        ),
        fileMonth,
      );
      if (fileMonth === month) currentBreakdown = breakdown;
    }
    if (!currentBreakdown) {
      return {
        available: true,
        month,
        valid: false,
        reason: 'Current monthly request-budget partition is missing; refusing to assume zero usage.',
        requestsUsed: null,
        confirmedBillableCredits: null,
        estimatedHttpAttempts: null,
        unsettledReservedRequests: null,
        remainingConfiguredBudget: null,
        partitions: files,
      };
    }
    return {
      available: true,
      month,
      valid: true,
      reason: null,
      requestsUsed: currentBreakdown.requestsUsed,
      confirmedBillableCredits: currentBreakdown.confirmedBillableCredits,
      estimatedHttpAttempts: currentBreakdown.estimatedHttpAttempts,
      unsettledReservedRequests: currentBreakdown.unsettledReservedRequests,
      remainingConfiguredBudget: currentBreakdown.remainingConfiguredBudget,
      partitions: files,
    };
  }

  async getCollectionGaps(limit = 100) {
    const safeLimit = Math.min(Math.max(1, Math.trunc(limit)), 500);
    const directory = path.join(this.dataRoot, 'collection-gaps');
    let files: string[] = [];
    try {
      files = (await fs.readdir(directory)).filter((file) => /^\d{4}-\d{2}\.jsonl$/.test(file)).sort();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    const records: JsonlRecord[] = [];
    for (const file of files) records.push(...await readJsonl(path.join(directory, file)));
    records.sort((a, b) => {
      const aTime = a.recordType === 'collection_gap' ? a.detectedAt : '';
      const bTime = b.recordType === 'collection_gap' ? b.detectedAt : '';
      return bTime.localeCompare(aTime);
    });
    return { available: records.length > 0, records: records.slice(0, safeLimit) };
  }

  async getCohorts() {
    const discoveryDirectory = path.join(this.dataRoot, 'discovery-observations');
    let files: string[] = [];
    try {
      files = (await fs.readdir(discoveryDirectory)).filter((file) => /^\d{4}-\d{2}\.jsonl$/.test(file)).sort();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    const discoveries: JsonlRecord[] = [];
    for (const file of files) {
      discoveries.push(...await readJsonl(path.join(discoveryDirectory, file)));
    }

    const grouped = new Map<string, Set<string>>();
    for (const record of discoveries) {
      if (record.recordType !== 'discovery_observation') continue;
      const poolKey = `${record.network}:${record.poolAddress}`;
      const creation = record.providerPoolCreatedAt
        ? record.providerPoolCreatedAt.slice(0, 10)
        : 'unknown';
      const members = grouped.get(creation) ?? new Set<string>();
      members.add(poolKey);
      grouped.set(creation, members);
    }
    const cohorts = [...grouped.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, pools]) => ({ date, observedMarkets: pools.size }));
    return {
      available: cohorts.length > 0,
      source: 'persisted',
      methodology: 'provider_pool_created_at grouped by UTC date; unknown provider dates are separated',
      cohorts,
    };
  }

  async getManifestStatus() {
    const latestPath = path.join(this.dataRoot, 'manifests', 'latest.json');
    let latest: Record<string, unknown> | null = null;
    try {
      latest = JSON.parse(await fs.readFile(latestPath, 'utf8')) as Record<string, unknown>;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    if (!latest) return { available: false, valid: false, reason: 'No latest manifest is available.' };

    const partitionHashes = latest.partitionHashes as Record<string, string> | undefined;
    if (!partitionHashes) return { available: true, valid: false, reason: 'Latest manifest has no partition hashes.' };
    const mismatches: string[] = [];
    for (const [relativePath, expectedHash] of Object.entries(partitionHashes)) {
      if (relativePath.startsWith('manifests/')) {
        mismatches.push(`${relativePath}: manifest hashes are not allowed`);
        continue;
      }
      try {
        const text = await fs.readFile(path.join(this.dataRoot, relativePath), 'utf8');
        if (sha256(text) !== expectedHash) mismatches.push(relativePath);
      } catch {
        mismatches.push(relativePath);
      }
    }
    return {
      available: true,
      valid: mismatches.length === 0,
      mismatches,
      latest,
    };
  }
}
