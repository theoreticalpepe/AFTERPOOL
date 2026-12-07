import type { CollectorOptions } from './collector.js';

export type CollectionMode = 'discovery' | 'snapshots' | 'ohlcv' | 'full' | 'discovery_snapshots';
export type CollectionStatus = 'success' | 'partial' | 'failed' | 'skipped_due_to_budget';

export function getCollectorOptionsForMode(
  mode: CollectionMode,
  poolAddresses: readonly string[],
  configuration: {
    poolRefreshCap: number;
    ohlcvMaxPools: number;
    discoveryMaxPages: number;
  },
): CollectorOptions {
  const includeDiscovery = mode === 'discovery' || mode === 'full' || mode === 'discovery_snapshots';
  return {
    includeDiscovery,
    includeSnapshots: mode === 'snapshots' || mode === 'full' || mode === 'discovery_snapshots',
    includeOhlcv: mode === 'ohlcv' || mode === 'full',
    poolAddresses: mode === 'discovery' ? [] : poolAddresses,
    refreshCap: configuration.poolRefreshCap,
    ohlcvCap: configuration.ohlcvMaxPools,
    discoveryMaxPages: configuration.discoveryMaxPages,
  };
}

export function estimateLogicalCalls(
  mode: CollectionMode,
  configuredPoolCount: number,
  poolRefreshCap: number,
  ohlcvMaxPools: number,
  discoveryMaxPages: number,
): number {
  const includeDiscovery = mode === 'discovery' || mode === 'full' || mode === 'discovery_snapshots';
  const includeSnapshots = mode === 'snapshots' || mode === 'full' || mode === 'discovery_snapshots';
  const includeOhlcv = mode === 'ohlcv' || mode === 'full';
  const snapshotTargets = mode === 'full' || mode === 'discovery_snapshots'
    ? poolRefreshCap
    : Math.min(configuredPoolCount, poolRefreshCap);
  const ohlcvTargets = mode === 'full'
    ? ohlcvMaxPools
    : Math.min(configuredPoolCount, ohlcvMaxPools);
  return (includeDiscovery ? discoveryMaxPages : 0)
    + (includeSnapshots ? snapshotTargets : 0)
    + (includeOhlcv ? ohlcvTargets : 0);
}

export function collectionExitCode(status: CollectionStatus): number {
  if (status === 'success') return 0;
  return status === 'skipped_due_to_budget' ? 2 : 1;
}
