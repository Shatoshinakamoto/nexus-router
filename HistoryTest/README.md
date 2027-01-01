# HistoryTest — Immutable Benchmark & Verification Ledger

Mirrors `nexus-engine/HistoryTest/`: every test, benchmark, and cold/warm latency measurement is archived under `runs/<date>_<time>Z_<area>_<commit>/` with SHA-256 digests and a hash-chained `manifest.json` linking to the previous run.

## Commands

```sh
python scripts/history_test.py run --area bv2emit --title "Route C tests" --summary "..." -- python -m unittest ...
python scripts/history_test.py verify
```

Do not edit or rewrite earlier run folders (`verify` detects any changed byte, added/removed file, or broken chain link).
