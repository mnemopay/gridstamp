/**
 * Signed proof-chain heads and public-key chain verification.
 *
 * Links: each proof's prevProofHash is inside its Ed25519-signed payload, so a
 * signed proof commits to its predecessor. Heads: signProofChainHead signs
 * { robotId, length, genesisHash, tipHash, merkleRoot over all proof hashes },
 * so truncating or extending a chain after the head was issued is detectable.
 * hashProof() is unchanged, so chains built before this release still link.
 */
import type { SpatialProof, ProofChainVerification } from '../types/index.js';
import { hashProof, verifyProofChain } from '../verification/proof-chain.js';
import { buildMerkleRootFromLeaves } from '../remoteid/merkle-cose.js';
import type { ProvenanceKey, PublicKeyInput } from './keys.js';
import { createReceipt, verifyReceipt, type SignedReceipt } from './signature.js';
import { verifySpatialProofSignature } from './spatial-proof.js';

export interface ChainHeadPayload {
  v: 1;
  robotId: string;
  length: number;
  genesisHash: string;
  tipHash: string;
  /** Merkle root (same construction as Remote ID batches) over hashProof() of every proof, in order. */
  merkleRoot: string;
  signedAt: number;
}

function headFields(proofs: readonly SpatialProof[]): Omit<ChainHeadPayload, 'v' | 'signedAt'> {
  if (proofs.length === 0) throw new Error('Cannot sign the head of an empty chain');
  const hashes = proofs.map(hashProof);
  return {
    robotId: proofs[0]!.robotId,
    length: proofs.length,
    genesisHash: hashes[0]!,
    tipHash: hashes[hashes.length - 1]!,
    merkleRoot: buildMerkleRootFromLeaves(hashes).root,
  };
}

/** Sign the current head of a chain. */
export function signProofChainHead(
  proofs: readonly SpatialProof[],
  key: ProvenanceKey,
  now: number = Date.now(),
): SignedReceipt<ChainHeadPayload> {
  return createReceipt('chain-head', { v: 1, ...headFields(proofs), signedAt: now }, key);
}

export interface SignedChainVerification {
  readonly valid: boolean;
  readonly reason?: string;
  /** Hash-link / ordering / robotId result (same as verifyProofChain). */
  readonly structure: ProofChainVerification;
  /** Indices of proofs with a missing or invalid Ed25519 signature. */
  readonly badSignatures: readonly number[];
  /** Present when a head was supplied. */
  readonly headValid?: boolean;
}

/**
 * Verify a chain with only the robot's public key (or keyring): every link
 * must hash-chain correctly AND every proof must carry a valid Ed25519
 * signature; if a signed head is supplied it must verify and match the chain
 * exactly (length, genesis, tip, Merkle root, robotId).
 */
export function verifySignedProofChain(
  proofs: readonly SpatialProof[],
  publicKey: PublicKeyInput | readonly PublicKeyInput[],
  head?: SignedReceipt<ChainHeadPayload>,
): SignedChainVerification {
  const structure = verifyProofChain(proofs);
  const badSignatures: number[] = [];
  proofs.forEach((p, i) => {
    if (!verifySpatialProofSignature(p, publicKey).valid) badSignatures.push(i);
  });

  let headValid: boolean | undefined;
  let headReason: string | undefined;
  if (head) {
    const sig = verifyReceipt(head, publicKey);
    if (!sig.valid || head.type !== 'chain-head') {
      headValid = false;
      headReason = `Chain head signature invalid: ${sig.reason ?? 'wrong receipt type'}`;
    } else if (proofs.length === 0) {
      headValid = false;
      headReason = 'Chain head supplied for an empty chain';
    } else {
      const expected = headFields(proofs);
      const p = head.payload;
      headValid = p.robotId === expected.robotId && p.length === expected.length
        && p.genesisHash === expected.genesisHash && p.tipHash === expected.tipHash
        && p.merkleRoot === expected.merkleRoot;
      if (!headValid) headReason = 'Chain does not match the signed head (truncated, extended or altered)';
    }
  }

  const reasons: string[] = [];
  if (!structure.valid) reasons.push(structure.reason ?? 'broken links');
  if (badSignatures.length) reasons.push(`missing/invalid Ed25519 signature at indices [${badSignatures.join(', ')}]`);
  if (headReason) reasons.push(headReason);

  return {
    valid: reasons.length === 0,
    reason: reasons.length ? reasons.join('; ') : undefined,
    structure,
    badSignatures,
    headValid,
  };
}
