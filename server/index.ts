import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { demoMarkets, demoOhlcv } from '../src/data/demo.js';
import type { Candle, MarketsResponse } from '../src/types.js';
import { CoinGeckoClient, getCoinGeckoConfig, mapPool, type CoinGeckoConfig, type PoolResponse } from './provider.js';
import { PersistedResearchReader } from './research-reader.js';

const app = express();
const port = Number(process.env.PORT ?? 8787);
const network = 'solana';
const cacheDurationMs = 60_000;
const cache = new Map<string, { expiresAt: number; fetchedAt: number; value: unknown }>();
const here = path.dirname(fileURLToPath(import.meta.url));
const persistedDataRoot = process.env.AFTERPOOL_DATA_DIR
  ? path.resolve(process.env.AFTERPOOL_DATA_DIR)
  : path.resolve(here, '../data');
const persistedReader = new PersistedResearchReader(persistedDataRoot);

type CacheResult<T> = {
  value: T;
  cached: boolean;
  fetchedAt: number;
};

async function fetchCoinGecko<T>(url: string, config: CoinGeckoConfig): Promise<T> {
  return new CoinGeckoClient(config).get<T>(url);
}

async function withCache<T>(key: string, load: () => Promise<T>): Promise<CacheResult<T>> {
  const saved = cache.get(key);
  if (saved && saved.expiresAt > Date.now()) {
    return { value: saved.value as T, cached: true, fetchedAt: saved.fetchedAt };
  }
  const value = await load();
  const fetchedAt = Date.now();
  cache.set(key, { value, expiresAt: fetchedAt + cacheDurationMs, fetchedAt });
  return { value, cached: false, fetchedAt };
}

app.get('/api/markets', async (request, response) => {
  const parsedPage = Number(request.query.page ?? 1);
  if (!Number.isInteger(parsedPage) || parsedPage < 1 || parsedPage > 10) {
    response.status(400).json({ error: 'Page must be an integer between 1 and 10.' });
    return;
  }
  const page = parsedPage;
  const config = getCoinGeckoConfig();
  if (!config) {
    const pageSize = 10;
    const start = (page - 1) * pageSize;
    const markets = demoMarkets.slice(start, start + pageSize);
    response.json({
      mode: 'demo',
      freshness: 'demo',
      source: 'Synthetic local fixtures',
      lastUpdated: new Date().toISOString(),
      notice: 'Demonstration data only — these are not real Solana markets or on-chain identifiers.',
      page,
      hasNextPage: start + pageSize < demoMarkets.length,
      markets,
    } satisfies MarketsResponse);
    return;
  }

  try {
    const result = await withCache(`markets:${page}`, () =>
      fetchCoinGecko<PoolResponse>(
        `${config.baseUrl}/onchain/networks/${network}/new_pools?include=base_token%2Cquote_token%2Cdex&page=${page}`,
        config,
      ),
    );
    const resources = Array.isArray(result.value.data) ? result.value.data : [];
    const markets = resources.map((resource) => mapPool(resource, result.value.included ?? []));
    response.json({
      mode: 'live',
      freshness: result.cached ? 'cached' : 'live',
      plan: config.plan,
      source: 'CoinGecko GeckoTerminal API',
      lastUpdated: new Date(result.fetchedAt).toISOString(),
      notice: 'New-pools endpoint covers pools created in the past 48 hours and returns up to 20 pools per page.',
      page,
      hasNextPage: resources.length === 20 && page < 10,
      markets,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unexpected CoinGecko request failure.';
    response.status(502).json({ error: message });
  }
});

app.get('/api/markets/:poolAddress', async (request, response) => {
  const config = getCoinGeckoConfig();
  const poolAddress = request.params.poolAddress;

  if (!config) {
    const market = demoMarkets.find((item) => item.poolAddress === poolAddress);
    if (!market) {
      response.status(404).json({ error: 'No synthetic demonstration market matches this pool.' });
      return;
    }
    response.json({
      mode: 'demo',
      freshness: 'demo',
      source: 'Synthetic local fixtures',
      lastUpdated: new Date().toISOString(),
      market,
    });
    return;
  }

  try {
    const url = `${config.baseUrl}/onchain/networks/${network}/pools/${encodeURIComponent(poolAddress)}?include=base_token%2Cquote_token%2Cdex`;
    const result = await withCache(`pool:${poolAddress}`, () => fetchCoinGecko<PoolResponse>(url, config));
    const pool = Array.isArray(result.value.data) ? result.value.data[0] : result.value.data;
    if (!pool) {
      response.status(404).json({ error: 'CoinGecko returned no data for this pool address.' });
      return;
    }
    response.json({
      mode: 'live',
      freshness: result.cached ? 'cached' : 'live',
      source: 'CoinGecko GeckoTerminal API',
      lastUpdated: new Date(result.fetchedAt).toISOString(),
      market: mapPool(pool, result.value.included ?? []),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unexpected CoinGecko request failure.';
    response.status(502).json({ error: message });
  }
});

app.get('/api/markets/:poolAddress/ohlcv', async (request, response) => {
  const config = getCoinGeckoConfig();
  const poolAddress = request.params.poolAddress;

  if (!config) {
    const candles = demoOhlcv[poolAddress];
    if (!candles) {
      response.status(404).json({ error: 'No demonstration history exists for this synthetic pool.' });
      return;
    }
    response.json({ mode: 'demo', freshness: 'demo', source: 'Synthetic local fixtures', candles });
    return;
  }

  try {
    const url = `${config.baseUrl}/onchain/networks/${network}/pools/${encodeURIComponent(poolAddress)}/ohlcv/day?limit=30&currency=usd`;
    const result = await withCache(`ohlcv:${poolAddress}`, () => fetchCoinGecko<{ data?: { attributes?: { ohlcv_list?: unknown[][] } } }>(url, config));
    const rows = result.value.data?.attributes?.ohlcv_list ?? [];
    const candles: Candle[] = rows
      .filter((row): row is [number, number, number, number, number, number] =>
        row.length >= 6 && row.slice(0, 6).every((item) => typeof item === 'number' && Number.isFinite(item)),
      )
      .map(([timestamp, open, high, low, close, volumeUsd]) => ({
        timestamp: timestamp * 1000,
        open,
        high,
        low,
        close,
        volumeUsd,
      }))
      .reverse();

    response.json({
      mode: 'live',
      freshness: result.cached ? 'cached' : 'historical',
      source: `CoinGecko GeckoTerminal API · daily OHLCV${result.cached ? ' · cached' : ''}`,
      candles,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unexpected CoinGecko request failure.';
    response.status(502).json({ error: message });
  }
});

app.get('/api/research/dataset', async (_request, response) => {
  try {
    response.json(await persistedReader.getOverview());
  } catch (error) {
    response.status(500).json({
      error: error instanceof Error ? error.message : 'Unable to read persisted research data.',
    });
  }
});

function positiveLimit(value: unknown, fallback = 100): number | null {
  if (typeof value === 'undefined') return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 500) return null;
  return parsed;
}

app.get('/api/research/status', async (_request, response) => {
  try {
    const [dataset, budget, manifest] = await Promise.all([
      persistedReader.getOverview(),
      persistedReader.getBudgetStatus(),
      persistedReader.getManifestStatus(),
    ]);
    response.json({
      source: 'persisted',
      dataset,
      budget,
      manifest,
    });
  } catch (error) {
    response.status(500).json({
      error: error instanceof Error ? error.message : 'Unable to read persisted system status.',
    });
  }
});

app.get('/api/research/runs', async (request, response) => {
  const limit = positiveLimit(request.query.limit);
  if (limit === null) {
    response.status(400).json({ error: 'limit must be an integer between 1 and 500.' });
    return;
  }
  const status = typeof request.query.status === 'string'
    ? request.query.status
    : undefined;
  if (status && !['success', 'partial', 'failed', 'skipped_due_to_budget'].includes(status)) {
    response.status(400).json({ error: 'status is not a supported collection status.' });
    return;
  }
  try {
    const result = await persistedReader.getCollectionRuns(limit);
    if (status) {
      result.records = result.records.filter((record) =>
        record.recordType === 'collection_run' && record.status === status);
    }
    response.json(result);
  } catch (error) {
    response.status(500).json({
      error: error instanceof Error ? error.message : 'Unable to read collection history.',
    });
  }
});

app.get('/api/research/pools/:poolAddress/history', async (request, response) => {
  const limit = positiveLimit(request.query.limit);
  if (limit === null) {
    response.status(400).json({ error: 'limit must be an integer between 1 and 500.' });
    return;
  }
  const poolAddress = request.params.poolAddress.trim();
  if (!poolAddress || poolAddress.length > 128) {
    response.status(400).json({ error: 'A valid pool address is required.' });
    return;
  }
  const recordType = typeof request.query.recordType === 'string'
    ? request.query.recordType
    : undefined;
  const supportedRecordTypes = new Set([
    'market_snapshot',
    'ohlcv_candle_revision',
    'liquidity_observation',
    'collection_gap',
  ]);
  if (recordType && !supportedRecordTypes.has(recordType)) {
    response.status(400).json({ error: 'recordType is not supported for pool history.' });
    return;
  }
  try {
    const result = await persistedReader.getPoolHistory('solana', poolAddress, limit);
    if (recordType) {
      result.records = result.records.filter((record) => record.recordType === recordType);
    }
    response.json(result);
  } catch (error) {
    response.status(500).json({
      error: error instanceof Error ? error.message : 'Unable to read persisted pool history.',
    });
  }
});

app.get('/api/research/gaps', async (request, response) => {
  const limit = positiveLimit(request.query.limit);
  if (limit === null) {
    response.status(400).json({ error: 'limit must be an integer between 1 and 500.' });
    return;
  }
  const gapType = typeof request.query.gapType === 'string'
    ? request.query.gapType
    : undefined;
  const supportedGapTypes = new Set([
    'provider_request_failed',
    'confirmed_workflow_failure',
    'workflow_cancelled',
    'suspected_missing_schedule',
    'provider_data_unavailable',
    'interval_not_collected',
  ]);
  if (gapType && !supportedGapTypes.has(gapType)) {
    response.status(400).json({ error: 'gapType is not supported.' });
    return;
  }
  try {
    const result = await persistedReader.getCollectionGaps(limit);
    if (gapType) {
      result.records = result.records.filter((record) =>
        record.recordType === 'collection_gap' && record.gapType === gapType);
    }
    response.json(result);
  } catch (error) {
    response.status(500).json({
      error: error instanceof Error ? error.message : 'Unable to read collection gaps.',
    });
  }
});

app.get('/api/research/cohorts', async (request, response) => {
  const from = typeof request.query.from === 'string' ? request.query.from : undefined;
  const to = typeof request.query.to === 'string' ? request.query.to : undefined;
  if (from && !/^\d{4}-\d{2}-\d{2}$/.test(from)) {
    response.status(400).json({ error: 'from must use YYYY-MM-DD format.' });
    return;
  }
  if (to && !/^\d{4}-\d{2}-\d{2}$/.test(to)) {
    response.status(400).json({ error: 'to must use YYYY-MM-DD format.' });
    return;
  }
  if (from && to && from > to) {
    response.status(400).json({ error: 'from must be on or before to.' });
    return;
  }
  try {
    const result = await persistedReader.getCohorts();
    result.cohorts = result.cohorts.filter((cohort) =>
      (!from || cohort.date >= from) && (!to || cohort.date <= to));
    response.json(result);
  } catch (error) {
    response.status(500).json({
      error: error instanceof Error ? error.message : 'Unable to read persisted cohorts.',
    });
  }
});

app.get('/api/research/manifest', async (_request, response) => {
  try {
    response.json(await persistedReader.getManifestStatus());
  } catch (error) {
    response.status(500).json({
      error: error instanceof Error ? error.message : 'Unable to verify persisted manifest.',
    });
  }
});

if (process.env.NODE_ENV === 'production') {
  const distPath = path.resolve(here, '../dist');
  app.use(express.static(distPath));
  app.get('*', (_request, response) => response.sendFile(path.join(distPath, 'index.html')));
}

export { app };

if (process.env.NODE_ENV !== 'test') {
  app.listen(port, '0.0.0.0', () => {
    console.log(`AFTERPOOL API listening on http://localhost:${port}`);
  });
}
