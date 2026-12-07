import path from 'node:path';
import { monthlyPartition, partitionPath, readJsonl } from './storage/jsonl.js';
import { stageAndPromoteJsonl } from './storage/staging.js';
import type { CollectionGapRecord } from './storage/types.js';

async function main(): Promise<void> {
  const gapType = process.argv[2];
  if (gapType !== 'confirmed_workflow_failure' && gapType !== 'workflow_cancelled') {
    throw new Error('Workflow gap type must be a confirmed failure or cancellation.');
  }
  const dataRoot = path.resolve(process.env.AFTERPOOL_DATA_DIR ?? '.afterpool-data');
  const now = new Date().toISOString();
  const runId = process.env.GITHUB_RUN_ID;
  const attempt = process.env.GITHUB_RUN_ATTEMPT;
  if (!runId || !attempt) throw new Error('GitHub Actions run evidence is unavailable.');

  const record: CollectionGapRecord = {
    recordType: 'collection_gap',
    network: 'solana',
    poolAddress: null,
    gapType,
    gapStart: now,
    gapEnd: now,
    detectedAt: now,
    collectionRunId: null,
    evidenceStatus: 'workflow_evidence',
    reason: `GitHub Actions run ${runId}, attempt ${attempt}; collect job result ${process.env.COLLECT_JOB_RESULT ?? 'unknown'}.`,
  };
  const month = monthlyPartition(now);
  const file = partitionPath(dataRoot, 'collection-gaps', month);
  const existing = await readJsonl(file);
  await stageAndPromoteJsonl(dataRoot, 'collection-gaps', month, existing, [record]);
  console.log(JSON.stringify({ status: 'recorded', gapType }));
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : 'Unable to record workflow evidence.';
  console.error(message.replace(/(?:gh[pousr]_[A-Za-z0-9_]{20,}|Bearer\s+\S+)/gi, '[REDACTED]'));
  process.exitCode = 1;
});
