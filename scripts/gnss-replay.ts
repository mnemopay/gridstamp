/**
 * Replay real GNSS logs through Positioning and print measured results.
 *
 *   npx tsx scripts/gnss-replay.ts --log <file> [--truth <file> --truth-format urbannav|nmea]
 *       [--odo <sigma m/s>] [--spoof jump:<east>,<north>@<startS> | drift:<rateMps>@<startS>]
 *       [--scale <accuracyScale>] [--preset slice1|tuned] [--json]
 *   npx tsx scripts/gnss-replay.ts --bench <gnss-data dir> [--preset slice1|tuned]
 *
 * Logs are read as bytes and parsed; nothing in them is executed. Data lives
 * OUTSIDE the repo (see docs/GPS-DATA.md for sources, licences and checksums).
 */
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { parseGnssLog, parseNmea } from '../src/positioning/gnss-logs.js';
import {
  replay,
  parseUrbanNavTruth,
  truthFromEpochs,
  type ReplayOptions,
  type ReplayReport,
  type SpoofInjection,
  type TruthSample,
} from '../src/positioning/replay.js';
import { TUNED_POSITIONING, SLICE1_POSITIONING } from '../src/positioning/presets.js';

const args = process.argv.slice(2);
const opt = (k: string) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
const has = (k: string) => args.includes(k);

/** `logStart`: first fix time of the log under test, used to date a GGA-only reference. */
function loadTruth(file: string, format: string, logStart?: number): TruthSample[] {
  const buf = readFileSync(file);
  if (format === 'urbannav') return parseUrbanNavTruth(buf.toString('latin1'));
  const startDate = logStart !== undefined ? Math.floor(logStart / 86_400_000) * 86_400_000 : undefined;
  return truthFromEpochs(parseNmea(buf.toString('latin1'), { startDate }).epochs);
}

function parseSpoof(s: string | undefined): SpoofInjection | undefined {
  if (!s) return undefined;
  const [kind, rest] = s.split(':');
  const [val, at] = (rest ?? '').split('@');
  const startMs = Number(at) * 1000;
  if (kind === 'jump') {
    const [e, n] = val!.split(',').map(Number);
    return { kind: 'jump', startMs, offset: { x: e!, y: n!, z: 0 } };
  }
  return { kind: 'drift', startMs, rateMps: Number(val), direction: { x: 0.6, y: 0.8 } };
}

const f1 = (x: number | null | undefined, d = 2) => (x === null || x === undefined || !Number.isFinite(x) ? '-' : x.toFixed(d));

function summary(r: ReplayReport): string {
  const parts = [
    `fixes ${r.fixesUsed} (${r.durationS.toFixed(0)} s, truth ${r.truthMatched})`,
    `raw rms/p95 ${f1(r.raw?.rms)}/${f1(r.raw?.p95)} m`,
    `fused rms/p95 ${f1(r.fused?.rms)}/${f1(r.fused?.p95)} m`,
    `cov95 ${f1((r.coverage95 ?? NaN) * 100, 1)}%`,
    `rawCov95 ${f1((r.rawCoverage95 ?? NaN) * 100, 1)}%`,
    `scale* ${f1(r.suggestedAccuracyScale)}`,
    `excl ${r.excluded}`,
    `alarms ${r.falseAlarms.transitions} (justified ${r.falseAlarms.justified}, ${f1(r.falseAlarms.suspectFraction * 100, 1)}% suspect)`,
  ];
  if (r.detection) {
    parts.push(r.detection.detected
      ? `DETECT ${f1(r.detection.latencyS, 0)} s @ ${f1(r.detection.offsetAtDetectionM, 1)} m [${r.detection.firstFlags.filter(f => /spoof|drift|outlier|reacq|receiver/.test(f)).join(',')}] flagged ${f1(r.detection.suspectFractionAfter * 100, 0)}% end ${r.detection.endStatus} maxErr ${f1(r.detection.maxFusedErrAfterM, 1)} m`
      : `MISSED maxErr ${f1(r.detection.maxFusedErrAfterM, 1)} m`);
  }
  return parts.join(' | ');
}

interface Dataset { name: string; log: string; truth?: string; truthFormat?: string; scale?: number }

function datasets(dir: string): Dataset[] {
  const un = (sub: string, gt: string, file: string): Dataset => ({
    name: `${sub}/${file.replace(/^.*?(ublox|google|huawei|samsung|xiaomi)/, '$1').replace(/\.nmea$/, '')}`,
    log: path.join(dir, sub, 'nmea', file),
    truth: path.join(dir, sub, gt),
    truthFormat: 'urbannav',
  });
  return [
    un('urbannav-medium-urban-1', 'UrbanNav_TST_GT_raw.txt', 'UrbanNav-HK-Medium-Urban-1.ublox.f9p.nmea'),
    un('urbannav-medium-urban-1', 'UrbanNav_TST_GT_raw.txt', 'UrbanNav-HK-Medium-Urban-1.ublox.m8t.GC.nmea'),
    un('urbannav-medium-urban-1', 'UrbanNav_TST_GT_raw.txt', 'UrbanNav-HK-Medium-Urban-1.google.pixel4.nmea'),
    un('urbannav-tunnel-1', 'UrbanNav_tunnel_GT_raw.txt', '20210518.tunnel.cht.ublox.f9p.nmea'),
    un('urbannav-tunnel-1', 'UrbanNav_tunnel_GT_raw.txt', '20210518.tunnel.cht.google.pixel4.nmea'),
    {
      name: 'google-mtv/ublox-F9K',
      log: path.join(dir, 'google-gps-measurement-tools', 'MTV.Local1.ublox-F9K.20200206-181434.nmea'),
      truth: path.join(dir, 'google-gps-measurement-tools', 'MTV.Local1.SPAN.20200206-181434.gga'),
      truthFormat: 'nmea',
    },
  ].filter(d => existsSync(d.log));
}

function run(d: Dataset, base: ReplayOptions): ReplayReport {
  const { epochs } = parseGnssLog(readFileSync(d.log));
  const truth = d.truth ? loadTruth(d.truth, d.truthFormat ?? 'nmea', epochs[0]?.timestamp) : undefined;
  return replay(epochs, { ...base, truth, fix: { ...base.fix, accuracyScale: base.fix?.accuracyScale ?? d.scale } });
}

const preset = opt('--preset') === 'slice1' ? SLICE1_POSITIONING : TUNED_POSITIONING;
const presetName = opt('--preset') === 'slice1' ? 'slice1' : 'tuned';

if (opt('--bench')) {
  const dir = opt('--bench')!;
  const odo = { sigma: 0.1, rateHz: 10, seed: 1 };
  const scenarios: [string, Partial<ReplayOptions>][] = [
    ['clean, GNSS only', {}],
    ['clean, + odometry', { odometry: odo }],
    ['jump 25 m @60s, + odo', { odometry: odo, spoof: { kind: 'jump', startMs: 60_000, offset: { x: 15, y: 20, z: 0 } } }],
    ['jump 150 m @60s, + odo', { odometry: odo, spoof: { kind: 'jump', startMs: 60_000, offset: { x: 90, y: 120, z: 0 } } }],
    ['drift 0.2 m/s @60s, + odo', { odometry: odo, spoof: { kind: 'drift', startMs: 60_000, rateMps: 0.2, direction: { x: 0.6, y: 0.8 } } }],
    ['drift 0.5 m/s @60s, + odo', { odometry: odo, spoof: { kind: 'drift', startMs: 60_000, rateMps: 0.5, direction: { x: 0.6, y: 0.8 } } }],
    ['drift 1.0 m/s @60s, + odo', { odometry: odo, spoof: { kind: 'drift', startMs: 60_000, rateMps: 1.0, direction: { x: 0.6, y: 0.8 } } }],
    ['drift 0.5 m/s @60s, GNSS only', { spoof: { kind: 'drift', startMs: 60_000, rateMps: 0.5, direction: { x: 0.6, y: 0.8 } } }],
  ];
  const all: Record<string, Record<string, ReplayReport>> = {};
  for (const d of datasets(dir)) {
    console.log(`\n=== ${d.name}  [preset ${presetName}]`);
    all[d.name] = {};
    for (const [label, sc] of scenarios) {
      const r = run(d, { positioning: preset.positioning, fix: preset.fix, ...sc });
      all[d.name]![label] = { ...r, timeline: r.timeline.slice(0, 50) };
      console.log(`  ${label.padEnd(30)} ${summary(r)}`);
    }
  }
  if (has('--json')) console.log(JSON.stringify(all));
} else {
  const log = opt('--log');
  if (!log) { console.error('usage: --log <file> | --bench <dir>'); process.exit(2); }
  const d: Dataset = { name: path.basename(log), log, truth: opt('--truth'), truthFormat: opt('--truth-format') ?? 'urbannav', scale: opt('--scale') ? Number(opt('--scale')) : undefined };
  const odoSigma = opt('--odo');
  const r = run(d, {
    positioning: preset.positioning,
    fix: preset.fix,
    odometry: odoSigma ? { sigma: Number(odoSigma), rateHz: 10 } : undefined,
    spoof: parseSpoof(opt('--spoof')),
  });
  console.log(`${d.name} [preset ${presetName}]: ${summary(r)}`);
  if (has('--json')) console.log(JSON.stringify(r, null, 2));
  else for (const t of r.timeline.slice(0, 40)) console.log(`  ${new Date(t.t).toISOString()} ${t.status} ${t.flags.join(',')}`);
}
