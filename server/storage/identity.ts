import type { CompositePoolIdentity } from './types.js';

export function validateCompositeIdentity(identity: CompositePoolIdentity): void {
  if (identity.network !== 'solana') {
    throw new Error('Only the solana network is supported.');
  }
  if (typeof identity.poolAddress !== 'string' || identity.poolAddress.trim() === '') {
    throw new Error('Pool address is required.');
  }
  if (identity.poolAddress !== identity.poolAddress.trim()) {
    throw new Error('Pool address must not contain surrounding whitespace.');
  }
}

export function identityKey(identity: CompositePoolIdentity): string {
  validateCompositeIdentity(identity);
  return JSON.stringify([identity.network, identity.poolAddress]);
}
