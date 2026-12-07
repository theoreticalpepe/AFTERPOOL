import assert from 'node:assert/strict';
import test from 'node:test';
import { SolanaCollector } from './collector.js';
import { collectionExitCode, getCollectorOptionsForMode } from './collection-modes.js';
import {
  CoinGeckoClient,
  getCoinGeckoConfig,
  retryDelayMs,
  validateFetchOptions,
  type CoinGeckoConfig,
  type CoinGeckoResource,
  type PoolResponse,
} from './provider.js';

const demoConfig: CoinGeckoConfig = {
  baseUrl: 'https://api.coingecko.com/api/v3',
  header: 'x-cg-demo-api-key',
  key: 'test-key-not-a-secret',
  plan: 'demo',
};

function poolResource(
  address: string,
  overrides: Record<string, unknown> = {},
): CoinGeckoResource {
  return {
    id: `solana_${address}`,
    type: 'pool',
    attributes: {
      address,
      name: 'TEST / SOL',
      pool_created_at: '2026-12-01T12:00:00Z',
      base_token_price_usd: '0.25',
      reserve_in_usd: '1250',
      transactions: { h24: { buys: 3, sells: 2 } },
      volume_usd: { h24: '500' },
      ...overrides,
    },
    relationships: {
      base_token: { data: { id: 'solana_token' } },
      quote_token: { data: { id: 'solana_sol' } },
      dex: { data: { id: 'sample-dex' } },
    },
  };
}

function poolResponse(address: string, overrides: Record<string, unknown> = {}): PoolResponse {
  return {
    data: [poolResource(address, overrides)],
    included: [
      { id: 'solana_token', type: 'token', attributes: { address: 'TOKEN1', name: 'Test', symbol: 'TEST' } },
      { id: 'solana_sol', type: 'token', attributes: { address: 'So11111111111111111111111111111111111111112', name: 'Solana', symbol: 'SOL' } },
      { id: 'sample-dex', type: 'dex', attributes: { name: 'Sample DEX' } },
    ],
  };
}

function jsonResponse(body: unknown, status = 200, headers?: HeadersInit): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...(headers as Record<string, string> | undefined) },
  });
}

test('environment configuration selects Pro before Demo and rejects missing keys', () => {
  assert.equal(getCoinGeckoConfig({ CG_DEMO_API_KEY: ' demo ' })?.plan, 'demo');
  assert.equal(getCoinGeckoConfig({
    CG_DEMO_API_KEY: 'demo',
    CG_PRO_API_KEY: ' pro ',
  })?.header, 'x-cg-pro-api-key');
  assert.equal(getCoinGeckoConfig({}), null);
  assert.throws(
    () => SolanaCollector.fromEnvironment({}),
    /Invalid API configuration/,
  );
});

test('successful discovery preserves provider and collection timestamps', async () => {
  const fetchImpl = (async () => jsonResponse(poolResponse('POOL1'))) as typeof fetch;
  const fixedNow = () => new Date('2026-12-06T04:00:00.000Z');
  const collector = new SolanaCollector(demoConfig, { fetchImpl, retryCount: 0 });
  const discoveries = await collector.discover({ maxPages: 1, now: fixedNow });

  assert.equal(discoveries.length, 1);
  assert.deepEqual(discoveries[0]?.poolIdentity, { network: 'solana', poolAddress: 'POOL1' });
  assert.equal(discoveries[0]?.providerPoolCreatedAt, '2026-12-01T12:00:00Z');
  assert.equal(discoveries[0]?.collectedAt, '2026-12-06T04:00:00.000Z');
});

test('empty discovery results return an empty list', async () => {
  const fetchImpl = (async () => jsonResponse({ data: [] })) as typeof fetch;
  const collector = new SolanaCollector(demoConfig, { fetchImpl, retryCount: 0 });
  assert.deepEqual(await collector.discover({ maxPages: 3 }), []);
});

test('successful pool snapshot and missing provider fields remain typed and separate', async () => {
  const fetchImpl = (async () => jsonResponse(poolResponse('POOL2', {
    base_token_price_usd: null,
    reserve_in_usd: null,
    transactions: null,
    volume_usd: null,
  }))) as typeof fetch;
  const collector = new SolanaCollector(demoConfig, { fetchImpl, retryCount: 0 });
  const snapshot = await collector.getSnapshot(
    'POOL2',
    () => new Date('2026-12-06T05:00:00.000Z'),
  );

  assert.equal(snapshot.poolIdentity.network, 'solana');
  assert.equal(snapshot.poolIdentity.poolAddress, 'POOL2');
  assert.equal(snapshot.market.priceUsd, null);
  assert.equal(snapshot.market.reserveUsd, null);
  assert.equal(snapshot.market.buys24h, null);
  assert.equal(snapshot.market.sells24h, null);
  assert.equal(snapshot.collectedAt, '2026-12-06T05:00:00.000Z');
});

test('daily OHLCV preserves provider timestamps and candle interval boundaries', async () => {
  const timestamp = 1_800_000_000;
  const fetchImpl = (async () => jsonResponse({
    data: { attributes: { ohlcv_list: [[timestamp, 1, 2, 0.5, 1.5, 321]] } },
  })) as typeof fetch;
  const collector = new SolanaCollector(demoConfig, { fetchImpl, retryCount: 0 });
  const result = await collector.getDailyOhlcv(
    'POOL3',
    () => new Date('2026-12-06T06:00:00.000Z'),
  );

  assert.equal(result.candles.length, 1);
  assert.equal(result.candles[0]?.providerTimestampSeconds, timestamp);
  assert.equal(result.candles[0]?.candleIntervalEnd, new Date((timestamp + 86_400) * 1000).toISOString());
  assert.equal(result.candles[0]?.collectedAt, '2026-12-06T06:00:00.000Z');
});

test('OHLCV skips malformed rows and never invents exact trade timestamps', async () => {
  const fetchImpl = (async () => jsonResponse({
    data: { attributes: { ohlcv_list: [[1, 1, 2, 0.5, 'bad', 100], [2, 1, 2, 0.5, 1.5, 0]] } },
  })) as typeof fetch;
  const collector = new SolanaCollector(demoConfig, { fetchImpl, retryCount: 0 });
  const result = await collector.getDailyOhlcv('POOL4');

  assert.equal(result.candles.length, 1);
  assert.equal(result.candles[0]?.volumeUsd, 0);
  assert.equal('providerExactTradeTimestamp' in result.candles[0]!, false);
});

test('HTTP 429 is retried and then reported clearly', async () => {
  let calls = 0;
  const fetchImpl = (async () => {
    calls += 1;
    return calls === 1
      ? jsonResponse({ error: 'limit' }, 429, { 'retry-after': '0' })
      : jsonResponse({ data: [] });
  }) as typeof fetch;
  const client = new CoinGeckoClient(demoConfig, {
    fetchImpl,
    retryCount: 1,
    retryBaseMs: 0,
    sleep: async () => undefined,
  });

  await client.get('/retry');
  assert.equal(calls, 2);
  assert.equal(client.apiRequestCount, 2);

  const alwaysLimited = new CoinGeckoClient(demoConfig, {
    fetchImpl: (async () => jsonResponse({}, 429)) as typeof fetch,
    retryCount: 0,
  });
  await assert.rejects(() => alwaysLimited.get('/limited'), /HTTP 429/);
});

test('Retry-After supports numeric, HTTP-date, zero, and invalid values', () => {
  const nowMs = Date.parse('2026-12-06T04:00:00.000Z');
  assert.equal(retryDelayMs('2.5', 250, 30_000, 0, nowMs), 2_500);
  assert.equal(
    retryDelayMs('Sun, 06 Dec 2026 04:00:10 GMT', 250, 30_000, 0, nowMs),
    10_000,
  );
  assert.equal(retryDelayMs('0', 250, 30_000, 0, nowMs), 0);
  assert.equal(retryDelayMs('not-a-date', 250, 30_000, 2, nowMs), 1_000);
  assert.equal(retryDelayMs('60', 250, 5_000, 0, nowMs), 5_000);
});

test('fetch configuration rejects invalid retry and timeout values', () => {
  for (const options of [
    { timeoutMs: 0 },
    { timeoutMs: -1 },
    { timeoutMs: 1.5 },
    { timeoutMs: Number.POSITIVE_INFINITY },
    { timeoutMs: 120_001 },
    { retryCount: -1 },
    { retryCount: 1.5 },
    { retryCount: Number.POSITIVE_INFINITY },
    { retryCount: 11 },
    { retryBaseMs: -1 },
    { maxRetryDelayMs: -1 },
  ]) {
    assert.throws(() => validateFetchOptions(options), /must be an integer between/);
  }
  assert.doesNotThrow(() => validateFetchOptions({
    timeoutMs: 12_000,
    retryCount: 2,
    retryBaseMs: 250,
    maxRetryDelayMs: 30_000,
  }));
});

test('a real pending fetch is aborted by the timeout mechanism', async () => {
  const pendingFetch = (async (_input: string | URL | Request, init?: RequestInit) =>
    await new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        reject(new DOMException('The operation was aborted.', 'AbortError'));
      }, { once: true });
    })) as typeof fetch;
  const client = new CoinGeckoClient(demoConfig, {
    fetchImpl: pendingFetch,
    timeoutMs: 20,
    retryCount: 0,
  });

  await assert.rejects(() => client.get('/pending'), /timed out/);
});

test('network errors and timeouts retry and report final failure', async () => {
  let networkCalls = 0;
  const networkFetch = (async () => {
    networkCalls += 1;
    throw new Error('connection reset');
  }) as typeof fetch;
  const networkClient = new CoinGeckoClient(demoConfig, {
    fetchImpl: networkFetch,
    retryCount: 2,
    retryBaseMs: 0,
    sleep: async () => undefined,
  });
  await assert.rejects(() => networkClient.get('/network'), /network request failed/);
  assert.equal(networkCalls, 3);

  const timeoutFetch = (async () => {
    throw new DOMException('The operation was aborted.', 'AbortError');
  }) as typeof fetch;
  const timeoutClient = new CoinGeckoClient(demoConfig, {
    fetchImpl: timeoutFetch,
    timeoutMs: 10,
    retryCount: 1,
    retryBaseMs: 0,
    sleep: async () => undefined,
  });
  await assert.rejects(() => timeoutClient.get('/timeout'), /timed out|network request failed/);
});

test('pool refresh operations are capped at the configured default and limit', async () => {
  const addresses = Array.from({ length: 30 }, (_, index) => `POOL${index + 1}`);
  const fetchImpl = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes('/new_pools')) {
      return jsonResponse({
        data: addresses.map((address) => poolResource(address)),
        included: [],
      });
    }
    const match = url.match(/\/pools\/(POOL\d+)/);
    return jsonResponse(poolResponse(match?.[1] ?? 'UNKNOWN'));
  }) as typeof fetch;
  const collector = new SolanaCollector(demoConfig, { fetchImpl, retryCount: 0 });
  const summary = await collector.collect({
    refreshCap: 25,
    discoveryMaxPages: 1,
    now: () => new Date('2026-12-06T07:00:00.000Z'),
  });

  assert.equal(summary.status, 'success');
  assert.equal(summary.refreshCap, 25);
  assert.equal(summary.snapshots.length, 25);
  assert.equal(summary.discoveries.length, 30);
  assert.equal(summary.ohlcv.length, 0);

  await assert.rejects(
    () => new SolanaCollector(demoConfig).collect({ refreshCap: 0 }),
    /positive integers/,
  );
});

test('collection modes invoke only their permitted provider operations', async () => {
  const operations: string[] = [];
  const fetchImpl = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes('/new_pools')) {
      operations.push('discovery');
      return jsonResponse({ data: [poolResource('SAVED_POOL')], included: [] });
    }
    if (url.includes('/ohlcv')) {
      operations.push('ohlcv');
      return jsonResponse({ data: { attributes: { ohlcv_list: [] } } });
    }
    operations.push('snapshot');
    return jsonResponse(poolResponse('SAVED_POOL'));
  }) as typeof fetch;
  const collector = new SolanaCollector(demoConfig, { fetchImpl, retryCount: 0 });
  const configuration = { poolRefreshCap: 25, ohlcvMaxPools: 25, discoveryMaxPages: 1 };
  const savedPools = ['SAVED_POOL'];

  for (const [mode, expected] of [
    ['discovery', ['discovery']],
    ['discovery_snapshots', ['discovery', 'snapshot']],
    ['snapshots', ['snapshot']],
    ['ohlcv', ['ohlcv']],
    ['full', ['discovery', 'snapshot', 'ohlcv']],
  ] as const) {
    operations.length = 0;
    await collector.collect({
      ...getCollectorOptionsForMode(mode, savedPools, configuration),
      now: () => new Date('2026-12-06T08:00:00.000Z'),
    });
    assert.deepEqual(operations, expected, `${mode} mode issued only its allowed requests`);
  }
});

test('only successful collection is a successful process exit', () => {
  assert.equal(collectionExitCode('success'), 0);
  assert.equal(collectionExitCode('partial'), 1);
  assert.equal(collectionExitCode('failed'), 1);
  assert.equal(collectionExitCode('skipped_due_to_budget'), 2);
});

test('collector preserves requested pool identity if provider address differs', async () => {
  const fetchImpl = (async () => jsonResponse(poolResponse('DIFFERENT_PROVIDER_ADDRESS'))) as typeof fetch;
  const collector = new SolanaCollector(demoConfig, { fetchImpl, retryCount: 0 });
  const snapshot = await collector.getSnapshot('REQUESTED_ADDRESS');

  assert.deepEqual(snapshot.poolIdentity, {
    network: 'solana',
    poolAddress: 'REQUESTED_ADDRESS',
  });
  assert.equal(snapshot.providerReturnedAddress, 'DIFFERENT_PROVIDER_ADDRESS');
});

test('a collection with no successful operations is failed', async () => {
  const fetchImpl = (async () => {
    throw new Error('connection reset');
  }) as typeof fetch;
  const collector = new SolanaCollector(demoConfig, {
    fetchImpl,
    retryCount: 0,
  });
  const summary = await collector.collect({ refreshCap: 25, discoveryMaxPages: 1 });

  assert.equal(summary.status, 'failed');
  assert.equal(summary.discoveries.length, 0);
  assert.equal(summary.snapshots.length, 0);
  assert.equal(summary.errors[0]?.operation, 'discovery');
});

test('snapshot failure does not corrupt unrelated snapshot results', async () => {
  const fetchImpl = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes('/new_pools')) {
      return jsonResponse({
        data: [poolResource('POOL_A'), poolResource('POOL_B')],
        included: [],
      });
    }
    if (url.includes('/POOL_A')) {
      throw new Error('network failure');
    }
    return jsonResponse(poolResponse('POOL_B'));
  }) as typeof fetch;
  const collector = new SolanaCollector(demoConfig, {
    fetchImpl,
    retryCount: 0,
  });
  const summary = await collector.collect({
    refreshCap: 25,
    discoveryMaxPages: 1,
  });

  assert.equal(summary.status, 'partial');
  assert.equal(summary.snapshots.length, 1);
  assert.equal(summary.snapshots[0]?.poolIdentity.poolAddress, 'POOL_B');
  assert.equal(summary.errors[0]?.operation, 'snapshot');
  assert.equal(summary.errors[0]?.poolAddress, 'POOL_A');
});

test('one partial OHLCV failure leaves other pool collection results intact', async () => {
  const fetchImpl = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes('/new_pools')) {
      return jsonResponse({
        data: [poolResource('POOL_A'), poolResource('POOL_B')],
        included: [],
      });
    }
    if (url.includes('/ohlcv')) {
      if (url.includes('POOL_A')) throw new Error('ohlcv unavailable');
      return jsonResponse({
        data: { attributes: { ohlcv_list: [[1_800_000_000, 1, 2, 0.5, 1.5, 100]] } },
      });
    }
    if (url.includes('/POOL_A') || url.includes('/POOL_B')) {
      const address = url.includes('/POOL_A') ? 'POOL_A' : 'POOL_B';
      return jsonResponse(poolResponse(address));
    }
    return jsonResponse({ data: [] });
  }) as typeof fetch;
  const collector = new SolanaCollector(demoConfig, {
    fetchImpl,
    retryCount: 0,
  });
  const summary = await collector.collect({
    refreshCap: 25,
    discoveryMaxPages: 1,
    includeOhlcv: true,
  });

  assert.equal(summary.status, 'partial');
  assert.equal(summary.snapshots.length, 2);
  assert.equal(summary.ohlcv.length, 1);
  assert.equal(summary.ohlcv[0]?.poolIdentity.poolAddress, 'POOL_B');
  assert.equal(summary.errors[0]?.operation, 'ohlcv');
  assert.equal(summary.errors[0]?.poolAddress, 'POOL_A');
});
