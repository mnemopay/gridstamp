# GNSS datasets used to calibrate the GPS layer

The replay harness (`src/positioning/replay.ts`, `scripts/gnss-replay.ts`) runs
real receiver logs through `Positioning` and measures them against ground truth.
The data lives **outside the repository** (one folder per dataset, for example
`C:\Users\bizsu\gnss-data\<dataset>\`). It is treated as untrusted input: it is
only parsed, never executed, and Python helpers that touched it ran with `-I`.
Only small excerpts are committed, as test fixtures; see
[`tests/fixtures/gnss/README.md`](../tests/fixtures/gnss/README.md).

All files were downloaded on 2026-12-28 from the original publisher. Nothing
required an account or registration.

## Used

### UrbanNav (PolyU IPNL): Hong Kong Medium-Urban-1 and Tunnel-1

- Source: <https://github.com/IPNL-POLYU/UrbanNavDataset>. The data is hosted on
  Dropbox links published in that repository's README.
- Licence: **MIT** ("Copyright (c) 2026 UrbanNav contributors"). The README states
  that the MIT licence covers the dataset files, including GNSS RINEX/NMEA and
  ground truth, for research and commercial use.
- Contents: NMEA from several receivers (u-blox ZED-F9P, u-blox M8T, Pixel 4,
  Xiaomi Mi 8, Samsung Note 8 and Huawei P40 Pro) plus RINEX. Ground truth is a
  NovAtel SPAN-CPT GNSS/INS solution post-processed in Inertial Explorer, at 1 Hz.
  Its `UTCTime` column is real UTC: GPS week 2158, TOW 95593, minus 18 leap
  seconds is 02:32:55 UTC, which matches the first RMC.
- Caveat from the dataset README: one F9P (the splitter feed) malfunctions for
  part of Medium-Urban-1. That file was not used.

| File | URL | Bytes | SHA-256 |
|---|---|---|---|
| `medium-urban-1.zip` | `https://www.dropbox.com/sh/2haoy68xekg95zl/AAAkcN4FwhFxkPY1lXsxbJrxa?dl=1` | 22,526,745 | `b265d9983533b2c038ba2ec46c90a4c078bef5119fef128e6b843af3a1bc5fe2` |
| `UrbanNav_TST_GT_raw.txt` | `https://www.dropbox.com/s/twsvwftucoytfpc/UrbanNav_TST_GT_raw.txt?dl=1` | 140,442 | `9d48bb497878aafbd17290789560394c72ecafec20c9e0eaff448418695d92bf` |
| `tunnel-1.zip` | `https://www.dropbox.com/sh/9new5uwl7f9d2c9/AAAdisSwBOOi40Vf3r5PGtSCa?dl=1` | 9,739,642 | `6d61e46a0c8931a01ae6f9dbe9ba3a952caca3f72fffe2e52d73b330b7991026` |
| `UrbanNav_tunnel_GT_raw.txt` | `https://www.dropbox.com/s/fqsviiei3r5tu6r/UrbanNav_tunnel_GT_raw.txt?dl=1` | 71,732 | `e16fde14f18763df167f9b6e13f4ff206612240eb6d865a32490d98a3e0990fe` |
| `LICENSE` | `https://raw.githubusercontent.com/IPNL-POLYU/UrbanNavDataset/master/LICENSE` | 1,078 | `0fb32ba74223c6015c22fc46cbc10640c2f7bf549040fad6ad43f3bae9c963c7` |

Only the `*.nmea` members were extracted from the zips. The extraction checked
member paths for traversal and size.

### Google GPS Measurement Tools: MTV drive (u-blox F9K + NovAtel SPAN reference)

- Source: <https://github.com/google/gps-measurement-tools>, `NmeaUtils/example/`.
- Licence: **Apache-2.0**.
- Contents: about 29 minutes of u-blox F9K NMEA (RTK float, GGA quality 5; no GST,
  so accuracy comes from HDOP) and a NovAtel SPAN GGA reference from the same run.
  The reference's own accuracy is not stated, because its GGA quality field reads
  1, so the errors below are measured against it, not against certified truth.
- Quirk: the reference file's RMC lines carry wrong NMEA checksums (its GGA
  checksums are valid). Strict checking drops those RMC lines, so the harness
  dates the GGA-only reference from the F9K log.

| File | URL | Bytes | SHA-256 |
|---|---|---|---|
| `MTV.Local1.ublox-F9K.20200206-181434.nmea` | `https://raw.githubusercontent.com/google/gps-measurement-tools/master/NmeaUtils/example/MTV.Local1.ublox-F9K.20200206-181434.nmea` | 2,785,656 | `b549ec6c8f0e3a980c8356d89e4e7ebb2f50ef20dceb06df7c54efba48481ef0` |
| `MTV.Local1.SPAN.20200206-181434.gga` | `https://raw.githubusercontent.com/google/gps-measurement-tools/master/NmeaUtils/example/MTV.Local1.SPAN.20200206-181434.gga` | 255,577 | `b6a180abbf3a9bdd992bfd3890620fd2a78c1e2b262ee1eed7e37d04d4e15e2f` |
| `pseudoranges_log_2016_06_30_21_26_07.txt` (GnssLogger v1.4, Fix rows) | `https://raw.githubusercontent.com/google/gps-measurement-tools/master/opensource/demoFiles/pseudoranges_log_2016_06_30_21_26_07.txt` | 297,697 | `358154f16208b70855b9969613bdd12bb26cb26699c3b88b0642247cded8e0b8` |
| `LICENSE.txt` | `https://raw.githubusercontent.com/google/gps-measurement-tools/master/LICENSE.txt` | 11,358 | `cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30` |

### gpsd regression logs (UBX + NMEA, no ground truth)

- Source: <https://gitlab.com/gpsd/gpsd>, `test/daemon/`. Licence: **BSD-2-Clause**.
- Used to test the parsers: NAV-PVT, MON-RF (including gpsd's "compact" 20-byte
  MON-RF blocks) and mixed UBX/NMEA streams with `#` comment headers.

| File | URL | Bytes | SHA-256 |
|---|---|---|---|
| `ublox-zed-f9t-ubx_nmea_l5.log` | `https://gitlab.com/gpsd/gpsd/-/raw/master/test/daemon/ublox-zed-f9t-ubx_nmea_l5.log` | 31,754 | `0531482cc9eacc2e8fa7db0a90cd8d46b317fc3e22becfc116f2793ca808bbdc` |
| `ublox-zed-f9r.log` | `https://gitlab.com/gpsd/gpsd/-/raw/master/test/daemon/ublox-zed-f9r.log` | 158,083 | `fff1771a198603b6a4a936a023352abedd5be36c17e637c13d0c5c221d0326aa` |
| `ublox8-uniqid-monhw.log` | `https://gitlab.com/gpsd/gpsd/-/raw/master/test/daemon/ublox8-uniqid-monhw.log` | 8,673 | `b9194193de42544e4d4b0f607df61ba81ab1be8270dd49040b78ba92737ae65f` |
| `ublox-neo-m9n-nmea.log` | `https://gitlab.com/gpsd/gpsd/-/raw/master/test/daemon/ublox-neo-m9n-nmea.log` | 81,856 | `f357f7329e435859bf3b774a332c63e15b98c0042f8855c334109d615a35bd58` |
| `COPYING` | `https://gitlab.com/gpsd/gpsd/-/raw/master/COPYING` | 1,725 | `fdf339997bbca9eaf507476b82fbcac608fc39a3d89b86b51e16db4c9f933716` |

### pyubx2 test data (UBX, no ground truth)

- Source: <https://github.com/semuconsulting/pyubx2>, `tests/`. Licence: **BSD-3-Clause**.
- The only open source found with real **NAV-STATUS** (spoofDetState) messages. It
  also has MON-HW and MON-RF, including a jamming-critical block, and deliberately
  corrupted files.

| File | URL | Bytes | SHA-256 |
|---|---|---|---|
| `pygpsdata-MIXED.log` | `https://raw.githubusercontent.com/semuconsulting/pyubx2/master/tests/pygpsdata-MIXED.log` | 37,456 | `6874d521c2dc6f5fdc4c466028208ba5ac63626e408d90660b767f5de52cb613` |
| `pygpsdata-MON.log` | `https://raw.githubusercontent.com/semuconsulting/pyubx2/master/tests/pygpsdata-MON.log` | 3,136 | `057c5ba542d60136ecca81931b3517bd1df36035bd944200a8e94e3c9053c453` |
| `pygpsdata-MIXED2.log` | `https://raw.githubusercontent.com/semuconsulting/pyubx2/master/tests/pygpsdata-MIXED2.log` | 3,032 | `e2f548af8ebae714984fb786db639fcd3492b3c60905c3fa3cd7b9500f3f62a4` |
| `pygpsdata-BADCK2.log` | `https://raw.githubusercontent.com/semuconsulting/pyubx2/master/tests/pygpsdata-BADCK2.log` | 2,824 | `7527e4502cd898f5f522a8e6867cd0b605b7b15eff751932af7df6aec697a4b2` |
| `pygpsdata-BADEOF1.log` | `https://raw.githubusercontent.com/semuconsulting/pyubx2/master/tests/pygpsdata-BADEOF1.log` | 457 | `1c70a5ef9577e9ac41f4139e12c90e4a310fe4a6f3655ac7a7d8bc9d6a9e1bb9` |
| `LICENSE` | `https://raw.githubusercontent.com/semuconsulting/pyubx2/master/LICENSE` | 1,620 | `8de4cd2e5c6347b9c064ce30546266a144a10bab48301f24eb2c0a3087fa6c52` |

The total downloaded is about 36 MB, and every file is under 23 MB.

## Not used, and why

| Dataset | Reason |
|---|---|
| Jammertest 2023/2024 | The open release (FGI, CC BY 4.0) is raw LabSat I/Q, not receiver output. No open receiver logs with spoofDetState or jamInd were found. |
| OAKBAT (ORNL) | Raw RF I/Q via Globus, about 3.2 GB per subset, and no licence stated on the page. |
| TEXBAT | Available on request only. |
| KITTI OXTS | CC BY-NC-SA 3.0 (non-commercial) and needs a login. |
| Oxford RobotCar | Non-commercial, needs registration. The site refused the connection, so this was not re-checked. |
| Google Smartphone Decimeter Challenge (Kaggle) | Needs a Kaggle account and acceptance of the competition rules. |

**No open dataset with real spoofing or jamming at the receiver-output level was
found.** Every spoofing number in the design doc comes from synthetic spoofing
applied to real logs. The receiver-flag path (spoofDetState, jammingState) is
tested on real UBX captures that report clean or jamming states, never a real
spoofing event.

## Recording your own data (optional)

No phone log from the robot's own environment is in these datasets. To add one:

1. Install Google's free **GnssLogger** app on an Android phone. In its settings,
   turn on "Fix" (location) logging. Raw measurements are optional.
2. Mount the phone on the robot or vehicle and press "Start log". Drive a known
   route; standing still for 60 s at a surveyed point gives a cheap ground truth.
   Then press "Stop" and share the `.txt` log off the phone.
3. Replay it: `npx tsx scripts/gnss-replay.ts --log gnss_log.txt`. With a
   reference receiver's NMEA as truth, add
   `--truth reference.nmea --truth-format nmea --odo 0.1`.
