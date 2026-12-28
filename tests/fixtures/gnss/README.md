# GNSS test fixtures

Small excerpts of real, openly licensed receiver recordings, used only by the
tests (they are not in the published npm package). The full datasets, their
download URLs and SHA-256 checksums are in [`docs/GPS-DATA.md`](../../../docs/GPS-DATA.md).
Each licence text is in [`licenses/`](licenses/). All four licences are
compatible with this repository's Apache-2.0 licence.

| File | Source | Licence | What was taken |
|---|---|---|---|
| `urbannav-mu1-f9p-excerpt.nmea` | UrbanNav dataset, Hong Kong Medium-Urban-1, u-blox ZED-F9P NMEA (`UrbanNav-HK-Medium-Urban-1.ublox.f9p.nmea`), [IPNL-POLYU/UrbanNavDataset](https://github.com/IPNL-POLYU/UrbanNavDataset) | MIT, Copyright (c) 2026 UrbanNav contributors ([`licenses/UrbanNav-MIT.txt`](licenses/UrbanNav-MIT.txt)) | First 200 s (02:32:55-02:36:14 UTC, 17 May 2021). Only the GGA, RMC, GSA and GST sentences are kept, unmodified, in their original order. |
| `urbannav-mu1-gt-excerpt.txt` | Same run, ground truth `UrbanNav_TST_GT_raw.txt` (NovAtel SPAN-CPT, post-processed) | MIT (as above) | The two header lines plus the rows for the same 200 s, unmodified. |
| `gpsd-ublox-zed-f9t-ubx_nmea_l5.log` | gpsd regression test log `test/daemon/ublox-zed-f9t-ubx_nmea_l5.log`, [gitlab.com/gpsd/gpsd](https://gitlab.com/gpsd/gpsd) | BSD-2-Clause, Copyright by the GPSD project ([`licenses/gpsd-BSD-2-Clause.txt`](licenses/gpsd-BSD-2-Clause.txt)) | Whole file, unmodified (UBX NAV-PVT + MON-RF interleaved with NMEA). |
| `pyubx2-pygpsdata-MIXED.log` | pyubx2 test data `tests/pygpsdata-MIXED.log`, [semuconsulting/pyubx2](https://github.com/semuconsulting/pyubx2) | BSD-3-Clause, Copyright (c) 2020, semuadin (Steve Smith) ([`licenses/pyubx2-BSD-3-Clause.txt`](licenses/pyubx2-BSD-3-Clause.txt)) | Whole file, unmodified (NAV-PVT + NAV-STATUS with spoofDetState). |
| `pyubx2-pygpsdata-MON.log` | pyubx2 `tests/pygpsdata-MON.log` | BSD-3-Clause (as above) | Whole file, unmodified (MON-HW, MON-RF incl. a jamming-critical block). |
| `pyubx2-pygpsdata-BADCK2.log` | pyubx2 `tests/pygpsdata-BADCK2.log` | BSD-3-Clause (as above) | Whole file, unmodified (deliberate checksum errors). |
| `pyubx2-pygpsdata-BADEOF1.log` | pyubx2 `tests/pygpsdata-BADEOF1.log` | BSD-3-Clause (as above) | Whole file, unmodified (truncated stream). |
| `gnsslogger-v1.4-fix-excerpt.txt` | Google GPS Measurement Tools demo log `opensource/demoFiles/pseudoranges_log_2016_06_30_21_26_07.txt`, [google/gps-measurement-tools](https://github.com/google/gps-measurement-tools) | Apache-2.0 ([`licenses/gps-measurement-tools-Apache-2.0.txt`](licenses/gps-measurement-tools-Apache-2.0.txt)) | Modified: the `#` header lines and the first 30 `Fix` rows only; the `Raw` measurement rows were removed. |

The fixtures are untrusted data: the tests only parse them. Nothing in them is
executed.
