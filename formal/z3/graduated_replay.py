"""Shared Bun replay helper for graduated formal verification modules."""

from __future__ import annotations

import json
import subprocess
from collections.abc import Callable
from pathlib import Path

from common import ROOT, CheckError


def replay_bun_cases(
    runner: Path,
    cases: list[dict],
    expected_fn: Callable[[dict], dict],
    label: str,
) -> None:
    try:
        completed = subprocess.run(
            ["bun", str(runner)],
            input=json.dumps(cases),
            cwd=ROOT,
            capture_output=True,
            text=True,
            timeout=120,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise CheckError(3, f"{label} Bun replay failed: {exc}") from exc
    if completed.returncode:
        raise CheckError(3, f"{label} Bun replay failed: {completed.stderr or completed.stdout}")
    rows = json.loads(completed.stdout)
    if len(rows) != len(cases):
        raise CheckError(3, f"{label} incomplete replay: {len(rows)} of {len(cases)} rows")
    for case, got in zip(cases, rows, strict=True):
        want = expected_fn(case)
        if json.dumps(got, sort_keys=True) != json.dumps(want, sort_keys=True):
            raise CheckError(3, f"{label} engine drift {case}: engine {got} model {want}")
    print(f"  {label} replay: {len(cases)} engine cases")
