/**
 * COSE Merkle Tree Proofs-style batch receipts for signed Remote ID logs.
 *
 * Reference: draft-ietf-cose-merkle-tree-proofs-18. We implement the
 * core tree mechanics the draft standardises — leaf hashing, bottom-up
 * pairwise SHA-256, odd-node duplication, and Merkle inclusion proofs —
 * without the COSE Sign1 envelope. The envelope can be added in a later
 * revision once the draft stabilises; consumers today get a root that's
 * byte-identical to the draft's tree construction for the same leaves.
 *
 * Leaf hash: SHA-256(signature_bytes || keyId_ascii || uint64BE timestampMs).
 * This binds each leaf to the signer, timestamp, and full ed25519
 * signature so leaf equality is independent of the decoded message
 * representation.
 */

import { createHash } from 'node:crypto';
import type { SignedRemoteIdLog } from './types.js';

/** Hex-encoded SHA-256 digest. */
export type HexDigest = string;

/** Output of buildMerkleRoot — root + inclusion-proof generator. */
export interface MerkleBatch {
  /** Hex SHA-256 root. */
  root: HexDigest;
  /** Number of leaves in the tree. */
  leafCount: number;
  /** Leaves in canonical hex form — same order as the input. */
  leaves: readonly HexDigest[];
  /**
   * Build an inclusion proof for the leaf at `index`. Returns the
   * sibling hashes walking up to the root.
   */
  inclusion_proof: (index: number) => InclusionProof;
}

/** Per-leaf inclusion proof. */
export interface InclusionProof {
  /** 0-based index of the leaf in the original input order. */
  index: number;
  /** Total leaf count (needed for verification path reconstruction). */
  leafCount: number;
  /**
   * Sibling hashes from the leaf's level up to (but not including) the
   * root. Each entry is paired with its side: 'L' means the sibling sits
   * to the left of the current node; 'R' means to the right.
   */
  siblings: readonly { hash: HexDigest; side: 'L' | 'R' }[];
  /** Convenience copy of the root. */
  root: HexDigest;
}

// ============================================================
// HASHING
// ============================================================

/** SHA-256 of the given buffers concatenated, hex-encoded. */
function sha256Hex(...parts: (Buffer | Uint8Array)[]): HexDigest {
  const h = createHash('sha256');
  for (const p of parts) h.update(p);
  return h.digest('hex');
}

/** Compute the canonical leaf hash for a signed Remote ID log. */
export function leafHash(log: SignedRemoteIdLog): HexDigest {
  const sig = Buffer.from(log.signature, 'hex');
  const kid = Buffer.from(log.keyId, 'ascii');
  const ts = Buffer.alloc(8);
  ts.writeBigUInt64BE(BigInt(log.timestampMs), 0);
  return sha256Hex(sig, kid, ts);
}

/** Combine two child hashes into their parent hash. */
function parentHash(left: HexDigest, right: HexDigest): HexDigest {
  return sha256Hex(Buffer.from(left, 'hex'), Buffer.from(right, 'hex'));
}

// ============================================================
// TREE CONSTRUCTION
// ============================================================

/**
 * Build a bottom-up Merkle tree of SHA-256 leaves. Odd nodes at any
 * level are duplicated (RFC 6962 / draft-ietf-cose-merkle-tree-proofs
 * convention) so the root is always well-defined.
 *
 * Returns a MerkleBatch with an inclusion-proof generator. The root is
 * deterministic for the same input order.
 */
export function buildMerkleRoot(logs: readonly SignedRemoteIdLog[]): MerkleBatch {
  if (logs.length === 0) {
    throw new Error('buildMerkleRoot requires at least one signed log');
  }
  const leaves = logs.map(leafHash);
  return buildMerkleRootFromLeaves(leaves);
}

/**
 * Lower-level primitive: build a tree from pre-computed leaf hashes.
 * Useful when you want to batch heterogeneous artefacts together.
 */
export function buildMerkleRootFromLeaves(
  leaves: readonly HexDigest[],
): MerkleBatch {
  if (leaves.length === 0) {
    throw new Error('buildMerkleRootFromLeaves requires at least one leaf');
  }

  // Build every level so we can answer inclusion queries without recomputing.
  const levels: HexDigest[][] = [leaves.slice()];
  while (levels[levels.length - 1]!.length > 1) {
    const prev = levels[levels.length - 1]!;
    const next: HexDigest[] = [];
    for (let i = 0; i < prev.length; i += 2) {
      const left = prev[i]!;
      const right = i + 1 < prev.length ? prev[i + 1]! : left; // duplicate odd
      next.push(parentHash(left, right));
    }
    levels.push(next);
  }

  const root = levels[levels.length - 1]![0]!;
  const leafCount = leaves.length;

  return {
    root,
    leafCount,
    leaves: leaves.slice(),
    inclusion_proof(index: number): InclusionProof {
      if (index < 0 || index >= leafCount) {
        throw new Error(`Leaf index ${index} out of range [0, ${leafCount})`);
      }
      const siblings: { hash: HexDigest; side: 'L' | 'R' }[] = [];
      let idx = index;
      for (let level = 0; level < levels.length - 1; level++) {
        const nodes = levels[level]!;
        const isRightChild = idx % 2 === 1;
        let siblingIdx: number;
        let side: 'L' | 'R';
        if (isRightChild) {
          siblingIdx = idx - 1;
          side = 'L';
        } else {
          // left child — sibling is to the right, or the node itself when odd
          siblingIdx = idx + 1 < nodes.length ? idx + 1 : idx;
          side = 'R';
        }
        siblings.push({ hash: nodes[siblingIdx]!, side });
        idx = Math.floor(idx / 2);
      }
      return { index, leafCount, siblings, root };
    },
  };
}

/**
 * Verify an inclusion proof for a given leaf hash against an expected
 * root. Returns true iff walking the siblings reproduces the root.
 */
export function verifyInclusionProof(
  leaf: HexDigest,
  proof: InclusionProof,
  expectedRoot: HexDigest,
): boolean {
  if (proof.index < 0 || proof.index >= proof.leafCount) return false;
  let cur = leaf;
  for (const step of proof.siblings) {
    if (step.side === 'L') {
      cur = parentHash(step.hash, cur);
    } else {
      cur = parentHash(cur, step.hash);
    }
  }
  return cur === expectedRoot && cur === proof.root;
}
