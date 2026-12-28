/**
 * gridstamp/positioning: a GPS layer for robots and AI agents.
 *
 *   where am I:      Positioning (GNSS + odometry + anchors, Kalman, integrity flags)
 *   frames:          WGS84 <-> ECEF <-> ENU, SiteFrame for per-site/indoor maps
 *   prove it:        createLocationProof / verifyLocationProof / verifyLocationChain
 *
 * Route planning and geofences live in gridstamp/navigation (geo-nav).
 * Design and limits: docs/GPS-DESIGN.md.
 */
export {
  WGS84_A,
  WGS84_B,
  WGS84_F,
  WGS84_E2,
  assertGeodetic,
  geodeticToEcef,
  ecefToGeodetic,
  geodeticToEnu,
  enuToGeodetic,
  haversineMeters,
  LocalFrame,
  SiteFrame,
  type Geodetic,
} from './geodesy.js';
export {
  ConstantVelocityKalman,
  CHI2_999,
  type KalmanSnapshot,
  type MeasurementSigma,
  type InnovationResult,
} from './kalman.js';
export {
  Positioning,
  type GnssFix,
  type ReceiverIntegrity,
  type OdometryReading,
  type AnchorFix,
  type IntegrityStatus,
  type IntegrityFlag,
  type MeasurementAssessment,
  type PositionEstimate,
  type PositioningOptions,
} from './positioning.js';
export {
  createLocationProof,
  verifyLocationProof,
  verifyLocationChain,
  hashLocationProof,
  type LocationFixPayload,
  type LocationVisualSummary,
  type LocationProof,
  type CreateLocationProofOptions,
  type LocationChainVerification,
} from './location-proof.js';
export {
  proveLocationWithVisual,
  verifyLocationVisualLink,
  mapPoseFromEnu,
  hashSpatialProof,
  type VisualVerdict,
  type VisualBackstopOptions,
  type VisualBackstopResult,
  type VisualLinkVerification,
} from './visual-backstop.js';
export {
  parseNmea,
  parseNmeaSentence,
  parseUbx,
  splitUbx,
  parseGnssLoggerFixes,
  parseGnssLog,
  detectLogFormat,
  epochToFix,
  decodeNavPvt,
  decodeNavStatus,
  decodeMonHw,
  decodeMonRf,
  nmeaChecksum,
  ubxChecksum,
  type ReceiverEpoch,
  type ParseResult,
  type ParseStats,
  type AccuracySource,
  type EpochToFixOptions,
  type NmeaParseOptions,
} from './gnss-logs.js';
export {
  replay,
  TruthTrack,
  parseUrbanNavTruth,
  truthFromEpochs,
  type TruthSample,
  type SpoofInjection,
  type ReplayOptions,
  type ReplayReport,
  type ErrorStats,
} from './replay.js';
export { SLICE1_POSITIONING, TUNED_POSITIONING, type PositioningPreset } from './presets.js';
