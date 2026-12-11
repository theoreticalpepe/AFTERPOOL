import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import test from 'node:test';
import { GitDataPublisher, type CommandRunner } from './publication.js';
import { serializeJsonl } from './storage/jsonl.js';
import type { PoolRecord } from './storage/types.js';

const execFileAsync = promisify(execFile);
const fixedPoolAddress = '11111111111111111111111111111111';

function poolRecord(address: string, runId: string): PoolRecord {
  return {
    recordType: 'pool',
    network: 'solana',
    poolAddress: address,
    providerPoolId: null,
    providerPoolCreatedAt: null,
    requestedPoolAddress: address,
    providerReturnedAddress: null,
    firstSeenAt: '2026-12-01T00:00:00.000Z',
    firstSeenCollectionRunId: runId,
    recordedAt: '2026-12-01T00:00:00.000Z',
  };
}

async function git(args: string[], cwd?: string): Promise<{ stdout: string; stderr: string }> {
  const result = await execFileAsync('git', args, {
    cwd,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    maxBuffer: 10 * 1024 * 1024,
  });
  return { stdout: result.stdout, stderr: result.stderr };
}

async function createRemote(root: string, withHistory = true): Promise<{ remote: string; seed: string }> {
  const remote = path.join(root, 'remote.git');
  const seed = path.join(root, 'seed');
  await git(['init', '--bare', '--initial-branch=data', remote]);
  if (withHistory) {
    await git(['init', '--initial-branch=data', seed]);
    await git(['config', 'user.name', 'Test'], seed);
    await git(['config', 'user.email', 'test@example.invalid'], seed);
    const data = path.join(seed, 'data');
    await mkdir(path.join(data, 'pools'), { recursive: true });
    await mkdir(path.join(data, 'market-observations'), { recursive: true });
    await mkdir(path.join(data, 'collection-runs'), { recursive: true });
    await writeFile(
      path.join(data, 'pools', '2026-11.jsonl'),
      serializeJsonl([poolRecord(fixedPoolAddress, 'old-run')]),
    );
    await writeFile(
      path.join(data, 'market-observations', '2026-11.jsonl'),
      `${JSON.stringify({
        recordType: 'market_snapshot',
        network: 'solana',
        poolAddress: fixedPoolAddress,
        collectionRunId: 'old-run',
        collectedAt: '2026-11-30T00:00:00.000Z',
        providerUpdatedAt: null,
        priceUsd: 1,
        volumeM5Usd: null,
        volumeM15Usd: null,
        volumeM30Usd: null,
        volumeH1Usd: null,
        volumeH6Usd: null,
        volumeH24Usd: 5,
        reserveUsd: null,
        buysM5: null,
        sellsM5: null,
        buysM15: null,
        sellsM15: null,
        buysH24: null,
        sellsH24: null,
        snapshotStatus: 'success',
        identicalToPreviousRun: false,
        payloadHash: '0'.repeat(64),
      })}\n`,
    );
    await writeFile(path.join(data, 'collection-runs', '2026-11.jsonl'), serializeJsonl([{
      recordType: 'collection_run',
      network: 'solana',
      runId: 'old-run',
      scheduledFor: '2026-11-30T00:00:00.000Z',
      startedAt: '2026-11-30T00:00:00.000Z',
      completedAt: '2026-11-30T00:01:00.000Z',
      status: 'success',
      apiRequestCount: 1,
      discoveriesCount: 1,
      snapshotsInserted: 1,
      snapshotsSkippedDuplicatesInRun: 0,
      ohlcvRevisionsInserted: 0,
      ohlcvDuplicatesInRun: 0,
      errors: [],
    }]));
    await git(['add', 'data'], seed);
    await git(['commit', '-m', 'Initial data'], seed);
    await git(['remote', 'add', 'origin', remote], seed);
    await git(['push', 'origin', 'HEAD:refs/heads/data'], seed);
  }
  return { remote, seed };
}

async function writeCandidate(candidate: string, address = '22222222222222222222222222222222'): Promise<void> {
  await mkdir(path.join(candidate, 'pools'), { recursive: true });
  await mkdir(path.join(candidate, 'collection-runs'), { recursive: true });
  await writeFile(
    path.join(candidate, 'pools', '2026-12.jsonl'),
    serializeJsonl([poolRecord(address, 'new-run')]),
  );
  await writeFile(path.join(candidate, 'collection-runs', '2026-12.jsonl'), serializeJsonl([{
    recordType: 'collection_run',
    network: 'solana',
    runId: 'new-run',
    scheduledFor: '2026-12-06T00:00:00.000Z',
    startedAt: '2026-12-06T00:00:00.000Z',
    completedAt: '2026-12-06T00:01:00.000Z',
    status: 'success',
    apiRequestCount: 1,
    discoveriesCount: 1,
    snapshotsInserted: 0,
    snapshotsSkippedDuplicatesInRun: 0,
    ohlcvRevisionsInserted: 0,
    ohlcvDuplicatesInRun: 0,
    errors: [],
  }]));
}

test('publication appends new partitions and preserves all historical records and observations', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'afterpool-publish-preserve-'));
  try {
    const { remote } = await createRemote(root);
    const repositoryDir = path.join(root, 'repo');
    const candidate = path.join(root, 'candidate');
    await mkdir(repositoryDir);
    await mkdir(candidate);
    await writeCandidate(candidate);

    const result = await new GitDataPublisher({
      repositoryDir,
      candidateDataDir: candidate,
      remoteUrl: remote,
    }).publish('Append candidate');
    assert.equal(result.status, 'published');

    const pools = (await git(['--git-dir', remote, 'show', 'data:data/pools/2026-11.jsonl'])).stdout;
    const observations = (await git([
      '--git-dir', remote, 'show', 'data:data/market-observations/2026-11.jsonl',
    ])).stdout;
    const newPartition = (await git(['--git-dir', remote, 'show', 'data:data/pools/2026-12.jsonl'])).stdout;
    assert.match(pools, /old-run/);
    assert.match(observations, /old-run/);
    assert.match(newPartition, /new-run/);

    const manifestText = (await git(['--git-dir', remote, 'show', 'data:data/manifests/latest.json'])).stdout;
    const manifest = JSON.parse(manifestText) as { partitionHashes: Record<string, string> };
    assert.ok(manifest.partitionHashes['pools/2026-11.jsonl']);
    assert.ok(manifest.partitionHashes['market-observations/2026-11.jsonl']);
    assert.ok(manifest.partitionHashes['pools/2026-12.jsonl']);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('first publication creates data only when remote branch is positively absent', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'afterpool-publish-first-'));
  try {
    const { remote } = await createRemote(root, false);
    const repositoryDir = path.join(root, 'repo');
    const candidate = path.join(root, 'candidate');
    await mkdir(repositoryDir);
    await mkdir(candidate);
    await writeCandidate(candidate);
    const publisher = new GitDataPublisher({ repositoryDir, candidateDataDir: candidate, remoteUrl: remote });
    assert.equal(await publisher.checkRemoteBranch(), false);
    const result = await publisher.publish('Initialize data');
    assert.equal(result.status, 'published');
    assert.ok((await git(['--git-dir', remote, 'show-ref', '--verify', 'refs/heads/data'])).stdout);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('hydration copies the existing data branch into a fresh staging directory', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'afterpool-publish-hydrate-'));
  try {
    const { remote } = await createRemote(root);
    const repositoryDir = path.join(root, 'repo');
    const candidate = path.join(root, 'candidate');
    await mkdir(repositoryDir);
    await mkdir(candidate);
    const state = await new GitDataPublisher({
      repositoryDir,
      candidateDataDir: candidate,
      remoteUrl: remote,
    }).hydrate(candidate);
    assert.equal(state.branchExists, true);
    assert.match(await readFile(path.join(candidate, 'pools', '2026-11.jsonl'), 'utf8'), /old-run/);
    assert.match(await readFile(path.join(candidate, 'market-observations', '2026-11.jsonl'), 'utf8'), /old-run/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('branch lookup errors stop publication instead of initializing a new branch', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'afterpool-publish-lookup-'));
  try {
    const candidate = path.join(root, 'candidate');
    await mkdir(candidate);
    await writeCandidate(candidate);
    let initialized = false;
    const runner: CommandRunner = async (_file, args) => {
      if (args[0] === 'ls-remote') throw new Error('fatal: network unavailable');
      if (args[0] === 'init') initialized = true;
      return { stdout: '', stderr: '' };
    };
    const result = await new GitDataPublisher({
      repositoryDir: root,
      candidateDataDir: candidate,
      remoteUrl: 'https://example.invalid/repo.git',
      runner,
    }).publish('Must fail closed');
    assert.equal(result.status, 'validation_failed');
    assert.equal(initialized, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('branch lookup distinguishes authentication, network, and other Git failures', async () => {
  for (const [message, classification] of [
    ['fatal: Authentication failed for remote', /Authentication failure/],
    ['fatal: Could not resolve host: github.com', /Network failure/],
    ['fatal: unexpected ls-remote failure', /Git error/],
  ] as const) {
    const runner: CommandRunner = async () => {
      throw new Error(message);
    };
    const publisher = new GitDataPublisher({
      repositoryDir: '/tmp/afterpool-test',
      candidateDataDir: '/tmp/afterpool-candidate',
      remoteUrl: 'https://example.invalid/repo.git',
      runner,
    });
    await assert.rejects(publisher.checkRemoteBranch(), classification);
  }
});

test('GitHub publication fails clearly if no token is available', async () => {
  const runner: CommandRunner = async () => ({ stdout: '', stderr: '' });
  const publisher = new GitDataPublisher({
    repositoryDir: '/tmp/afterpool-test',
    candidateDataDir: '/tmp/afterpool-candidate',
    remoteUrl: 'https://github.com/example/afterpool.git',
    token: '',
    runner,
  });
  await assert.rejects(publisher.checkRemoteBranch(), /GH_TOKEN is required/);
});

test('candidate data containing credential-like text is rejected before publication', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'afterpool-publish-secret-'));
  try {
    const repositoryDir = path.join(root, 'repo');
    const candidate = path.join(root, 'candidate');
    await mkdir(repositoryDir);
    const gaps = path.join(candidate, 'collection-gaps');
    await mkdir(gaps, { recursive: true });
    await writeFile(path.join(gaps, '2026-12.jsonl'), `${JSON.stringify({
      recordType: 'collection_gap',
      network: 'solana',
      poolAddress: null,
      gapType: 'provider_request_failed',
      gapStart: '2026-12-06T00:00:00.000Z',
      gapEnd: '2026-12-06T00:01:00.000Z',
      detectedAt: '2026-12-06T00:01:00.000Z',
      collectionRunId: null,
      evidenceStatus: 'provider_evidence',
      reason: 'ghp_abcdefghijklmnopqrstuvwxyz0123456789',
    })}\n`);
    const result = await new GitDataPublisher({
      repositoryDir,
      candidateDataDir: candidate,
      remoteUrl: 'https://example.invalid/repo.git',
    }).publish('Reject credential');
    assert.equal(result.status, 'validation_failed');
    assert.doesNotMatch(JSON.stringify(result), /ghp_abcdefghijklmnopqrstuvwxyz/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('GitHub token authentication is supplied through temporary environment config only', async () => {
  const token = 'mock-token-never-used-remotely';
  let captured: { args: string[]; env?: NodeJS.ProcessEnv } | undefined;
  const runner: CommandRunner = async (_file, args, options) => {
    captured = { args, env: options?.env };
    return { stdout: '', stderr: '' };
  };
  const publisher = new GitDataPublisher({
    repositoryDir: '/tmp/afterpool-test',
    candidateDataDir: '/tmp/afterpool-candidate',
    remoteUrl: 'https://github.com/example/afterpool.git',
    token,
    runner,
  });
  assert.equal(await publisher.checkRemoteBranch(), false);
  assert.ok(captured);
  assert.equal(captured.env?.GIT_CONFIG_KEY_0, 'http.https://github.com/.extraheader');
  assert.equal(
    captured.env?.GIT_CONFIG_VALUE_0,
    `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`,
  );
  assert.equal(captured.args.some((arg) => arg.includes(token)), false);
  assert.equal(captured.args[2], 'https://github.com/example/afterpool.git');
});

test('failed publication leaves remote history unchanged and candidate available', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'afterpool-publish-failed-'));
  try {
    const { remote } = await createRemote(root);
    const repositoryDir = path.join(root, 'repo');
    const candidate = path.join(root, 'candidate');
    await mkdir(repositoryDir);
    await mkdir(candidate);
    await writeCandidate(candidate);
    const before = (await git(['--git-dir', remote, 'rev-parse', 'refs/heads/data'])).stdout.trim();
    const runner: CommandRunner = async (_file, args, options) => {
      if (args[0] === 'push') throw new Error('non-fast-forward: fetch first');
      return git(args, options?.cwd);
    };
    const result = await new GitDataPublisher({
      repositoryDir,
      candidateDataDir: candidate,
      remoteUrl: remote,
      runner,
      maxAttempts: 2,
    }).publish('Keep candidate local');
    assert.equal(result.status, 'conflict');
    if (result.status === 'conflict') assert.equal(result.candidateDataDir, candidate);
    assert.equal((await git(['--git-dir', remote, 'rev-parse', 'refs/heads/data'])).stdout.trim(), before);
    assert.match(await readFile(path.join(candidate, 'pools', '2026-12.jsonl'), 'utf8'), /new-run/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('conflict recovery replays the original candidate on the latest remote branch', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'afterpool-publish-replay-'));
  try {
    const { remote } = await createRemote(root);
    const repositoryDir = path.join(root, 'repo');
    const candidate = path.join(root, 'candidate');
    const competitor = path.join(root, 'competitor');
    await mkdir(repositoryDir);
    await mkdir(candidate);
    await writeCandidate(candidate);
    const bootstrap = {
      recordType: 'request_budget_bootstrap',
      month: '2026-12',
      confirmedBillableCredits: 22,
      estimatedHttpAttempts: 35,
      unsettledReservedRequests: 10,
      monthlyLimit: 1_000,
      safetyBuffer: 100,
      remainingConfiguredBudget: 855,
      reconciliationReference: 'billing-export-2026-12',
      createdAt: '2026-12-06T00:00:00.000Z',
    } as const;
    await mkdir(path.join(candidate, 'request-budget'), { recursive: true });
    await writeFile(
      path.join(candidate, 'request-budget', '2026-12.jsonl'),
      serializeJsonl([bootstrap]),
    );
    let pushAttempts = 0;
    const runner: CommandRunner = async (_file, args, options) => {
      if (args[0] === 'push') {
        pushAttempts += 1;
        if (pushAttempts === 1) {
          await git(['clone', '--branch', 'data', remote, competitor]);
          await git(['config', 'user.name', 'Concurrent'], competitor);
          await git(['config', 'user.email', 'concurrent@example.invalid'], competitor);
          const gaps = path.join(competitor, 'data', 'collection-gaps');
          const runs = path.join(competitor, 'data', 'collection-runs');
          const budget = path.join(competitor, 'data', 'request-budget');
          await mkdir(gaps, { recursive: true });
          await mkdir(runs, { recursive: true });
          await mkdir(budget, { recursive: true });
          await writeFile(path.join(budget, '2026-12.jsonl'), serializeJsonl([bootstrap]));
          await writeFile(path.join(runs, '2026-12.jsonl'), serializeJsonl([{
            recordType: 'collection_run',
            network: 'solana',
            runId: 'concurrent-run',
            scheduledFor: '2026-12-06T00:00:00.000Z',
            startedAt: '2026-12-06T00:00:00.000Z',
            completedAt: '2026-12-06T00:01:00.000Z',
            status: 'partial',
            apiRequestCount: 1,
            discoveriesCount: 0,
            snapshotsInserted: 0,
            snapshotsSkippedDuplicatesInRun: 0,
            ohlcvRevisionsInserted: 0,
            ohlcvDuplicatesInRun: 0,
            errors: [],
          }]));
          await writeFile(path.join(gaps, '2026-12.jsonl'), `${JSON.stringify({
            recordType: 'collection_gap',
            network: 'solana',
            poolAddress: null,
            gapType: 'provider_request_failed',
            gapStart: '2026-12-06T00:00:00.000Z',
            gapEnd: '2026-12-06T00:01:00.000Z',
            detectedAt: '2026-12-06T00:01:00.000Z',
            collectionRunId: 'concurrent-run',
            evidenceStatus: 'provider_evidence',
            reason: 'transient failure',
          })}\n`);
          await git(['add', 'data/collection-gaps', 'data/collection-runs'], competitor);
          await git(['commit', '-m', 'Concurrent change'], competitor);
          await git(['push', 'origin', 'HEAD:refs/heads/data'], competitor);
        }
      }
      return git(args, options?.cwd);
    };
    const result = await new GitDataPublisher({
      repositoryDir,
      candidateDataDir: candidate,
      remoteUrl: remote,
      runner,
      maxAttempts: 3,
    }).publish('Replay candidate');
    assert.equal(result.status, 'published', JSON.stringify(result));
    assert.equal(pushAttempts, 2);
    assert.match((await git(['--git-dir', remote, 'show', 'data:data/pools/2026-12.jsonl'])).stdout, /new-run/);
    assert.match((await git(['--git-dir', remote, 'show', 'data:data/collection-gaps/2026-12.jsonl'])).stdout, /transient failure/);
    const bootstrapReplay = (await git([
      '--git-dir', remote, 'show', 'data:data/request-budget/2026-12.jsonl',
    ])).stdout.trim().split('\n');
    assert.equal(bootstrapReplay.length, 1);
    assert.equal(JSON.parse(bootstrapReplay[0]!).recordType, 'request_budget_bootstrap');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('publisher never force-pushes', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'afterpool-publish-no-force-'));
  try {
    const { remote } = await createRemote(root);
    const repositoryDir = path.join(root, 'repo');
    const candidate = path.join(root, 'candidate');
    await mkdir(repositoryDir);
    await mkdir(candidate);
    await writeCandidate(candidate);
    let forceFlagFound = false;
    const runner: CommandRunner = async (_file, args, options) => {
      if (args[0] === 'push') forceFlagFound ||= args.some((arg) => arg.includes('force'));
      return git(args, options?.cwd);
    };
    await new GitDataPublisher({
      repositoryDir,
      candidateDataDir: candidate,
      remoteUrl: remote,
      runner,
    }).publish('Normal push');
    assert.equal(forceFlagFound, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('conflicting monthly reservations cannot exceed the hard stop after replay', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'afterpool-publish-budget-race-'));
  try {
    const { remote, seed } = await createRemote(root);
    const existingLedger = path.join(seed, 'data', 'request-budget');
    await mkdir(existingLedger, { recursive: true });
    const firstReservation = {
      recordType: 'request_budget',
      month: '2026-12',
      reservationId: 'reservation-one',
      state: 'reserved',
      reservedRequests: 60,
      actualRequests: null,
      monthlyLimit: 100,
      safetyBuffer: 0,
      createdAt: '2026-12-06T00:00:00.000Z',
      settledAt: null,
    } as const;
    await writeFile(
      path.join(existingLedger, '2026-12.jsonl'),
      serializeJsonl([firstReservation]),
    );
    await git(['add', 'data/request-budget'], seed);
    await git(['commit', '-m', 'Reserve first budget'], seed);
    await git(['push', 'origin', 'HEAD:refs/heads/data'], seed);

    const repositoryDir = path.join(root, 'repo');
    const candidate = path.join(root, 'candidate');
    await mkdir(repositoryDir);
    await writeCandidate(candidate);
    const candidateLedger = path.join(candidate, 'request-budget');
    await mkdir(candidateLedger, { recursive: true });
    await writeFile(
      path.join(candidateLedger, '2026-12.jsonl'),
      serializeJsonl([{
        ...firstReservation,
        reservationId: 'reservation-two',
      }]),
    );

    const before = (await git(['--git-dir', remote, 'rev-parse', 'refs/heads/data'])).stdout.trim();
    const result = await new GitDataPublisher({
      repositoryDir,
      candidateDataDir: candidate,
      remoteUrl: remote,
    }).publish('Reject overspent budget');
    assert.equal(result.status, 'validation_failed');
    assert.equal((await git(['--git-dir', remote, 'rev-parse', 'refs/heads/data'])).stdout.trim(), before);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});


test('publication deduplicates a non-canonical existing monthly bootstrap by canonical JSON identity', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'afterpool-publish-bootstrap-dedupe-'));
  try {
    const { remote, seed } = await createRemote(root);
    const bootstrap = {
      recordType: 'request_budget_bootstrap',
      month: '2026-12',
      confirmedBillableCredits: 2,
      estimatedHttpAttempts: 10,
      unsettledReservedRequests: 0,
      monthlyLimit: 1_000,
      safetyBuffer: 500,
      remainingConfiguredBudget: 490,
      reconciliationReference: 'CoinGecko dashboard reconciliation',
      createdAt: '2026-12-08T13:56:49.160Z',
    } as const;
    const budgetDirectory = path.join(seed, 'data', 'request-budget');
    await mkdir(budgetDirectory, { recursive: true });
    // Simulate the original ledger's insertion-order JSON rather than canonical sorted keys.
    await writeFile(
      path.join(budgetDirectory, '2026-12.jsonl'),
      `${JSON.stringify(bootstrap)}\\n`,
    );
    await git(['add', 'data/request-budget'], seed);
    await git(['commit', '-m', 'Add reconciled monthly budget bootstrap'], seed);
    await git(['push', 'origin', 'HEAD:refs/heads/data'], seed);

    const repositoryDir = path.join(root, 'repo');
    const candidate = path.join(root, 'candidate');
    await mkdir(repositoryDir);
    const reservation = {
      recordType: 'request_budget',
      month: '2026-12',
      reservationId: 'test-reservation',
      state: 'reserved',
      reservedRequests: 90,
      actualRequests: null,
      monthlyLimit: 1_000,
      safetyBuffer: 500,
      createdAt: '2026-12-11T11:32:00.000Z',
      settledAt: null,
    } as const;
    await mkdir(path.join(candidate, 'request-budget'), { recursive: true });
    await writeFile(
      path.join(candidate, 'request-budget', '2026-12.jsonl'),
      serializeJsonl([bootstrap, reservation]),
    );

    const result = await new GitDataPublisher({
      repositoryDir,
      candidateDataDir: candidate,
      remoteUrl: remote,
    }).publish('Reserve monthly request budget');
    assert.equal(result.status, 'published', JSON.stringify(result));

    const published = (await git([
      '--git-dir', remote, 'show', 'data:data/request-budget/2026-12.jsonl',
    ])).stdout.trim().split('\\n').map((line) => JSON.parse(line) as { recordType: string });
    assert.equal(published.filter((record) => record.recordType === 'request_budget_bootstrap').length, 1);
    assert.equal(published.filter((record) => record.recordType === 'request_budget').length, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});


test('publication force-stages validated data partitions when the repository ignores data/', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'afterpool-publish-ignored-data-'));
  try {
    const { remote, seed } = await createRemote(root);
    await writeFile(path.join(seed, '.gitignore'), 'data/\\n');
    await git(['add', '.gitignore'], seed);
    await git(['commit', '-m', 'Ignore generated data in application checkout'], seed);
    await git(['push', 'origin', 'HEAD:refs/heads/data'], seed);

    const repositoryDir = path.join(root, 'repo');
    const candidate = path.join(root, 'candidate');
    await mkdir(repositoryDir);
    await mkdir(candidate);
    await writeCandidate(candidate);

    const result = await new GitDataPublisher({
      repositoryDir,
      candidateDataDir: candidate,
      remoteUrl: remote,
    }).publish('Publish validated research data');
    assert.equal(result.status, 'published', JSON.stringify(result));
    const published = (await git(['--git-dir', remote, 'show', 'data:data/pools/2026-12.jsonl'])).stdout;
    assert.match(published, /new-run/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
