import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const dataRoot = path.resolve(process.argv[2] ?? 'data-source/data');
const outputPath = path.resolve(process.argv[3] ?? 'public/live-data.json');

async function readPartitionKind(kind) {
  const directory = path.join(dataRoot, kind);
  let names;
  try {
    names = (await readdir(directory)).filter((name) => /^\d{4}-(0[1-9]|1[0-2])\.jsonl$/.test(name)).sort();
  } catch (error) {
    if (error && typeof error === 'object' && error.code === 'ENOENT') return [];
    throw error;
  }

  const records = [];
  for (const name of names) {
    const filePath = path.join(directory, name);
    const text = await readFile(filePath, 'utf8');
    const lines = text.split('\n').filter((line) => line.trim().length > 0);
    const partitionRecords = lines.map((line, index) => {
      try {
        return JSON.parse(line);
      } catch (error) {
        throw new Error(`Invalid JSONL in ${kind}/${name} at line ${index + 1}: ${error instanceof Error ? error.message : 'invalid JSON'}`);
      }
    });
    records.push(...partitionRecords);
    partitions[`${kind}/${name}`] = {
      count: partitionRecords.length,
      sha256: createHash('sha256').update(text).digest('hex'),
    };
  }
  return records;
}

const partitions = {};
const [poolRecords, discoveryRecords, snapshots, candleRevisions, liquidityRecords, runRecords, gapRecords] = await Promise.all([
  readPartitionKind('pools'),
  readPartitionKind('discovery-observations'),
  readPartitionKind('market-observations'),
  readPartitionKind('ohlcv-candles'),
  readPartitionKind('liquidity-observations'),
  readPartitionKind('collection-runs'),
  readPartitionKind('collection-gaps'),
]);

const latestBy = (records, keyOf, timestampOf) => {
  const map = new Map();
  for (const record of records) {
    const key = keyOf(record);
    if (!key) continue;
    const current = map.get(key);
    if (!current || Date.parse(timestampOf(record) ?? '') >= Date.parse(timestampOf(current) ?? '')) {
      map.set(key, record);
    }
  }
  return map;
};

const poolsByAddress = latestBy(
  poolRecords,
  (record) => record.network === 'solana' ? record.poolAddress : null,
  (record) => record.recordedAt,
);
const snapshotsByAddress = latestBy(
  snapshots.filter((record) => record.recordType === 'market_snapshot' && record.snapshotStatus === 'success'),
  (record) => record.network === 'solana' ? record.poolAddress : null,
  (record) => record.collectedAt,
);

const shortAddress = (address) => address.length > 12
  ? `${address.slice(0, 6)}…${address.slice(-4)}`
  : address;

const markets = [...snapshotsByAddress.values()]
  .map((snapshot) => {
    const address = snapshot.poolAddress;
    const pool = poolsByAddress.get(address);
    return {
      id: address,
      network: 'solana',
      poolAddress: address,
      poolName: typeof snapshot.poolName === 'string' && snapshot.poolName.length > 0
        ? snapshot.poolName
        : `Solana pool ${shortAddress(address)}`,
      tokenName: typeof snapshot.tokenName === 'string' ? snapshot.tokenName : null,
      symbol: typeof snapshot.symbol === 'string' && snapshot.symbol.length > 0
        ? snapshot.symbol
        : `POOL-${address.slice(0, 4).toUpperCase()}`,
      tokenAddress: typeof snapshot.tokenAddress === 'string' ? snapshot.tokenAddress : null,
      quoteSymbol: typeof snapshot.quoteSymbol === 'string' ? snapshot.quoteSymbol : null,
      quoteTokenAddress: typeof snapshot.quoteTokenAddress === 'string' ? snapshot.quoteTokenAddress : null,
      dex: typeof snapshot.dex === 'string' ? snapshot.dex : null,
      // Preserve the provider's creation timestamp separately from AFTERPOOL first-seen time.
      poolCreatedAt: typeof pool?.providerPoolCreatedAt === 'string' ? pool.providerPoolCreatedAt : null,
      firstSeenAt: typeof pool?.firstSeenAt === 'string' ? pool.firstSeenAt : null,
      priceUsd: typeof snapshot.priceUsd === 'number' ? snapshot.priceUsd : null,
      volume24hUsd: typeof snapshot.volumeH24Usd === 'number' ? snapshot.volumeH24Usd : null,
      reserveUsd: typeof snapshot.reserveUsd === 'number' ? snapshot.reserveUsd : null,
      buys24h: Number.isInteger(snapshot.buysH24) ? snapshot.buysH24 : null,
      sells24h: Number.isInteger(snapshot.sellsH24) ? snapshot.sellsH24 : null,
      source: 'CoinGecko GeckoTerminal · persisted observation',
    };
  })
  .sort((left, right) => (right.volume24hUsd ?? -1) - (left.volume24hUsd ?? -1));

if (poolRecords.length === 0 || discoveryRecords.length === 0 || snapshots.length === 0) {
  throw new Error('Persisted data branch has no complete pool-discovery and market-snapshot dataset.');
}

const latestCandles = latestBy(
  candleRevisions.filter((record) => record.recordType === 'ohlcv_candle_revision'),
  (record) => record.network === 'solana' && record.poolAddress
    ? `${record.poolAddress}:${record.candleIntervalStart}`
    : null,
  (record) => record.collectedAt,
);
const candlesByPool = {};
for (const candle of latestCandles.values()) {
  const timestamp = Date.parse(candle.candleIntervalStart);
  if (!Number.isFinite(timestamp)) continue;
  const items = candlesByPool[candle.poolAddress] ?? [];
  items.push({
    timestamp,
    open: candle.open,
    high: candle.high,
    low: candle.low,
    close: candle.close,
    volumeUsd: candle.volumeUsd,
  });
  candlesByPool[candle.poolAddress] = items;
}
for (const candles of Object.values(candlesByPool)) {
  candles.sort((left, right) => left.timestamp - right.timestamp);
}

const latestRunAt = runRecords
  .map((record) => record.completedAt)
  .filter((value) => typeof value === 'string')
  .sort()
  .at(-1) ?? null;
const latestCollectionAt = [...snapshots, ...candleRevisions, ...liquidityRecords]
  .map((record) => record.collectedAt)
  .filter((value) => typeof value === 'string')
  .sort()
  .at(-1) ?? null;
const lastUpdated = latestCollectionAt ?? latestRunAt ?? new Date().toISOString();

const overview = {
  source: 'persisted',
  dataRoot: 'Public GitHub data branch · CoinGecko GeckoTerminal observations',
  available: poolRecords.length > 0 || discoveryRecords.length > 0 || snapshots.length > 0,
  partitions,
  poolCount: poolsByAddress.size,
  discoveryCount: discoveryRecords.length,
  snapshotCount: snapshots.length,
  ohlcvCount: candleRevisions.length,
  liquidityCount: liquidityRecords.length,
  runCount: runRecords.length,
  gapCount: gapRecords.length,
  latestRunAt,
  latestCollectionAt,
};

const dataset = {
  generatedAt: new Date().toISOString(),
  lastUpdated,
  source: 'CoinGecko GeckoTerminal · persisted research observations',
  markets,
  candlesByPool,
  overview,
};

await mkdir(path.dirname(outputPath), { recursive: true });
await writeFile(outputPath, JSON.stringify(dataset), 'utf8');
console.log(JSON.stringify({
  outputPath,
  markets: markets.length,
  pools: overview.poolCount,
  discoveries: overview.discoveryCount,
  snapshots: overview.snapshotCount,
  ohlcv: overview.ohlcvCount,
  runs: overview.runCount,
  gaps: overview.gapCount,
  lastUpdated,
}));
