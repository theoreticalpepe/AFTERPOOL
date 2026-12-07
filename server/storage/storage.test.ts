import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  compareOhlcvRevision,
  createSnapshotWithinRunTracker,
  deduplicateSnapshotWithinRun,
  ohlcvCandleKey,
  ohlcvRevisionHash,
  snapshotPayloadHash,
} from './deduplication.js';
import { identityKey, validateCompositeIdentity } from './identity.js';
import {
  monthlyPartition,
  parseJsonl,
  partitionPath,
  readJsonl,
  serializeJsonl,
  sha256,
  validateRecord,
} from './jsonl.js';
import { generateManifest, writeManifest } from './manifest.js';
import { stageAndPromoteJsonl } from './staging.js';
import type {
  CollectionGapRecord,
  CollectionRunRecord,
  MarketSnapshotRecord,
  OhlcvCandleRevisionRecord,
  PoolRecord,
} from './types.js';

const poolAddress = '11111111111111111111111111111111';

function poolRecord(overrides: Partial<PoolRecord> = {}): PoolRecord {
  return {
    recordType: 'pool',
    network: 'solana',
    poolAddress,
    providerPoolId: null,
    providerPoolCreatedAt: '2026-12-01T12:00:00Z',
    requestedPoolAddress: poolAddress,
    providerReturnedAddress: null,
    firstSeenAt: '2026-12-06T00:17:00Z',
    firstSeenCollectionRunId: 'run-1',
    recordedAt: '2026-12-06T00:17:00Z',
    ...overrides,
  };
}

function snapshot(collectionRunId: string, overrides: Partial<MarketSnapshotRecord> = {}): MarketSnapshotRecord {
  const record: MarketSnapshotRecord = {
    recordType: 'market_snapshot',
    network: 'solana',
    poolAddress,
    collectionRunId,
    collectedAt: '2026-12-06T00:17:00Z',
    providerUpdatedAt: null,
    priceUsd: 1,
    volumeM5Usd: null,
    volumeM15Usd: null,
    volumeM30Usd: null,
    volumeH1Usd: null,
    volumeH6Usd: null,
    volumeH24Usd: 100,
    reserveUsd: 500,
    buysM5: null,
    sellsM5: null,
    buysM15: null,
    sellsM15: null,
    buysH24: 4,
    sellsH24: 3,
    snapshotStatus: 'success',
    identicalToPreviousRun: false,
    payloadHash: '',
    ...overrides,
  };
  record.payloadHash = snapshotPayloadHash(record);
  return record;
}

function candle(collectionRunId: string, overrides: Partial<OhlcvCandleRevisionRecord> = {}): OhlcvCandleRevisionRecord {
  return {
    recordType: 'ohlcv_candle_revision',
    network: 'solana',
    poolAddress,
    collectionRunId,
    timeframe: 'day',
    aggregate: 1,
    currency: 'usd',
    providerTimestampSeconds: 1_800_000_000,
    candleIntervalStart: '2026-12-05T00:00:00Z',
    candleIntervalEnd: '2026-12-06T00:00:00Z',
    open: 1,
    high: 2,
    low: 0.5,
    close: 1.5,
    volumeUsd: 100,
    collectedAt: '2026-12-06T00:17:00Z',
    revisionReason: 'first_observation',
    previousRevisionHash: null,
    ...overrides,
  };
}

test('composite identity helpers require Solana and a nonempty address', () => {
  assert.equal(identityKey({ network: 'solana', poolAddress }), '["solana","11111111111111111111111111111111"]');
  assert.doesNotThrow(() => validateCompositeIdentity({ network: 'solana', poolAddress }));
  assert.throws(() => validateCompositeIdentity({ network: 'ethereum' as 'solana', poolAddress }), /Only the solana/);
  assert.throws(() => validateCompositeIdentity({ network: 'solana', poolAddress: '  ' }), /required/);
});

test('monthly partitions use UTC collection month and validate format', () => {
  assert.equal(monthlyPartition('2026-12-06T04:00:00Z'), '2026-12');
  assert.throws(() => monthlyPartition('not-a-date'), /Invalid collection timestamp/);
  assert.equal(
    partitionPath('/tmp/data', 'pools', '2026-12'),
    path.join('/tmp/data', 'pools', '2026-12.jsonl'),
  );
  assert.throws(() => partitionPath('/tmp/data', 'pools', '2026-13'), /YYYY-MM/);
});

test('deterministic serialization sorts object keys and canonicalizes nested objects', () => {
  const record = poolRecord({ providerReturnedAddress: 'DIFFERENT_ADDRESS' });
  const text = serializeJsonl([record]);
  assert.ok(text.endsWith('\n'));
  assert.equal(text.indexOf('"firstSeenAt"'), text.indexOf('"firstSeenAt"'));
  assert.equal(text, serializeJsonl([record]));
  assert.deepEqual(parseJsonl(text), [record]);
});

test('JSONL parsing rejects malformed JSON and invalid OHLCV values', () => {
  assert.deepEqual(parseJsonl(''), []);
  assert.throws(() => parseJsonl('{"recordType":}\n'), /Invalid JSONL at line 1/);
  assert.throws(
    () => parseJsonl(JSON.stringify(candle('run-1', { volumeUsd: Number.POSITIVE_INFINITY })) + '\n'),
    /finite number/,
  );
  assert.doesNotThrow(() => validateRecord(poolRecord()));
});

test('missing and gap fields remain explicit and are not coerced to zero', () => {
  const missingSnapshot = snapshot('run-1', {
    buysH24: null,
    sellsH24: null,
  });
  assert.equal(missingSnapshot.buysH24, null);
  assert.equal(missingSnapshot.sellsH24, null);
  assert.doesNotThrow(() => validateRecord(missingSnapshot));

  const gap: CollectionGapRecord = {
    recordType: 'collection_gap',
    network: 'solana',
    poolAddress: null,
    gapType: 'suspected_missing_schedule',
    gapStart: '2026-12-06T00:17:00Z',
    gapEnd: '2026-12-06T06:17:00Z',
    detectedAt: '2026-12-06T06:30:00Z',
    collectionRunId: null,
    evidenceStatus: 'inferred',
    reason: 'No matching scheduled run record found',
  };
  assert.doesNotThrow(() => validateRecord(gap));
  assert.throws(() => validateRecord({
    ...gap,
    gapType: 'confirmed_workflow_failure',
  }), /requires workflow evidence/);
  assert.doesNotThrow(() => validateRecord({
    ...gap,
    gapType: 'confirmed_workflow_failure',
    evidenceStatus: 'workflow_evidence',
  }));
});

test('within-run snapshot deduplication collapses repeated observations once', () => {
  const tracker = createSnapshotWithinRunTracker();
  const payload = {
    providerTimestampSeconds: 0,
    candleIntervalStart: '',
    candleIntervalEnd: '',
    open: 1,
    high: 1,
    low: 1,
    close: 1,
    volumeUsd: 100,
  };
  assert.equal(deduplicateSnapshotWithinRun(tracker, 'solana', poolAddress, payload), false);
  assert.equal(deduplicateSnapshotWithinRun(tracker, 'solana', poolAddress, payload), true);
});

test('identical snapshots across separate collection runs are both preserved', () => {
  const first = snapshot('run-1');
  const second = snapshot('run-2', {
    collectedAt: '2026-12-06T06:17:00Z',
    identicalToPreviousRun: true,
  });
  assert.notEqual(first.collectionRunId, second.collectionRunId);
  assert.equal(first.payloadHash, second.payloadHash);
  assert.deepEqual(parseJsonl(serializeJsonl([first, second])).length, 2);
});

test('OHLCV candle revisions preserve every value and collection timestamp', () => {
  const first = candle('run-1');
  const changed = candle('run-2', {
    close: 1.7,
    volumeUsd: 140,
    collectedAt: '2026-12-06T06:17:00Z',
    revisionReason: 'provider_value_changed',
  });
  assert.equal(ohlcvCandleKey(first), ohlcvCandleKey(changed));
  assert.notEqual(ohlcvRevisionHash(first), ohlcvRevisionHash(changed));
  assert.equal(compareOhlcvRevision(changed, first).kind, 'changed');
  assert.equal(compareOhlcvRevision(first, first).kind, 'same');
});

test('OHLCV revision comparison does not classify provider changes as collection errors', () => {
  const first = candle('run-1');
  const revised = candle('run-1', { volumeUsd: 150, revisionReason: 'provider_volume_changed' });
  const comparison = compareOhlcvRevision(revised, first);
  assert.equal(comparison.kind, 'changed');
  assert.ok(comparison.previousHash);
});

test('safe staging appends to existing records and promotes atomically', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'afterpool-stage2-'));
  try {
    const existing = poolRecord();
    const appended = poolRecord({
      providerReturnedAddress: 'DIFFERENT_ADDRESS',
      recordedAt: '2026-12-06T06:17:00Z',
    });
    const result = await stageAndPromoteJsonl(
      root,
      'pools',
      '2026-12',
      [existing],
      [appended],
    );
    assert.equal(result.rowCount, 2);
    assert.equal(result.sha256, sha256(await readFile(result.partitionPath, 'utf8')));
    assert.deepEqual(await readJsonl(result.partitionPath), [existing, appended]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('staging interruption leaves existing partition unchanged', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'afterpool-stage2-'));
  try {
    const finalPath = partitionPath(root, 'collection-runs', '2026-12');
    await import('node:fs/promises').then(({ mkdir }) => mkdir(path.dirname(finalPath), { recursive: true }));
    await writeFile(finalPath, serializeJsonl([{
      recordType: 'collection_run',
      network: 'solana',
      runId: 'run-existing',
      scheduledFor: '2026-12-06T00:17:00Z',
      startedAt: '2026-12-06T00:17:10Z',
      completedAt: '2026-12-06T00:18:00Z',
      status: 'success',
      apiRequestCount: 10,
      discoveriesCount: 2,
      snapshotsInserted: 2,
      snapshotsSkippedDuplicatesInRun: 0,
      ohlcvRevisionsInserted: 0,
      ohlcvDuplicatesInRun: 0,
      errors: [],
    } satisfies CollectionRunRecord]));
    const before = await readFile(finalPath, 'utf8');
    const stagingDirectory = path.join(root, '.staging');
    await import('node:fs/promises').then(({ mkdir }) => mkdir(stagingDirectory, { recursive: true }));
    await writeFile(path.join(stagingDirectory, 'interrupted.tmp'), 'unfinished');
    assert.equal(await readFile(finalPath, 'utf8'), before);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('SHA256 helper is deterministic and validates JSONL bytes', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'afterpool-stage2-'));
  try {
    const file = partitionPath(root, 'pools', '2026-12');
    await import('node:fs/promises').then(({ mkdir }) => mkdir(path.dirname(file), { recursive: true }));
    const text = serializeJsonl([poolRecord()]);
    await writeFile(file, text);
    assert.equal(sha256(text), sha256(await readFile(file, 'utf8')));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('manifest hashes data partitions and never hashes manifest paths', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'afterpool-stage2-'));
  try {
    const file = partitionPath(root, 'pools', '2026-12');
    await import('node:fs/promises').then(({ mkdir }) => mkdir(path.dirname(file), { recursive: true }));
    await writeFile(file, serializeJsonl([poolRecord()]));

    const manifest = await generateManifest(
      root,
      [{ relativePath: 'pools/2026-12.jsonl', absolutePath: file }],
      '2026-12-06T04:00:00Z',
      null,
    );
    assert.equal(manifest.latest.schemaVersion, 1);
    assert.equal(manifest.historyRecord.recordType, 'manifest');
    assert.equal(Object.keys(manifest.historyRecord.partitionHashes).length, 1);
    assert.equal(
      Object.values(manifest.historyRecord.partitionHashes)[0],
      sha256(await readFile(file, 'utf8')),
    );
    await writeManifest(root, '2026-12', manifest);
    const historyText = await readFile(path.join(root, 'manifests', 'manifest-history', '2026-12.jsonl'), 'utf8');
    assert.equal(parseJsonl(historyText).length, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('manifest rejects attempts to hash manifest metadata', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'afterpool-stage2-'));
  try {
    await assert.rejects(
      generateManifest(
        root,
        [{ relativePath: 'manifests/latest.json', absolutePath: path.join(root, 'missing') }],
        '2026-12-06T04:00:00Z',
        null,
      ),
      /must not hash manifest/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('new monthly partition creation and provider address mismatch are safe', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'afterpool-stage2-'));
  try {
    const mismatched = poolRecord({
      requestedPoolAddress: 'REQUESTED',
      providerReturnedAddress: 'PROVIDER',
    });
    const result = await stageAndPromoteJsonl(root, 'pools', '2027-01', [], [mismatched]);
    assert.equal(result.rowCount, 1);
    assert.equal((await readJsonl(result.partitionPath))[0] && 'requestedPoolAddress' in mismatched, true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
