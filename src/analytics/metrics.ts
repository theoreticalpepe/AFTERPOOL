import type { Candle, Market } from '../types';

export type ActivityStatus = 'Active' | 'No 24h swaps' | 'Insufficient data';
export type ResearchStatus = 'Declining activity' | 'Insufficient data';

export function activityStatus(market: Market): ActivityStatus {
  if (market.buys24h === null || market.sells24h === null) return 'Insufficient data';
  return market.buys24h + market.sells24h > 0 ? 'Active' : 'No 24h swaps';
}

export function cohortByDay(markets: Market[]) {
  const groups = new Map<string, Market[]>();
  for (const market of markets) {
    if (!market.poolCreatedAt) continue;
    const day = market.poolCreatedAt.slice(0, 10);
    groups.set(day, [...(groups.get(day) ?? []), market]);
  }

  return [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, members]) => {
      const measurable = members.filter((market) => market.buys24h !== null && market.sells24h !== null);
      const active = measurable.filter((market) => activityStatus(market) === 'Active');
      return {
        date,
        markets: members.length,
        measurable: measurable.length,
        active: active.length,
        activityRate: measurable.length ? (active.length / measurable.length) * 100 : null,
        volumeUsd: members.reduce((sum, market) => sum + (market.volume24hUsd ?? 0), 0),
      };
    });
}

export function candleActivityTrend(candles: Candle[]) {
  if (candles.length < 6) return null;
  const chronological = [...candles].sort((a, b) => a.timestamp - b.timestamp);
  const earlier = chronological.slice(-6, -3);
  const recent = chronological.slice(-3);
  const earlierAverage = earlier.reduce((sum, candle) => sum + candle.volumeUsd, 0) / earlier.length;
  const recentAverage = recent.reduce((sum, candle) => sum + candle.volumeUsd, 0) / recent.length;
  if (earlierAverage === 0) return null;
  return ((recentAverage - earlierAverage) / earlierAverage) * 100;
}

export function marketResearchStatus(candles: Candle[]): ResearchStatus {
  // OHLCV timestamps identify daily interval starts, not exact last-trade times.
  // Empty intervals are requested explicitly; this function reports a volume trend only
  // and never infers current activity or inactivity from candle timestamps.
  if (candles.length < 6) return 'Insufficient data';
  const change = candleActivityTrend(candles);
  return change !== null && change <= -40 ? 'Declining activity' : 'Insufficient data';
}

export function dataCompleteness(market: Market) {
  const fields: Array<keyof Market> = [
    'poolAddress',
    'tokenAddress',
    'quoteTokenAddress',
    'poolCreatedAt',
    'priceUsd',
    'volume24hUsd',
    'reserveUsd',
    'buys24h',
    'sells24h',
  ];
  const present = fields.filter((field) => market[field] !== null).length;
  return { present, total: fields.length, percentage: Math.round((present / fields.length) * 100) };
}

export type AfterlifeIndex = {
  value: number;
  activitySignal: number | null;
  tradingConsistency: number | null;
  trendCategory: number | null;
  dataCompleteness: number;
  evidenceCoverage: number;
  confidence: 'limited';
};

export function afterlifeIndex(market: Market, candles: Candle[]): AfterlifeIndex | null {
  if (candles.length < 6) return null;

  const chronological = [...candles].sort((a, b) => a.timestamp - b.timestamp);
  const hasActivityCounts = market.buys24h !== null && market.sells24h !== null;
  const activitySignal = hasActivityCounts
    ? (market.buys24h! + market.sells24h! > 0 ? 100 : 0)
    : null;
  const tradingConsistency = Math.round(
    chronological.filter((candle) => candle.volumeUsd > 0).length / chronological.length * 100,
  );

  const trend = candleActivityTrend(chronological);
  if (trend === null) return null;
  const trendCategory = trend >= 0 ? 100 : trend >= -40 ? 70 : 30;
  const coverage = dataCompleteness(market).percentage;

  if (activitySignal === null) return null;

  const chronologicalCoverage = Math.min(
    100,
    Math.round((chronological.length / 30) * 100),
  );
  const evidenceCoverage = Math.round(
    coverage * 0.50 +
    chronologicalCoverage * 0.50,
  );

  const value = Math.round(
    activitySignal * 0.40 +
    tradingConsistency * 0.30 +
    trendCategory * 0.30,
  );

  return {
    value,
    activitySignal,
    tradingConsistency,
    trendCategory,
    dataCompleteness: coverage,
    evidenceCoverage,
    confidence: 'limited',
  };
}
