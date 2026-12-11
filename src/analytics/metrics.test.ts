import assert from 'node:assert/strict';
import test from 'node:test';
import { activityStatus, afterlifeIndex, candleActivityTrend, cohortByDay, marketResearchStatus } from './metrics.js';
import type { Candle, Market } from '../types.js';

const baseMarket: Market = {
  id: 'pool',
  network: 'solana',
  poolAddress: null,
  poolName: 'TOKEN / SOL',
  tokenName: null,
  symbol: 'TOKEN',
  tokenAddress: null,
  quoteSymbol: 'SOL',
  quoteTokenAddress: null,
  dex: null,
  poolCreatedAt: '2026-01-02T00:00:00.000Z',
  priceUsd: null,
  volume24hUsd: null,
  reserveUsd: null,
  buys24h: null,
  sells24h: null,
  source: 'test',
};

const candlesWithVolumes = (volumes: number[]): Candle[] =>
  volumes.map((volumeUsd, index) => ({
    timestamp: index * 86_400_000,
    open: 1,
    high: 1,
    low: 1,
    close: 1,
    volumeUsd,
  }));

test('activity status distinguishes missing counts from zero swaps', () => {
  assert.equal(activityStatus(baseMarket), 'Insufficient data');
  assert.equal(activityStatus({ ...baseMarket, buys24h: 0, sells24h: 0 }), 'No 24h swaps');
  assert.equal(activityStatus({ ...baseMarket, buys24h: 0, sells24h: 1 }), 'Active');
});

test('cohorts report measured activity only for markets with both swap counts', () => {
  const cohorts = cohortByDay([
    { ...baseMarket, buys24h: 1, sells24h: 0 },
    { ...baseMarket, buys24h: 0, sells24h: 0 },
    baseMarket,
  ]);
  assert.equal(cohorts.length, 1);
  assert.equal(cohorts[0]?.markets, 3);
  assert.equal(cohorts[0]?.measurable, 2);
  assert.equal(cohorts[0]?.activityRate, 50);
});

test('activity trend requires six candles and compares equally sized windows', () => {
  const candles = candlesWithVolumes([10, 10, 10, 5, 5, 5]);
  assert.equal(candleActivityTrend(candles), -50);
  assert.equal(candleActivityTrend(candles.slice(0, 5)), null);
});

test('candle timestamps never prove current activity or inactivity', () => {
  assert.equal(marketResearchStatus(candlesWithVolumes([1])), 'Insufficient data');
  assert.equal(marketResearchStatus(candlesWithVolumes(Array(12).fill(1))), 'Insufficient data');
});

test('declining activity requires six candles and a 40% volume reduction', () => {
  assert.equal(marketResearchStatus(candlesWithVolumes([100, 100, 100, 50, 50, 50])), 'Declining activity');
  assert.equal(marketResearchStatus(candlesWithVolumes([100, 100, 100, 70, 70, 70])), 'Insufficient data');
  assert.equal(marketResearchStatus([]), 'Insufficient data');
});

test('afterlife index requires enough data and applies documented component weights', () => {
  const candles = candlesWithVolumes([100, 100, 100, 50, 50, 50]);
  assert.equal(afterlifeIndex(baseMarket, candles), null);

  const completeMarket: Market = {
    ...baseMarket,
    poolAddress: 'pool',
    tokenAddress: 'token',
    quoteTokenAddress: 'quote',
    priceUsd: 1,
    volume24hUsd: 100,
    reserveUsd: 100,
    buys24h: 1,
    sells24h: 1,
  };
  assert.deepEqual(afterlifeIndex(completeMarket, candles), {
    value: 79,
    activityPersistence: 100,
    tradingConsistency: 100,
    trendPersistence: 30,
    dataCompleteness: 100,
    evidenceCoverage: 60,
    confidence: 'limited',
  });
});
