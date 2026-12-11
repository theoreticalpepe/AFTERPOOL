export type Market = {
  id: string;
  network: string;
  poolAddress: string | null;
  poolName: string;
  tokenName: string | null;
  symbol: string;
  tokenAddress: string | null;
  quoteSymbol: string | null;
  quoteTokenAddress: string | null;
  dex: string | null;
  poolCreatedAt: string | null;
  firstSeenAt?: string | null;
  priceUsd: number | null;
  volume24hUsd: number | null;
  reserveUsd: number | null;
  buys24h: number | null;
  sells24h: number | null;
  source: string;
};

export type Candle = {
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volumeUsd: number;
};

export type MarketsResponse = {
  mode: 'live' | 'demo';
  freshness: 'live' | 'cached' | 'demo';
  plan?: 'demo' | 'pro';
  source: string;
  lastUpdated: string;
  notice?: string;
  page: number;
  hasNextPage: boolean;
  markets: Market[];
};

export type OhlcvResponse = {
  mode: 'live' | 'demo';
  freshness: 'historical' | 'cached' | 'demo';
  source: string;
  candles: Candle[];
};

export type MarketResponse = {
  mode: 'live' | 'demo';
  freshness: 'live' | 'cached' | 'demo';
  source: string;
  lastUpdated: string;
  market: Market;
};

export type PersistedDatasetOverview = {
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

export type StaticLiveDataset = {
  generatedAt: string;
  lastUpdated: string;
  source: string;
  markets: Market[];
  candlesByPool: Record<string, Candle[]>;
  overview: PersistedDatasetOverview;
};
