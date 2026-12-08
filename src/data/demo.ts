import type { Candle, Market } from '../types.js';

/**
 * Synthetic-only fixtures for the local demonstration mode.
 * These identifiers and observations are illustrative and do not represent
 * real Solana pools, tokens, trades, or provider history.
 */
const fixtures: Array<{
  id: string;
  name: string;
  symbol: string;
  dex: string;
  createdAt: string;
  price: number;
  volume: number;
  reserve: number;
  buys: number;
  sells: number;
}> = [
  { id: 'demo-pool-001', name: 'Afterglow / USDC', symbol: 'AGLOW', dex: 'Orca', createdAt: '2026-12-07T10:00:00.000Z', price: 0.0842, volume: 184200, reserve: 642000, buys: 184, sells: 151 },
  { id: 'demo-pool-002', name: 'Driftwood / USDC', symbol: 'DRIFT', dex: 'Raydium', createdAt: '2026-12-06T08:30:00.000Z', price: 0.0128, volume: 92700, reserve: 318000, buys: 96, sells: 88 },
  { id: 'demo-pool-003', name: 'Lumen / SOL', symbol: 'LUMEN', dex: 'Meteora', createdAt: '2026-12-05T15:20:00.000Z', price: 0.231, volume: 42100, reserve: 156000, buys: 42, sells: 39 },
  { id: 'demo-pool-004', name: 'Northstar / USDC', symbol: 'NSTAR', dex: 'Orca', createdAt: '2026-12-04T12:10:00.000Z', price: 0.0064, volume: 12600, reserve: 88400, buys: 17, sells: 21 },
  { id: 'demo-pool-005', name: 'Pebble / SOL', symbol: 'PEBBLE', dex: 'Raydium', createdAt: '2026-12-03T06:45:00.000Z', price: 0.00192, volume: 8300, reserve: 47200, buys: 8, sells: 11 },
  { id: 'demo-pool-006', name: 'Quietwave / USDC', symbol: 'QWAVE', dex: 'Meteora', createdAt: '2026-12-02T18:00:00.000Z', price: 0.041, volume: 2100, reserve: 29100, buys: 2, sells: 3 },
  { id: 'demo-pool-007', name: 'Bluehour / SOL', symbol: 'BLUE', dex: 'Orca', createdAt: '2026-12-01T09:15:00.000Z', price: 0.0175, volume: 0, reserve: 18400, buys: 0, sells: 0 },
  { id: 'demo-pool-008', name: 'Lowtide / USDC', symbol: 'TIDE', dex: 'Raydium', createdAt: '2026-11-30T14:35:00.000Z', price: 0.0031, volume: 0, reserve: 9200, buys: 0, sells: 0 },
  { id: 'demo-pool-009', name: 'Daybreak / SOL', symbol: 'DAWN', dex: 'Meteora', createdAt: '2026-11-29T11:05:00.000Z', price: 0.109, volume: 760, reserve: 6100, buys: 1, sells: 1 },
  { id: 'demo-pool-010', name: 'Stillwater / USDC', symbol: 'STILL', dex: 'Orca', createdAt: '2026-11-28T07:50:00.000Z', price: 0.00084, volume: 0, reserve: 2400, buys: 0, sells: 0 },
];

export const demoMarkets: Market[] = fixtures.map((fixture) => ({
  id: fixture.id,
  network: 'solana',
  poolAddress: fixture.id,
  poolName: fixture.name,
  tokenName: fixture.name.split(' / ')[0],
  symbol: fixture.symbol,
  tokenAddress: null,
  quoteSymbol: fixture.name.endsWith('USDC') ? 'USDC' : 'SOL',
  quoteTokenAddress: null,
  dex: fixture.dex,
  poolCreatedAt: fixture.createdAt,
  priceUsd: fixture.price,
  volume24hUsd: fixture.volume,
  reserveUsd: fixture.reserve,
  buys24h: fixture.buys,
  sells24h: fixture.sells,
  source: 'Synthetic local fixtures',
}));

const demoCandles: Candle[] = [
  { timestamp: Date.parse('2026-12-02T00:00:00.000Z'), open: 0.071, high: 0.078, low: 0.069, close: 0.075, volumeUsd: 18500 },
  { timestamp: Date.parse('2026-12-03T00:00:00.000Z'), open: 0.075, high: 0.083, low: 0.073, close: 0.081, volumeUsd: 22100 },
  { timestamp: Date.parse('2026-12-04T00:00:00.000Z'), open: 0.081, high: 0.089, low: 0.079, close: 0.086, volumeUsd: 24800 },
  { timestamp: Date.parse('2026-12-05T00:00:00.000Z'), open: 0.086, high: 0.091, low: 0.082, close: 0.084, volumeUsd: 19200 },
  { timestamp: Date.parse('2026-12-06T00:00:00.000Z'), open: 0.084, high: 0.087, low: 0.078, close: 0.081, volumeUsd: 13700 },
  { timestamp: Date.parse('2026-12-07T00:00:00.000Z'), open: 0.081, high: 0.086, low: 0.079, close: 0.0842, volumeUsd: 11400 },
];

export const demoOhlcv: Record<string, Candle[]> = Object.fromEntries(
  demoMarkets.map((market) => [market.poolAddress as string, demoCandles]),
);
