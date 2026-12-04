/**
 * Incremental SHA-256, for checking a downloaded update without holding the
 * whole 100 MB file in memory. Pure JS (@noble/hashes, audited), so the same
 * code runs on the phone and in the tests.
 */

import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';

export interface IncrementalHash {
  update(chunk: Uint8Array): void;
  /** Lower-case hex. Call once. */
  hex(): string;
}

export function createSha256(): IncrementalHash {
  const hash = sha256.create();
  return {
    update: (chunk) => {
      hash.update(chunk);
    },
    hex: () => bytesToHex(hash.digest()),
  };
}

