import { promises as fs } from 'node:fs';
import path from 'node:path';
import { isValidTimestamp, partitionPath, readJsonl, serializeJsonl } from './storage/jsonl.js';
import type {
  RequestBudgetBootstrapRecord,
  RequestBudgetLedgerRecord,
  RequestBudgetRecord,
} from './storage/types.js';
import { stageAndPromoteJsonl } from './storage/staging.js';

export type BudgetConfiguration = {
  monthlyLimit: number;
  safetyBuffer: number;
  discoveryMaxPages: number;
  poolRefreshCap: number;
  ohlcvMaxPools: number;
  maxRetries: number;
};

export type BudgetUsage = {
  requestsUsed: number;
  hardStopAt: number;
  remainingBeforeRun: number;
};

export type BudgetBootstrapInput = {
  month: string;
  confirmedBillableCredits: number;
  estimatedHttpAttempts: number;
  unsettledReservedRequests: number;
  monthlyLimit: number;
  safetyBuffer: number;
  reconciliationReference: string;
};

export type BudgetBreakdown = {
  requestsUsed: number;
  confirmedBillableCredits: number | null;
  estimatedHttpAttempts: number;
  unsettledReservedRequests: number;
  remainingConfiguredBudget: number;
};

export function getBudgetConfiguration(environment: NodeJS.ProcessEnv = process.env): BudgetConfiguration {
  const maxRetries = nonNegativeIntegerEnvironment(environment.AFTERPOOL_MAX_RETRIES, 2);
  if (maxRetries > 10) throw new RangeError('AFTERPOOL_MAX_RETRIES must not exceed 10.');
  return {
    // These are conservative local defaults, not claims about an account's actual allowance.
    // Repository variables should be reconciled with the account plan before scheduled use.
    monthlyLimit: positiveIntegerEnvironment(environment.AFTERPOOL_MONTHLY_REQUEST_LIMIT, 1_000),
    safetyBuffer: nonNegativeIntegerEnvironment(environment.AFTERPOOL_REQUEST_SAFETY_BUFFER, 500),
    discoveryMaxPages: positiveIntegerEnvironment(environment.AFTERPOOL_DISCOVERY_MAX_PAGES, 10),
    poolRefreshCap: positiveIntegerEnvironment(environment.AFTERPOOL_POOL_REFRESH_CAP, 25),
    ohlcvMaxPools: positiveIntegerEnvironment(environment.AFTERPOOL_OHLCV_MAX_POOLS, 25),
    maxRetries,
  };
}

export function positiveIntegerEnvironment(value: string | undefined, defaultValue: number): number {
  if (!value) return defaultValue;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new RangeError(`Environment integer must be positive: ${value}`);
  }
  return parsed;
}

export function nonNegativeIntegerEnvironment(value: string | undefined, defaultValue: number): number {
  if (!value) return defaultValue;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new RangeError('Environment integer must be a non-negative integer.');
  }
  return parsed;
}

export function createBudgetUsage(
  configuration: BudgetConfiguration,
  requestsUsed: number,
): BudgetUsage {
  if (!Number.isSafeInteger(requestsUsed) || requestsUsed < 0) {
    throw new RangeError('Recorded request usage must be a non-negative integer.');
  }
  const hardStopAt = Math.max(0, configuration.monthlyLimit - configuration.safetyBuffer);
  return {
    requestsUsed,
    hardStopAt,
    remainingBeforeRun: Math.max(0, hardStopAt - requestsUsed),
  };
}

export function maximumPlannedRequests(logicalCalls: number, maxRetries: number): number {
  if (!Number.isSafeInteger(logicalCalls) || logicalCalls < 0
    || !Number.isSafeInteger(maxRetries) || maxRetries < 0) {
    throw new RangeError('Planned calls and retries must be non-negative integers.');
  }
  const total = logicalCalls * (maxRetries + 1);
  if (!Number.isSafeInteger(total)) throw new RangeError('Planned provider request count exceeds safe integer bounds.');
  return total;
}

export function canMakeRequests(usage: BudgetUsage, requestedCalls: number): boolean {
  return Number.isSafeInteger(requestedCalls)
    && requestedCalls >= 0
    && usage.remainingBeforeRun >= requestedCalls;
}

export async function readMonthlyRequestUsage(
  dataRoot: string,
  month: string,
  _allowUninitialized: boolean,
): Promise<number> {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    throw new Error('Request-budget month must use YYYY-MM format.');
  }
  const budgetDirectory = path.join(dataRoot, 'request-budget');
  let ledgerFiles: string[] = [];
  try {
    const entries = await fs.readdir(budgetDirectory);
    if (entries.some((name) => !/^\d{4}-(0[1-9]|1[0-2])\.jsonl$/.test(name))) {
      throw new Error('Invalid request-budget ledger directory contents.');
    }
    ledgerFiles = entries;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }

  let hasCurrentPartition = false;
  let monthlyUsage: number | undefined;
  for (const fileName of ledgerFiles.sort()) {
    const fileMonth = fileName.slice(0, 7);
    const rawRecords = await readJsonl(path.join(budgetDirectory, fileName));
    if (rawRecords.length === 0 || rawRecords.some((record) =>
      record.recordType !== 'request_budget' && record.recordType !== 'request_budget_bootstrap')) {
      throw new Error('Invalid request-budget ledger: partition contains no records or non-budget records.');
    }
    const records = rawRecords.filter(
      (record): record is RequestBudgetLedgerRecord =>
        record.recordType === 'request_budget' || record.recordType === 'request_budget_bootstrap',
    );
    if (records.some((record) => record.month !== fileMonth)) {
      throw new Error('Invalid request-budget ledger: record month does not match its partition.');
    }
    const usage = calculateBudgetBreakdown(records, fileMonth).requestsUsed;
    if (fileMonth === month) {
      hasCurrentPartition = true;
      monthlyUsage = usage;
    }
  }
  if (hasCurrentPartition) return monthlyUsage!;

  const hasExistingCollectionHistory = await containsHistoricalRecords(dataRoot);
  if (ledgerFiles.length > 0 || hasExistingCollectionHistory) {
    throw new Error('Current monthly request budget is unavailable for this historical dataset; refusing to assume zero usage.');
  }
  return 0;
}

export function calculateReservedUsage(records: readonly RequestBudgetLedgerRecord[], month: string): number {
  return calculateBudgetBreakdown(records, month).requestsUsed;
}

export function calculateBudgetBreakdown(
  records: readonly RequestBudgetLedgerRecord[],
  month: string,
): BudgetBreakdown {
  const byReservation = new Map<string, { reserved: RequestBudgetRecord; settled?: RequestBudgetRecord }>();
  let bootstrap: RequestBudgetBootstrapRecord | undefined;
  let limits: { monthlyLimit: number; safetyBuffer: number } | undefined;
  let sawReservationRecord = false;
  for (const record of records) {
    if (record.month !== month) continue;
    if (limits && (limits.monthlyLimit !== record.monthlyLimit
      || limits.safetyBuffer !== record.safetyBuffer)) {
      throw new Error('Invalid request-budget ledger: monthly limits changed within a month.');
    }
    limits = { monthlyLimit: record.monthlyLimit, safetyBuffer: record.safetyBuffer };
    if (record.recordType === 'request_budget_bootstrap') {
      if (bootstrap) throw new Error('Invalid request-budget ledger: duplicate monthly bootstrap.');
      if (sawReservationRecord) {
        throw new Error('Invalid request-budget ledger: bootstrap must precede reservations.');
      }
      bootstrap = record;
      continue;
    }
    sawReservationRecord = true;
    const current = byReservation.get(record.reservationId);
    if (!current) {
      if (record.state !== 'reserved' || record.actualRequests !== null || record.settledAt !== null) {
        throw new Error('Invalid request-budget ledger: settlement has no reservation.');
      }
      byReservation.set(record.reservationId, { reserved: record });
      continue;
    }
    if (record.state !== 'settled' || current.settled
      || record.reservedRequests !== current.reserved.reservedRequests
      || record.actualRequests === null
      || record.actualRequests > record.reservedRequests
      || !record.settledAt) {
      throw new Error('Invalid request-budget ledger: duplicate or inconsistent settlement.');
    }
    current.settled = record;
  }
  const usage = [...byReservation.values()].reduce(
    (sum, entry) => sum + (entry.settled?.actualRequests ?? entry.reserved.reservedRequests),
    0,
  );
  const settledActualRequests = [...byReservation.values()].reduce(
    (sum, entry) => sum + (entry.settled?.actualRequests ?? 0),
    0,
  );
  const unsettledReservedRequests = [...byReservation.values()].reduce(
    (sum, entry) => sum + (entry.settled ? 0 : entry.reserved.reservedRequests),
    bootstrap?.unsettledReservedRequests ?? 0,
  );
  const estimatedHttpAttempts = bootstrap?.estimatedHttpAttempts ?? 0;
  const requestsUsed = usage + estimatedHttpAttempts + (bootstrap?.unsettledReservedRequests ?? 0);
  if (![usage, settledActualRequests, unsettledReservedRequests, requestsUsed]
    .every(Number.isSafeInteger)) {
    throw new Error('Invalid request-budget ledger: usage exceeds safe integer bounds.');
  }
  const hardStop = limits ? Math.max(0, limits.monthlyLimit - limits.safetyBuffer) : 0;
  const bootstrapUsage = estimatedHttpAttempts + (bootstrap?.unsettledReservedRequests ?? 0);
  if (bootstrap && !Number.isSafeInteger(bootstrapUsage)) {
    throw new Error('Invalid request-budget ledger: bootstrap usage exceeds safe integer bounds.');
  }
  if ((!bootstrap && usage > hardStop)
    || (bootstrap && usage > Math.max(0, hardStop - bootstrapUsage))) {
    throw new Error('Invalid request-budget ledger: cumulative reservations exceed the monthly hard stop.');
  }
  return {
    requestsUsed,
    confirmedBillableCredits: bootstrap?.confirmedBillableCredits ?? null,
    estimatedHttpAttempts,
    unsettledReservedRequests,
    remainingConfiguredBudget: Math.max(0, hardStop - requestsUsed),
  };
}

export async function bootstrapMonthlyBudget(
  dataRoot: string,
  input: BudgetBootstrapInput,
  createdAt = new Date().toISOString(),
): Promise<{ record: RequestBudgetBootstrapRecord; alreadyInitialized: boolean }> {
  validateBootstrapInput(input, createdAt);
  const hardStop = Math.max(0, input.monthlyLimit - input.safetyBuffer);
  const estimatedUsage = input.estimatedHttpAttempts + input.unsettledReservedRequests;
  if (!Number.isSafeInteger(estimatedUsage)) {
    throw new RangeError('Reconciled HTTP usage exceeds safe integer bounds.');
  }
  const record: RequestBudgetBootstrapRecord = {
    recordType: 'request_budget_bootstrap',
    ...input,
    remainingConfiguredBudget: Math.max(0, hardStop - estimatedUsage),
    createdAt,
  };
  const filePath = partitionPath(dataRoot, 'request-budget', input.month);
  const existing = await readJsonl(filePath);
  if (existing.length > 0) {
    if (existing.some((entry) =>
      entry.recordType !== 'request_budget' && entry.recordType !== 'request_budget_bootstrap')) {
      throw new Error('Invalid request-budget ledger: partition contains non-budget records.');
    }
    const ledger = existing.filter(
      (entry): entry is RequestBudgetLedgerRecord =>
        entry.recordType === 'request_budget' || entry.recordType === 'request_budget_bootstrap',
    );
    const existingBootstraps = ledger.filter(
      (entry): entry is RequestBudgetBootstrapRecord => entry.recordType === 'request_budget_bootstrap',
    );
    if (existingBootstraps.length > 1) {
      throw new Error('Invalid request-budget ledger: duplicate monthly bootstrap.');
    }
    if (existingBootstraps.length === 1) {
      calculateBudgetBreakdown(ledger, input.month);
      if (!sameBootstrapValues(existingBootstraps[0]!, record)) {
        throw new Error('Conflicting monthly request-budget bootstrap already exists.');
      }
      return { record: existingBootstraps[0]!, alreadyInitialized: true };
    }
    throw new Error('Monthly request-budget ledger is already initialized without a bootstrap.');
  }

  const serialized = serializeJsonl([record]);
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  let handle;
  try {
    handle = await fs.open(filePath, 'wx', 0o600);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    const concurrentlyCreated = await readJsonl(filePath);
    if (concurrentlyCreated.length === 1
      && concurrentlyCreated[0]?.recordType === 'request_budget_bootstrap'
      && sameBootstrapValues(concurrentlyCreated[0], record)) {
      return { record: concurrentlyCreated[0], alreadyInitialized: true };
    }
    throw new Error('Monthly request-budget ledger was concurrently initialized with different or invalid data.');
  }
  try {
    await handle.writeFile(serialized, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
  return { record, alreadyInitialized: false };
}

function validateBootstrapInput(input: BudgetBootstrapInput, createdAt: string): void {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(input.month)
    || !isValidTimestamp(createdAt)
    || new Date(createdAt).toISOString().slice(0, 7) !== input.month) {
    throw new Error('Bootstrap month must match the UTC month of its valid creation timestamp.');
  }
  for (const [name, value] of [
    ['confirmed billable credits', input.confirmedBillableCredits],
    ['estimated HTTP attempts', input.estimatedHttpAttempts],
    ['unsettled reserved requests', input.unsettledReservedRequests],
    ['monthly limit', input.monthlyLimit],
    ['safety buffer', input.safetyBuffer],
  ] as const) {
    if (!Number.isSafeInteger(value) || value < (name === 'monthly limit' ? 1 : 0)) {
      throw new RangeError(`Bootstrap ${name} must be a ${name === 'monthly limit' ? 'positive' : 'non-negative'} safe integer.`);
    }
  }
  if (typeof input.reconciliationReference !== 'string'
    || input.reconciliationReference.trim() !== input.reconciliationReference
    || input.reconciliationReference.length === 0
    || input.reconciliationReference.length > 200
    || /[\r\n]/.test(input.reconciliationReference)) {
    throw new Error('Bootstrap reconciliation reference must contain 1 to 200 non-whitespace characters on one line.');
  }
}

function sameBootstrapValues(
  left: RequestBudgetBootstrapRecord,
  right: RequestBudgetBootstrapRecord,
): boolean {
  return left.month === right.month
    && left.confirmedBillableCredits === right.confirmedBillableCredits
    && left.estimatedHttpAttempts === right.estimatedHttpAttempts
    && left.unsettledReservedRequests === right.unsettledReservedRequests
    && left.monthlyLimit === right.monthlyLimit
    && left.safetyBuffer === right.safetyBuffer
    && left.remainingConfiguredBudget === right.remainingConfiguredBudget
    && left.reconciliationReference === right.reconciliationReference;
}

export async function verifyMonthlyReservation(
  dataRoot: string,
  month: string,
  reservationId: string,
  requiredRequests: number,
  configuration?: BudgetConfiguration,
): Promise<RequestBudgetRecord> {
  const rawRecords = await readJsonl(partitionPath(dataRoot, 'request-budget', month));
  if (rawRecords.length === 0 || rawRecords.some((record) =>
    record.recordType !== 'request_budget' && record.recordType !== 'request_budget_bootstrap')) {
    throw new Error('Invalid request-budget ledger: reservation partition is empty or contains non-budget records.');
  }
  const records = rawRecords.filter(
    (record): record is RequestBudgetLedgerRecord =>
      record.recordType === 'request_budget' || record.recordType === 'request_budget_bootstrap',
  );
  calculateBudgetBreakdown(records, month);
  const reservation = records.find((record): record is RequestBudgetRecord =>
    record.recordType === 'request_budget'
    && record.reservationId === reservationId
    && record.state === 'reserved');
  if (!reservation || reservation.reservedRequests < requiredRequests) {
    throw new Error('A valid monthly request-budget reservation is required before collection.');
  }
  if (configuration && (reservation.monthlyLimit !== configuration.monthlyLimit
    || reservation.safetyBuffer !== configuration.safetyBuffer)) {
    throw new Error('Monthly request-budget configuration changed after reservation.');
  }
  if (records.some((record) =>
    record.recordType === 'request_budget'
    && record.reservationId === reservationId
    && record.state === 'settled')) {
    throw new Error('The monthly request-budget reservation is already settled.');
  }
  return reservation;
}

export async function reserveMonthlyBudget(
  dataRoot: string,
  reservationId: string,
  month: string,
  plannedRequests: number,
  configuration: BudgetConfiguration,
  allowUninitialized: boolean,
  createdAt = new Date().toISOString(),
): Promise<{ status: 'reserved' | 'skipped_due_to_budget'; usage: BudgetUsage }> {
  const used = await readMonthlyRequestUsage(dataRoot, month, allowUninitialized);
  const usage = createBudgetUsage(configuration, used);
  const filePath = partitionPath(dataRoot, 'request-budget', month);
  const existing = await readJsonl(filePath);
  for (const record of existing) {
    if ((record.recordType === 'request_budget' || record.recordType === 'request_budget_bootstrap')
      && (record.monthlyLimit !== configuration.monthlyLimit
        || record.safetyBuffer !== configuration.safetyBuffer)) {
      throw new Error('Monthly request-budget configuration cannot change during a month.');
    }
  }
  if (!canMakeRequests(usage, plannedRequests)) {
    const marker: RequestBudgetRecord = {
      recordType: 'request_budget',
      month,
      reservationId,
      state: 'reserved',
      reservedRequests: 0,
      actualRequests: null,
      monthlyLimit: configuration.monthlyLimit,
      safetyBuffer: configuration.safetyBuffer,
      createdAt,
      settledAt: null,
    };
    const settledMarker: RequestBudgetRecord = {
      ...marker,
      state: 'settled',
      actualRequests: 0,
      settledAt: createdAt,
    };
    await stageAndPromoteJsonl(
      dataRoot,
      'request-budget',
      month,
      existing,
      [marker, settledMarker],
    );
    return { status: 'skipped_due_to_budget', usage };
  }

  const record: RequestBudgetRecord = {
    recordType: 'request_budget',
    month,
    reservationId,
    state: 'reserved',
    reservedRequests: plannedRequests,
    actualRequests: null,
    monthlyLimit: configuration.monthlyLimit,
    safetyBuffer: configuration.safetyBuffer,
    createdAt,
    settledAt: null,
  };
  await stageAndPromoteJsonl(
    dataRoot,
    'request-budget',
    month,
    existing,
    [record],
  );
  return { status: 'reserved', usage };
}

export async function settleMonthlyBudget(
  dataRoot: string,
  reservationId: string,
  month: string,
  actualRequests: number,
  settledAt = new Date().toISOString(),
): Promise<void> {
  const filePath = partitionPath(dataRoot, 'request-budget', month);
  const records = await readJsonl(filePath);
  const reservation = records.find((record): record is RequestBudgetRecord =>
    record.recordType === 'request_budget'
    && record.reservationId === reservationId
    && record.state === 'reserved');
  if (!reservation) throw new Error('Request-budget reservation was not found.');
  if (actualRequests > reservation.reservedRequests) {
    throw new Error('Actual provider attempts exceeded the request-budget reservation.');
  }
  if (records.some((record) => record.recordType === 'request_budget'
    && record.reservationId === reservationId
    && record.state === 'settled')) {
    throw new Error('Request-budget reservation is already settled.');
  }
  const settlement: RequestBudgetRecord = {
    ...reservation,
    state: 'settled',
    actualRequests,
    settledAt,
  };
  await stageAndPromoteJsonl(dataRoot, 'request-budget', month, records, [settlement]);
}

async function containsHistoricalRecords(dataRoot: string): Promise<boolean> {
  const directories = [
    'pools',
    'discovery-observations',
    'market-observations',
    'ohlcv-candles',
    'liquidity-observations',
    'collection-runs',
    'collection-gaps',
  ];
  for (const directory of directories) {
    try {
      const entries = await fs.readdir(path.join(dataRoot, directory));
      if (entries.some((name) => /^\d{4}-(0[1-9]|1[0-2])\.jsonl$/.test(name))) return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  return false;
}
