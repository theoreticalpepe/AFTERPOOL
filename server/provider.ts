import type { Market } from '../src/types.js';

export type CoinGeckoPlan = 'demo' | 'pro';

export type CoinGeckoConfig = {
  baseUrl: string;
  header: string;
  key: string;
  plan: CoinGeckoPlan;
};

export type CoinGeckoFetchOptions = {
  timeoutMs?: number;
  retryCount?: number;
  retryBaseMs?: number;
  maxRetryDelayMs?: number;
  fetchImpl?: typeof fetch;
  sleep?: (milliseconds: number) => Promise<void>;
};

export type CoinGeckoResource = {
  id: string;
  type: string;
  attributes?: Record<string, unknown>;
  relationships?: Record<string, { data?: { id?: string } }>;
};

export type PoolResponse = {
  data?: CoinGeckoResource[] | CoinGeckoResource;
  included?: CoinGeckoResource[];
};

export function getCoinGeckoConfig(environment: NodeJS.ProcessEnv = process.env): CoinGeckoConfig | null {
  const proKey = environment.CG_PRO_API_KEY?.trim();
  if (proKey) {
    return {
      baseUrl: 'https://pro-api.coingecko.com/api/v3',
      header: 'x-cg-pro-api-key',
      key: proKey,
      plan: 'pro',
    };
  }

  const demoKey = environment.CG_DEMO_API_KEY?.trim();
  if (demoKey) {
    return {
      baseUrl: 'https://api.coingecko.com/api/v3',
      header: 'x-cg-demo-api-key',
      key: demoKey,
      plan: 'demo',
    };
  }

  return null;
}

export function numberOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function mapPool(resource: CoinGeckoResource, included: CoinGeckoResource[], network = 'solana'): Market {
  const attrs = resource.attributes ?? {};
  const relatedAttribute = (relationship: string, attribute: string): string | null => {
    const id = resource.relationships?.[relationship]?.data?.id;
    const related = included.find((item) => item.id === id);
    const value = related?.attributes?.[attribute];
    return typeof value === 'string' && value.length > 0 ? value : null;
  };
  const transactions = attrs.transactions as Record<string, { buys?: number; sells?: number }> | undefined;
  const volume = attrs.volume_usd as Record<string, unknown> | undefined;
  const h24 = transactions?.h24;
  const address = typeof attrs.address === 'string' ? attrs.address : null;
  const poolName = typeof attrs.name === 'string' ? attrs.name : 'Unknown pool';
  const parts = poolName.split('/').map((part) => part.trim());
  const poolCreatedAt = typeof attrs.pool_created_at === 'string' ? attrs.pool_created_at : null;

  return {
    id: address ?? resource.id,
    network,
    poolAddress: address,
    poolName,
    tokenName: relatedAttribute('base_token', 'name'),
    symbol: relatedAttribute('base_token', 'symbol') ?? parts[0] ?? '—',
    tokenAddress: relatedAttribute('base_token', 'address'),
    quoteSymbol: relatedAttribute('quote_token', 'symbol') ?? parts[1] ?? null,
    quoteTokenAddress: relatedAttribute('quote_token', 'address'),
    dex: relatedAttribute('dex', 'name'),
    poolCreatedAt,
    priceUsd: numberOrNull(attrs.base_token_price_usd),
    volume24hUsd: numberOrNull(volume?.h24),
    reserveUsd: numberOrNull(attrs.reserve_in_usd),
    buys24h: numberOrNull(h24?.buys),
    sells24h: numberOrNull(h24?.sells),
    source: 'CoinGecko GeckoTerminal',
  };
}

export class CoinGeckoClient {
  private requestCount = 0;

  constructor(
    private readonly config: CoinGeckoConfig,
    private readonly options: CoinGeckoFetchOptions = {},
  ) {
    validateFetchOptions(options);
  }

  get apiRequestCount(): number {
    return this.requestCount;
  }

  get baseUrl(): string {
    return this.config.baseUrl;
  }

  resetApiRequestCount(): void {
    this.requestCount = 0;
  }

  async get<T>(url: string): Promise<T> {
    const timeoutMs = this.options.timeoutMs ?? 12_000;
    const retryCount = this.options.retryCount ?? 2;
    const retryBaseMs = this.options.retryBaseMs ?? 250;
    const maxRetryDelayMs = this.options.maxRetryDelayMs ?? 30_000;
    const fetchImpl = this.options.fetchImpl ?? fetch;
    const sleep = this.options.sleep ?? ((milliseconds: number) =>
      new Promise<void>((resolve) => setTimeout(resolve, milliseconds)));

    for (let attempt = 0; attempt <= retryCount; attempt += 1) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), timeoutMs);
      try {
        this.requestCount += 1;
        const response = await fetchImpl(url, {
          headers: { [this.config.header]: this.config.key, accept: 'application/json' },
          signal: controller.signal,
        });

        if (response.ok) return (await response.json()) as T;

        if (response.status === 429) {
          if (attempt < retryCount) {
            const delay = retryDelayMs(
              response.headers.get('retry-after'),
              retryBaseMs,
              maxRetryDelayMs,
              attempt,
              Date.now(),
            );
            await sleep(delay);
            continue;
          }
          throw new Error('CoinGecko rate limit reached after retries. HTTP 429.');
        }

        if ([408, 425, 500, 502, 503, 504].includes(response.status) && attempt < retryCount) {
          const delay = retryDelayMs(
            response.headers.get('retry-after'),
            retryBaseMs,
            maxRetryDelayMs,
            attempt,
            Date.now(),
          );
          await sleep(delay);
          continue;
        }

        const messages: Record<number, string> = {
          401: 'CoinGecko rejected the API key. Check the key and its plan.',
          403: 'CoinGecko denied this request. Check API access and plan availability.',
        };
        throw new Error(messages[response.status] ?? `CoinGecko request failed (HTTP ${response.status}).`);
      } catch (error) {
        if (error instanceof Error && error.message.startsWith('CoinGecko')) throw error;
        if (attempt < retryCount) {
          await sleep(retryBaseMs * (2 ** attempt));
          continue;
        }
        if (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')) {
          throw new Error(`CoinGecko request timed out after ${timeoutMs}ms.`);
        }
        throw new Error(error instanceof Error
          ? `CoinGecko network request failed: ${error.message}`
          : 'CoinGecko network request failed.');
      } finally {
        clearTimeout(timeout);
      }
    }

    throw new Error('CoinGecko request exhausted retries.');
  }
}

export function validateFetchOptions(options: CoinGeckoFetchOptions): void {
  validateIntegerOption('timeoutMs', options.timeoutMs, 1, 120_000);
  validateIntegerOption('retryCount', options.retryCount, 0, 10);
  validateIntegerOption('retryBaseMs', options.retryBaseMs, 0, 120_000);
  validateIntegerOption('maxRetryDelayMs', options.maxRetryDelayMs, 0, 300_000);
}

function validateIntegerOption(
  name: string,
  value: number | undefined,
  minimum: number,
  maximum: number,
): void {
  if (value === undefined) return;
  if (!Number.isInteger(value) || !Number.isFinite(value) || value < minimum || value > maximum) {
    throw new RangeError(
      `${name} must be an integer between ${minimum} and ${maximum}.`,
    );
  }
}

export function retryDelayMs(
  retryAfter: string | null,
  retryBaseMs: number,
  maxRetryDelayMs: number,
  attempt: number,
  nowMs: number,
): number {
  if (retryAfter !== null) {
    const trimmed = retryAfter.trim();
    if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
      const seconds = Number(trimmed);
      if (Number.isFinite(seconds) && seconds >= 0) {
        return Math.min(Math.ceil(seconds * 1000), maxRetryDelayMs);
      }
    }

    const httpDateMs = Date.parse(trimmed);
    if (Number.isFinite(httpDateMs)) {
      const difference = httpDateMs - nowMs;
      if (difference >= 0) {
        return Math.min(difference, maxRetryDelayMs);
      }
    }
  }

  return Math.min(retryBaseMs * (2 ** attempt), maxRetryDelayMs);
}
