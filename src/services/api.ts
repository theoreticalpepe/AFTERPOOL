import type { MarketResponse, MarketsResponse, OhlcvResponse, PersistedDatasetOverview } from '../types';
import { demoMarkets, demoOhlcv } from '../data/demo';

const staticDemo = import.meta.env.VITE_STATIC_DEMO === 'true';
const demoNotice = 'Demonstration data only — these are synthetic examples, not real Solana markets or on-chain observations.';

async function getJson<T>(url: string): Promise<T> {
  const response = await fetch(url);
  const body: unknown = await response.json();
  if (!response.ok) {
    const message = typeof body === 'object' && body !== null && 'error' in body && typeof body.error === 'string'
      ? body.error
      : `Request failed (${response.status}).`;
    throw new Error(message);
  }
  return body as T;
}

export const getMarkets = (page = 1): Promise<MarketsResponse> => {
  if (staticDemo) {
    const pageSize = 10;
    const start = (page - 1) * pageSize;
    return Promise.resolve({
      mode: 'demo',
      freshness: 'demo',
      source: 'Synthetic local fixtures',
      lastUpdated: new Date().toISOString(),
      notice: demoNotice,
      page,
      hasNextPage: start + pageSize < demoMarkets.length,
      markets: demoMarkets.slice(start, start + pageSize),
    });
  }
  return getJson<MarketsResponse>(`/api/markets?page=${page}`);
};

export const getMarket = (poolAddress: string): Promise<MarketResponse> => {
  if (staticDemo) {
    const market = demoMarkets.find((item) => item.poolAddress === poolAddress);
    if (!market) return Promise.reject(new Error('No synthetic demonstration market matches this pool.'));
    return Promise.resolve({
      mode: 'demo',
      freshness: 'demo',
      source: 'Synthetic local fixtures',
      lastUpdated: new Date().toISOString(),
      market,
    });
  }
  return getJson<MarketResponse>(`/api/markets/${encodeURIComponent(poolAddress)}`);
};

export const getOhlcv = (poolAddress: string): Promise<OhlcvResponse> => {
  if (staticDemo) {
    const candles = demoOhlcv[poolAddress];
    if (!candles) return Promise.reject(new Error('No demonstration history exists for this synthetic pool.'));
    return Promise.resolve({ mode: 'demo', freshness: 'demo', source: 'Synthetic local fixtures', candles });
  }
  return getJson<OhlcvResponse>(`/api/markets/${encodeURIComponent(poolAddress)}/ohlcv`);
};

export const getPersistedDatasetOverview = (): Promise<PersistedDatasetOverview> => {
  if (staticDemo) {
    return Promise.resolve({
      source: 'persisted',
      dataRoot: 'Static demonstration',
      available: false,
      partitions: {},
      poolCount: 0,
      discoveryCount: 0,
      snapshotCount: 0,
      ohlcvCount: 0,
      liquidityCount: 0,
      runCount: 0,
      gapCount: 0,
      latestRunAt: null,
      latestCollectionAt: null,
    });
  }
  return getJson<PersistedDatasetOverview>('/api/research/dataset');
};
