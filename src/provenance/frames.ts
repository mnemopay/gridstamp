/**
 * Ed25519-signed camera frames.
 *
 * The signed payload carries SHA-256 digests of the RGB and depth buffers (not
 * the pixels themselves), plus id, capture time, sequence number, size and pose.
 * A receipt is therefore small enough to hand to a third party, and whoever
 * also holds the raw frame can check the pixels against the signed digest.
 */
import { createHash } from 'node:crypto';
import type { CameraFrame, Pose, ProvenanceSignature } from '../types/index.js';
import { jsonNumber } from './canonical.js';
import type { ProvenanceKey, PublicKeyInput } from './keys.js';
import {
  signPayload,
  verifyPayload,
  RECEIPT_FORMAT,
  type ReceiptVerification,
  type SignedReceipt,
} from './signature.js';

/** SHA-256 hex of a typed array's exact bytes (Float32Array: platform byte order, little-endian on all supported targets). */
export function digestBytes(data: ArrayBufferView): string {
  return createHash('sha256')
    .update(Buffer.from(data.buffer, data.byteOffset, data.byteLength))
    .digest('hex');
}

export interface PosePayload {
  position: { x: number | string; y: number | string; z: number | string };
  orientation: { w: number | string; x: number | string; y: number | string; z: number | string };
  timestamp: number | string;
}

/** Plain-JSON form of a pose for signing (explicit fields only). */
export function posePayload(pose: Pose): PosePayload {
  return {
    position: { x: jsonNumber(pose.position.x), y: jsonNumber(pose.position.y), z: jsonNumber(pose.position.z) },
    orientation: {
      w: jsonNumber(pose.orientation.w),
      x: jsonNumber(pose.orientation.x),
      y: jsonNumber(pose.orientation.y),
      z: jsonNumber(pose.orientation.z),
    },
    timestamp: jsonNumber(pose.timestamp),
  };
}

export interface FramePayload {
  v: 1;
  id: string;
  timestamp: number | string;
  sequenceNumber: number | string;
  width: number;
  height: number;
  rgbSha256: string;
  depthSha256: string | null;
  pose: PosePayload | null;
}

/** Canonical payload that a frame's Ed25519 signature covers. */
export function framePayload(frame: CameraFrame): FramePayload {
  return {
    v: 1,
    id: frame.id,
    timestamp: jsonNumber(frame.timestamp),
    sequenceNumber: jsonNumber(frame.sequenceNumber),
    width: frame.width,
    height: frame.height,
    rgbSha256: digestBytes(frame.rgb),
    depthSha256: frame.depth ? digestBytes(frame.depth) : null,
    pose: frame.pose ? posePayload(frame.pose) : null,
  };
}

/** Sign a frame. Returns the signature; attach it as `frame.signature`. */
export function signFrameEd25519(frame: CameraFrame, key: ProvenanceKey): ProvenanceSignature {
  return signPayload('frame', framePayload(frame), key);
}

/** Return a copy of `frame` with an Ed25519 signature attached. */
export function withFrameSignature(frame: CameraFrame, key: ProvenanceKey): CameraFrame {
  return { ...frame, signature: signFrameEd25519(frame, key) };
}

/**
 * Verify a frame's Ed25519 signature against the frame's actual pixels,
 * depth, pose and metadata, using only the public key.
 */
export function verifyFrameSignature(
  frame: CameraFrame,
  publicKey: PublicKeyInput | readonly PublicKeyInput[],
): ReceiptVerification {
  return verifyPayload('frame', framePayload(frame), frame.signature, publicKey);
}

/** Portable receipt for a signed frame (digests only, no pixels). */
export function toFrameReceipt(frame: CameraFrame): SignedReceipt<FramePayload> {
  if (!frame.signature) throw new Error('Frame has no Ed25519 signature');
  return { format: RECEIPT_FORMAT, type: 'frame', payload: framePayload(frame), signature: frame.signature };
}
