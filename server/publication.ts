import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { calculateReservedUsage } from './budget.js';
import { canonicalizeJson } from './storage/jsonl.js';
import { generateManifest, writeManifest } from './storage/manifest.js';
import { parseJsonl, serializeJsonl, sha256 } from './storage/jsonl.js';
import type {
  JsonlRecord,
  RequestBudgetBootstrapRecord,
  RequestBudgetRecord,
} from './storage/types.js';

const execFileAsync = promisify(execFile);
const PARTITION_DIRECTORIES = [
  'pools',
  'discovery-observations',
  'market-observations',
  'ohlcv-candles',
  'liquidity-observations',
  'collection-runs',
  'collection-gaps',
  'request-budget',
] as const;
const MAX_PUBLICATION_ATTEMPTS = 3;

export type CommandRunner = (
  file: string,
  args: string[],
  options?: { cwd?: string; env?: NodeJS.ProcessEnv },
) => Promise<{ stdout: string; stderr: string }>;

export type PublicationResult =
  | { status: 'published'; commitSha: string; branch: 'data' }
  | { status: 'no_changes'; branch: 'data' }
  | { status: 'conflict'; branch: 'data'; reason: string; candidateDataDir: string }
  | { status: 'validation_failed'; branch: 'data'; reason: string };

export type PublicationOptions = {
  repositoryDir: string;
  candidateDataDir: string;
  remoteUrl?: string;
  runner?: CommandRunner;
  token?: string;
  maxAttempts?: number;
};

const defaultRunner: CommandRunner = async (file, args, options) => {
  const result = await execFileAsync(file, args, {
    cwd: options?.cwd,
    env: options?.env ? { ...process.env, ...options.env } : process.env,
    maxBuffer: 10 * 1024 * 1024,
  });
  return { stdout: result.stdout, stderr: result.stderr };
};

export class GitDataPublisher {
  constructor(private readonly options: PublicationOptions) {}

  async checkRemoteBranch(): Promise<boolean> {
    const runner = this.options.runner ?? defaultRunner;
    const remote = await this.remote();
    const env = this.gitEnvironment(remote);
    let result: { stdout: string; stderr: string };
    try {
      result = await runner('git', ['ls-remote', '--heads', remote, 'refs/heads/data'], {
        cwd: this.options.repositoryDir,
        env,
      });
    } catch (error) {
      const detail = safeError(error, this.options.token);
      throw new Error(`${classifyRemoteLookupFailure(error)} while checking the remote data branch: ${detail}`);
    }
    return result.stdout.trim().length > 0;
  }

  async hydrate(destinationDataDir: string): Promise<{ branchExists: boolean }> {
    const runner = this.options.runner ?? defaultRunner;
    const remote = await this.remote();
    const exists = await this.checkRemoteBranch();
    await fs.mkdir(destinationDataDir, { recursive: true });
    if (!exists) return { branchExists: false };

    const temporaryRoot = await fs.mkdtemp(path.join(path.dirname(this.options.repositoryDir), 'afterpool-data-hydrate-'));
    try {
      const cloneDir = path.join(temporaryRoot, 'clone');
      await runner('git', ['clone', '--single-branch', '--branch', 'data', remote, cloneDir], {
        cwd: this.options.repositoryDir,
        env: this.gitEnvironment(remote),
      });
      const remoteDataDir = path.join(cloneDir, 'data');
      try {
        await fs.cp(remoteDataDir, destinationDataDir, { recursive: true, force: false, errorOnExist: false });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      return { branchExists: true };
    } finally {
      await fs.rm(temporaryRoot, { recursive: true, force: true });
    }
  }

  async publish(commitMessage: string): Promise<PublicationResult> {
    const runner = this.options.runner ?? defaultRunner;
    const remote = await this.remote();
    const candidateDataDir = this.options.candidateDataDir;
    const maxAttempts = this.options.maxAttempts ?? MAX_PUBLICATION_ATTEMPTS;
    if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 5) {
      return { status: 'validation_failed', branch: 'data', reason: 'Publication attempts must be between 1 and 5.' };
    }

    try {
      await fs.access(candidateDataDir);
      await validateCandidate(candidateDataDir);
    } catch (error) {
      return { status: 'validation_failed', branch: 'data', reason: safeError(error, this.options.token) };
    }

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const temporaryRoot = await fs.mkdtemp(path.join(path.dirname(this.options.repositoryDir), 'afterpool-data-publication-'));
      const cloneDir = path.join(temporaryRoot, 'data-branch');
      try {
        const branchExists = await this.checkRemoteBranch();
        if (branchExists) {
          await runner('git', ['clone', '--single-branch', '--branch', 'data', remote, cloneDir], {
            cwd: this.options.repositoryDir,
            env: this.gitEnvironment(remote),
          });
        } else {
          await runner('git', ['init', '--initial-branch=data', cloneDir], { cwd: this.options.repositoryDir });
          await runner('git', ['remote', 'add', 'origin', remote], { cwd: cloneDir });
        }

        await runner('git', ['config', 'user.name', 'AFTERPOOL Collector'], { cwd: cloneDir });
        await runner('git', ['config', 'user.email', 'afterpool-collector@localhost'], { cwd: cloneDir });
        const cloneDataDir = path.join(cloneDir, 'data');
        await fs.mkdir(cloneDataDir, { recursive: true });
        await mergeCandidate(candidateDataDir, cloneDataDir);
        await validateBudgetLedgers(cloneDataDir);
        await validateRunReferences(cloneDataDir);
        await regenerateAndValidateManifest(cloneDataDir);

        const status = await runner('git', ['status', '--porcelain'], { cwd: cloneDir });
        if (status.stdout.trim() === '') return { status: 'no_changes', branch: 'data' };

        await runner('git', ['add', '-f', '--all', 'data'], { cwd: cloneDir });
        const staged = await runner('git', ['diff', '--cached', '--name-only'], { cwd: cloneDir });
        if (staged.stdout.trim().split('\n').some((file) => file && !file.startsWith('data/'))) {
          return { status: 'validation_failed', branch: 'data', reason: 'Publication attempted to stage files outside data/.' };
        }
        if (staged.stdout.trim() === '') return { status: 'no_changes', branch: 'data' };

        await runner('git', ['commit', '-m', safeError(commitMessage, this.options.token)], { cwd: cloneDir });
        const head = await runner('git', ['rev-parse', 'HEAD'], { cwd: cloneDir });
        try {
          await runner('git', ['push', 'origin', 'HEAD:refs/heads/data'], {
            cwd: cloneDir,
            env: this.gitEnvironment(remote),
          });
          return { status: 'published', branch: 'data', commitSha: head.stdout.trim() };
        } catch (error) {
          if (attempt === maxAttempts || !isFastForwardConflict(error)) {
            return {
              status: 'conflict',
              branch: 'data',
              reason: `Candidate remains unpublished at ${candidateDataDir}. ${safeError(error, this.options.token)}`,
              candidateDataDir,
            };
          }
        }
      } catch (error) {
        return {
          status: 'validation_failed',
          branch: 'data',
          reason: safeError(error, this.options.token),
        };
      } finally {
        await fs.rm(temporaryRoot, { recursive: true, force: true });
      }
    }

    return {
      status: 'conflict',
      branch: 'data',
      reason: `Candidate remains unpublished at ${candidateDataDir}. Publication retries were exhausted.`,
      candidateDataDir,
    };
  }

  private async remote(): Promise<string> {
    if (this.options.remoteUrl) return this.options.remoteUrl;
    const runner = this.options.runner ?? defaultRunner;
    const result = await runner('git', ['remote', 'get-url', 'origin'], {
      cwd: this.options.repositoryDir,
    });
    const remote = result.stdout.trim();
    if (!remote) throw new Error('Git origin remote is not configured.');
    return remote;
  }

  private gitEnvironment(remote: string): NodeJS.ProcessEnv {
    const isGitHubHttps = /^https:\/\/github\.com(?:\/|:)/i.test(remote);
    const token = this.options.token ?? process.env.GH_TOKEN;
    if (isGitHubHttps && !token) throw new Error('GH_TOKEN is required to publish to GitHub over HTTPS.');
    if (!isGitHubHttps || !token) return { GIT_TERMINAL_PROMPT: '0' };
    const authorization = Buffer.from(`x-access-token:${token}`).toString('base64');
    return {
      GIT_TERMINAL_PROMPT: '0',
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader',
      GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${authorization}`,
    };
  }
}

async function validateCandidate(candidateDataDir: string): Promise<void> {
  for (const directory of PARTITION_DIRECTORIES) {
    await forEachMonthlyJsonl(path.join(candidateDataDir, directory), async (_file, records) => {
      for (const record of records) validateNoSecret(record);
    });
  }
}

async function mergeCandidate(candidateDir: string, destinationDir: string): Promise<void> {
  for (const directory of PARTITION_DIRECTORIES) {
    const sourceDirectory = path.join(candidateDir, directory);
    await forEachMonthlyJsonl(sourceDirectory, async (sourcePath, incomingRecords) => {
      const fileName = path.basename(sourcePath);
      const targetPath = path.join(destinationDir, directory, fileName);
      await fs.mkdir(path.dirname(targetPath), { recursive: true });
      const existingRecords = await readPartition(targetPath);
      const existingLines = new Set(
        existingRecords.map((record) => JSON.stringify(canonicalizeJson(record))),
      );
      const appended: JsonlRecord[] = [];
      for (const record of incomingRecords) {
        const identity = JSON.stringify(canonicalizeJson(record));
        if (existingLines.has(identity)) continue;
        existingLines.add(identity);
        appended.push(record);
      }
      if (appended.length === 0) return;
      await fs.appendFile(targetPath, serializeJsonl(appended), { encoding: 'utf8', mode: 0o600 });
    });
  }
}

async function regenerateAndValidateManifest(dataDir: string): Promise<void> {
  const partitions: Array<{ relativePath: string; absolutePath: string }> = [];
  for (const directory of PARTITION_DIRECTORIES) {
    await forEachMonthlyJsonl(path.join(dataDir, directory), async (filePath, records) => {
      for (const record of records) validateNoSecret(record);
      partitions.push({
        relativePath: `${directory}/${path.basename(filePath)}`,
        absolutePath: filePath,
      });
    });
  }
  const generatedAt = new Date().toISOString();
  const manifest = await generateManifest(dataDir, partitions, generatedAt, null);
  const month = generatedAt.slice(0, 7);
  await writeManifest(dataDir, month, manifest);

  const current = JSON.parse(await fs.readFile(path.join(dataDir, 'manifests', 'latest.json'), 'utf8')) as {
    partitionHashes?: Record<string, string>;
    rowCounts?: Record<string, number>;
  };
  for (const partition of partitions) {
    const content = await fs.readFile(partition.absolutePath, 'utf8');
    const relative = partition.relativePath;
    if (current.partitionHashes?.[relative] !== sha256(content)
      || current.rowCounts?.[relative] !== parseJsonl(content).length) {
      throw new Error(`Manifest verification failed for ${relative}.`);
    }
  }
}

async function validateBudgetLedgers(dataDir: string): Promise<void> {
  const directory = path.join(dataDir, 'request-budget');
  let names: string[];
  try {
    names = await fs.readdir(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  for (const name of names) {
    const match = name.match(/^(\d{4}-(0[1-9]|1[0-2]))\.jsonl$/);
    if (!match) throw new Error(`Unexpected request-budget filename: ${name}`);
    const rawRecords = await readPartition(path.join(directory, name));
    if (rawRecords.length === 0 || rawRecords.some((record) =>
      record.recordType !== 'request_budget' && record.recordType !== 'request_budget_bootstrap')) {
      throw new Error(`Invalid request-budget partition ${name}.`);
    }
    const records = rawRecords.filter(
      (record): record is RequestBudgetRecord | RequestBudgetBootstrapRecord =>
        record.recordType === 'request_budget' || record.recordType === 'request_budget_bootstrap',
    );
    calculateReservedUsage(records, match[1]!);
  }
}

async function validateRunReferences(dataDir: string): Promise<void> {
  const runIds = new Set<string>();
  const runDirectory = path.join(dataDir, 'collection-runs');
  await forEachMonthlyJsonl(runDirectory, async (_filePath, records) => {
    for (const record of records) {
      if (record.recordType !== 'collection_run') {
        throw new Error('Collection-run partition contains a non-run record.');
      }
      runIds.add(record.runId);
    }
  });
  for (const directory of PARTITION_DIRECTORIES) {
    if (directory === 'collection-runs' || directory === 'request-budget') continue;
    await forEachMonthlyJsonl(path.join(dataDir, directory), async (_filePath, records) => {
      for (const record of records) {
        const runId = record.recordType === 'pool'
          ? record.firstSeenCollectionRunId
          : 'collectionRunId' in record ? record.collectionRunId : null;
        if (runId && !runIds.has(runId)) {
          throw new Error(`Data record references missing collection run ${runId}.`);
        }
      }
    });
  }
}

async function forEachMonthlyJsonl(
  directory: string,
  callback: (filePath: string, records: JsonlRecord[]) => Promise<void>,
): Promise<void> {
  let entries;
  try {
    entries = await fs.readdir(directory, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  for (const entry of entries) {
    if (!entry.isFile() || !/^\d{4}-(0[1-9]|1[0-2])\.jsonl$/.test(entry.name)) {
      throw new Error(`Unexpected file in data partition: ${entry.name}`);
    }
    const filePath = path.join(directory, entry.name);
    const text = await fs.readFile(filePath, 'utf8');
    await callback(filePath, parseJsonl(text));
  }
}

async function readPartition(filePath: string): Promise<JsonlRecord[]> {
  try {
    return parseJsonl(await fs.readFile(filePath, 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

function validateNoSecret(record: JsonlRecord): void {
  const serialized = JSON.stringify(record);
  if (/(?:gh[pousr]_[A-Za-z0-9_]{20,}|Bearer\s+\S+)/i.test(serialized)) {
    throw new Error('Candidate data contains a credential-like value.');
  }
  for (const name of ['COINGECKO_API_KEY', 'CG_DEMO_API_KEY', 'CG_PRO_API_KEY', 'GH_TOKEN']) {
    const secret = process.env[name];
    if (secret && serialized.includes(secret)) throw new Error('Candidate data contains a configured secret.');
  }
}

function isFastForwardConflict(error: unknown): boolean {
  const detail = errorText(error).toLowerCase();
  return detail.includes('non-fast-forward')
    || detail.includes('fetch first')
    || detail.includes('remote contains work')
    || detail.includes('failed to push some refs');
}

function classifyRemoteLookupFailure(error: unknown): string {
  const detail = errorText(error).toLowerCase();
  if (/authentication failed|could not read username|permission denied|http (401|403)|repository not found/.test(detail)) {
    return 'Authentication failure';
  }
  if (/could not resolve|failed to connect|connection timed out|operation timed out|network is unreachable|connection reset|remote end hung up/.test(detail)) {
    return 'Network failure';
  }
  return 'Git error';
}

function safeError(error: unknown, token = process.env.GH_TOKEN): string {
  let message = errorText(error);
  if (token) message = message.split(token).join('[REDACTED]');
  message = message.replace(/https:\/\/[^/@\s]+:[^/@\s]+@/gi, 'https://[REDACTED]@');
  message = message.replace(/(?:gh[pousr]_[A-Za-z0-9_]{20,}|Bearer\s+\S+)/gi, '[REDACTED]');
  return message || 'Publication failed.';
}

function errorText(error: unknown): string {
  if (!(error instanceof Error)) return typeof error === 'string' ? error : 'Unknown Git operation failure.';
  const stderr = 'stderr' in error && typeof error.stderr === 'string' ? error.stderr : '';
  return `${error.message}${stderr ? ` ${stderr}` : ''}`.trim();
}
