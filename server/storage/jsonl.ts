import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { identityKey, validateCompositeIdentity } from './identity.js';
import type { JsonlRecord } from './types.js';

export type PartitionKind =
  | 'pools'
  | 'discovery-observations'
  | 'market-observations'
  | 'ohlcv-candles'
  | 'liquidity-observations'
  | 'collection-runs'
  | 'collection-gaps'
  | 'request-budget'
  | 'manifest-history';

export function monthlyPartition(collectionTimestamp: string): string {
  const date = new Date(collectionTimestamp);
  if (!Number.isFinite(date.getTime())) throw new Error('Invalid collection timestamp.');
  return date.toISOString().slice(0, 7);
}

export function partitionPath(root: string, kind: PartitionKind, month: string): string {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    throw new Error('Partition month must use YYYY-MM format.');
  }
  return path.join(root, kind, `${month}.jsonl`);
}

export function canonicalizeJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalizeJson);
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(record).sort().map((key) => [key, canonicalizeJson(record[key])]),
    );
  }
  return value;
}

export function serializeJsonl(records: readonly JsonlRecord[]): string {
  return records
    .map((record) => JSON.stringify(canonicalizeJson(record)))
    .join('\n') + (records.length ? '\n' : '');
}

export function sha256(value: string | Uint8Array): string {
  return createHash('sha256').update(value).digest('hex');
}

export function parseJsonl(text: string): JsonlRecord[] {
  if (text === '') return [];
  const records: JsonlRecord[] = [];
  for (const [index, line] of text.split('\n').entries()) {
    if (line === '') continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch (error) {
      throw new Error(`Invalid JSONL at line ${index + 1}: ${error instanceof Error ? error.message : 'invalid JSON'}`);
    }
    validateRecord(parsed);
    records.push(parsed as JsonlRecord);
  }
  return records;
}

export function validateRecord(value: unknown): asserts value is JsonlRecord {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('JSONL record must be an object.');
  }
  const record = value as Record<string, unknown>;
  if (typeof record.recordType !== 'string' || record.recordType === '') {
    throw new Error('JSONL record requires recordType.');
  }
  const recordTypes = [
    'pool',
    'discovery_observation',
    'market_snapshot',
    'ohlcv_candle_revision',
    'liquidity_observation',
    'collection_run',
    'collection_gap',
    'request_budget',
    'request_budget_bootstrap',
    'manifest',
  ];
  if (!recordTypes.includes(record.recordType)) throw new Error('JSONL recordType is unsupported.');

  if ('network' in record || 'poolAddress' in record) {
    if (record.network !== 'solana') throw new Error('Network must be solana.');
  }
  if ('poolAddress' in record && record.poolAddress !== null) {
    validateCompositeIdentity({
      network: 'solana',
      poolAddress: record.poolAddress as string,
    });
  }

  if (typeof record.collectedAt === 'string' && !isValidTimestamp(record.collectedAt)) {
    throw new Error('collectedAt must be a valid ISO timestamp.');
  }
  if (typeof record.recordedAt === 'string' && !isValidTimestamp(record.recordedAt)) {
    throw new Error('recordedAt must be a valid ISO timestamp.');
  }
  if (typeof record.discoveredAt === 'string' && !isValidTimestamp(record.discoveredAt)) {
    throw new Error('discoveredAt must be a valid ISO timestamp.');
  }
  if (typeof record.detectedAt === 'string' && !isValidTimestamp(record.detectedAt)) {
    throw new Error('detectedAt must be a valid ISO timestamp.');
  }
  if (typeof record.generatedAt === 'string' && !isValidTimestamp(record.generatedAt)) {
    throw new Error('generatedAt must be a valid ISO timestamp.');
  }
  if (record.recordType === 'request_budget') {
    if (typeof record.month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(record.month)) {
      throw new Error('Request budget month must use YYYY-MM format.');
    }
    if (typeof record.reservationId !== 'string' || !record.reservationId) {
      throw new Error('Request budget record requires a reservationId.');
    }
    if (!Number.isSafeInteger(record.reservedRequests) || (record.reservedRequests as number) < 0) {
      throw new Error('Request budget reservedRequests must be a non-negative integer.');
    }
    if (record.actualRequests !== null
      && (!Number.isSafeInteger(record.actualRequests) || (record.actualRequests as number) < 0)) {
      throw new Error('Request budget actualRequests must be null or a non-negative integer.');
    }
    if (!Number.isSafeInteger(record.monthlyLimit) || (record.monthlyLimit as number) < 1
      || !Number.isSafeInteger(record.safetyBuffer) || (record.safetyBuffer as number) < 0) {
      throw new Error('Request budget limits must be valid non-negative integers.');
    }
    if (typeof record.createdAt !== 'string' || !isValidTimestamp(record.createdAt)) {
      throw new Error('Request budget createdAt must be a valid ISO timestamp.');
    }
    if (record.settledAt !== null
      && (typeof record.settledAt !== 'string' || !isValidTimestamp(record.settledAt))) {
      throw new Error('Request budget settledAt must be null or a valid ISO timestamp.');
    }
    if (record.state === 'reserved'
      && (record.actualRequests !== null || record.settledAt !== null)) {
      throw new Error('A reserved budget record cannot contain settlement values.');
    }
    if (record.state === 'settled'
      && (record.actualRequests === null || record.settledAt === null)) {
      throw new Error('A settled budget record requires settlement values.');
    }
  }
  if (record.recordType === 'request_budget_bootstrap') {
    if (typeof record.month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(record.month)) {
      throw new Error('Request budget bootstrap month must use YYYY-MM format.');
    }
    for (const field of [
      'confirmedBillableCredits',
      'estimatedHttpAttempts',
      'unsettledReservedRequests',
      'remainingConfiguredBudget',
    ]) {
      if (!Number.isSafeInteger(record[field]) || (record[field] as number) < 0) {
        throw new Error(`Request budget bootstrap ${field} must be a non-negative integer.`);
      }
    }
    if (!Number.isSafeInteger(record.monthlyLimit) || (record.monthlyLimit as number) < 1
      || !Number.isSafeInteger(record.safetyBuffer) || (record.safetyBuffer as number) < 0) {
      throw new Error('Request budget bootstrap limits must be valid non-negative integers.');
    }
    if (typeof record.reconciliationReference !== 'string'
      || record.reconciliationReference.trim() !== record.reconciliationReference
      || record.reconciliationReference.length === 0
      || record.reconciliationReference.length > 200
      || /[\r\n]/.test(record.reconciliationReference)) {
      throw new Error('Request budget bootstrap requires a valid reconciliation reference.');
    }
    if (typeof record.createdAt !== 'string' || !isValidTimestamp(record.createdAt)
      || new Date(record.createdAt).toISOString().slice(0, 7) !== record.month) {
      throw new Error('Request budget bootstrap createdAt must be a valid timestamp in its month.');
    }
    const hardStop = Math.max(0, (record.monthlyLimit as number) - (record.safetyBuffer as number));
    const used = (record.estimatedHttpAttempts as number) + (record.unsettledReservedRequests as number);
    const expectedRemaining = Number.isSafeInteger(used) ? Math.max(0, hardStop - used) : -1;
    if (!Number.isSafeInteger(used) || record.remainingConfiguredBudget !== expectedRemaining) {
      throw new Error('Request budget bootstrap remainingConfiguredBudget is inconsistent.');
    }
  }
  if (record.recordType === 'collection_run') {
    if (!['success', 'partial', 'failed', 'skipped_due_to_budget'].includes(String(record.status))) {
      throw new Error('Collection run status is invalid.');
    }
    if (typeof record.runId !== 'string' || record.runId.length === 0) {
      throw new Error('Collection run requires a runId.');
    }
    if (!Number.isInteger(record.apiRequestCount) || (record.apiRequestCount as number) < 0) {
      throw new Error('Collection run apiRequestCount must be a non-negative integer.');
    }
    for (const field of ['scheduledFor', 'startedAt', 'completedAt']) {
      if (typeof record[field] !== 'string' || !isValidTimestamp(record[field] as string)) {
        throw new Error(`Collection run ${field} must be a valid ISO timestamp.`);
      }
    }
    if (!Array.isArray(record.errors)) throw new Error('Collection run errors must be an array.');
  }
  if (record.recordType === 'collection_gap') {
    const gapTypes = [
      'provider_request_failed',
      'confirmed_workflow_failure',
      'workflow_cancelled',
      'suspected_missing_schedule',
      'provider_data_unavailable',
      'interval_not_collected',
    ];
    const evidenceStatuses = ['provider_evidence', 'workflow_evidence', 'inferred', 'unknown'];
    if (!gapTypes.includes(String(record.gapType))
      || !evidenceStatuses.includes(String(record.evidenceStatus))) {
      throw new Error('Collection gap classification is invalid.');
    }
    if (record.gapType === 'confirmed_workflow_failure'
      && record.evidenceStatus !== 'workflow_evidence') {
      throw new Error('A confirmed workflow failure requires workflow evidence.');
    }
    if (record.gapType === 'workflow_cancelled'
      && record.evidenceStatus !== 'workflow_evidence') {
      throw new Error('A workflow cancellation requires workflow evidence.');
    }
    for (const field of ['gapStart', 'gapEnd', 'detectedAt']) {
      if (typeof record[field] !== 'string' || !isValidTimestamp(record[field] as string)) {
        throw new Error(`Collection gap ${field} must be a valid ISO timestamp.`);
      }
    }
    if (typeof record.reason !== 'string') throw new Error('Collection gap reason must be a string.');
  }
  if (record.recordType === 'pool') {
    for (const field of ['requestedPoolAddress', 'firstSeenCollectionRunId']) {
      if (typeof record[field] !== 'string' || !record[field]) {
        throw new Error(`Pool record ${field} is required.`);
      }
    }
    for (const field of ['firstSeenAt', 'recordedAt']) {
      if (typeof record[field] !== 'string' || !isValidTimestamp(record[field] as string)) {
        throw new Error(`Pool record ${field} must be a valid ISO timestamp.`);
      }
    }
  }
  if (record.recordType === 'discovery_observation') {
    if (typeof record.collectionRunId !== 'string' || !record.collectionRunId
      || !Number.isInteger(record.providerFeedPage) || (record.providerFeedPage as number) < 1) {
      throw new Error('Discovery observation identity and provider page are required.');
    }
    for (const field of ['discoveredAt', 'collectedAt']) {
      if (typeof record[field] !== 'string' || !isValidTimestamp(record[field] as string)) {
        throw new Error(`Discovery observation ${field} must be a valid ISO timestamp.`);
      }
    }
  }
  if (record.recordType === 'market_snapshot') {
    if (typeof record.collectionRunId !== 'string' || !record.collectionRunId
      || typeof record.identicalToPreviousRun !== 'boolean'
      || typeof record.payloadHash !== 'string' || !/^[a-f0-9]{64}$/.test(record.payloadHash)) {
      throw new Error('Market snapshot identity and comparison metadata are required.');
    }
    if (record.snapshotStatus !== 'success') throw new Error('Market snapshot status is invalid.');
    for (const field of [
      'poolName', 'tokenName', 'symbol', 'tokenAddress',
      'quoteSymbol', 'quoteTokenAddress', 'dex',
    ]) {
      if (record[field] !== undefined && record[field] !== null
        && (typeof record[field] !== 'string' || record[field].trim() === '')) {
        throw new Error(`Market snapshot ${field} must be a non-empty string or null.`);
      }
    }
    for (const field of [
      'priceUsd', 'volumeM5Usd', 'volumeM15Usd', 'volumeM30Usd',
      'volumeH1Usd', 'volumeH6Usd', 'volumeH24Usd', 'reserveUsd',
      'buysM5', 'sellsM5', 'buysM15', 'sellsM15', 'buysH24', 'sellsH24',
    ]) {
      if (record[field] !== null
        && (typeof record[field] !== 'number' || !Number.isFinite(record[field]))) {
        throw new Error(`Market snapshot ${field} must be a finite number or null.`);
      }
    }
  }
  if (record.recordType === 'ohlcv_candle_revision') {
    if (typeof record.collectionRunId !== 'string' || !record.collectionRunId
      || record.timeframe !== 'day' || record.currency !== 'usd'
      || !Number.isInteger(record.aggregate) || (record.aggregate as number) < 1) {
      throw new Error('OHLCV identity and interval fields are invalid.');
    }
    for (const field of ['candleIntervalStart', 'candleIntervalEnd', 'collectedAt']) {
      if (typeof record[field] !== 'string' || !isValidTimestamp(record[field] as string)) {
        throw new Error(`OHLCV ${field} must be a valid ISO timestamp.`);
      }
    }
    if (!['first_observation', 'unchanged_observation', 'provider_value_changed', 'provider_volume_changed']
      .includes(String(record.revisionReason))) {
      throw new Error('OHLCV revision reason is invalid.');
    }
  }
  if (record.recordType === 'liquidity_observation') {
    if (typeof record.collectionRunId !== 'string' || !record.collectionRunId
      || record.observationType !== 'provider_current_snapshot'
      || typeof record.collectedAt !== 'string' || !isValidTimestamp(record.collectedAt)) {
      throw new Error('Liquidity observation identity or timestamp is invalid.');
    }
  }
  if (record.recordType === 'manifest') {
    if (record.schemaVersion !== 1 || typeof record.manifestId !== 'string'
      || !/^[a-f0-9]{64}$/.test(record.manifestId)
      || typeof record.partitionHashes !== 'object' || record.partitionHashes === null
      || typeof record.rowCounts !== 'object' || record.rowCounts === null) {
      throw new Error('Manifest metadata is invalid.');
    }
  }
  if (record.recordType === 'ohlcv_candle_revision') {
    const numbers = ['providerTimestampSeconds', 'open', 'high', 'low', 'close', 'volumeUsd'];
    for (const field of numbers) {
      if (typeof record[field] !== 'number' || !Number.isFinite(record[field])) {
        throw new Error(`OHLCV ${field} must be a finite number.`);
      }
    }
  }
}

export function isValidTimestamp(value: string): boolean {
  return typeof value === 'string'
    && value.length > 0
    && Number.isFinite(new Date(value).getTime());
}

export async function readJsonl(filePath: string): Promise<JsonlRecord[]> {
  let text: string;
  try {
    text = await fs.readFile(filePath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  return parseJsonl(text);
}

export function recordIdentityKey(record: JsonlRecord): string {
  if (!('network' in record) || !('poolAddress' in record)) {
    throw new Error('Pool-related JSONL record requires composite identity.');
  }
  if (record.poolAddress === null) {
    throw new Error('Pool-related JSONL record requires a pool address.');
  }
  return identityKey({ network: record.network, poolAddress: record.poolAddress });
}
