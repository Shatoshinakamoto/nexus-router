# Pass 2: nexusCatalogDedup 1.54x regex-skip & in-place pushRangeMut

- Run ID: `2027-01-01_102759Z_nxr-dedup-opt-pass2_8a913e1`
- Date (UTC): `2027-01-01T10:27:59.700092+00:00`
- Area: `nxr-dedup-opt-pass2`
- Commit: `8a913e1` (`main`)
- Record type: **captured**
- Verdict: **`pass`** (exit `0`, `0.480s`)
- Counts: passed=`44` failed=`0` skipped=`0`

## Summary
Avoids repeated MODEL_ID_RE/TIER_RE/LICENCE_RE checks & array slices (10k rows: 219.75 ms -> 142.47 ms); 44/44 unit tests

## Files
- `command.txt` — exact argv
- `environment.md` — OS, arch, Python, CPU count
- `results/summary.txt` — machine-readable verdict & duration
- `logs/output.log` — scrubbed stdout/stderr
- `manifest.json` — SHA-256 digests & chain link
