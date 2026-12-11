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
  const candles: Candle[] = Array.from({ length: 6 }, (_, index) => ({
    timestamp: index,
    open: 1,
    high: 1,
    low: 1,
    close: 1,
    volumeUsd: index < 3 ? 10 : 5,
  }));
  assert.equal(candleActivityTrend(candles), -50);
  assert.equal(candleActivityTrend(candles.slice(0, 5)), null);
});

test('research status uses the last positive-volume daily interval and requires seven days of evidence', () => {
  const now = 1_800_000_000_000;
  const recent = [{ timestamp: now - 49 * 3_600_000, open: 1, high: 1, low: 1, close: 1, volumeUsd: 1 }];
  assert.equal(marketResearchStatus(recent, 24, now), 'Insufficient data');

  const longWindow: Candle[] = Array.from({ length: 9 }, (_, index) => ({
    timestamp: now - (8 - index) * 86_400_000,
    open: 1,
    high: 1,
    low: 1,
    close: 1,
    volumeUsd: index === 0 ? 1 : 0,
  }));
  assert.equal(marketResearchStatus(longWindow, 24, now), 'No recent reported volume');
  assert.equal(marketResearchStatus(longWindow, 192, now), 'Active');

  const recentVolume = longWindow.map((candle, index) => ({ ...candle, volumeUsd: index === 8 ? 1 : 0 }));
  assert.equal(marketResearchStatus(recentVolume, 24, now), 'Active');
});

test('declining label needs six candles and a recent last observation', () => {
  const now = 1_800_000_000_000;
  const candles: Candle[] = Array.from({ length: 6 }, (_, index) => ({
    timestamp: now - (5 - index) * 86_400_000 - (index === 5 ? 3_600_000 : 0),
    open: 1,
    high: 1,
    low: 1,
    close: 1,
    volumeUsd: index < 3 ? 100 : 50,
  }));
  assert.equal(marketResearchStatus(candles), 'Declining activity');
  assert.equal(marketResearchStatus([]), 'Insufficient data');
});

test('afterlife index requires enough data and applies the documented weights', () => {
  const now = 1_800_000_000_000;
  const candles: Candle[] = Array.from({ length: 6 }, (_, index) => ({
    timestamp: now - (5 - index) * 86_400_000,
    open: 1,
    high: 1,
    low: 1,
    close: 1,
    volumeUsd: index < 3 ? 100 : 50,
  }));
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
});test('research status never infers current activity or inactivity from candle timestamps', () => {
  const now = 1_800_000_000_000;
  const recent = [{ timestamp: now - 1_000, open: 1, high: 1, low: 1, close: 1, volumeUsd: 1 }];
  assert.equal(marketResearchStatus(recent), 'Insufficient data');

  const old: Candle[] = Array.from({ length: 8 }, (_, index) => ({
    timestamp: now - (10 - index) * 86_400_000,
    open: 1,
    high: 1,
    low: 1,
    close: 1,
    volumeUsd: 1,
  }));
  assert.equal(marketResearchStatus(old), 'Insufficient data');
});

test('declining label needs six candles, seven days of coverage, and recent reported volume', () => {
  const now = 1_800_000_000_000;
  const candles: Candle[] = Array.from({ length: 8 }, (_, index) => ({
    timestamp: now - (7 - index) * 86_400_000 - (index === 7 ? 3_600_000 : 0),
    open: 1,
    high: 1,
    low: 1,
    close: 1,
    volumeUsd: index < 3 ? 100 : index < 6 ? 50 : 50,
  }));
  assert.equal(marketResearchStatus(candles, 24, now), 'Declining activity');
  assert.equal(marketResearchStatus([], 24, now), 'Insufficient data');
});

test('afterlife index requires enough data and applies the documented weights', () => {
  const now = 1_800_000_000_000;
  const candles: Candle[] = Array.from({ length: 6 }, (_, index) => ({
    timestamp: now - (5 - index) * 86_400_000,
    open: 1,
    high: 1,
    low: 1,
    close: 1,
    volumeUsd: index < 3 ? 100 : 50,
  }));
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
