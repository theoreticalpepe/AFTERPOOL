import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  partitionPath,
  parseJsonl,
  serializeJsonl,
  sha256,
  type PartitionKind,
} from './jsonl.js';
import type { JsonlRecord } from './types.js';

export type StagingResult = {
  partitionPath: string;
  rowCount: number;
  sha256: string;
};

export async function stageAndPromoteJsonl(
  root: string,
  kind: PartitionKind,
  month: string,
  existingRecords: readonly JsonlRecord[],
  recordsToAppend: readonly JsonlRecord[],
): Promise<StagingResult> {
  const finalPath = partitionPath(root, kind, month);
  await fs.mkdir(path.dirname(finalPath), { recursive: true });
  let baseRecords = existingRecords;
  try {
    const existingText = await fs.readFile(finalPath, 'utf8');
    if (existingText.length > 0) baseRecords = parseJsonl(existingText);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const combined = [...baseRecords, ...recordsToAppend];
  const candidateText = serializeJsonl(combined);

  parseJsonl(candidateText);

  const stagingDirectory = path.join(root, '.staging');
  await fs.mkdir(stagingDirectory, { recursive: true });
  const candidatePath = path.join(
    stagingDirectory,
    `${encodeURIComponent(kind)}-${month}-${process.pid}-${Date.now()}.tmp`,
  );
  await fs.writeFile(candidatePath, candidateText, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
  await fsOpenAndSync(candidatePath);

  const finalText = await fs.readFile(candidatePath, 'utf8');
  parseJsonl(finalText);
  await fs.rename(candidatePath, finalPath);
  const promotedText = await fs.readFile(finalPath, 'utf8');
  const promotedRecords = parseJsonl(promotedText);

  return {
    partitionPath: finalPath,
    rowCount: promotedRecords.length,
    sha256: sha256(promotedText),
  };
}

async function fsOpenAndSync(filePath: string): Promise<void> {
  const handle = await fs.open(filePath, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}
