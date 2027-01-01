#!/usr/bin/env python3
"""Minimal append-only HistoryTest recorder & SHA-256 chain verifier (stdlib only).

Mirrors `nexus-engine/HistoryTest/` layout:
  HistoryTest/
    INDEX.csv
    runs/<date>_<time>Z_<area>_<commit>/
      RUN.md
      manifest.json          (SHA-256 of every file + previous_run_id/previous_manifest_sha256)
      command.txt
      environment.md
      results/summary.txt
      logs/output.log

Security controls:
  - Never stores env var values (command argv & tool versions only; CWE-532).
  - Basic secret-shape scrubbing on captured logs (`sk-...`, `ghp_...`, bearer/token runs).
  - Path validation refusing traversal/symlinks (CWE-22, CWE-59).
  - Tamper-evident SHA-256 hash chain across runs (`verify` catches edits/deletes/additions).
"""
from __future__ import annotations

import argparse
import csv
import datetime as dt
import hashlib
import json
import os
import platform
import re
import subprocess
import sys
import time
from pathlib import Path
from typing import Any

SAFE_AREA_RE = re.compile(r"^[a-z0-9][a-z0-9\-]{0,40}\Z")
SECRET_SCRUB_RE = re.compile(
    r"(gh[pousr]_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_\-]{20,}|AKIA[0-9A-Z]{16}|Bearer\s+[A-Za-z0-9._\-]{16,})"
)
INDEX_HEADER = [
    "run_id",
    "date_utc",
    "area",
    "commit",
    "branch_or_pr",
    "machine",
    "verdict",
    "passed",
    "failed",
    "skipped",
    "summary",
]


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def _sha256_legacy_crlf(path: Path) -> str:
    """Legacy Windows pre-LF-fix fallback: exact CRLF bytes matching Git LF checkout."""
    raw = path.read_bytes().replace(b"\r\n", b"\n").replace(b"\n", b"\r\n")
    return hashlib.sha256(raw).hexdigest()


def _matches_hash(path: Path, expected: str | None) -> tuple[bool, bool]:
    if not expected:
        return False, False
    if _sha256_file(path) == expected:
        return True, False
    if path.suffix.lower() in (".md", ".txt", ".log", ".json", ".csv") and _sha256_legacy_crlf(path) == expected:
        return True, True
    return False, False


def _scrub(text: str) -> str:
    return SECRET_SCRUB_RE.sub("[REDACTED]", text)


def _git_info(repo: Path) -> tuple[str, str]:
    def _run(args: list[str]) -> str:
        p = subprocess.run(["git", "-C", str(repo), *args], capture_output=True, text=True, check=False, timeout=10)
        return p.stdout.strip() if p.returncode == 0 else "unknown"

    sha = _run(["rev-parse", "--short=7", "HEAD"])
    branch = _run(["rev-parse", "--abbrev-ref", "HEAD"])
    return (sha if sha else "0000000"), branch


def _previous_link(ht_dir: Path) -> tuple[str | None, str | None]:
    idx = ht_dir / "INDEX.csv"
    if not idx.is_file():
        return None, None
    rows = list(csv.DictReader(idx.open(encoding="utf-8", newline="\n")))
    if not rows:
        return None, None
    last_id = rows[-1]["run_id"]
    mpath = ht_dir / "runs" / last_id / "manifest.json"
    if not mpath.is_file():
        return last_id, None
    return last_id, _sha256_file(mpath)


def _parse_unittest_counts(output: str) -> tuple[str, str, str]:
    """Parse pass/fail/skip counts from unittest, node --test, or JSON harness output."""
    ran = re.search(r"Ran\s+(\d+)\s+tests?", output)
    if ran:
        total = int(ran.group(1))
        fail_m = re.search(r"failures=(\d+)", output)
        err_m = re.search(r"errors=(\d+)", output)
        skip_m = re.search(r"skipped=(\d+)", output)
        failed = (int(fail_m.group(1)) if fail_m else 0) + (int(err_m.group(1)) if err_m else 0)
        skipped = int(skip_m.group(1)) if skip_m else 0
        return str(max(0, total - failed - skipped)), str(failed), str(skipped)
    # node --test TAP/spec summary
    np_m = re.search(r"[#ℹ]\s*pass\s+(\d+)", output)
    nf_m = re.search(r"[#ℹ]\s*fail\s+(\d+)", output)
    ns_m = re.search(r"[#ℹ]\s*skipped\s+(\d+)", output)
    if np_m and nf_m:
        return np_m.group(1), nf_m.group(1), (ns_m.group(1) if ns_m else "0")
    # JSON corpus/replay harness summary
    jp = re.search(r'"(?:repos_passed|targets_live_pass)"\s*:\s*(\d+)', output)
    jf = re.search(r'"(?:repos_failed|targets_fail)"\s*:\s*(\d+)', output)
    js = re.search(r'"(?:repos_skipped|targets_syntax_only)"\s*:\s*(\d+)', output)
    if jp and jf:
        return jp.group(1), jf.group(1), (js.group(1) if js else "0")
    return "", "", ""


def cmd_run(args: argparse.Namespace) -> int:
    if not SAFE_AREA_RE.fullmatch(args.area):
        raise ValueError(f"invalid --area {args.area!r} (lowercase [a-z0-9-])")
    cmd = list(args.cmd)
    if cmd and cmd[0] == "--":
        cmd = cmd[1:]
    if not cmd:
        raise ValueError("missing command after --")

    repo = Path(args.repo).resolve()
    ht_dir = repo / "HistoryTest"
    runs_dir = ht_dir / "runs"
    runs_dir.mkdir(parents=True, exist_ok=True)

    now = dt.datetime.now(dt.timezone.utc)
    commit, branch = _git_info(repo)
    stamp = now.strftime("%Y-%m-%d_%H%M%SZ")
    run_id = f"{stamp}_{args.area}_{commit}"
    run_dir = runs_dir / run_id
    suffix = 2
    while run_dir.exists():
        run_id = f"{stamp}_{args.area}_{commit}_{suffix}"
        run_dir = runs_dir / run_id
        suffix += 1

    prev_id, prev_sha = _previous_link(ht_dir)
    (run_dir / "results").mkdir(parents=True)
    (run_dir / "logs").mkdir(parents=True)

    cwd = (repo / args.cwd).resolve()
    if not cwd.is_relative_to(repo):
        raise ValueError("--cwd escapes repo root (CWE-22)")

    t0 = time.perf_counter()
    proc = subprocess.run(cmd, cwd=cwd, capture_output=True, text=True, check=False, timeout=args.timeout)
    elapsed = time.perf_counter() - t0
    raw_out = _scrub((proc.stdout or "") + (("\n" + proc.stderr) if proc.stderr else ""))
    verdict = "pass" if proc.returncode == 0 else "fail"
    passed, failed, skipped = _parse_unittest_counts(raw_out)

    (run_dir / "command.txt").write_text(" ".join(cmd) + "\n", encoding="utf-8", newline="\n")
    (run_dir / "environment.md").write_text(
        "\n".join(
            [
                "# Environment",
                f"- OS: `{platform.platform()}`",
                f"- Machine: `{platform.machine()}`",
                f"- Python: `{platform.python_version()}`",
                f"- Host label: `{args.machine}`",
                f"- CPU count: `{os.cpu_count()}`",
                "",
            ]
        ),
        encoding="utf-8",
    )
    (run_dir / "logs" / "output.log").write_text(raw_out, encoding="utf-8", newline="\n")
    summary_lines = [
        f"verdict: {verdict}",
        f"exit_code: {proc.returncode}",
        f"duration_s: {elapsed:.3f}",
        f"passed: {passed}",
        f"failed: {failed}",
        f"skipped: {skipped}",
        f"summary: {args.summary}",
    ]
    (run_dir / "results" / "summary.txt").write_text("\n".join(summary_lines) + "\n", encoding="utf-8", newline="\n")
    (run_dir / "RUN.md").write_text(
        "\n".join(
            [
                f"# {args.title}",
                "",
                f"- Run ID: `{run_id}`",
                f"- Date (UTC): `{now.isoformat()}`",
                f"- Area: `{args.area}`",
                f"- Commit: `{commit}` (`{branch}`)",
                f"- Record type: **captured**",
                f"- Verdict: **`{verdict}`** (exit `{proc.returncode}`, `{elapsed:.3f}s`)",
                f"- Counts: passed=`{passed}` failed=`{failed}` skipped=`{skipped}`",
                "",
                "## Summary",
                args.summary,
                "",
                "## Files",
                "- `command.txt` — exact argv",
                "- `environment.md` — OS, arch, Python, CPU count",
                "- `results/summary.txt` — machine-readable verdict & duration",
                "- `logs/output.log` — scrubbed stdout/stderr",
                "- `manifest.json` — SHA-256 digests & chain link",
                "",
            ]
        ),
        encoding="utf-8",
    )

    files: dict[str, dict[str, Any]] = {}
    for p in sorted(run_dir.rglob("*")):
        if p.is_file():
            rel = p.relative_to(run_dir).as_posix()
            files[rel] = {"sha256": _sha256_file(p), "bytes": p.stat().st_size}

    manifest = {
        "schema": "nexus.history-test.manifest.v1",
        "run_id": run_id,
        "date_utc": now.isoformat(),
        "area": args.area,
        "commit": commit,
        "branch_or_pr": branch,
        "machine": args.machine,
        "verdict": verdict,
        "exit_code": proc.returncode,
        "duration_s": round(elapsed, 3),
        "previous_run_id": prev_id,
        "previous_manifest_sha256": prev_sha,
        "files": files,
    }
    (run_dir / "manifest.json").write_text(json.dumps(manifest, indent=2, sort_keys=True) + "\n", encoding="utf-8", newline="\n")

    idx = ht_dir / "INDEX.csv"
    write_header = not idx.is_file()
    with idx.open("a", encoding="utf-8", newline="") as f:
        w = csv.writer(f)
        if write_header:
            w.writerow(INDEX_HEADER)
        w.writerow([run_id, now.isoformat(), args.area, commit, branch, args.machine, verdict, passed, failed, skipped, args.summary])

    print(json.dumps({"run_id": run_id, "verdict": verdict, "duration_s": round(elapsed, 3), "exit_code": proc.returncode}))
    return proc.returncode


def cmd_verify(args: argparse.Namespace) -> int:
    repo = Path(args.repo).resolve()
    ht_dir = repo / "HistoryTest"
    idx = ht_dir / "INDEX.csv"
    if not idx.is_file():
        print("FAIL: missing HistoryTest/INDEX.csv", file=sys.stderr)
        return 1
    rows = list(csv.DictReader(idx.open(encoding="utf-8", newline="\n")))
    prev_id: str | None = None
    prev_sha: str | None = None
    prev_mpath: Path | None = None
    legacy_crlf_hits = 0
    errors: list[str] = []
    for row in rows:
        rid = row["run_id"]
        run_dir = ht_dir / "runs" / rid
        mpath = run_dir / "manifest.json"
        if not mpath.is_file():
            errors.append(f"{rid}: missing manifest.json")
            continue
        m = json.loads(mpath.read_text(encoding="utf-8"))
        prev_ok = (m.get("previous_run_id") == prev_id) and (
            m.get("previous_manifest_sha256") == prev_sha
            or (prev_mpath is not None and _matches_hash(prev_mpath, m.get("previous_manifest_sha256"))[0])
        )
        if not prev_ok:
            errors.append(f"{rid}: chain link mismatch (expected prev={prev_id!r})")
        recorded = set(m.get("files", {}).keys())
        actual_files = {
            p.relative_to(run_dir).as_posix()
            for p in run_dir.rglob("*")
            if p.is_file() and p.name != "manifest.json"
        }
        if recorded != actual_files:
            errors.append(f"{rid}: file set mismatch (recorded={len(recorded)}, actual={len(actual_files)})")
        for rel, meta in m.get("files", {}).items():
            fpath = (run_dir / rel).resolve()
            if not fpath.is_relative_to(run_dir.resolve()) or not fpath.is_file():
                errors.append(f"{rid}: bad file entry {rel}")
                continue
            ok_h, used_legacy = _matches_hash(fpath, meta.get("sha256"))
            if not ok_h:
                errors.append(f"{rid}: sha256 mismatch on {rel}")
            elif used_legacy:
                legacy_crlf_hits += 1
        prev_id = rid
        prev_sha = _sha256_file(mpath)
        prev_mpath = mpath

    if errors:
        for e in errors:
            print(f"FAIL: {e}", file=sys.stderr)
        return 1
    note = f" ({legacy_crlf_hits} legacy CRLF->LF file(s))" if legacy_crlf_hits else ""
    print(f"OK: verified {len(rows)} run(s), chain intact{note}")
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Append-only HistoryTest recorder & verifier.")
    parser.add_argument("--repo", default=".", help="Repository root containing HistoryTest/.")
    sub = parser.add_subparsers(dest="subcmd", required=True)

    p_run = sub.add_parser("run", help="Run a command and archive its scrubbed output & hash-chained manifest.")
    p_run.add_argument("--area", required=True)
    p_run.add_argument("--title", required=True)
    p_run.add_argument("--summary", required=True)
    p_run.add_argument("--machine", default="user-pc-windows")
    p_run.add_argument("--cwd", default=".")
    p_run.add_argument("--timeout", type=int, default=300)
    p_run.add_argument("cmd", nargs=argparse.REMAINDER)

    sub.add_parser("verify", help="Verify every run manifest SHA-256 and hash chain.")
    args = parser.parse_args(argv)
    return cmd_run(args) if args.subcmd == "run" else cmd_verify(args)


if __name__ == "__main__":
    raise SystemExit(main())
