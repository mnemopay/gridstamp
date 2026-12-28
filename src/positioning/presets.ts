/**
 * Option presets for Positioning + log conversion.
 *
 * SLICE1: the first-slice defaults, tuned only on a white-noise simulator.
 * TUNED:  calibrated on real receiver logs (docs/GPS-DESIGN.md section 5.1,
 *         docs/GPS-DATA.md). Placeholder until the calibration below is filled in.
 */
import type { PositioningOptions } from './positioning.js';
import type { EpochToFixOptions } from './gnss-logs.js';

export interface PositioningPreset {
  readonly positioning: PositioningOptions;
  readonly fix: EpochToFixOptions;
}

export const SLICE1_POSITIONING: PositioningPreset = {
  positioning: { gnssCorrelatedFactor: 0, holdOnConflict: false, driftGate: 23.026 },
  fix: {},
};

/**
 * Tuned on UrbanNav Medium-Urban-1 (u-blox F9P with GST, Pixel 4 with HDOP
 * only), 5 odometry seeds; validated on held-out UrbanNav Tunnel-1 and the
 * Google MTV F9K drive. See docs/GPS-DESIGN.md 5.1 for the sweep.
 */
export const TUNED_POSITIONING: PositioningPreset = {
  positioning: {
    gnssCorrelatedFactor: 0.7,
    driftWindow: 20,
    driftGate: 13.816, // chi-square 2 dof, 99.9%
    holdOnConflict: true,
  },
  fix: { minAccuracy: 0.5, uere: 4, uereRtk: 0.5 },
};
