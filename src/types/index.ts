/**
 * gridstamp — Type definitions
 * Embodied spatial memory + payment verification for autonomous robots
 */
import type { ProvenanceKey } from '../provenance/keys.js';

// ============================================================
// GEOMETRY & SPATIAL PRIMITIVES
// ============================================================

/** 3D position in world coordinates (meters) */
export interface Vec3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/** Quaternion rotation (unit quaternion, ||q|| = 1) */
export interface Quaternion {
  readonly w: number;
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/** 6-DOF pose: position + orientation */
export interface Pose {
  readonly position: Vec3;
  readonly orientation: Quaternion;
  readonly timestamp: number; // Unix ms
}

/** 4x4 transformation matrix (row-major) */
export type Mat4 = readonly [
  number, number, number, number,
  number, number, number, number,
  number, number, number, number,
  number, number, number, number,
];

/** Axis-aligned bounding box */
export interface AABB {
  readonly min: Vec3;
  readonly max: Vec3;
}

// ============================================================
// CAMERA & PERCEPTION
// ============================================================

/** Camera intrinsic parameters */
export interface CameraIntrinsics {
  readonly fx: number; // focal length x (pixels)
  readonly fy: number; // focal length y (pixels)
  readonly cx: number; // principal point x
  readonly cy: number; // principal point y
  readonly width: number;
  readonly height: number;
  readonly distortion?: readonly number[]; // radial + tangential coefficients
}

/** Stereo camera baseline */
export interface StereoConfig {
  readonly baseline: number; // meters between cameras
  readonly intrinsics: CameraIntrinsics;
  readonly minDepth: number; // meters
  readonly maxDepth: number; // meters
}

/**
 * Ed25519 public-key signature attached to a GridStamp evidence object
 * (frame, spatial proof, chain head, MCP stamp). Anyone holding only the
 * signer's PUBLIC key can verify it; nobody without the private key can
 * produce one. See src/provenance/.
 */
export interface ProvenanceSignature {
  /** Signature algorithm. Only Ed25519 (RFC 8032) is produced. */
  readonly alg: 'Ed25519';
  /** Key id: first 16 bytes of SHA-256(raw 32-byte public key), hex. */
  readonly kid: string;
  /** 64-byte Ed25519 signature, hex. */
  readonly sig: string;
}

/** Raw camera frame with metadata */
export interface CameraFrame {
  readonly id: string;
  readonly timestamp: number;
  readonly rgb: Uint8Array; // RGB pixel data
  readonly width: number;
  readonly height: number;
  readonly depth?: Float32Array; // depth map in meters
  readonly pose?: Pose; // camera pose at capture time
  readonly hmac?: string; // HMAC-SHA256 signature (shared-secret, internal integrity only)
  readonly sequenceNumber: number; // monotonic counter for replay detection
  /** Ed25519 signature over the frame's canonical payload (pixel/depth digests, pose, time, sequence). Verifiable with the public key only. */
  readonly signature?: ProvenanceSignature;
}

/** Depth map with confidence */
export interface DepthMap {
  readonly data: Float32Array;
  readonly width: number;
  readonly height: number;
  readonly minDepth: number;
  readonly maxDepth: number;
  readonly confidence?: Float32Array; // per-pixel confidence [0,1]
}

/** Camera hardware abstraction */
export enum CameraType {
  OAK_D_PRO = 'oak-d-pro',
  OAK_D_LONG_RANGE = 'oak-d-lr',
  OAK_4_D_PRO = 'oak-4-d-pro',
  REALSENSE_D455 = 'realsense-d455',
  ZED_2I = 'zed-2i',
  SIMULATED = 'simulated',
}

export interface CameraConfig {
  readonly type: CameraType;
  readonly role: 'foveal' | 'peripheral';
  readonly stereo: StereoConfig;
  readonly fps: number;
  readonly autoExposure: boolean;
}

// ============================================================
// 3D GAUSSIAN SPLATTING
// ============================================================

/**
 * Single 3D Gaussian splat (59 parameters)
 * Position (3) + Covariance/Scale (3) + Rotation (4) + Opacity (1)
 * + SH coefficients (48 for degree 3)
 */
export interface GaussianSplat {
  readonly position: Vec3;
  readonly scale: Vec3; // log-scale
  readonly rotation: Quaternion;
  readonly opacity: number; // sigmoid-activated, [0,1]
  readonly shCoeffs: Float32Array; // spherical harmonics (48 floats for degree 3)
}

/** Gaussian splat scene (collection of splats) */
export interface SplatScene {
  readonly id: string;
  readonly splats: GaussianSplat[];
  readonly count: number;
  readonly boundingBox: AABB;
  readonly createdAt: number;
  readonly merkleRoot?: string; // SHA-256 Merkle root of splat data
}

/** Rendered view from a splat scene */
export interface RenderedView {
  readonly rgb: Uint8Array;
  readonly depth: Float32Array;
  readonly width: number;
  readonly height: number;
  readonly pose: Pose;
  readonly renderTimeMs: number;
}

// ============================================================
// SPATIAL MEMORY (3-TIER)
// ============================================================

export enum MemoryTier {
  SHORT = 'short',   // 1M splats, 30Hz live, ~30s window
  MID = 'mid',       // 100K splats, episodic, minutes-hours
  LONG = 'long',     // 10K/room, Merkle-signed, persistent
}

/** Short-term memory entry (live perception) */
export interface ShortTermEntry {
  readonly frame: CameraFrame;
  readonly splats: GaussianSplat[];
  readonly timestamp: number;
  readonly expiresAt: number; // auto-evict after TTL
}

/** Mid-term episodic memory */
export interface EpisodicMemory {
  readonly id: string;
  readonly scene: SplatScene;
  readonly location: Vec3;
  readonly timestamp: number;
  readonly tags: readonly string[]; // semantic labels
  readonly confidence: number; // [0,1] how reliable
}

/** Long-term persistent memory (Merkle-signed) */
export interface LongTermMemory {
  readonly id: string;
  readonly roomId: string;
  readonly scene: SplatScene;
  readonly merkleRoot: string;
  readonly merkleProof: readonly string[];
  readonly signature: string; // HMAC-SHA256
  readonly createdAt: number;
  readonly lastVerified: number;
  readonly splatCount: number;
}

/** Memory consolidation event (short → mid → long) */
export interface ConsolidationEvent {
  readonly from: MemoryTier;
  readonly to: MemoryTier;
  readonly entryCount: number;
  readonly compressionRatio: number;
  readonly timestamp: number;
}

// ============================================================
// PLACE CELLS & GRID CELLS (Bio-inspired navigation)
// ============================================================

/** Place cell — fires at specific location (O'Keefe, 1971) */
export interface PlaceCell {
  readonly id: string;
  readonly center: Vec3; // preferred location
  readonly radius: number; // firing field radius (meters)
  readonly peakRate: number; // max firing rate (Hz)
  activation(position: Vec3): number; // Gaussian falloff [0,1]
}

/** Grid cell — hexagonal tiling (Moser & Moser, 2005) */
export interface GridCell {
  readonly id: string;
  readonly spacing: number; // grid period (meters)
  readonly orientation: number; // grid orientation (radians)
  readonly phase: Vec3; // phase offset
  activation(position: Vec3): number; // periodic activation [0,1]
}

/** Spatial code — combined place + grid cell population vector */
export interface SpatialCode {
  readonly placeCellActivations: ReadonlyMap<string, number>;
  readonly gridCellActivations: ReadonlyMap<string, number>;
  readonly estimatedPosition: Vec3;
  readonly confidence: number;
  readonly timestamp: number;
}

// ============================================================
// NAVIGATION
// ============================================================

export enum PathAlgorithm {
  A_STAR = 'a-star',
  RRT_STAR = 'rrt-star',
}

export enum ReferenceFrame {
  EGOCENTRIC = 'ego',    // robot-centered
  ALLOCENTRIC = 'allo',  // world-centered
}

/** Navigation waypoint */
export interface Waypoint {
  readonly position: Vec3;
  readonly orientation?: Quaternion;
  readonly speed?: number; // m/s
  readonly tolerance: number; // meters
}

/** Planned path */
export interface Path {
  readonly id: string;
  readonly waypoints: readonly Waypoint[];
  readonly algorithm: PathAlgorithm;
  readonly totalDistance: number; // meters
  readonly estimatedTime: number; // seconds
  readonly cost: number; // path cost metric
  readonly collisionFree: boolean;
  readonly createdAt: number;
}

// ============================================================
// SPATIAL VERIFICATION & PAYMENT
// ============================================================

/**
 * Which perceptual metric filled `SpatialMetrics.lpips`.
 * - 'onnx-*': real LPIPS (Zhang et al. 2018) run through onnxruntime-node
 * - 'approx': hand-written edge/texture/histogram heuristic (NOT learned LPIPS)
 * - 'none': not measured (e.g. no reference map)
 */
export type LpipsMethod =
  | 'onnx-alexnet'
  | 'onnx-squeezenet'
  | 'onnx-vgg'
  | 'onnx-unknown'
  | 'approx'
  | 'none';

/**
 * What the captured frame was compared against.
 * - 'reference_map': an expected view rendered from a stored Gaussian-splat map at the claimed pose
 * - 'no_reference_map': no map covers the claimed pose; nothing was compared and the proof FAILS
 * - 'caller_supplied': the caller passed its own expected render to generateSpatialProof
 */
export type SpatialVerificationMode = 'reference_map' | 'no_reference_map' | 'caller_supplied';

/** Spatial similarity metrics */
export interface SpatialMetrics {
  readonly ssim: number;     // Structural Similarity [0,1]
  readonly lpips: number;    // Perceptual distance [0,1] (lower = more similar); see lpipsMethod
  readonly depthMAE: number; // Depth Mean Absolute Error (meters); NaN = not measured
  readonly composite: number; // Weighted composite score [0,1]
  /** Which metric produced `lpips`. Absent on proofs made by 1.4.4 and earlier (always the approximation). */
  readonly lpipsMethod?: LpipsMethod;
}

/** Verification thresholds */
export interface VerificationThresholds {
  readonly minSSIM: number;        // default 0.75
  readonly maxLPIPS: number;       // default 0.25
  readonly maxDepthMAE: number;    // default 0.5 meters
  readonly minComposite: number;   // default 0.75
  /** When true (default), thresholds scale with place cell confidence.
   *  Floor factor is 0.85 so thresholds never drop below 85% of nominal. */
  readonly adaptiveScaling?: boolean;
}

/** Spatial proof — cryptographic proof that robot is at claimed location */
export interface SpatialProof {
  readonly id: string;
  readonly robotId: string;
  readonly claimedPose: Pose;
  readonly actualFrame: CameraFrame;
  readonly expectedRender: RenderedView;
  readonly metrics: SpatialMetrics;
  readonly passed: boolean;
  readonly memoryMerkleRoot: string; // ties to long-term memory
  readonly merkleProof: readonly string[];
  readonly timestamp: number;
  readonly signature: string; // HMAC-SHA256 of proof payload (legacy / shared-secret)
  readonly nonce: string; // replay prevention
  readonly hardwareAttestation?: string; // device identity
  readonly prevProofHash?: string; // SHA-256 hash of previous proof in chain
  /**
   * What the frame was verified against. Absent on proofs made by 1.4.4 and earlier.
   * Not part of the HMAC payload (`passed` and `composite` are), but covered by
   * the Ed25519 `provenance` signature.
   */
  readonly verification?: SpatialVerificationMode;
  /** Id of the splat map the expected view was rendered from (verification === 'reference_map'). */
  readonly referenceMapId?: string;
  /** Human-readable explanation when the proof could not be verified. */
  readonly verificationNote?: string;
  /** Ed25519 signature over the full canonical proof payload (see src/provenance/spatial-proof.ts). Verifiable by third parties with the public key only. */
  readonly provenance?: ProvenanceSignature;
}

/** Result of proof chain verification */
export interface ProofChainVerification {
  readonly valid: boolean;
  readonly chainLength: number;
  readonly chainIntegrity: number; // [0,1] — ratio of valid links
  readonly brokenLinks: readonly number[]; // indices of broken links
  readonly reason?: string;
}

/** Payment settlement tied to spatial proof */
export interface SpatialSettlement {
  readonly id: string;
  readonly proof: SpatialProof;
  readonly amount: number;
  readonly currency: string;
  readonly status: SettlementStatus;
  readonly payerRobotId: string;
  readonly payeeId: string;
  readonly initiatedAt: number;
  readonly settledAt?: number;
  readonly failureReason?: string;
}

export enum SettlementStatus {
  PENDING = 'pending',
  VERIFIED = 'verified',
  SETTLED = 'settled',
  FAILED = 'failed',
  DISPUTED = 'disputed',
}

// ============================================================
// ANTI-SPOOFING
// ============================================================

export enum ThreatType {
  REPLAY_ATTACK = 'replay',
  ADVERSARIAL_PATCH = 'adversarial-patch',
  DEPTH_INJECTION = 'depth-injection',
  MEMORY_POISONING = 'memory-poisoning',
  CAMERA_TAMPERING = 'camera-tampering',
  MAN_IN_THE_MIDDLE = 'mitm',
  LOCATION_SPOOF = 'location-spoof',
}

export enum ThreatSeverity {
  LOW = 'low',
  MEDIUM = 'medium',
  HIGH = 'high',
  CRITICAL = 'critical',
}

/** Detected threat */
export interface ThreatDetection {
  readonly type: ThreatType;
  readonly severity: ThreatSeverity;
  readonly confidence: number; // [0,1]
  readonly details: string;
  readonly frameId?: string;
  readonly timestamp: number;
  readonly mitigationApplied: boolean;
}

/** Frame integrity check result */
export interface FrameIntegrity {
  readonly frameId: string;
  readonly hmacValid: boolean;
  readonly sequenceValid: boolean; // no gaps in sequence numbers
  readonly timingValid: boolean; // within expected jitter bounds
  readonly threats: readonly ThreatDetection[];
}

// ============================================================
// AGENT API (top-level)
// ============================================================

export interface GridStampConfig {
  readonly robotId: string;
  readonly cameras: readonly CameraConfig[];
  readonly hmacSecret: string; // MUST be provided, no defaults
  /**
   * Evidence signing. Default mode 'ed25519': frames and spatial proofs are
   * signed with an Ed25519 key (third-party verifiable with the public key).
   * If no key is given, one is loaded/created at
   * `${persistDir ?? GRIDSTAMP_PERSIST_DIR ?? ~/.gridstamp}/provenance-ed25519.key`.
   * Mode 'hmac' is the legacy behaviour (shared-secret HMAC only).
   * HMAC signatures are produced in both modes.
   */
  readonly signing?: {
    readonly mode?: 'ed25519' | 'hmac';
    readonly key?: ProvenanceKey;
    readonly persistDir?: string;
  };
  readonly verificationThresholds?: Partial<VerificationThresholds>;
  /**
   * Stored Gaussian-splat map(s) that verifySpatial() renders the expected view
   * from, at the claimed pose. Either one SplatScene or a provider such as
   * `ReferenceMapStore`. Without a map covering the claimed pose, verifySpatial()
   * returns a FAILING proof marked `verification: 'no_reference_map'`.
   * Rendering uses `cameras[0].stereo.intrinsics`.
   */
  readonly referenceMap?: SplatScene | {
    findScene(pose: Pose): SplatScene | undefined | Promise<SplatScene | undefined>;
  };
  /** Expected-view verification tuning. */
  readonly verificationOptions?: {
    /** Render/compare width in pixels (default 160; height keeps the frame aspect). */
    readonly renderWidth?: number;
    /**
     * Real LPIPS via onnxruntime-node (optional peer dependency). `false` uses the
     * labelled approximation. Model path falls back to GRIDSTAMP_LPIPS_ONNX.
     */
    readonly lpips?: false | {
      readonly modelPath?: string;
      readonly net?: 'alex' | 'squeeze' | 'vgg';
      readonly useOnnx?: boolean;
    };
  };
  /** Optional payment rail for real settlement (Stripe, Paystack, Lightning).
   *  When provided, settle() moves real money after spatial proof verification.
   *  Without it, settle() records the settlement locally but doesn't move funds. */
  readonly paymentRail?: {
    readonly name: string;
    createHold(amount: number, reason: string, agentId: string, opts?: Record<string, unknown>): Promise<{ externalId: string; status: string }>;
    capturePayment(externalId: string, amount: number): Promise<{ externalId: string; status: string }>;
    reversePayment(externalId: string, amount: number): Promise<{ externalId: string; status: string }>;
  };
  readonly memoryConfig?: {
    readonly shortTermTTL?: number; // ms, default 30000
    readonly midTermMaxEntries?: number; // default 1000
    readonly longTermStoragePath?: string;
  };
  readonly navigationConfig?: {
    readonly defaultAlgorithm?: PathAlgorithm;
    readonly maxPlanningTime?: number; // ms
    readonly safetyMargin?: number; // meters
  };
  /** MnemoPay SDK instance for elephant memory (persistent behavioral history).
   *  When provided, consolidation events, tier changes, verifications,
   *  and settlements are persisted via MnemoPay's 3-layer elephant model. */
  readonly elephantMemory?: {
    remember(content: string, metadata?: Record<string, unknown>): unknown;
    recall(query: string, options?: Record<string, unknown>): Promise<Array<{ content: string; score: number; id: string }>>;
    rlFeedback(ids: string[], reward: number, alpha?: number): Promise<void>;
    /** Preferred: MnemoPay's Agent Credit Score (300-850, FICO-style behavioral
     *  scoring; not affiliated with Fair Isaac Corporation). */
    getAgentCreditScore?(): { score: number; tier: string };
    /** @deprecated Use getAgentCreditScore(). Will be removed in v2.0.0. */
    getAgentFICO?(): { score: number; tier: string };
  };
}

/** Main agent interface */
export interface GridStampAgent {
  /** Capture and process current camera view */
  see(): Promise<CameraFrame>;

  /** Store current spatial context to memory */
  remember(tags?: string[]): Promise<EpisodicMemory>;

  /** Plan and execute navigation to target */
  navigate(target: Vec3, options?: { algorithm?: PathAlgorithm }): Promise<Path>;

  /** Verify robot is at claimed location via spatial proof */
  verifySpatial(claimedPose?: Pose): Promise<SpatialProof>;

  /** Settle payment with spatial proof requirement */
  settle(params: {
    amount: number;
    currency: string;
    payeeId: string;
    spatialProof: boolean;
  }): Promise<SpatialSettlement>;

  /** Get current spatial code (place + grid cell activations) */
  getSpatialCode(): SpatialCode;

  /** Ed25519 public key that signs this agent's frames and proofs; undefined in legacy 'hmac' mode. */
  getSigningPublicKey?(): { keyId: string; jwk: Record<string, string>; pem: string } | undefined;

  /** Get memory statistics */
  getMemoryStats(): {
    shortTerm: { count: number; oldestMs: number };
    midTerm: { count: number; totalSplats: number };
    longTerm: { count: number; rooms: number };
  };

  /** Shutdown and persist state */
  shutdown(): Promise<void>;
}
