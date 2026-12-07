import { createHash } from 'node:crypto';
import { canonicalizeJson, sha256 } from './jsonl.js';
import { identityKey } from './identity.js';
import type {
  MarketSnapshotRecord,
  OhlcvCandleRevisionRecord,
} from './types.js';

export function snapshotPayloadHash(snapshot: OhlcvSnapshotPayload | MarketSnapshotRecord): string {
  if ('payloadHash' in snapshot) {
    const { identicalToPreviousRun: _identical, payloadHash: _payloadHash, collectedAt: _collectedAt,
      collectionRunId: _run, recordType: _record, network: _network, poolAddress: _pool,
      snapshotStatus: _status, ...payload } = snapshot as MarketSnapshotRecord & Record<string, unknown>;
    return sha256(JSON.stringify(canonicalizeJson(payload)));
  }
  return sha256(JSON.stringify(canonicalizeJson(snapshot)));
}

export type OhlcvSnapshotPayload = {
  providerTimestampSeconds: number;
  candleIntervalStart: string;
  candleIntervalEnd: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volumeUsd: number;
};

export type SnapshotWithinRun = {
  seen: Map<string, string>;
};

export function createSnapshotWithinRunTracker(): SnapshotWithinRun {
  return { seen: new Map() };
}

export function deduplicateSnapshotWithinRun(
  tracker: SnapshotWithinRun,
  network: 'solana',
  poolAddress: string,
  snapshot: OhlcvSnapshotPayload,
): boolean {
  const key = `${identityKey({ network, poolAddress })}:snapshot`;
  const hash = snapshotPayloadHash(snapshot);
  if (tracker.seen.get(key) === hash) return true;
  tracker.seen.set(key, hash);
  return false;
}

export function ohlcvCandleKey(
  record: Pick<
    OhlcvCandleRevisionRecord,
    'network' | 'poolAddress' | 'timeframe' | 'aggregate' | 'currency' | 'providerTimestampSeconds'
  >,
): string {
  return JSON.stringify([
    record.network,
    record.poolAddress,
    record.timeframe,
    record.aggregate,
    record.currency,
    record.providerTimestampSeconds,
  ]);
}

export function ohlcvRevisionHash(record: OhlcvCandleRevisionRecord): string {
  const payload = {
    open: record.open,
    high: record.high,
    low: record.low,
    close: record.close,
    volumeUsd: record.volumeUsd,
    candleIntervalStart: record.candleIntervalStart,
    candleIntervalEnd: record.candleIntervalEnd,
  };
  return createHash('sha256').update(JSON.stringify(canonicalizeJson(payload))).digest('hex');
}

export type OhlcvRevisionComparison =
  | { kind: 'same'; hash: string }
  | { kind: 'changed'; hash: string; previousHash: string };

export function compareOhlcvRevision(
  incoming: OhlcvCandleRevisionRecord,
  previous: OhlcvCandleRevisionRecord | null,
): OhlcvRevisionComparison {
  const hash = ohlcvRevisionHash(incoming);
  if (!previous) return { kind: 'changed', hash, previousHash: hash };
  const previousHash = ohlcvRevisionHash(previous);
  return previousHash === hash
    ? { kind: 'same', hash }
    : { kind: 'changed', hash, previousHash };
}
