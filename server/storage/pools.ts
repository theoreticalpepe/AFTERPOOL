import { promises as fs } from 'node:fs';
import path from 'node:path';
import { readJsonl } from './jsonl.js';

export async function readPoolAddresses(dataRoot: string): Promise<string[]> {
  const directory = path.join(dataRoot, 'pools');
  let names: string[];
  try {
    names = await fs.readdir(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const addresses = new Set<string>();
  for (const name of names) {
    if (!/^\d{4}-(0[1-9]|1[0-2])\.jsonl$/.test(name)) {
      throw new Error(`Unexpected pool partition filename: ${name}`);
    }
    for (const record of await readJsonl(path.join(directory, name))) {
      if (record.recordType === 'pool') addresses.add(record.poolAddress);
    }
  }
  return [...addresses];
}
