import type { Market } from '../src/types.js';
import {
  CoinGeckoClient,
  getCoinGeckoConfig,
  mapPool,
  type CoinGeckoConfig,
  type CoinGeckoFetchOptions,
  type PoolResponse,
} from './provider.js';

export const SOLANA_NETWORK = 'solana';

export type PoolIdentity = {
  network: string;
  poolAddress: string;
};

export type DiscoveryResult = {
  poolIdentity: PoolIdentity;
  market: Market;
  providerPoolCreatedAt: string | null;
  collectedAt: string;
  providerPage: number;
};

export type SnapshotResult = {
  poolIdentity: PoolIdentity;
  providerReturnedAddress: string | null;
  market: Market;
  collectedAt: string;
};

export type OhlcvCandle = {
  providerTimestampSeconds: number;
  candleIntervalStart: string;
  candleIntervalEnd: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volumeUsd: number;
  collectedAt: string;
};

export type OhlcvResult = {
  poolIdentity: PoolIdentity;
  timeframe: 'day';
  aggregate: 1;
  currency: 'usd';
  source: string;
  candles: OhlcvCandle[];
};

export type CollectionOperationError = {
  operation: 'discovery' | 'snapshot' | 'ohlcv';
  poolAddress?: string;
  message: string;
};

export type CollectionRunSummary = {
  network: 'solana';
  scheduledFor: string;
  startedAt: string;
  completedAt: string;
  status: 'success' | 'partial' | 'failed' | 'skipped_due_to_budget';
  refreshCap: number;
  discoveryPagesRequested: number;
  discoveries: DiscoveryResult[];
  snapshots: SnapshotResult[];
  ohlcv: OhlcvResult[];
  apiRequestCount: number;
  errors: CollectionOperationError[];
};

export type CollectorOptions = {
  refreshCap?: number;
  ohlcvCap?: number;
  discoveryMaxPages?: number;
  includeDiscovery?: boolean;
  includeSnapshots?: boolean;
  includeOhlcv?: boolean;
  poolAddresses?: readonly string[];
  now?: () => Date;
  fetchOptions?: CoinGeckoFetchOptions;
};

export type OhlcvResponse = {
  data?: {
    attributes?: {
      ohlcv_list?: unknown[][];
    };
  };
};

export class SolanaCollector {
  readonly network = SOLANA_NETWORK;
  readonly client: CoinGeckoClient;

  constructor(
    config: CoinGeckoConfig,
    fetchOptions: CoinGeckoFetchOptions = {},
  ) {
    this.client = new CoinGeckoClient(config, fetchOptions);
  }

  static fromEnvironment(
    environment: NodeJS.ProcessEnv = process.env,
    fetchOptions: CoinGeckoFetchOptions = {},
  ): SolanaCollector {
    const config = getCoinGeckoConfig(environment);
    if (!config) {
      throw new Error(
        'Invalid API configuration: set CG_DEMO_API_KEY or CG_PRO_API_KEY before live collection.',
      );
    }
    return new SolanaCollector(config, fetchOptions);
  }

  async discover(options: { maxPages?: number; now?: () => Date } = {}): Promise<DiscoveryResult[]> {
    const maxPages = normalizePositiveInteger(options.maxPages, 10);
    const now = options.now ?? (() => new Date());
    const discoveries: DiscoveryResult[] = [];

    for (let page = 1; page <= maxPages; page += 1) {
      const response = await this.client.get<PoolResponse>(
        `${this.client.baseUrl}/onchain/networks/${this.network}/new_pools`
        + `?include=base_token%2Cquote_token%2Cdex&page=${page}`,
      );
      const resources = Array.isArray(response.data) ? response.data : [];
      const collectedAt = now().toISOString();

      for (const resource of resources) {
        const market = mapPool(resource, response.included ?? [], this.network);
        if (!market.poolAddress) continue;
        discoveries.push({
          poolIdentity: { network: this.network, poolAddress: market.poolAddress },
          market,
          providerPoolCreatedAt: market.poolCreatedAt,
          collectedAt,
          providerPage: page,
        });
      }

      if (resources.length < 20) break;
    }

    return discoveries;
  }

  async getSnapshot(poolAddress: string, now: () => Date = () => new Date()): Promise<SnapshotResult> {
    if (!poolAddress.trim()) throw new Error('Pool address is required.');
    const response = await this.client.get<PoolResponse>(
      `${this.client.baseUrl}/onchain/networks/${this.network}/pools/${encodeURIComponent(poolAddress)}`
      + '?include=base_token%2Cquote_token%2Cdex',
    );
    const pool = Array.isArray(response.data) ? response.data[0] : response.data;
    if (!pool) throw new Error(`CoinGecko returned no pool snapshot for ${poolAddress}.`);

    const market = mapPool(pool, response.included ?? [], this.network);
    const providerReturnedAddress = market.poolAddress;
    return {
      poolIdentity: { network: this.network, poolAddress },
      providerReturnedAddress,
      market,
      collectedAt: now().toISOString(),
    };
  }

  async getDailyOhlcv(poolAddress: string, now: () => Date = () => new Date()): Promise<OhlcvResult> {
    if (!poolAddress.trim()) throw new Error('Pool address is required.');
    const response = await this.client.get<OhlcvResponse>(
      `${this.client.baseUrl}/onchain/networks/${this.network}/pools/${encodeURIComponent(poolAddress)}`
      + '/ohlcv/day?limit=30&currency=usd&include_empty_intervals=true',
    );
    const rows = response.data?.attributes?.ohlcv_list ?? [];
    const candles: OhlcvCandle[] = [];

    for (const row of rows) {
      if (row.length < 6) continue;
      const [timestamp, open, high, low, close, volumeUsd] = row;
      if (![timestamp, open, high, low, close, volumeUsd].every((value) =>
        typeof value === 'number' && Number.isFinite(value))) {
        continue;
      }

      const collectedAt = now().toISOString();
      const intervalStartSeconds = timestamp as number;
      const intervalEndSeconds = intervalStartSeconds + 86_400;
      candles.push({
        providerTimestampSeconds: intervalStartSeconds,
        candleIntervalStart: new Date(intervalStartSeconds * 1000).toISOString(),
        candleIntervalEnd: new Date(intervalEndSeconds * 1000).toISOString(),
        open: open as number,
        high: high as number,
        low: low as number,
        close: close as number,
        volumeUsd: volumeUsd as number,
        collectedAt,
      });
    }

    return {
      poolIdentity: { network: this.network, poolAddress },
      timeframe: 'day',
      aggregate: 1,
      currency: 'usd',
      source: 'CoinGecko GeckoTerminal API',
      candles,
    };
  }

  async collect(options: CollectorOptions = {}): Promise<CollectionRunSummary> {
    const now = options.now ?? (() => new Date());
    const scheduledFor = now().toISOString();
    const startedAt = now().toISOString();
    const refreshCap = normalizePositiveInteger(options.refreshCap, 25);
    const ohlcvCap = normalizePositiveInteger(options.ohlcvCap, refreshCap);
    const discoveryMaxPages = normalizePositiveInteger(options.discoveryMaxPages, 10);
    const discoveries: DiscoveryResult[] = [];
    const snapshots: SnapshotResult[] = [];
    const ohlcv: OhlcvResult[] = [];
    const errors: CollectionOperationError[] = [];

    if (options.includeDiscovery !== false) {
      try {
        const discovered = await this.discover({ maxPages: discoveryMaxPages, now });
        discoveries.push(...discovered);
      } catch (error) {
        errors.push({
          operation: 'discovery',
          message: error instanceof Error ? error.message : 'Discovery request failed.',
        });
      }
    }

    const availableTargets = [
      ...discoveries.map((discovery) => discovery.poolIdentity.poolAddress),
      ...(options.poolAddresses ?? []),
    ]
      .filter((poolAddress, index, poolAddresses) =>
        poolAddresses.indexOf(poolAddress) === index);
    const snapshotTargets = availableTargets.slice(0, refreshCap);
    const ohlcvTargets = availableTargets.slice(0, ohlcvCap);
    const ohlcvTargetSet = new Set(ohlcvTargets);

    for (const poolAddress of availableTargets) {
      if (options.includeSnapshots !== false && snapshotTargets.includes(poolAddress)) {
        try {
          snapshots.push(await this.getSnapshot(poolAddress, now));
        } catch (error) {
          errors.push({
            operation: 'snapshot',
            poolAddress,
            message: error instanceof Error ? error.message : 'Pool snapshot failed.',
          });
        }
      }
      if (options.includeOhlcv && ohlcvTargetSet.has(poolAddress)) {
        try {
          ohlcv.push(await this.getDailyOhlcv(poolAddress, now));
        } catch (error) {
          errors.push({
            operation: 'ohlcv',
            poolAddress,
            message: error instanceof Error ? error.message : 'Daily OHLCV failed.',
          });
        }
      }
    }

    const completedAt = now().toISOString();
    return {
      network: this.network,
      scheduledFor,
      startedAt,
      completedAt,
      status: errors.length
        ? discoveries.length + snapshots.length + ohlcv.length > 0 ? 'partial' : 'failed'
        : 'success',
      refreshCap,
      discoveryPagesRequested: discoveryMaxPages,
      discoveries,
      snapshots,
      ohlcv,
      apiRequestCount: this.client.apiRequestCount,
      errors,
    };
  }
}

function normalizePositiveInteger(value: number | undefined, defaultValue: number): number {
  if (value === undefined) return defaultValue;
  if (!Number.isInteger(value) || value < 1) {
    throw new Error('Pool refresh cap and discovery page count must be positive integers.');
  }
  return value;
}
