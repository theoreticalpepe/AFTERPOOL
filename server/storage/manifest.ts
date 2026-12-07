import { promises as fs } from 'node:fs';
import path from 'node:path';
import { parseJsonl, serializeJsonl, sha256 } from './jsonl.js';
import type { ManifestRecord } from './types.js';

export type ManifestPartition = {
  relativePath: string;
  absolutePath: string;
};

export type GeneratedManifest = {
  latest: Record<string, unknown>;
  historyRecord: ManifestRecord;
};

export async function generateManifest(
  _root: string,
  partitions: readonly ManifestPartition[],
  generatedAt: string,
  publicationCommitSha: string | null,
): Promise<GeneratedManifest> {
  const timestamp = new Date(generatedAt);
  if (!Number.isFinite(timestamp.getTime())) throw new Error('Invalid manifest timestamp.');

  const partitionHashes: Record<string, string> = {};
  const rowCounts: Record<string, number> = {};
  for (const partition of partitions) {
    const relative = partition.relativePath.split(path.sep).join('/');
    if (relative.startsWith('manifests/')) {
      throw new Error('Manifest partitions must not hash manifest metadata.');
    }
    const text = await fs.readFile(partition.absolutePath, 'utf8');
    partitionHashes[relative] = sha256(text);
    rowCounts[relative] = parseJsonl(text).length;
  }

  const manifestId = sha256(JSON.stringify({
    generatedAt,
    publicationCommitSha,
    partitionHashes,
    rowCounts,
  }));
  const historyRecord: ManifestRecord = {
    recordType: 'manifest',
    manifestId,
    schemaVersion: 1,
    generatedAt,
    publicationCommitSha,
    partitionHashes,
    rowCounts,
  };

  const latest = {
    schemaVersion: 1,
    generatedAt,
    publicationCommitSha,
    partitionHashes,
    rowCounts,
  };
  return { latest, historyRecord };
}

export async function writeManifest(
  root: string,
  month: string,
  manifest: GeneratedManifest,
): Promise<{ latestPath: string; historyPath: string }> {
  const manifestDirectory = path.join(root, 'manifests');
  await fs.mkdir(manifestDirectory, { recursive: true });
  const latestPath = path.join(manifestDirectory, 'latest.json');
  const historyDirectory = path.join(manifestDirectory, 'manifest-history');
  await fs.mkdir(historyDirectory, { recursive: true });
  const historyPath = path.join(historyDirectory, `${month}.jsonl`);

  const latestCandidatePath = path.join(manifestDirectory, `.latest-${process.pid}-${Date.now()}.tmp`);
  await fs.writeFile(latestCandidatePath, `${JSON.stringify(manifest.latest, null, 2)}\n`, {
    encoding: 'utf8',
    flag: 'w',
    mode: 0o600,
  });
  const latestHandle = await fs.open(latestCandidatePath, 'r');
  try {
    await latestHandle.sync();
  } finally {
    await latestHandle.close();
  }
  await fs.rename(latestCandidatePath, latestPath);

  let existing = '';
  try {
    existing = await fs.readFile(historyPath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  parseJsonl(existing);
  const combinedText = existing + serializeJsonl([manifest.historyRecord]);
  parseJsonl(combinedText);

  const stagingDirectory = path.join(root, '.staging');
  await fs.mkdir(stagingDirectory, { recursive: true });
  const candidatePath = path.join(stagingDirectory, `manifest-${month}-${process.pid}-${Date.now()}.tmp`);
  await fs.writeFile(candidatePath, combinedText, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
  const handle = await fs.open(candidatePath, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
  await fs.rename(candidatePath, historyPath);

  return { latestPath, historyPath };
}
