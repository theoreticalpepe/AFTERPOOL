import type {
  MarketResponse,
  MarketsResponse,
  OhlcvResponse,
  PersistedDatasetOverview,
  StaticLiveDataset,
} from '../types';
import { demoMarkets, demoOhlcv } from '../data/demo';

const staticLive = import.meta.env.VITE_STATIC_LIVE === 'true';
const staticDemo = import.meta.env.VITE_STATIC_DEMO === 'true';
const demoNotice = 'Demonstration data only — these are synthetic examples, not real Solana markets or on-chain observations.';
const persistedNotice = 'Persisted provider observations. Values are historical captures, not a real-time quote or a complete view of Solana markets.';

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

let staticDatasetPromise: Promise<StaticLiveDataset> | null = null;
const getStaticDataset = (): Promise<StaticLiveDataset> => {
  if (!staticDatasetPromise) {
    staticDatasetPromise = getJson<StaticLiveDataset>(`${import.meta.env.BASE_URL}live-data.json`);
  }
  return staticDatasetPromise;
};

export const getMarkets = async (page = 1): Promise<MarketsResponse> => {
  if (staticLive) {
    const dataset = await getStaticDataset();
    const pageSize = 10;
    const start = (page - 1) * pageSize;
    return {
      mode: 'live',
      freshness: 'cached',
      source: dataset.source,
      lastUpdated: dataset.lastUpdated,
      notice: persistedNotice,
      page,
      hasNextPage: start + pageSize < dataset.markets.length,
      markets: dataset.markets.slice(start, start + pageSize),
    };
  }
  if (staticDemo) {
    const pageSize = 10;
    const start = (page - 1) * pageSize;
    return {
      mode: 'demo',
      freshness: 'demo',
      source: 'Synthetic local fixtures',
      lastUpdated: new Date().toISOString(),
      notice: demoNotice,
      page,
      hasNextPage: start + pageSize < demoMarkets.length,
      markets: demoMarkets.slice(start, start + pageSize),
    };
  }
  return getJson<MarketsResponse>(`/api/markets?page=${page}`);
};

export const getMarket = async (poolAddress: string): Promise<MarketResponse> => {
  if (staticLive) {
    const dataset = await getStaticDataset();
    const market = dataset.markets.find((item) => item.poolAddress === poolAddress);
    if (!market) throw new Error('No persisted market observation matches this pool.');
    return {
      mode: 'live',
      freshness: 'cached',
      source: dataset.source,
      lastUpdated: dataset.lastUpdated,
      market,
    };
  }
  if (staticDemo) {
    const market = demoMarkets.find((item) => item.poolAddress === poolAddress);
    if (!market) throw new Error('No synthetic demonstration market matches this pool.');
    return {
      mode: 'demo',
      freshness: 'demo',
      source: 'Synthetic local fixtures',
      lastUpdated: new Date().toISOString(),
      market,
    };
  }
  return getJson<MarketResponse>(`/api/markets/${encodeURIComponent(poolAddress)}`);
};

export const getOhlcv = async (poolAddress: string): Promise<OhlcvResponse> => {
  if (staticLive) {
    const dataset = await getStaticDataset();
    return {
      mode: 'live',
      freshness: 'historical',
      source: dataset.source,
      candles: dataset.candlesByPool[poolAddress] ?? [],
    };
  }
  if (staticDemo) {
    const candles = demoOhlcv[poolAddress];
    if (!candles) throw new Error('No demonstration history exists for this synthetic pool.');
    return { mode: 'demo', freshness: 'demo', source: 'Synthetic local fixtures', candles };
  }
  return getJson<OhlcvResponse>(`/api/markets/${encodeURIComponent(poolAddress)}/ohlcv`);
};

export const getPersistedDatasetOverview = async (): Promise<PersistedDatasetOverview> => {
  if (staticLive) {
    const dataset = await getStaticDataset();
    return dataset.overview;
  }
  if (staticDemo) {
    return {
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
    };
  }
  return getJson<PersistedDatasetOverview>('/api/research/dataset');
};
