/**
 * Ed25519 provenance keys: generation, persistence, rotation, public export.
 *
 * Follows the Remote ID key code (src/remoteid/f3411.ts): Node's built-in
 * Ed25519, private key stored as PKCS8 DER with mode 0600, public key as SPKI
 * DER, key id = first 16 bytes of SHA-256(raw public key) in hex. The files are
 * separate from the Remote ID identity key:
 *
 *   ${persistDir}/provenance-ed25519.key        private (PKCS8 DER, 0600)
 *   ${persistDir}/provenance-ed25519.pub        public  (SPKI DER)
 *   ${persistDir}/provenance-ed25519.retired/<kid>.pub   public keys of rotated-out keys
 *
 * persistDir defaults to GRIDSTAMP_PERSIST_DIR, else ~/.gridstamp.
 *
 * Nothing in this module logs, returns or exports private key material except
 * as the in-memory KeyObject held by the caller. All export helpers derive the
 * PUBLIC key first, so passing them a private key cannot leak it.
 */
import {
  createPrivateKey,
  createPublicKey,
  createHash,
  generateKeyPairSync,
  KeyObject,
} from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { keyIdFromPublicKey, rawPublicKeyBytes } from '../remoteid/f3411.js';

/** An Ed25519 signing key. Structurally compatible with RemoteIdKey. */
export interface ProvenanceKey {
  /** Private key (for signing). Never serialise this. */
  readonly privateKey: KeyObject;
  /** Public key (for verification). */
  readonly publicKey: KeyObject;
  /** Raw 32-byte public key, hex. */
  readonly publicKeyHex: string;
  /** Key id: first 16 bytes of SHA-256(raw public key), hex (32 chars). */
  readonly keyId: string;
}

/** Anything a verifier may hold that identifies an Ed25519 public key. */
export type PublicKeyInput =
  | KeyObject
  | string // PEM, or 64-char raw hex, or a JWK as JSON text
  | { kty: string; crv?: string; x?: string; [k: string]: unknown } // JWK
  | { publicKey: KeyObject }; // ProvenanceKey / RemoteIdKey

/** Ed25519 public key as a JWK (RFC 8037). Never contains `d`. */
export interface Ed25519PublicJwk {
  kty: 'OKP';
  crv: 'Ed25519';
  x: string;
  kid: string;
  alg: 'EdDSA';
  use: 'sig';
}

const KEY_FILE = 'provenance-ed25519.key';
const PUB_FILE = 'provenance-ed25519.pub';
const RETIRED_DIR = 'provenance-ed25519.retired';

function resolveDir(persistDir?: string): string {
  return persistDir
    ?? process.env.GRIDSTAMP_PERSIST_DIR
    ?? path.join(process.env.HOME ?? process.env.USERPROFILE ?? '/tmp', '.gridstamp');
}

function fromKeyObjects(privateKey: KeyObject, publicKey: KeyObject): ProvenanceKey {
  return {
    privateKey,
    publicKey,
    publicKeyHex: rawPublicKeyBytes(publicKey).toString('hex'),
    keyId: keyIdFromPublicKey(publicKey),
  };
}

/** Generate a fresh in-memory Ed25519 key (not persisted). */
export function generateProvenanceKey(): ProvenanceKey {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  return fromKeyObjects(privateKey, publicKey);
}

/**
 * Write `data` to `target` only if `target` does not exist, atomically: the
 * bytes go to a temp file first and are then hard-linked into place, so a
 * concurrent reader never sees a half-written key and two processes racing to
 * create a key cannot overwrite each other. Returns false if `target` existed.
 */
function writeExclusive(target: string, data: Buffer, mode: number): boolean {
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, data, { mode, flag: 'wx' });
  try {
    fs.linkSync(tmp, target);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'EEXIST') return false;
    // Filesystems without hard links: fall back to an exclusive create.
    try {
      fs.writeFileSync(target, data, { mode, flag: 'wx' });
      return true;
    } catch (err2) {
      if ((err2 as NodeJS.ErrnoException).code === 'EEXIST') return false;
      throw err2;
    }
  } finally {
    try { fs.unlinkSync(tmp); } catch { /* already gone */ }
  }
}

/**
 * Load the persisted provenance key, creating and persisting one on first use.
 * Safe against two processes starting at once: exactly one key wins and both
 * processes end up using it.
 */
export function loadOrCreateProvenanceKey(persistDir?: string): ProvenanceKey {
  const dir = resolveDir(persistDir);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const privPath = path.join(dir, KEY_FILE);
  const pubPath = path.join(dir, PUB_FILE);

  if (!fs.existsSync(privPath)) {
    const fresh = generateProvenanceKey();
    const der = fresh.privateKey.export({ format: 'der', type: 'pkcs8' }) as Buffer;
    writeExclusive(privPath, der, 0o600);
    // Whether we won or lost the race, fall through and load what is on disk.
  }

  const privateKey = createPrivateKey({ key: fs.readFileSync(privPath), format: 'der', type: 'pkcs8' });
  if (privateKey.asymmetricKeyType !== 'ed25519') {
    throw new Error(`${privPath} is not an Ed25519 key`);
  }
  // The public key is always derived from the private key, so a stale or
  // swapped .pub file can never make us advertise the wrong key.
  const publicKey = createPublicKey(privateKey);
  const spki = publicKey.export({ format: 'der', type: 'spki' }) as Buffer;
  let pubOnDisk: Buffer | undefined;
  try { pubOnDisk = fs.readFileSync(pubPath); } catch { /* missing */ }
  if (!pubOnDisk || !pubOnDisk.equals(spki)) {
    fs.writeFileSync(pubPath, spki);
  }
  return fromKeyObjects(privateKey, publicKey);
}

/**
 * Rotate the persisted provenance key.
 *
 * The current PUBLIC key is kept under `provenance-ed25519.retired/<kid>.pub`
 * so receipts it signed stay verifiable; the current PRIVATE key file is
 * deleted so it can no longer sign. A new key is then created. Single-writer:
 * do not rotate from two processes at once.
 */
export function rotateProvenanceKey(persistDir?: string): { key: ProvenanceKey; retiredKeyId?: string } {
  const dir = resolveDir(persistDir);
  const privPath = path.join(dir, KEY_FILE);
  const pubPath = path.join(dir, PUB_FILE);
  let retiredKeyId: string | undefined;

  if (fs.existsSync(privPath)) {
    const current = loadOrCreateProvenanceKey(dir);
    retiredKeyId = current.keyId;
    const retiredDir = path.join(dir, RETIRED_DIR);
    fs.mkdirSync(retiredDir, { recursive: true });
    fs.writeFileSync(
      path.join(retiredDir, `${current.keyId}.pub`),
      current.publicKey.export({ format: 'der', type: 'spki' }),
    );
    fs.unlinkSync(privPath);
    try { fs.unlinkSync(pubPath); } catch { /* missing */ }
  }

  return { key: loadOrCreateProvenanceKey(dir), retiredKeyId };
}

/** Public keys a verifier should accept for this persist dir: current + retired. */
export function loadProvenanceKeyring(persistDir?: string): Array<{ keyId: string; publicKey: KeyObject; status: 'current' | 'retired' }> {
  const dir = resolveDir(persistDir);
  const out: Array<{ keyId: string; publicKey: KeyObject; status: 'current' | 'retired' }> = [];
  const privPath = path.join(dir, KEY_FILE);
  if (fs.existsSync(privPath)) {
    const k = loadOrCreateProvenanceKey(dir);
    out.push({ keyId: k.keyId, publicKey: k.publicKey, status: 'current' });
  }
  const retiredDir = path.join(dir, RETIRED_DIR);
  if (fs.existsSync(retiredDir)) {
    for (const name of fs.readdirSync(retiredDir).sort()) {
      if (!name.endsWith('.pub')) continue;
      const publicKey = createPublicKey({ key: fs.readFileSync(path.join(retiredDir, name)), format: 'der', type: 'spki' });
      out.push({ keyId: keyIdFromPublicKey(publicKey), publicKey, status: 'retired' });
    }
  }
  return out;
}

// ============================================================
// PUBLIC KEY PARSING + EXPORT
// ============================================================

/**
 * Turn any supported public-key form into an Ed25519 public KeyObject.
 * If handed private material (private KeyObject, private PEM, JWK with `d`),
 * only the public half is kept.
 */
export function toPublicKeyObject(input: PublicKeyInput): KeyObject {
  let key: KeyObject;
  if (input instanceof KeyObject) {
    key = input.type === 'private' ? createPublicKey(input) : input;
  } else if (typeof input === 'string') {
    const s = input.trim();
    if (s.startsWith('-----BEGIN')) {
      key = createPublicKey(s);
    } else if (/^[0-9a-fA-F]{64}$/.test(s)) {
      key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: Buffer.from(s, 'hex').toString('base64url') }, format: 'jwk' });
    } else if (s.startsWith('{')) {
      return toPublicKeyObject(JSON.parse(s) as PublicKeyInput);
    } else {
      throw new Error('Unrecognised public key string: expected PEM, 64-char hex, or JWK JSON');
    }
  } else if (input && typeof input === 'object' && 'publicKey' in input && input.publicKey instanceof KeyObject) {
    key = input.publicKey;
  } else if (input && typeof input === 'object' && 'kty' in input) {
    const jwk = input as { kty: string; crv?: string; x?: string };
    key = createPublicKey({ key: { kty: jwk.kty, crv: jwk.crv, x: jwk.x } as any, format: 'jwk' });
  } else {
    throw new Error('Unsupported public key input');
  }
  if (key.asymmetricKeyType !== 'ed25519') {
    throw new Error(`Expected an Ed25519 key, got ${key.asymmetricKeyType ?? 'unknown'}`);
  }
  return key;
}

/** Key id for any supported public-key input. */
export function keyIdOf(input: PublicKeyInput): string {
  return keyIdFromPublicKey(toPublicKeyObject(input));
}

/** Full SHA-256 fingerprint of the raw public key (hex, 64 chars), for display / out-of-band comparison. */
export function publicKeyFingerprint(input: PublicKeyInput): string {
  return createHash('sha256').update(rawPublicKeyBytes(toPublicKeyObject(input))).digest('hex');
}

/** Export the public key as a JWK (RFC 8037). Never includes private material. */
export function exportPublicKeyJwk(input: PublicKeyInput): Ed25519PublicJwk {
  const pub = toPublicKeyObject(input);
  const raw = rawPublicKeyBytes(pub);
  return {
    kty: 'OKP',
    crv: 'Ed25519',
    x: raw.toString('base64url'),
    kid: keyIdFromPublicKey(pub),
    alg: 'EdDSA',
    use: 'sig',
  };
}

/** Export the public key as SPKI PEM ("-----BEGIN PUBLIC KEY-----"). */
export function exportPublicKeyPem(input: PublicKeyInput): string {
  return toPublicKeyObject(input).export({ format: 'pem', type: 'spki' }) as string;
}

/** Export a persist dir's current + retired public keys as a JWKS document. */
export function exportPublicKeyring(persistDir?: string): { keys: Array<Ed25519PublicJwk & { status: 'current' | 'retired' }> } {
  return {
    keys: loadProvenanceKeyring(persistDir).map(k => ({ ...exportPublicKeyJwk(k.publicKey), status: k.status })),
  };
}
