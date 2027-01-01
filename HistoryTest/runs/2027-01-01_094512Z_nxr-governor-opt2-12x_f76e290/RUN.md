# NXR governor opt2: seenRaw fast-skip (12x spam_noisy)

- Run ID: `2027-01-01_094512Z_nxr-governor-opt2-12x_f76e290`
- Date (UTC): `2027-01-01T09:45:12.331782+00:00`
- Area: `nxr-governor-opt2-12x`
- Commit: `f76e290` (`main`)
- Record type: **captured**
- Verdict: **`pass`** (exit `0`, `0.312s`)
- Counts: passed=`` failed=`` skipped=``

## Summary
Adds bounded seenRaw Set fast-skip + single-pass WS_RUN_RE + slice(0,240)-first in sliceDiagnosticsTopK; uncontested bench

## Files
- `command.txt` — exact argv
- `environment.md` — OS, arch, Python, CPU count
- `results/summary.txt` — machine-readable verdict & duration
- `logs/output.log` — scrubbed stdout/stderr
- `manifest.json` — SHA-256 digests & chain link
