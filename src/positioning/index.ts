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
  type LocationProof,
  type CreateLocationProofOptions,
  type LocationChainVerification,
} from './location-proof.js';
