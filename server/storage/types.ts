export type CompositePoolIdentity = {
  network: 'solana';
  poolAddress: string;
};

export type PoolRecord = {
  recordType: 'pool';
  network: 'solana';
  poolAddress: string;
  providerPoolId: string | null;
  providerPoolCreatedAt: string | null;
  requestedPoolAddress: string;
  providerReturnedAddress: string | null;
  firstSeenAt: string;
  firstSeenCollectionRunId: string;
  recordedAt: string;
};

export type DiscoveryObservationRecord = {
  recordType: 'discovery_observation';
  network: 'solana';
  poolAddress: string;
  collectionRunId: string;
  providerFeedPage: number;
  providerPoolCreatedAt: string | null;
  discoveredAt: string;
  collectedAt: string;
};

export type MarketSnapshotRecord = {
  recordType: 'market_snapshot';
  network: 'solana';
  poolAddress: string;
  collectionRunId: string;
  collectedAt: string;
  providerUpdatedAt: string | null;
  priceUsd: number | null;
  volumeM5Usd: number | null;
  volumeM15Usd: number | null;
  volumeM30Usd: number | null;
  volumeH1Usd: number | null;
  volumeH6Usd: number | null;
  volumeH24Usd: number | null;
  reserveUsd: number | null;
  buysM5: number | null;
  sellsM5: number | null;
  buysM15: number | null;
  sellsM15: number | null;
  buysH24: number | null;
  sellsH24: number | null;
  snapshotStatus: 'success';
  identicalToPreviousRun: boolean;
  payloadHash: string;
  poolName?: string | null;
  tokenName?: string | null;
  symbol?: string | null;
  tokenAddress?: string | null;
  quoteSymbol?: string | null;
  quoteTokenAddress?: string | null;
  dex?: string | null;
};

export type OhlcvCandleRevisionRecord = {
  recordType: 'ohlcv_candle_revision';
  network: 'solana';
  poolAddress: string;
  collectionRunId: string;
  timeframe: 'day';
  aggregate: number;
  currency: 'usd';
  providerTimestampSeconds: number;
  candleIntervalStart: string;
  candleIntervalEnd: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volumeUsd: number;
  collectedAt: string;
  revisionReason:
    | 'first_observation'
    | 'unchanged_observation'
    | 'provider_value_changed'
    | 'provider_volume_changed';
  previousRevisionHash: string | null;
};

export type LiquidityObservationRecord = {
  recordType: 'liquidity_observation';
  network: 'solana';
  poolAddress: string;
  collectionRunId: string;
  collectedAt: string;
  providerUpdatedAt: string | null;
  observationType: 'provider_current_snapshot';
  reserveUsd: number | null;
  baseTokenLiquidityUsd: number | null;
  quoteTokenLiquidityUsd: number | null;
  lockedLiquidityPercentage: number | null;
};

export type CollectionRunRecord = {
  recordType: 'collection_run';
  network: 'solana';
  runId: string;
  scheduledFor: string;
  startedAt: string;
  completedAt: string;
  status: 'success' | 'partial' | 'failed' | 'skipped_due_to_budget';
  apiRequestCount: number;
  discoveriesCount: number;
  snapshotsInserted: number;
  snapshotsSkippedDuplicatesInRun: number;
  ohlcvRevisionsInserted: number;
  ohlcvDuplicatesInRun: number;
  errors: Array<{ operation: 'discovery' | 'snapshot' | 'ohlcv'; poolAddress?: string; message: string }>;
};

export type CollectionGapRecord = {
  recordType: 'collection_gap';
  network: 'solana';
  poolAddress: string | null;
  gapType:
    | 'provider_request_failed'
    | 'confirmed_workflow_failure'
    | 'workflow_cancelled'
    | 'suspected_missing_schedule'
    | 'provider_data_unavailable'
    | 'interval_not_collected';
  gapStart: string;
  gapEnd: string;
  detectedAt: string;
  collectionRunId: string | null;
  evidenceStatus: 'provider_evidence' | 'workflow_evidence' | 'inferred' | 'unknown';
  reason: string;
};

export type RequestBudgetRecord = {
  recordType: 'request_budget';
  month: string;
  reservationId: string;
  state: 'reserved' | 'settled';
  reservedRequests: number;
  actualRequests: number | null;
  monthlyLimit: number;
  safetyBuffer: number;
  createdAt: string;
  settledAt: string | null;
};

export type RequestBudgetBootstrapRecord = {
  recordType: 'request_budget_bootstrap';
  month: string;
  confirmedBillableCredits: number;
  estimatedHttpAttempts: number;
  unsettledReservedRequests: number;
  monthlyLimit: number;
  safetyBuffer: number;
  remainingConfiguredBudget: number;
  reconciliationReference: string;
  createdAt: string;
};

export type RequestBudgetLedgerRecord = RequestBudgetRecord | RequestBudgetBootstrapRecord;

export type ManifestRecord = {
  recordType: 'manifest';
  manifestId: string;
  schemaVersion: 1;
  generatedAt: string;
  publicationCommitSha: string | null;
  partitionHashes: Record<string, string>;
  rowCounts: Record<string, number>;
};

export type JsonlRecord =
  | PoolRecord
  | DiscoveryObservationRecord
  | MarketSnapshotRecord
  | OhlcvCandleRevisionRecord
  | LiquidityObservationRecord
  | CollectionRunRecord
  | CollectionGapRecord
  | RequestBudgetRecord
  | RequestBudgetBootstrapRecord
  | ManifestRecord;
