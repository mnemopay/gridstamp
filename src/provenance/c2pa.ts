/**
 * C2PA Content Credentials for exported evidence frames (JPEG / PNG).
 *
 * Uses the official CAI library `@contentauth/c2pa-node` (Adobe / Content
 * Authenticity Initiative, Rust c2pa-rs via Neon). It is an OPTIONAL peer
 * dependency: it ships a ~50 MB native binary, needs Node >= 22, and is loaded
 * lazily here on first use. Nothing else in GridStamp imports it; if it is not
 * installed or its native binary cannot load, every other feature works and the
 * functions in this file throw C2paUnavailableError with the reason.
 *
 *   npm install @contentauth/c2pa-node
 *
 * Certificates: C2PA signs with an X.509 certificate chain, not a bare key.
 * For development use a test chain (see scripts/gen-c2pa-test-cert.sh); readers
 * will then report the manifest as cryptographically valid but the signer as
 * `signingCredential.untrusted`. For production evidence, use a signing
 * certificate issued by a CA on the C2PA trust list (https://c2pa.org/).
 *
 * What the manifest asserts (label `com.gridstamp.evidence`): robot id, capture
 * time, claimed pose, GridStamp spatial-proof hash, frame id, sequence number and
 * the SHA-256 of the raw RGB buffer, plus a standard `c2pa.actions` entry
 * (`c2pa.created`, digitalSourceType = digitalCapture). C2PA proves who signed
 * the file and that it has not changed since; it does not prove the claims in
 * the assertion are true.
 */
import type { CameraFrame, Pose } from '../types/index.js';
import { digestBytes, posePayload, type PosePayload } from './frames.js';

export const C2PA_PACKAGE = '@contentauth/c2pa-node';
export const GRIDSTAMP_ASSERTION_LABEL = 'com.gridstamp.evidence';
const DIGITAL_CAPTURE = 'http://cv.iptc.org/newscodes/digitalsourcetype/digitalCapture';

export class C2paUnavailableError extends Error {
  constructor(reason: string) {
    super(
      `C2PA is unavailable: ${reason}. Install the optional dependency with ` +
      `\`npm install ${C2PA_PACKAGE}\` (Node >= 22; prebuilt binaries for Linux x64/arm64, ` +
      'macOS, Windows). GridStamp works without it.',
    );
    this.name = 'C2paUnavailableError';
  }
}

export type C2paImageMime = 'image/jpeg' | 'image/png';

export interface GridStampC2paAssertion {
  robotId: string;
  /** ISO 8601 capture time. */
  captureTime: string;
  claimedPose: PosePayload | null;
  /** hashProof() of the GridStamp spatial proof this frame backs, if any. */
  proofHash: string | null;
  frameId: string | null;
  sequenceNumber: number | null;
  /** SHA-256 of the raw RGB buffer (ties the image to the Ed25519-signed frame receipt). */
  frameRgbSha256: string | null;
  /** Key id of the GridStamp Ed25519 key that signed the frame/proof, if any. */
  gridstampKeyId: string | null;
}

export interface C2paSigningConfig {
  /** PEM certificate chain, end-entity first. */
  certificateChainPem: string | Buffer;
  /** PEM private key matching the end-entity certificate. Kept in memory only. */
  privateKeyPem: string | Buffer;
  /** Signature algorithm matching the key. Default 'ed25519'. */
  alg?: 'ed25519' | 'es256' | 'es384' | 'es512' | 'ps256' | 'ps384' | 'ps512';
  /** Optional RFC 3161 timestamp authority URL (network call at signing time). */
  tsaUrl?: string;
  /** Embed a thumbnail in the manifest (default false: keeps evidence files small). */
  thumbnail?: boolean;
}

let cached: Promise<any> | undefined;

/**
 * Load the C2PA library and force its native binary to load. Resolves to the
 * module, or rejects with C2paUnavailableError (e.g. not installed, unsupported
 * platform, or blocked by OS code-integrity policy).
 */
export function loadC2pa(): Promise<any> {
  if (!cached) {
    cached = (async () => {
      let mod: any;
      try {
        const specifier = C2PA_PACKAGE; // variable specifier: not resolved at compile time
        mod = await import(specifier);
      } catch (e) {
        throw new C2paUnavailableError(`cannot import ${C2PA_PACKAGE} (${(e as Error).message.split('\n')[0]})`);
      }
      try {
        // The native binary is loaded on first use; Builder.newAsync triggers it.
        await mod.Builder.newAsync();
      } catch (e) {
        throw new C2paUnavailableError(`native module failed to load (${(e as Error).message.split('\n')[0]})`);
      }
      return mod;
    })();
    cached.catch(() => { /* surfaced to callers */ });
  }
  return cached;
}

/** Report whether C2PA can be used on this machine, without throwing. */
export async function c2paStatus(): Promise<{ available: boolean; reason?: string }> {
  try {
    await loadC2pa();
    return { available: true };
  } catch (e) {
    return { available: false, reason: (e as Error).message };
  }
}

/** Encode a raw RGB camera frame as PNG or JPEG (uses sharp, already a dependency). */
export async function encodeFrameImage(frame: CameraFrame, mimeType: C2paImageMime = 'image/png'): Promise<Buffer> {
  const sharp = (await import('sharp')).default;
  const channels = frame.rgb.length / (frame.width * frame.height);
  if (channels !== 3 && channels !== 4) {
    throw new Error(`Frame RGB buffer has ${channels} channels per pixel; expected 3 or 4`);
  }
  const img = sharp(Buffer.from(frame.rgb.buffer, frame.rgb.byteOffset, frame.rgb.byteLength), {
    raw: { width: frame.width, height: frame.height, channels: channels as 3 | 4 },
  });
  return mimeType === 'image/png' ? img.png().toBuffer() : img.jpeg({ quality: 95 }).toBuffer();
}

/** Build the GridStamp assertion for a frame. */
export function frameAssertion(
  frame: CameraFrame,
  opts: { robotId: string; claimedPose?: Pose; proofHash?: string },
): GridStampC2paAssertion {
  const pose = opts.claimedPose ?? frame.pose;
  return {
    robotId: opts.robotId,
    captureTime: new Date(frame.timestamp).toISOString(),
    claimedPose: pose ? posePayload(pose) : null,
    proofHash: opts.proofHash ?? null,
    frameId: frame.id,
    sequenceNumber: frame.sequenceNumber,
    frameRgbSha256: digestBytes(frame.rgb),
    gridstampKeyId: frame.signature?.kid ?? null,
  };
}

/** Embed a signed C2PA manifest carrying `assertion` into a JPEG/PNG. Returns the new file bytes. */
export async function attachC2paManifest(
  image: Buffer,
  mimeType: C2paImageMime,
  assertion: GridStampC2paAssertion,
  signing: C2paSigningConfig,
): Promise<Buffer> {
  const c2pa = await loadC2pa();
  const signer = c2pa.LocalSigner.newSigner(
    Buffer.from(signing.certificateChainPem),
    Buffer.from(signing.privateKeyPem),
    signing.alg ?? 'ed25519',
    signing.tsaUrl,
  );
  const context = new c2pa.Context({
    builder: { generateC2paArchive: true, thumbnail: { enabled: signing.thumbnail ?? false } },
  });
  const builder = await c2pa.Builder.withJsonAsync({
    claim_generator_info: [{ name: 'gridstamp' }],
    title: `gridstamp-frame-${assertion.frameId ?? 'unknown'}.${mimeType === 'image/png' ? 'png' : 'jpg'}`,
    format: mimeType,
    assertions: [
      {
        label: 'c2pa.actions',
        data: {
          actions: [{
            action: 'c2pa.created',
            when: assertion.captureTime,
            digitalSourceType: DIGITAL_CAPTURE,
            softwareAgent: { name: 'gridstamp' },
          }],
        },
      },
      { label: GRIDSTAMP_ASSERTION_LABEL, data: assertion },
    ],
  }, context);
  const output: { buffer: Buffer | null } = { buffer: null };
  builder.sign(signer, { buffer: image, mimeType }, output);
  if (!output.buffer) throw new Error('C2PA signing produced no output');
  return Buffer.from(output.buffer);
}

export interface C2paReadResult {
  /** 'Trusted' (chain to a supplied/trusted anchor), 'Valid' (crypto OK, signer not trusted), or 'Invalid'. */
  validationState: string;
  /** Validation status codes reported by c2pa-rs (failures and untrusted-signer notices). */
  validationStatus: Array<{ code: string; explanation?: string }>;
  /** The GridStamp assertion from the active manifest, if present. */
  gridstamp: GridStampC2paAssertion | null;
  signatureInfo: Record<string, unknown> | null;
  /** Full manifest store JSON as returned by the library. */
  manifestStore: unknown;
}

/**
 * Read and validate the C2PA manifest in a JPEG/PNG. Returns null if the file
 * has no manifest. Pass `trustAnchorsPem` (your CA / C2PA trust list PEM) to
 * get a 'Trusted' state for certificates chaining to it.
 */
export async function readC2paManifest(
  image: Buffer,
  mimeType: C2paImageMime,
  opts: { trustAnchorsPem?: string } = {},
): Promise<C2paReadResult | null> {
  const c2pa = await loadC2pa();
  const context = opts.trustAnchorsPem
    ? new c2pa.Context({ trust: { userAnchors: opts.trustAnchorsPem } })
    : undefined;
  let reader: any;
  try {
    reader = await c2pa.Reader.fromAsset({ buffer: image, mimeType }, context);
  } catch (e) {
    if (/no.*(manifest|jumbf|claim)|not found/i.test((e as Error).message)) return null;
    throw e;
  }
  if (!reader) return null;
  const store = reader.json();
  const active = reader.getActive();
  const assertion = active?.assertions?.find((a: any) => a.label === GRIDSTAMP_ASSERTION_LABEL);
  return {
    validationState: String(store.validation_state ?? 'Unknown'),
    validationStatus: (store.validation_status ?? []).map((s: any) => ({ code: s.code, explanation: s.explanation })),
    gridstamp: (assertion?.data as GridStampC2paAssertion | undefined) ?? null,
    signatureInfo: active?.signature_info ?? null,
    manifestStore: store,
  };
}

/** Encode a frame as JPEG/PNG and embed a C2PA manifest describing it. */
export async function exportFrameWithC2pa(
  frame: CameraFrame,
  opts: {
    robotId: string;
    signing: C2paSigningConfig;
    mimeType?: C2paImageMime;
    claimedPose?: Pose;
    proofHash?: string;
  },
): Promise<{ image: Buffer; mimeType: C2paImageMime; assertion: GridStampC2paAssertion }> {
  await loadC2pa(); // fail fast before encoding
  const mimeType = opts.mimeType ?? 'image/png';
  const encoded = await encodeFrameImage(frame, mimeType);
  const assertion = frameAssertion(frame, opts);
  const image = await attachC2paManifest(encoded, mimeType, assertion, opts.signing);
  return { image, mimeType, assertion };
}
