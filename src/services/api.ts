import type { MarketResponse, MarketsResponse, OhlcvResponse, PersistedDatasetOverview } from '../types';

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

export const getMarkets = (page = 1) => getJson<MarketsResponse>(`/api/markets?page=${page}`);

export const getMarket = (poolAddress: string) =>
  getJson<MarketResponse>(`/api/markets/${encodeURIComponent(poolAddress)}`);

export const getOhlcv = (poolAddress: string) =>
  getJson<OhlcvResponse>(`/api/markets/${encodeURIComponent(poolAddress)}/ohlcv`);

export const getPersistedDatasetOverview = () =>
  getJson<PersistedDatasetOverview>('/api/research/dataset');
