import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  bootstrapMonthlyBudget,
  readMonthlyRequestUsage,
  reserveMonthlyBudget,
} from './budget.js';
import { readJsonl } from './storage/jsonl.js';
import type { RequestBudgetRecord } from './storage/types.js';

function monthOffset(month: string, offset: number): string {
  const [yearText, monthText] = month.split('-');
  const date = new Date(Date.UTC(Number(yearText), Number(monthText) - 1 + offset, 1));
  return date.toISOString().slice(0, 7);
}

function reservation(month: string): RequestBudgetRecord {
  return {
    recordType: 'request_budget',
    month,
    reservationId: 'old-reservation',
    state: 'reserved',
    reservedRequests: 7,
    actualRequests: null,
    monthlyLimit: 100,
    safetyBuffer: 10,
    createdAt: `${month}-01T00:00:00.000Z`,
    settledAt: null,
  };
}

function bootstrapInput(month: string) {
  return {
    month,
    confirmedBillableCredits: 22,
    estimatedHttpAttempts: 35,
    unsettledReservedRequests: 10,
    monthlyLimit: 1_000,
    safetyBuffer: 100,
    reconciliationReference: 'billing-export-2026-12',
  };
}

test('an older ledger cannot make a missing current-month ledger look like zero', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'afterpool-budget-missing-month-'));
  try {
    const currentMonth = new Date().toISOString().slice(0, 7);
    const olderMonth = monthOffset(currentMonth, -1);
    const ledgerDirectory = path.join(root, 'request-budget');
    await mkdir(ledgerDirectory, { recursive: true });
    await writeFile(
      path.join(ledgerDirectory, `${olderMonth}.jsonl`),
      `${JSON.stringify(reservation(olderMonth))}\n`,
    );
    await assert.rejects(
      readMonthlyRequestUsage(root, currentMonth, true),
      /refusing to assume zero usage/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a genuinely new empty data branch starts with zero request usage', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'afterpool-budget-empty-'));
  try {
    assert.equal(await readMonthlyRequestUsage(root, new Date().toISOString().slice(0, 7), true), 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('historical observations without a current trustworthy ledger fail closed', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'afterpool-budget-history-'));
  try {
    const month = new Date().toISOString().slice(0, 7);
    const observations = path.join(root, 'market-observations');
    await mkdir(observations, { recursive: true });
    await writeFile(path.join(observations, `${month}.jsonl`), '{}\n');
    await assert.rejects(
      readMonthlyRequestUsage(root, month, true),
      /refusing to assume zero usage/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('a valid bootstrap stores credits separately and charges estimated attempts and reservations', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'afterpool-budget-bootstrap-'));
  try {
    const createdAt = new Date().toISOString();
    const month = createdAt.slice(0, 7);
    const observationsDirectory = path.join(root, 'market-observations');
    const oldObservationPath = path.join(observationsDirectory, `${month}.jsonl`);
    const oldObservation = '{"recordType":"market_snapshot","priceUsd":1}\n';
    await mkdir(observationsDirectory, { recursive: true });
    await writeFile(oldObservationPath, oldObservation);
    const result = await bootstrapMonthlyBudget(root, bootstrapInput(month), createdAt);
    assert.equal(result.alreadyInitialized, false);
    assert.equal(result.record.confirmedBillableCredits, 22);
    assert.equal(result.record.estimatedHttpAttempts, 35);
    assert.equal(result.record.unsettledReservedRequests, 10);
    assert.equal(result.record.remainingConfiguredBudget, 855);
    assert.equal(await readMonthlyRequestUsage(root, month, false), 45);

    const config = {
      monthlyLimit: 1_000,
      safetyBuffer: 100,
      discoveryMaxPages: 10,
      poolRefreshCap: 25,
      ohlcvMaxPools: 25,
      maxRetries: 2,
    };
    const reservationResult = await reserveMonthlyBudget(root, 'new-run', month, 20, config, false);
    assert.equal(reservationResult.status, 'reserved');
    assert.equal(reservationResult.usage.requestsUsed, 45);
    assert.equal(await readMonthlyRequestUsage(root, month, false), 65);

    const records = await readJsonl(path.join(root, 'request-budget', `${month}.jsonl`));
    assert.equal(records[0]?.recordType, 'request_budget_bootstrap');
    assert.equal(records.filter((record) => record.recordType === 'request_budget_bootstrap').length, 1);
    const originalLedger = await readFile(path.join(root, 'request-budget', `${month}.jsonl`), 'utf8');
    assert.match(originalLedger, /confirmedBillableCredits/);
    assert.equal(await readFile(oldObservationPath, 'utf8'), oldObservation);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('bootstrap rejects negative, fractional, unsafe, mismatched-month, and invalid-reference inputs', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'afterpool-budget-invalid-bootstrap-'));
  try {
    const createdAt = new Date().toISOString();
    const month = createdAt.slice(0, 7);
    for (const overrides of [
      { confirmedBillableCredits: -1 },
      { estimatedHttpAttempts: -1 },
      { unsettledReservedRequests: 1.5 },
      { monthlyLimit: 0 },
      { safetyBuffer: Number.MAX_SAFE_INTEGER + 1 },
      { reconciliationReference: '  padded  ' },
      { reconciliationReference: 'line\nbreak' },
      { reconciliationReference: '' },
      { month: monthOffset(month, -1) },
    ]) {
      await assert.rejects(
        bootstrapMonthlyBudget(root, { ...bootstrapInput(month), ...overrides }, createdAt),
      );
    }
    assert.equal(await readMonthlyRequestUsage(root, month, false), 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('identical bootstrap replay is idempotent and conflicting replay is rejected', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'afterpool-budget-bootstrap-replay-'));
  try {
    const createdAt = new Date().toISOString();
    const month = createdAt.slice(0, 7);
    const input = bootstrapInput(month);
    const first = await bootstrapMonthlyBudget(root, input, createdAt);
    const replay = await bootstrapMonthlyBudget(root, input, createdAt);
    assert.equal(replay.alreadyInitialized, true);
    assert.deepEqual(replay.record, first.record);
    await assert.rejects(
      bootstrapMonthlyBudget(root, { ...input, estimatedHttpAttempts: 36 }, createdAt),
      /Conflicting monthly request-budget bootstrap/,
    );
    const records = await readJsonl(path.join(root, 'request-budget', `${month}.jsonl`));
    assert.equal(records.length, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('month rollover requires a fresh explicit bootstrap instead of reusing old-month zero', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'afterpool-budget-rollover-'));
  try {
    const createdAt = new Date().toISOString();
    const month = createdAt.slice(0, 7);
    await bootstrapMonthlyBudget(root, bootstrapInput(month), createdAt);
    await assert.rejects(
      readMonthlyRequestUsage(root, monthOffset(month, 1), false),
      /refusing to assume zero usage/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
